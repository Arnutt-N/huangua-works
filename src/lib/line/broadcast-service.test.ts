import { createHash } from 'node:crypto';
import { getTableName } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { broadcastMock, followerMock, multicastMock, LineApiErrorMock, LineCircuitOpenErrorMock } =
  vi.hoisted(() => {
    class LineApiErrorMock extends Error {
      constructor(endpoint: string, public readonly status: number, detail: string) {
        super(`LINE API ${endpoint} failed (${status}): ${detail}`);
        this.name = 'LineApiError';
      }
    }
    class LineCircuitOpenErrorMock extends Error {
      constructor(endpoint = 'x') {
        super(`LINE API circuit is open (${endpoint})`);
        this.name = 'LineCircuitOpenError';
      }
    }
    return {
      broadcastMock: vi.fn(),
      followerMock: vi.fn(),
      multicastMock: vi.fn(),
      LineApiErrorMock,
      LineCircuitOpenErrorMock,
    };
  });

vi.mock('./client', () => ({
  broadcastMessage: broadcastMock,
  getFollowerIds: followerMock,
  multicast: multicastMock,
  LineApiError: LineApiErrorMock,
}));

vi.mock('./circuit-breaker', () => ({
  withLineCircuit: vi.fn(),
  LineCircuitOpenError: LineCircuitOpenErrorMock,
}));

vi.mock('./identity', () => ({
  decryptLineId: (enc: string) => enc,
}));

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(),
}));

const { getDb } = await import('@/lib/db');
const { LineApiError } = await import('./client');
const { LineCircuitOpenError } = await import('./circuit-breaker');
const {
  broadcastRetryKey,
  sendBroadcast,
  dryRunBroadcast,
  recoverStaleSending,
  isTransientError,
  MULTICAST_BATCH_SIZE,
  MAX_TOTAL_ATTEMPTS,
} = await import('./broadcast-service');

interface Row { id: string; content: unknown; target: unknown }

function hash(raw: string) {
  return createHash('sha256').update(raw).digest('hex');
}

interface StubResult {
  db: unknown;
  updates: Record<string, unknown>[];
  failedInserts: Record<string, unknown>[];
  failedInsertBatches: Record<string, unknown>[][];
  batchInserts: Record<string, unknown>[];
  batches: Record<string, unknown>[];
}

function dbStub(row: Row | null, rawByInternal: Record<string, string> = {}, rawOrder?: string[], lostOnLock: boolean | (() => boolean) = false, beforeUserRead?: () => void, beforeBatchUpdate?: () => void, failCheckpoint?: () => void): StubResult {
  const updates: Record<string, unknown>[] = [];
  const failedInserts: Record<string, unknown>[] = [];
  const failedInsertBatches: Record<string, unknown>[][] = [];
  const batchInserts: Record<string, unknown>[] = [];
  const batches: Record<string, unknown>[] = [];
  let claimCount = 0;
  const orderedValues = (rawOrder ?? Object.keys(rawByInternal)).map((id) => ({ lineUserIdEnc: rawByInternal[id]!, id }));

  const dialect = new PgDialect();
  const db = {
    update: (table: unknown) => {
      const name = getTableName(table as Parameters<typeof getTableName>[0]);
      return {
        set: (v: Record<string, unknown>) => {
          if (name === 'chat_broadcasts') updates.push(v);
          return {
          where: (condition?: unknown) => {
            if (name === 'chat_broadcast_batches') {
              // § จำลอง process ตายหลัง LINE รับ แต่ก่อน checkpoint — marker (resolvedCount/attempts) ถูกเขียนแล้ว
              if (v.status === 'accepted' && failCheckpoint !== undefined) failCheckpoint();
              // § เขียนแถว batch ทันทีตอน await where — marker ก่อนยิงไม่ได้เรียก .returning
              if (v.resolvedCount !== undefined) beforeBatchUpdate?.();
              // § ใช้ id จาก where จริง — เดิมเทียบกับ v.id ที่ไม่มีใน set จึงไม่เคยอัปเดตแถว batch
              // § ชื่อคอลัมน์ เช่น "pending" ใน set อาจชนกับค่าสถานะ — เลือกเฉพาะ param ที่ตรงกับ id จริง
              const params = condition === undefined
                ? []
                : dialect.sqlToQuery(condition as Parameters<typeof dialect.sqlToQuery>[0]).params;
              const id = params.find((p) => typeof p === 'string' && p !== v.status && batches.some((b) => b.id === p));
              batches.forEach((b) => {
                if (id !== undefined && b.id !== id) return;
                Object.assign(b, v);
              });
              return {
                returning: async () => [{}],
                then: (resolve: (x: unknown) => void) => resolve([]),
              };
            }
            return {
            returning: async () => {
              if (name === 'chat_broadcasts' && v.status === undefined && (typeof lostOnLock === 'function' ? lostOnLock() : lostOnLock)) return [];
              claimCount++;
              if (row && claimCount <= 2 && v.status === 'sending') return [row];
              if (v.status === 'scheduled') return [{ id: 'stale-1' }];
              if (v.status === 'sent' || v.status === 'failed' || v.status === undefined) return [{ id: row?.id ?? 'b1' }];
              return [];
            },
            then: (resolve: (x: unknown) => void) => resolve([]),
          };
          },
          };
        },
      };
    },
    select: () => ({
      from: (table: unknown) => {
        const name = getTableName(table as Parameters<typeof getTableName>[0]);
        return { where: async () => {
          if (name === 'line_users') beforeUserRead?.();
          return name === 'chat_broadcast_batches' ? batches : name === 'line_users' ? orderedValues : [];
        } };
      },
    }),
    insert: (table: unknown) => {
      const name = getTableName(table as Parameters<typeof getTableName>[0]);
      return {
        values: (v: Record<string, unknown> | Record<string, unknown>[]) => {
          const list = Array.isArray(v) ? v : [v];
          if (name === 'chat_broadcast_batches') {
            batchInserts.push(...list);
            batches.push(...list.map((item) => ({ status: 'pending', attempts: 0, resolvedCount: null, ...item })));
          } else {
            failedInserts.push(...list);
            failedInsertBatches.push(list);
          }
          return { onConflictDoUpdate: async () => [] };
        },
      };
    },
  };
  const withTx = Object.assign(db, {
    transaction: async (fn: (tx: typeof db) => Promise<unknown>) => fn(db),
  });
  return { db: withTx, updates, failedInserts, failedInsertBatches, batchInserts, batches };
}

const transient500 = () => new LineApiError('/message/broadcast', 500, 'LINE down');
const rateLimited = (retryAfterMs?: number) => {
  const error = new LineApiErrorMock('/message/broadcast', 429, 'rate limited') as InstanceType<typeof LineApiError> & { retryAfterMs?: number };
  error.retryAfterMs = retryAfterMs;
  return error;
};
const permanent400 = () => new LineApiError('/message/broadcast', 400, 'bad request');

beforeEach(() => {
  vi.clearAllMocks();
  broadcastMock.mockReset();
  multicastMock.mockReset();
  followerMock.mockReset();
  followerMock.mockResolvedValue({ userIds: [] });
});

describe('broadcastRetryKey', () => {
  it('deterministic ตาม broadcastId และชุดผู้รับ รูป UUID v5 ตัวพิมพ์เล็ก', () => {
    const first = broadcastRetryKey('b1', ['U1', 'U2']);
    expect(first).toBe(broadcastRetryKey('b1', ['U1', 'U2']));
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(broadcastRetryKey('b1', ['U3'])).not.toBe(first);
    expect(broadcastRetryKey('b2', ['U1', 'U2'])).not.toBe(first);
  });

  it('ลำดับผล query ที่สลับกันได้ key เดิม แต่ชุดผู้รับต่างกันได้ key ต่างกัน', () => {
    expect(broadcastRetryKey('b1', ['U2', 'U1'])).toBe(broadcastRetryKey('b1', ['U1', 'U2']));
    expect(broadcastRetryKey('b1', ['U1', 'U3'])).not.toBe(broadcastRetryKey('b1', ['U1', 'U2']));
  });
});

