import { describe, expect, it } from 'vitest';
import { decideOutcome, readSettlements, unsettledChannels } from './settlement';

describe('decideOutcome', () => {
  it('discord ล้มถาวร + telegram 503 → pending เก็บ permanent ของ discord ไว้ และ retry เฉพาะ telegram', () => {
    const first = decideOutcome({}, ['telegram', 'discord'], [
      { channel: 'discord', status: 'failed', retryable: false, error: 'HTTP 400' },
      { channel: 'telegram', status: 'failed', retryable: true, error: 'HTTP 503' },
    ]);
    expect(first.status).toBe('pending');
    expect(first.settlements.discord).toEqual({ state: 'permanent_failure', error: 'discord: HTTP 400' });
    expect(unsettledChannels(first.settlements)).toEqual(['telegram']);
    expect(first.error).toContain('telegram: HTTP 503');
    expect(first.error).toContain('discord: HTTP 400');
  });

  it('telegram สำเร็จรอบถัดไป → failed (เพราะ discord ถาวร) ไม่ลืมสาเหตุ', () => {
    const prev = readSettlements({ discord: { state: 'permanent_failure', error: 'discord: HTTP 400' } });
    const next = decideOutcome(prev, ['telegram'], [{ channel: 'telegram', status: 'sent' }]);
    expect(next).toMatchObject({ status: 'failed', retry: false, error: 'discord: HTTP 400' });
  });

  it('ช่องที่ขอส่งแต่ไม่มีผลกลับมา → pending ไม่ใช่ sent', () => {
    const r = decideOutcome({}, ['telegram', 'discord'], []);
    expect(r.status).toBe('pending');
    expect(r.error).toContain('ไม่มีผลตอบกลับ');
  });

  it('sent + skipped → sent', () => {
    const r = decideOutcome({}, ['telegram', 'discord'], [
      { channel: 'telegram', status: 'sent' },
      { channel: 'discord', status: 'skipped' },
    ]);
    expect(r.status).toBe('sent');
  });
});

describe('readSettlements', () => {
  it('รูปเดิม string[] ถือว่า sent และข้ามชื่อที่ไม่รู้จัก', () => {
    expect(readSettlements(['telegram', 'bogus'])).toEqual({ telegram: { state: 'sent' } });
  });
  it('null/undefined → ว่าง', () => {
    expect(readSettlements(null)).toEqual({});
  });
});