describe('sendBroadcast · malformed stored target', () => {
  it('target ที่เพี้ยน → ไม่ยิง LINE และปิดงานเป็น failed', async () => {
    const { db, updates } = dbStub({ id: 'bad-1', content: [], target: { kind: 'unknown' } });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('bad-1');

    expect(outcome.kind).toBe('skipped-invalid-target');
    expect(broadcastMock).not.toHaveBeenCalled();
    expect(multicastMock).not.toHaveBeenCalled();
    expect(updates.at(-1)).toMatchObject({ status: 'failed', leaseOwner: null });
  });

  it('empty ids → ไม่ยิง LINE และปิดงานเป็น failed', async () => {
    const { db } = dbStub({ id: 'bad-2', content: [], target: { kind: 'line_user_ids', ids: [] } });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('bad-2');

    expect(outcome.kind).toBe('skipped-invalid-target');
    expect(broadcastMock).not.toHaveBeenCalled();
    expect(multicastMock).not.toHaveBeenCalled();
  });
});

describe('sendBroadcast · all path retry', () => {
  it('ล้มชั่วคราว 2 ครั้งแล้วสำเร็จ → 3 ครั้ง retry key เดิม', async () => {
    const { db, updates } = dbStub({ id: 'b1', content: [], target: { kind: 'all' } });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: ['U1', 'U2'] });
    broadcastMock
      .mockRejectedValueOnce(transient500())
      .mockRejectedValueOnce(new LineApiErrorMock('/message/broadcast', 429, 'rate limited'))
      .mockResolvedValueOnce(undefined);

    const outcome = await sendBroadcast('b1');

    expect(broadcastMock).toHaveBeenCalledTimes(3);
    const keys = broadcastMock.mock.calls.map((call) => call[1]);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(keys[0]).not.toBe(broadcastRetryKey('b1', ['U1', 'U2']));
    expect(outcome).toMatchObject({ kind: 'sent', totalRecipients: 2, successCount: 2, failedCount: 0 });
    expect(updates.at(-1)).toMatchObject({ status: 'sent', totalRecipients: 2, successCount: 2 });
  });

  it('ล้มครบ 3 ครั้ง → failed outcome', async () => {
    const { db, updates } = dbStub({ id: 'b2', content: [], target: 'all' });
    vi.mocked(getDb).mockResolvedValue(db as never);
    broadcastMock.mockRejectedValue(transient500());

    const outcome = await sendBroadcast('b2');

    expect(broadcastMock).toHaveBeenCalledTimes(3);
    expect(outcome.kind).toBe('failed');
    expect(updates.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('400 ถาวร → ยิงครั้งเดียว', async () => {
    const { db } = dbStub({ id: 'b-perm', content: [], target: { kind: 'all' } });
    vi.mocked(getDb).mockResolvedValue(db as never);
    broadcastMock.mockRejectedValue(permanent400());

    const outcome = await sendBroadcast('b-perm');

    expect(broadcastMock).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe('failed');
  });

  it('circuit open → ยิงครั้งเดียว', async () => {
    const { db } = dbStub({ id: 'b-circuit', content: [], target: { kind: 'all' } });
    vi.mocked(getDb).mockResolvedValue(db as never);
    broadcastMock.mockRejectedValue(new LineCircuitOpenError('/message/broadcast'));

    const outcome = await sendBroadcast('b-circuit');

    expect(broadcastMock).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe('failed');
  });

  it('resume ที่ attempts สะสมเกือบครบเพดาน → 503 ถูกจำกัดด้วย MAX_TOTAL_ATTEMPTS ไม่เกิน', async () => {
    // § เดิมเพดานรวมตรวจเฉพาะ 429 — resume priorAttempts=5 ยังยิง 503 ได้อีก 3 ครั้ง รวม 8 > 6
    const { db, batches } = dbStub({ id: 'bcap', content: [], target: { kind: 'all' } });
    batches.push({ id: 'cap-b0', broadcastId: 'bcap', batchIndex: 0, recipientIds: null, recipientHashes: ['all'], retryKey: 'k', status: 'pending', attempts: MAX_TOTAL_ATTEMPTS - 1, resolvedCount: null, nextAttemptAt: null });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });
    broadcastMock.mockRejectedValue(transient500());

    const outcome = await sendBroadcast('bcap');

    expect(outcome.kind).toBe('failed');
    // § priorAttempts=5 → ครั้งแรก (5+1=6) ยังไม่เกินเพดาน แต่ retry ถัดไปถูกบล็อก → ยิง 1 ครั้ง ไม่ใช่ 3
    expect(broadcastMock).toHaveBeenCalledTimes(1);
    // § เดิมยิงได้ถึง 3 ครั้งรวมเป็น 8 ซึ่งเกิน MAX_TOTAL_ATTEMPTS=6
  });

  it('429 Retry-After สั้น → ไม่ถูกนับเป็นเพดานรวม (ยังทำ retry ได้ในรอบเดียว)', async () => {
    // § เดิม: 429 สั้นจะ retry ใน for loop; เปลี่ยนเป็น defer เฉพาะเมื่อ delay > threshold
    //   429 สั้น (2s) retry ได้ 3 ครั้งแล้วล้ม — ต้องไม่แตะเพดานรวม
    const { db } = dbStub({ id: 'b429x', content: [], target: 'all' });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });
    broadcastMock.mockRejectedValue(rateLimited(2000));

    const outcome = await sendBroadcast('b429x');

    expect(outcome.kind).toBe('failed');
    expect(broadcastMock).toHaveBeenCalledTimes(3);
  });

  it('429 ยาวที่ attempt สุดท้ายของเพดาน → ล้มจริง ไม่ defer แล้ว resume แบบยิง 0 ครั้ง', async () => {
    // § เดิม defer ด้วย attempts=1 ทำให้ batch attempts=6; resume เจอเพดานทันที → failed
    //   โดยไม่ยิง LINE เลย, error "unknown", attempts=7 — ตอนนี้ต้องล้มพร้อม error จริงในรอบเดียว
    const { db, batches, failedInserts } = dbStub({ id: 'bdefercap', content: [], target: 'all' });
    batches.push({ id: 'cap-b1', broadcastId: 'bdefercap', batchIndex: 0, recipientIds: null, recipientHashes: ['all'], retryKey: 'k', status: 'pending', attempts: MAX_TOTAL_ATTEMPTS - 1, resolvedCount: null, nextAttemptAt: null, createdAt: new Date() });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });
    broadcastMock.mockRejectedValue(rateLimited(42000));

    const outcome = await sendBroadcast('bdefercap');

    expect(broadcastMock).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe('failed');
    // § attempts ที่บันทึก = prior + ครั้งที่ยิงจริง — ไม่เกินเพดาน และ lastError ไม่ใช่ 'unknown'
    expect(failedInserts[0]).toMatchObject({ attempts: MAX_TOTAL_ATTEMPTS });
    expect(String(failedInserts[0]?.lastError)).toContain('rate limited');
    expect(String(failedInserts[0]?.lastError)).not.toBe('unknown');
  });

  it('claim ไม่ได้ (ส่งแล้ว) → skipped-not-claimable', async () => {
    const { db } = dbStub(null);
    vi.mocked(getDb).mockResolvedValue(db as never);
    const outcome = await sendBroadcast('bx');
    expect(outcome.kind).toBe('skipped-not-claimable');
    expect(broadcastMock).not.toHaveBeenCalled();
  });
});

describe('sendBroadcast · targeted multicast', () => {
  it('lost lease ก่อนเตรียมชุดต้องไม่ตรึงผู้รับหรือส่งข้อความ', async () => {
    const { db, batchInserts } = dbStub(
      { id: 'lost-before-prepare', content: [], target: { kind: 'line_user_ids', ids: ['pk-1'] } },
      { 'pk-1': 'U1' },
      undefined,
      true,
    );
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('lost-before-prepare');

    expect(outcome.kind).toBe('skipped-not-claimable');
    expect(batchInserts).toHaveLength(0);
    expect(multicastMock).not.toHaveBeenCalled();
  });

  it('บันทึกเหตุผลของแต่ละชุดที่ส่งไม่สำเร็จแยกกัน', async () => {
    const ids = Array.from({ length: MULTICAST_BATCH_SIZE + 1 }, (_, i) => `pk-${i}`);
    const rawByInternal = Object.fromEntries(ids.map((id, i) => [id, `U${i}`]));
    const { db, failedInserts } = dbStub(
      { id: 'different-errors', content: [], target: { kind: 'line_user_ids', ids } },
      rawByInternal,
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock
      .mockRejectedValueOnce(new LineApiError('/message/multicast', 400, 'first failure'))
      .mockRejectedValueOnce(new LineApiError('/message/multicast', 403, 'second failure'));

    const outcome = await sendBroadcast('different-errors');

    expect(outcome.kind).toBe('failed');
    const lastRecipient = Object.values(rawByInternal).sort().at(-1)!;
    expect(failedInserts.find((item) => item.recipientHash === hash(lastRecipient))?.lastError)
      .toContain('second failure');
    expect(failedInserts.find((item) => item.recipientHash !== hash(lastRecipient))?.lastError)
      .toContain('first failure');
  });

  it('501 recipients แบ่ง 2 ชุด retry key ต่างกัน และ retry ในชุดใช้ key ของชุด', async () => {
    const total = MULTICAST_BATCH_SIZE + 1;
    const ids: string[] = [];
    const rawByInternal: Record<string, string> = {};
    for (let i = 0; i < total; i++) {
      ids.push(`pk-${i}`);
      rawByInternal[`pk-${i}`] = `U${i}`;
    }
    const { db, updates } = dbStub(
      { id: 'bt', content: [], target: { kind: 'line_user_ids', ids } },
      rawByInternal,
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockResolvedValue(undefined);

    const outcome = await sendBroadcast('bt');

    expect(multicastMock).toHaveBeenCalledTimes(2);
    const calls = multicastMock.mock.calls;
    expect(calls[0]?.[0]).toHaveLength(500);
    expect(calls[1]?.[0]).toHaveLength(1);
    const keys = calls.map((call) => call[2]);
    const sorted = Object.values(rawByInternal).sort();
    expect(calls[0]?.[0]).toEqual(sorted.slice(0, MULTICAST_BATCH_SIZE));
    expect(keys[0]).toBe(broadcastRetryKey('bt', sorted.slice(0, MULTICAST_BATCH_SIZE)));
    expect(keys[1]).toBe(broadcastRetryKey('bt', sorted.slice(MULTICAST_BATCH_SIZE)));
    expect(keys[0]).not.toBe(keys[1]);
    expect(outcome).toMatchObject({ kind: 'sent', totalRecipients: total, successCount: total, failedCount: 0 });
    expect(updates.at(-1)).toMatchObject({ status: 'sent', successCount: total });
  });

  it('501 recipients: ผล query สลับลำดับ → สมาชิกชุดและ key คงเดิม (header ที่ LINE เห็น)', async () => {
    const total = MULTICAST_BATCH_SIZE + 1;
    const ids = Array.from({ length: total }, (_, i) => `pk-${i}`);
    const rawByInternal = Object.fromEntries(ids.map((id, i) => [id, `U${i}`]));
    const target = { kind: 'line_user_ids' as const, ids };
    const sortedRaw = Object.values(rawByInternal).sort();
    const expectedBatches = [
      sortedRaw.slice(0, MULTICAST_BATCH_SIZE),
      sortedRaw.slice(MULTICAST_BATCH_SIZE),
    ];
    const idByRaw = new Map(Object.entries(rawByInternal).map(([id, raw]) => [raw, id]));
    const sortedOrder = sortedRaw.map((raw) => idByRaw.get(raw)!);

    const capture = async (order: string[]) => {
      const { db } = dbStub({ id: 'b501', content: [], target }, rawByInternal, order);
      vi.mocked(getDb).mockResolvedValueOnce(db as never);
      await sendBroadcast('b501');
      return multicastMock.mock.calls.slice(-2).map((call) => ({
        recipients: call[0] as string[],
        key: call[2] as string,
      }));
    };

    const forward = await capture(sortedOrder);
    const reversed = await capture([...sortedOrder].reverse());

    expect(forward.map((call) => call.recipients)).toEqual(expectedBatches);
    expect(reversed.map((call) => call.recipients)).toEqual(expectedBatches);
    expect(reversed.map((call) => call.key)).toEqual(forward.map((call) => call.key));
  }, 15000);

  it('ชุดที่สองล้มครบ retry → ใช้ key เดิม 3 ครั้ง counters + failed hash ถูกต้อง', async () => {
    const ids: string[] = [];
    const big: Record<string, string> = {};
    for (let i = 0; i < 501; i++) {
      ids.push(`pk-${i}`);
      big[`pk-${i}`] = `U${i}`;
    }
    const { db, updates, failedInserts } = dbStub(
      { id: 'bp', content: [], target: { kind: 'line_user_ids', ids } },
      big,
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockResolvedValueOnce(undefined).mockRejectedValue(transient500());

    const outcome = await sendBroadcast('bp');

    expect(multicastMock).toHaveBeenCalledTimes(4);
    const retryKeys = multicastMock.mock.calls.slice(1).map((call) => call[2]);
    expect(new Set(retryKeys).size).toBe(1);
    const lastRecipient = Object.values(big).sort().at(-1)!;
    expect(retryKeys[0]).toBe(broadcastRetryKey('bp', [lastRecipient]));
    expect(outcome).toMatchObject({ kind: 'failed', totalRecipients: 501, successCount: 500, failedCount: 1 });
    expect(updates.at(-1)).toMatchObject({ status: 'failed', successCount: 500, failedCount: 1 });
    expect(failedInserts).toHaveLength(1);
    expect(failedInserts[0]).toMatchObject({ recipientHash: hash(lastRecipient), attempts: 3 });
    expect(JSON.stringify(failedInserts)).not.toContain(lastRecipient);
  }, 15000);

  it('500 ผู้รับล้มถาวร → upsert ครั้งเดียวต่อชุด และ attempts = 1', async () => {
    const ids = Array.from({ length: 500 }, (_, i) => `pk-${i}`);
    const rawByInternal = Object.fromEntries(ids.map((id, i) => [id, `U${i}`]));
    const { db, failedInsertBatches, batchInserts } = dbStub(
      { id: 'bp2', content: [], target: { kind: 'line_user_ids', ids } },
      rawByInternal,
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockRejectedValue(permanent400());

    const outcome = await sendBroadcast('bp2');

    expect(outcome.kind).toBe('failed');
    expect(batchInserts).toHaveLength(1);
    expect(failedInsertBatches).toHaveLength(1);
    expect(failedInsertBatches[0]).toHaveLength(500);
    expect(failedInsertBatches[0]?.[0]).toMatchObject({ attempts: 1 });
  });

  it('ผล query สลับลำดับ → key เดิม; ผู้รับเปลี่ยน → key เปลี่ยน (header ที่ LINE เห็น)', async () => {
    const rawByInternal = { 'pk-1': 'U1', 'pk-2': 'U2' };
    const target = { kind: 'line_user_ids' as const, ids: ['pk-1', 'pk-2'] };
    const ordered = dbStub({ id: 'bo', content: [], target }, rawByInternal, ['pk-1', 'pk-2']);
    vi.mocked(getDb).mockResolvedValueOnce(ordered.db as never);
    multicastMock.mockResolvedValueOnce(undefined);
    await sendBroadcast('bo');
    const firstKey = multicastMock.mock.calls[0]?.[2];

    const reordered = dbStub({ id: 'bo', content: [], target }, rawByInternal, ['pk-2', 'pk-1']);
    vi.mocked(getDb).mockResolvedValueOnce(reordered.db as never);
    await sendBroadcast('bo');
    const reorderedKey = multicastMock.mock.calls[1]?.[2];

    const changed = dbStub({ id: 'bo', content: [], target }, { 'pk-1': 'U1', 'pk-2': 'U3' }, ['pk-1', 'pk-2']);
    vi.mocked(getDb).mockResolvedValueOnce(changed.db as never);
    await sendBroadcast('bo');
    const changedKey = multicastMock.mock.calls[2]?.[2];

    expect(reorderedKey).toBe(firstKey);
    expect(changedKey).not.toBe(firstKey);
  });

  it('retry ในชุดใช้ key เดิมเมื่อ results สลับลำดับ', async () => {
    const { db } = dbStub(
      { id: 'br', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-1': 'U1', 'pk-2': 'U2' },
      ['pk-2', 'pk-1'],
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockRejectedValueOnce(transient500()).mockResolvedValueOnce(undefined);

    await sendBroadcast('br');

    expect(multicastMock).toHaveBeenCalledTimes(2);
    const keys = multicastMock.mock.calls.map((call) => call[2]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toBe(broadcastRetryKey('br', ['U1', 'U2']));
  });

  it('เป้าหมายว่างหลัง resolve → failed ไม่ยิง multicast', async () => {
    const { db } = dbStub({ id: 'be', content: [], target: { kind: 'line_user_ids', ids: ['pk-x'] } }, {});
    vi.mocked(getDb).mockResolvedValue(db as never);
    const outcome = await sendBroadcast('be');
    expect(outcome.kind).toBe('failed');
    expect(multicastMock).not.toHaveBeenCalled();
  });

  it('F4 · ผู้รับทุกคนอ่านไม่ได้ตอนเตรียมชุด → failed = total ไม่ใช่ 0 พร้อมแถวเหตุผล unresolved:', async () => {
    // § เดิม total=0 failed=0 ทั้งที่ผู้รับที่ตั้งใจมีอยู่ — ยอดต้องสอดคล้องกับแถวรายละเอียด
    const ids = ['pk-a', 'pk-b', 'pk-a'];
    const { db, failedInserts, updates } = dbStub({ id: 'ballbad', content: [], target: { kind: 'line_user_ids', ids } }, {});
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('ballbad');

    expect(outcome).toMatchObject({ kind: 'failed', totalRecipients: 2, successCount: 0, failedCount: 2 });
    expect(updates.at(-1)).toMatchObject({ status: 'failed', totalRecipients: 2, successCount: 0, failedCount: 2 });
    expect(multicastMock).not.toHaveBeenCalled();
    // § dedup ตาม intended ids — สองแถว ไม่ใช่สาม
    expect(failedInserts).toHaveLength(2);
    expect(new Set(failedInserts.map((row) => row.recipientHash))).toEqual(new Set([
      hash('unresolved:pk-a'),
      hash('unresolved:pk-b'),
    ]));
  });

  it('ชุดที่ LINE รับแล้วแต่ผู้รับบางคนหายตอนส่ง + ชุดถัดไป defer → รายละเอียดที่หายยังถูกบันทึก (ไม่หลุดตอน defer)', async () => {
    // A: pending มี 2 ผู้รับ แต่ตอนส่ง resolve ได้คนเดียว (pk-2) → unresolved = hash(U1)
    // B: pending มี deadline ในอนาคต → ทำให้รอบนี้จบเป็น deferred ก่อนเขียนผล terminal
    const { db, failedInserts, batches } = dbStub(
      { id: 'bdefer', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-2': 'U2' },
      ['pk-2'],
    );
    batches.push(
      { id: 'A', broadcastId: 'bdefer', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'kA', status: 'pending', attempts: 0, resolvedCount: null, nextAttemptAt: null },
      { id: 'B', broadcastId: 'bdefer', batchIndex: 1, recipientIds: [], recipientHashes: [], retryKey: 'kB', status: 'pending', attempts: 0, resolvedCount: null, nextAttemptAt: new Date(Date.now() + 60_000) },
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockResolvedValueOnce(undefined);

    const outcome = await sendBroadcast('bdefer');

    expect(outcome.kind).toBe('deferred');
    expect(multicastMock).toHaveBeenCalledExactlyOnceWith(['U2'], [], 'kA');
    // § ต้องบันทึกตอน checkpoint ไม่ใช่รอ terminal — old code เก็บใน memory แล้วหลุดตอน defer
    expect(failedInserts).toHaveLength(1);
    expect(failedInserts[0]).toMatchObject({ recipientHash: hash('U1'), attempts: 1 });
  });

  it('resolvedCount ต่างจากรายชื่อที่ resolve ได้ · replay → ปิดชุดเป็น failed ไม่ส่งชุดที่ต่างจาก retry key', async () => {
    // § resolvedCount=2 ตรึงจากคำขอแรกที่ LINE รับ; รอบนี้ resolve ได้คนเดียว (ผู้รับถูกลบ)
    //   LINE retry key ผูกกับ payload เดิม — replay ชุดที่ต่างจะไม่ถูก dedup และอาจส่งถึงผู้รับที่เพิกถอนแล้ว
    //   รุ่นก่อนรายงาน sent=2 ตาม resolvedCount ทั้งที่ส่งชุดใหม่ — ตอนนี้ปิดชุดเป็น failed แทน
    const { db, batches, updates } = dbStub(
      { id: 'brp', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-2': 'U2' },
    );
    // § seed แถว batch ที่มี resolvedCount แล้ว — prepareBatches เห็น existing จึงไม่สร้างใหม่
    batches.push({ id: 'brp-b0', broadcastId: 'brp', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k', status: 'pending', attempts: 0, resolvedCount: 2, nextAttemptAt: null, createdAt: new Date(), updatedAt: new Date() });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('brp');

    expect(multicastMock).not.toHaveBeenCalled();
    expect(outcome.kind).toBe('failed');
    expect(updates.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('F4 · subset เดิมหลัง response หาย → กู้ชุดเดิมได้ ไม่นับผู้รับที่ LINE รับแล้วเป็นล้มเหลว', async () => {
    // § คำขอแรกส่งเฉพาะ pk-2 (resolvedCount=1) แล้ว response หายก่อน checkpoint; รอบกู้ pk-1 ยังหาย
    //   แต่ผู้รับที่ resolve ได้ (pk-2) hash ตรงตำแหน่งเดิมและจำนวนเท่าคำขอแรก → ต้อง replay ไม่ใช่ failed
    const { db, batches, updates } = dbStub(
      { id: 'bsubset', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-2': 'U2' },
    );
    // § F-005: แถวที่เขียนโดยโค้ดใหม่มี resolvedFingerprint ของ subset ที่ส่งจริง (U2)
    batches.push({ id: 'subset-b0', broadcastId: 'bsubset', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k', status: 'pending', attempts: 1, resolvedCount: 1, resolvedFingerprint: [hash('U2')], firstAttemptAt: new Date(), nextAttemptAt: null, createdAt: new Date(), updatedAt: new Date() });
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockResolvedValueOnce({ replayed: true });

    const outcome = await sendBroadcast('bsubset');

    expect(multicastMock).toHaveBeenCalledExactlyOnceWith(['U2'], [], 'k');
    expect(outcome).toMatchObject({ kind: 'sent', totalRecipients: 2, successCount: 1, failedCount: 1 });
    expect(updates.at(-1)).toMatchObject({ status: 'sent', successCount: 1, failedCount: 1 });
  });

  it.each([null, 2])('ชุดผู้รับเปลี่ยน (resolvedCount=%s) ต้องปฏิเสธทั้งชุด', async (resolvedCount) => {
    const recordResolvedCount = vi.fn();
    const { db, batches } = dbStub(
      { id: 'bswap', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-1': 'U1', 'pk-2': 'U9' },
      undefined, false, undefined, recordResolvedCount,
    );
    batches.push({ id: 'swap-b0', broadcastId: 'bswap', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k', status: 'pending', attempts: resolvedCount === null ? 0 : 1, resolvedCount, nextAttemptAt: null, createdAt: new Date() });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('bswap');

    expect(outcome).toMatchObject({ kind: 'failed', totalRecipients: 2, successCount: 0, failedCount: 2 });
    expect(recordResolvedCount).not.toHaveBeenCalled();
    expect(multicastMock).not.toHaveBeenCalled();
  });

  it('ผู้รับที่หายตอนส่งชุดย่อยกลับมาก่อน retry → ปิดชุดเป็น failed โดยไม่ส่งเพิ่ม', async () => {
    const { db, batches } = dbStub(
      { id: 'breturn', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-1': 'U1', 'pk-2': 'U2' },
    );
    // § ตอนส่งครั้งแรก resolve ได้แค่ U2 จึงตรึง resolvedCount=1 แม้มีผู้รับที่ตรึงไว้สองคน
    batches.push({ id: 'return-b0', broadcastId: 'breturn', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k', status: 'pending', attempts: 1, resolvedCount: 1, nextAttemptAt: null, createdAt: new Date() });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('breturn');

    expect(outcome).toMatchObject({ kind: 'failed', totalRecipients: 2, successCount: 0, failedCount: 2 });
    expect(multicastMock).not.toHaveBeenCalled();
  });

  it('กู้ชุดเก่าที่บันทึกผู้รับเป็น 0 เมื่อพบผู้รับเดิมครบ', async () => {
    const { db, batches, updates } = dbStub(
      { id: 'blegacy', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-1': 'U1', 'pk-2': 'U2' },
    );
    batches.push({ id: 'legacy-b0', broadcastId: 'blegacy', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k', status: 'pending', attempts: 1, resolvedCount: 0, nextAttemptAt: null, createdAt: new Date() });
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockResolvedValueOnce({ replayed: true });

    const outcome = await sendBroadcast('blegacy');

    expect(outcome).toMatchObject({ kind: 'sent', totalRecipients: 2, successCount: 2, failedCount: 0 });
    expect(multicastMock).toHaveBeenCalledExactlyOnceWith(['U1', 'U2'], [], 'k');
    expect(updates.at(-1)).toMatchObject({ status: 'sent', successCount: 2, failedCount: 0 });
  });

  it('resolve ผู้รับไม่ได้เลย → ไม่เรียก multicast(to: []) และไม่บันทึก resolvedCount=0', async () => {
    const { db, batches } = dbStub(
      { id: 'bempty', content: [], target: { kind: 'line_user_ids', ids: ['pk-1'] } },
      {},
    );
    batches.push({ id: 'empty-b0', broadcastId: 'bempty', batchIndex: 0, recipientIds: ['pk-1'], recipientHashes: [hash('U1')], retryKey: 'k', status: 'pending', attempts: 0, resolvedCount: null, nextAttemptAt: null, createdAt: new Date() });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('bempty');

    expect(multicastMock).not.toHaveBeenCalled();
    expect(outcome.kind).toBe('failed');
    expect(batches[0]).toMatchObject({ resolvedCount: null });
  });

  it('retry key อายุเกิน 24 ชม. → ปิดชุดเป็น failed ไม่ยิงด้วย key ที่หมดอายุ dedup', async () => {
    const { db, batches } = dbStub({ id: 'bkeyage', content: [], target: 'all' });
    batches.push({ id: 'age-b0', broadcastId: 'bkeyage', batchIndex: 0, recipientIds: null, recipientHashes: ['all'], retryKey: 'k', status: 'pending', attempts: 1, resolvedCount: null, nextAttemptAt: null, createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000), updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });

    const outcome = await sendBroadcast('bkeyage');

    expect(broadcastMock).not.toHaveBeenCalled();
    expect(outcome.kind).toBe('failed');
  });
});

describe('F3 · attempts ถูกบันทึกก่อน LINE รับ (crash หลัง ack ก่อน checkpoint)', () => {
  it('all path: marker attempts=1 ถูกเขียนก่อนยิง, LINE รับแล้ว checkpoint ล้ม → กู้ภายใน TTL ไม่ส่งซ้ำ', async () => {
    // § รอบแรก LINE รับคำขอ (broadcastMock คืน ack) แต่ checkpoint (accepted) ล้ม = process ตายหลัง ack
    const first = dbStub(
      { id: 'bcrash', content: [], target: { kind: 'all' } },
      {}, undefined, false, undefined, undefined,
      () => { throw new Error('process died before checkpoint'); },
    );
    vi.mocked(getDb).mockResolvedValueOnce(first.db as never);
    followerMock.mockResolvedValue({ userIds: ['U1'] });
    broadcastMock.mockResolvedValueOnce(undefined);

    await expect(sendBroadcast('bcrash')).rejects.toThrow('process died before checkpoint');
    // § marker ก่อนยิง: attempts > 0 ยัง pending, resolvedCount ยัง null (all path) และ updatedAt คือเวลาของ marker
    expect(first.batches[0]).toMatchObject({ status: 'pending', attempts: 1, resolvedCount: null });
    expect(first.batches[0]?.updatedAt).toBeInstanceOf(Date);
    expect(broadcastMock).toHaveBeenCalledTimes(1);
    const firstKey = broadcastMock.mock.calls[0]?.[1];
    const markerAt = first.batches[0]!.updatedAt as Date;
    broadcastMock.mockClear();

    // § รอบกู้ภายใน TTL — replay ด้วย key เดิม LINE ตอบ 409 (replayed) จึงไม่ส่งซ้ำ
    const second = dbStub({ id: 'bcrash', content: [], target: { kind: 'all' } });
    second.batches.push({ ...first.batches[0]!, updatedAt: markerAt });
    vi.mocked(getDb).mockResolvedValueOnce(second.db as never);
    broadcastMock.mockResolvedValueOnce({ replayed: true });

    const outcome = await sendBroadcast('bcrash');

    expect(broadcastMock).toHaveBeenCalledTimes(1);
    expect(broadcastMock.mock.calls[0]?.[1]).toBe(firstKey);
    expect(outcome).toMatchObject({ kind: 'sent' });
  });

  it('all path: กู้หลัง marker เกิน 24 ชม. → หยุดส่งและรายงานไม่ทราบผล (ไม่ยิงซ้ำ)', async () => {
    const { db, batches, updates } = dbStub({ id: 'bcrash-old', content: [], target: 'all' });
    batches.push({
      id: 'crash-old', broadcastId: 'bcrash-old', batchIndex: 0, recipientIds: null, recipientHashes: ['all'], retryKey: 'k',
      status: 'pending', attempts: 1, resolvedCount: null, nextAttemptAt: null,
      createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000),
      updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: ['U1'] });

    const outcome = await sendBroadcast('bcrash-old');

    expect(broadcastMock).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ kind: 'failed' });
    if (outcome.kind !== 'failed') return;
    expect(outcome.error).toContain('ไม่ทราบผลการส่งครั้งแรก');
    expect(updates.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('targeted: marker resolvedCount+attempts ถูกเขียนก่อนยิง, checkpoint ล้ม → กู้ด้วย subset เดิมไม่ส่งซ้ำผู้รับเดิม', async () => {
    // § รอบแรก: marker ก่อนยิงต้องมีทั้ง resolvedCount และ attempts; multicast ถูกเรียกจริง (LINE รับ)
    const first = dbStub(
      { id: 'bcrashtm', content: [], target: { kind: 'line_user_ids', ids: ['pk-1'] } },
      { 'pk-1': 'U1' },
      undefined, false, undefined, undefined,
      () => { throw new Error('process died before checkpoint'); },
    );
    vi.mocked(getDb).mockResolvedValueOnce(first.db as never);
    multicastMock.mockImplementationOnce(async () => {
      expect(first.batches[0]).toMatchObject({ attempts: 1, resolvedCount: 1, status: 'pending' });
      return undefined;
    });

    await expect(sendBroadcast('bcrashtm')).rejects.toThrow('process died before checkpoint');
    expect(first.batches[0]).toMatchObject({ status: 'pending', attempts: 1, resolvedCount: 1 });
    const markerAt = first.batches[0]!.updatedAt as Date;
    multicastMock.mockClear();

    // § รอบกู้: LINE ตอบ 409 replay → ใช้จำนวนคำขอแรก ไม่ยิงซ้ำผู้รับใหม่
    const second = dbStub(
      { id: 'bcrashtm', content: [], target: { kind: 'line_user_ids', ids: ['pk-1'] } },
      { 'pk-1': 'U1' },
    );
    second.batches.push({ ...first.batches[0]!, updatedAt: markerAt });
    vi.mocked(getDb).mockResolvedValueOnce(second.db as never);
    multicastMock.mockResolvedValueOnce({ replayed: true });

    const outcome = await sendBroadcast('bcrashtm');

    expect(outcome).toMatchObject({ kind: 'sent', totalRecipients: 1, successCount: 1, failedCount: 0 });
    // § marker ก่อนยิงในรอบนี้ไม่เขียนซ้ำ (priorAttempts > 0)
    expect(second.batches[0]).toMatchObject({ status: 'accepted', attempts: 2, resolvedCount: 1 });
  });

  it('targeted: กู้หลัง marker เกิน 24 ชม. → หยุดส่งและรายงานไม่ทราบผล (ไม่ยิงซ้ำ)', async () => {
    const { db, batches } = dbStub(
      { id: 'bcrashtm-old', content: [], target: { kind: 'line_user_ids', ids: ['pk-1'] } },
      { 'pk-1': 'U1' },
    );
    batches.push({
      id: 'tm-old', broadcastId: 'bcrashtm-old', batchIndex: 0, recipientIds: ['pk-1'], recipientHashes: [hash('U1')], retryKey: 'k',
      status: 'pending', attempts: 1, resolvedCount: 1, nextAttemptAt: null,
      createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000),
      updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('bcrashtm-old');

    expect(multicastMock).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ kind: 'failed' });
  });
});

describe('F-001/F-004/F-005 · evidence time, terminal batch status, membership fingerprint', () => {
  it('F-001: defer เขียน updatedAt ใหม่แล้ว TTL ยังนับจาก firstAttemptAt (key ยังไม่หมดอายุ → replay ต่อ)', async () => {
    // § marker คำขอแรกเมื่อ 20 ชม.ก่อน (firstAttemptAt) แต่ defer เพิ่งเขียน updatedAt เมื่อครู่นี้
    //   เดิมใช้ updatedAt เป็น firstSendAt → TTL ยังไม่ครบทั้งที่ใกล้ 24 ชม.; ตอนนี้ต้องใช้ firstAttemptAt
    const firstAttemptAt = new Date(Date.now() - 20 * 60 * 60 * 1000);
    const { db, batches } = dbStub({ id: 'tage', content: [], target: 'all' });
    batches.push({
      id: 'age2-b0', broadcastId: 'tage', batchIndex: 0, recipientIds: null, recipientHashes: ['all'], retryKey: 'k',
      status: 'pending', attempts: 1, resolvedCount: null, nextAttemptAt: null,
      createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000),
      updatedAt: new Date(),
      ...(firstAttemptAt ? { firstAttemptAt } : {}),
    });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });
    broadcastMock.mockResolvedValueOnce({ replayed: true });

    await sendBroadcast('tage');

    // § ยังอยู่ใน TTL (20 ชม. < 24 ชม.) → replay ด้วย key เดิมได้ ไม่ใช่ failed
    expect(broadcastMock).toHaveBeenCalledTimes(1);
  });

  it('F-001: firstAttemptAt เกิน 24 ชม. แม้ updatedAt ใหม่ → หยุดส่ง ไม่ replay ด้วย key ที่หมดอายุ', async () => {
    const { db, batches } = dbStub({ id: 'tage2', content: [], target: 'all' });
    batches.push({
      id: 'age3-b0', broadcastId: 'tage2', batchIndex: 0, recipientIds: null, recipientHashes: ['all'], retryKey: 'k',
      status: 'pending', attempts: 1, resolvedCount: null, nextAttemptAt: null,
      createdAt: new Date(Date.now() - 40 * 60 * 60 * 1000),
      updatedAt: new Date(),
      firstAttemptAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });

    const outcome = await sendBroadcast('tage2');

    expect(broadcastMock).not.toHaveBeenCalled();
    expect(outcome.kind).toBe('failed');
  });

  it('F-004: batch A failed ถาวร + batch B defer → รอบถัดไปไม่ยิง A ซ้ำ และยอดสรุปยังเก็บเหตุผล A', async () => {
    const { db, batches } = dbStub(
      { id: 'bterm', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-1': 'U1', 'pk-2': 'U2' },
    );
    batches.push(
      { id: 'A', broadcastId: 'bterm', batchIndex: 0, recipientIds: ['pk-1'], recipientHashes: [hash('U1')], retryKey: 'kA', status: 'pending', attempts: 0, resolvedCount: null, nextAttemptAt: null, createdAt: new Date(), updatedAt: new Date() },
      { id: 'B', broadcastId: 'bterm', batchIndex: 1, recipientIds: ['pk-2'], recipientHashes: [hash('U2')], retryKey: 'kB', status: 'pending', attempts: 0, resolvedCount: null, nextAttemptAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date() },
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockRejectedValueOnce(permanent400());

    const first = await sendBroadcast('bterm');
    expect(first.kind).toBe('deferred');
    expect(batches.find((b) => b.id === 'A')).toMatchObject({ status: 'failed' });

    multicastMock.mockClear();
    multicastMock.mockResolvedValue(undefined);
    const next = dbStub(
      { id: 'bterm', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-1': 'U1', 'pk-2': 'U2' },
    );
    next.batches.push(
      { id: 'A', broadcastId: 'bterm', batchIndex: 0, recipientIds: ['pk-1'], recipientHashes: [hash('U1')], retryKey: 'kA', status: 'failed', attempts: 1, resolvedCount: null, lastError: 'second failure', nextAttemptAt: null, createdAt: new Date(), updatedAt: new Date() },
      { id: 'B', broadcastId: 'bterm', batchIndex: 1, recipientIds: ['pk-2'], recipientHashes: [hash('U2')], retryKey: 'kB', status: 'pending', attempts: 0, resolvedCount: null, nextAttemptAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date() },
    );
    vi.mocked(getDb).mockResolvedValue(next.db as never);
    const second = await sendBroadcast('bterm');
    expect(second.kind).toBe('deferred');
    expect(multicastMock).not.toHaveBeenCalled();
  });

  it('F-005: จำนวนเท่ากันแต่คนละคนหลัง fingerprint → ปฏิเสธทั้งชุด ไม่ replay ให้ผู้รับผิด', async () => {
    // § คำขอแรกส่ง U2 (fingerprint=[hash(U2)]); รอบกู้ resolve ได้ U9 คนเดียว — จำนวนเท่าแต่ fingerprint ไม่ตรง
    const { db, batches } = dbStub(
      { id: 'bfp', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-2': 'U9' },
    );
    batches.push({
      id: 'fp-b0', broadcastId: 'bfp', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k',
      status: 'pending', attempts: 1, resolvedCount: 1, resolvedFingerprint: [hash('U2')], firstAttemptAt: new Date(), nextAttemptAt: null, createdAt: new Date(), updatedAt: new Date(),
    });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('bfp');

    expect(multicastMock).not.toHaveBeenCalled();
    expect(outcome.kind).toBe('failed');
  });

  it('F-005: fingerprint ตรงทุกตำแหน่ง → replay subset เดิมได้ (regression คงพฤติกรรมเดิม)', async () => {
    const { db, batches } = dbStub(
      { id: 'bfpok', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-2': 'U2' },
    );
    batches.push({
      id: 'fpok-b0', broadcastId: 'bfpok', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k',
      status: 'pending', attempts: 1, resolvedCount: 1, resolvedFingerprint: [hash('U2')], firstAttemptAt: new Date(), nextAttemptAt: null, createdAt: new Date(), updatedAt: new Date(),
    });
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockResolvedValueOnce({ replayed: true });

    const outcome = await sendBroadcast('bfpok');

    expect(multicastMock).toHaveBeenCalledExactlyOnceWith(['U2'], [], 'k');
    expect(outcome).toMatchObject({ kind: 'sent', successCount: 1 });
  });

  it('F-005: legacy resolvedCount>0 แต่ไม่มี fingerprint → fail closed (ไม่เดาชุดเดิม)', async () => {
    const { db, batches } = dbStub(
      { id: 'blegacyfp', content: [], target: { kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] } },
      { 'pk-1': 'U1', 'pk-2': 'U2' },
    );
    batches.push({
      id: 'legacyfp-b0', broadcastId: 'blegacyfp', batchIndex: 0, recipientIds: ['pk-1', 'pk-2'], recipientHashes: [hash('U1'), hash('U2')], retryKey: 'k',
      status: 'pending', attempts: 1, resolvedCount: 2, nextAttemptAt: null, createdAt: new Date(), updatedAt: new Date(),
    });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const outcome = await sendBroadcast('blegacyfp');

    expect(multicastMock).not.toHaveBeenCalled();
    expect(outcome.kind).toBe('failed');
  });
});

describe('recoverStaleSending', () => {
  it('requeue sending ค้างเป็น scheduled และคืนจำนวนแถว', async () => {
    const { db, updates } = dbStub(null);
    vi.mocked(getDb).mockResolvedValue(db as never);

    const recovered = await recoverStaleSending();

    expect(recovered).toBe(1);
    expect(updates[0]).toMatchObject({ status: 'scheduled' });
    expect(updates[0]?.scheduledAt).toBeInstanceOf(Date);
    expect(updates[0]?.updatedAt).toBeInstanceOf(Date);
    expect(String(updates[0]?.errorMessage ?? '')).toBe('');
  });

  it('sendBroadcast ไม่ mark stale เป็น failed อีกต่อไป', async () => {
    const { db, updates } = dbStub({ id: 'b1', content: [], target: { kind: 'all' } });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });
    broadcastMock.mockResolvedValue(undefined);

    await sendBroadcast('b1');

    expect(updates.some((u) => String(u.errorMessage ?? '').includes('ค้างสถานะกำลังส่ง'))).toBe(false);
  });
});

describe('sendBroadcast · lease owner', () => {
  it('database ล้มตอนอ่านผู้รับสำหรับส่ง ไม่ปิด broadcast เป็น failed', async () => {
    let reads = 0;
    const { db, updates } = dbStub(
      { id: 'recipient-read-error', content: [], target: { kind: 'line_user_ids', ids: ['pk-1'] } },
      { 'pk-1': 'U1' }, undefined, false,
      () => { if (++reads === 2) throw new Error('recipient read unavailable'); },
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    await expect(sendBroadcast('recipient-read-error')).rejects.toThrow('recipient read unavailable');
    expect(multicastMock).not.toHaveBeenCalled();
    expect(updates.some((update) => update.status === 'failed')).toBe(false);
  });

  it('database ล้มตอนบันทึกจำนวนผู้รับ ไม่ปิด broadcast เป็น failed', async () => {
    const { db, updates } = dbStub(
      { id: 'recipient-write-error', content: [], target: { kind: 'line_user_ids', ids: ['pk-1'] } },
      { 'pk-1': 'U1' }, undefined, false, undefined,
      () => { throw new Error('recipient write unavailable'); },
    );
    vi.mocked(getDb).mockResolvedValue(db as never);
    await expect(sendBroadcast('recipient-write-error')).rejects.toThrow('recipient write unavailable');
    expect(multicastMock).not.toHaveBeenCalled();
    expect(updates.some((update) => update.status === 'failed')).toBe(false);
  });

  it('database ล้มขณะตรวจ lease ไม่ปิด broadcast เป็น failed และไม่ส่ง LINE', async () => {
    let checks = 0;
    const { db, updates } = dbStub({ id: 'owner-check-error', content: [], target: { kind: 'all' } }, {}, undefined, () => {
      if (++checks === 2) throw new Error('database unavailable');
      return false;
    });
    vi.mocked(getDb).mockResolvedValue(db as never);

    await expect(sendBroadcast('owner-check-error')).rejects.toThrow('database unavailable');
    expect(broadcastMock).not.toHaveBeenCalled();
    expect(updates.some((update) => update.status === 'failed')).toBe(false);
  });

  it('หยุด retry เมื่อ worker เสีย lease หลังส่งครั้งแรก', async () => {
    let lost = false;
    const { db } = dbStub({ id: 'lost-before-retry', content: [], target: { kind: 'all' } }, {}, undefined, () => lost);
    vi.mocked(getDb).mockResolvedValue(db as never);
    broadcastMock.mockImplementationOnce(async () => {
      lost = true;
      throw transient500();
    });

    const outcome = await sendBroadcast('lost-before-retry');

    expect(outcome.kind).toBe('skipped-not-claimable');
    expect(broadcastMock).toHaveBeenCalledTimes(1);
  });

  it('429 Retry-After ยาว → defer พร้อม next_attempt ไม่ครอง worker', async () => {
    const { db, updates } = dbStub({ id: 'b429', content: [], target: { kind: 'all' } });
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });
    broadcastMock.mockRejectedValueOnce(rateLimited(42000));

    const outcome = await sendBroadcast('b429');

    expect(broadcastMock).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe('deferred');
    if (outcome.kind !== 'deferred') return;
    expect(outcome.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(40000);
    expect(updates.at(-1)).toMatchObject({ status: 'scheduled', leaseOwner: null });
  });

  it('worker เก่าหลังถูก requeue เขียนไม่ทับ worker ใหม่ที่ส่งสำเร็จแล้ว', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const dialect = new PgDialect();
    const ownerByClaim: string[] = [];
    const terminalWrites: { set: Record<string, unknown>; sql: string; params: unknown[] }[] = [];
    let claimCount = 0;
    let currentStatus = 'scheduled';
    let currentOwner: string | null = null;
    let firstCall = true;
    const batches: Record<string, unknown>[] = [];

    const db = {
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          where: (condition: unknown) => {
            const query = dialect.sqlToQuery(condition as Parameters<typeof dialect.sqlToQuery>[0]);
            if (v.status === 'accepted') {
              batches.forEach((b) => { if (b.id === v.id) b.status = 'accepted'; });
              return { returning: async () => [{}] };
            }
            if (v.status === 'sending') {
              return {
                returning: async () => {
                  claimCount++;
                  const owner = v.leaseOwner as string | undefined;
                  if (!owner) return [];
                  ownerByClaim.push(owner);
                  currentStatus = 'sending';
                  currentOwner = owner;
                  return [{ id: 'b1', content: [], target: { kind: 'all' } }];
                },
              };
            }
            if (v.status === 'scheduled') {
              return {
                returning: async () => {
                  currentStatus = 'scheduled';
                  currentOwner = null;
                  return [{ id: 'b1' }];
                },
              };
            }
            return {
              returning: async () => {
                const ownerParam = query.params.find((p) => p === currentOwner && typeof p === 'string');
                if (currentStatus !== 'sending' || currentOwner === null || ownerParam === undefined) return [];
                if (v.status === 'sent' || v.status === 'failed') {
                  terminalWrites.push({ set: v, sql: query.sql, params: query.params });
                  currentStatus = v.status as string;
                  currentOwner = null;
                }
                return [{ id: 'b1' }];
              },
            };
          },
        }),
      }),
      select: () => ({ from: (table: unknown) => ({ where: async () => getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches' ? batches : [] }) }),
      insert: (table: unknown) => ({ values: (v: Record<string, unknown>) => {
        if (getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches') batches.push({ ...v, status: 'pending' });
        return { onConflictDoUpdate: async () => [] };
      } }),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    };
    vi.mocked(getDb).mockResolvedValue(db as never);
    followerMock.mockResolvedValue({ userIds: [] });
    broadcastMock.mockImplementation(async () => {
      if (firstCall) {
        firstCall = false;
        await firstGate;
      }
    });

    const firstPromise = sendBroadcast('b1');
    await vi.waitFor(() => expect(ownerByClaim).toHaveLength(1));
    await recoverStaleSending();
    const second = await sendBroadcast('b1');
    releaseFirst?.();
    const first = await firstPromise;

    expect(claimCount).toBe(2);
    expect(ownerByClaim[0]).not.toBe(ownerByClaim[1]);
    expect(second).toMatchObject({ kind: 'sent' });
    expect(first).toMatchObject({ kind: 'skipped-not-claimable' });
    expect(terminalWrites).toHaveLength(1);
    const sent = terminalWrites[0]!;
    expect(sent.set).toMatchObject({ status: 'sent', leaseOwner: null });
    expect(sent.sql).toContain('"lease_owner" = $');
    expect(sent.params).toContain(ownerByClaim[1]);
  });

  it('lease ถูกช่วงไปแล้วไม่เขียน failed recipients', async () => {
    const failedInserts: Record<string, unknown>[] = [];
    const dialect = new PgDialect();
    const batches: Record<string, unknown>[] = [];
    const db = {
      update: (table: unknown) => ({
        set: (v: Record<string, unknown>) => ({
          where: (condition: unknown) => {
            const query = dialect.sqlToQuery(condition as Parameters<typeof dialect.sqlToQuery>[0]);
            return {
              returning: async () => {
                if (getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches') return [{}];
                if (v.status === 'sending') return [{ id: 'b1', content: [], target: { kind: 'line_user_ids', ids: ['u1'] } }];
                const ownerParam = query.params.find((p) => typeof p === 'string' && p.length > 0);
                return ownerParam === undefined ? [{ id: 'b1' }] : [];
              },
            };
          },
        }),
      }),
      select: () => ({ from: (table: unknown) => ({ where: async () => getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches' ? batches : [{ id: 'pk-1', lineUserIdEnc: 'U1' }] }) }),
      insert: (table: unknown) => ({
        values: (v: Record<string, unknown> | Record<string, unknown>[]) => {
          const list = Array.isArray(v) ? v : [v];
          if (getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches') {
            batches.push(...list.map((item) => ({ ...item, status: 'pending' })));
          } else {
            failedInserts.push(...list);
          }
          return { onConflictDoUpdate: async () => [] };
        },
      }),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    };
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockRejectedValueOnce(permanent400());

    const outcome = await sendBroadcast('b1');

    expect(outcome.kind).toBe('skipped-not-claimable');
    expect(failedInserts).toHaveLength(0);
  });

  it('insert failed recipients ล้มต้อง rollback สถานะ failed ด้วย', async () => {
    const updates: Record<string, unknown>[] = [];
    let inserts = 0;
    const batches: Record<string, unknown>[] = [];
    const tx = {
      update: (table: unknown) => ({
        set: (v: Record<string, unknown>) => {
          if (getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches') {
            batches.forEach((b) => { if (b.id === v.id) Object.assign(b, v); });
            return { where: () => ({ returning: async () => [{}] }) };
          }
          updates.push(v);
          return { where: () => ({ returning: async () => [v.status === 'sending' ? { id: 'b1', content: [], target: { kind: 'line_user_ids', ids: ['u1'] } } : { id: 'b1' }] }) };
        },
      }),
      select: () => ({ from: (table: unknown) => ({ where: async () => getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches' ? batches : [{ id: 'pk-1', lineUserIdEnc: 'U1' }] }) }),
      insert: (table: unknown) => ({
        values: (v: Record<string, unknown> | Record<string, unknown>[]) => {
          const list = Array.isArray(v) ? v : [v];
          if (getTableName(table as Parameters<typeof getTableName>[0]) === 'chat_broadcast_batches') {
            batches.push(...list.map((item) => ({ ...item, status: 'pending' })));
            return { onConflictDoUpdate: async () => [] };
          }
          inserts++;
          return {
            onConflictDoUpdate: async () => {
              throw new Error('insert failed');
            },
          };
        },
      }),
    };
    const db = {
      ...tx,
      transaction: async (fn: (client: typeof tx) => Promise<unknown>) => {
        const before = updates.length;
        try {
          return await fn(tx);
        } catch (error) {
          updates.length = before;
          throw error;
        }
      },
    };
    vi.mocked(getDb).mockResolvedValue(db as never);
    multicastMock.mockRejectedValueOnce(permanent400());

    await expect(sendBroadcast('b1')).rejects.toThrow('insert failed');

    expect(inserts).toBe(1);
    expect(updates.some((u) => u.status === 'failed')).toBe(false);
  });
});

describe('dryRunBroadcast', () => {
  it('all นับ followers โดยไม่เรียก broadcastMessage', async () => {
    followerMock.mockResolvedValue({ userIds: ['U1', 'U2', 'U3'] });
    const result = await dryRunBroadcast();
    expect(result).toMatchObject({ estimatedRecipients: 3 });
    expect(broadcastMock).not.toHaveBeenCalled();
  });

  it('targeted นับจาก DB ไม่ยิง LINE', async () => {
    const { db } = dbStub(null, { 'pk-1': 'U1', 'pk-2': 'U2' });
    vi.mocked(getDb).mockResolvedValue(db as never);
    const result = await dryRunBroadcast({ kind: 'line_user_ids', ids: ['pk-1', 'pk-2'] });
    expect(result.estimatedRecipients).toBe(2);
    expect(followerMock).not.toHaveBeenCalled();
  });
});

describe('isTransientError', () => {
  it('LineApiError status 0 (network ล้มจาก transport) → transient retry ได้', () => {
    expect(isTransientError(new LineApiError('/message/broadcast', 0, 'fetch failed'))).toBe(true);
  });

  it('429/5xx transient ส่วน 4xx อื่นถาวร', () => {
    expect(isTransientError(new LineApiError('/x', 429, ''))).toBe(true);
    expect(isTransientError(new LineApiError('/x', 503, ''))).toBe(true);
    expect(isTransientError(new LineApiError('/x', 400, ''))).toBe(false);
  });
});
