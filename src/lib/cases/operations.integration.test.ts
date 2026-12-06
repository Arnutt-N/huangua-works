import { desc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { auditLogs, cases, caseUpdates, users } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { applyCaseUpdate, checkPermission, SYSTEM_ACTOR, type CaseActor } from './operations';
import type { CaseStatus } from './state-machine';

/**
 * Integration test — ต้องมี local Postgres (`docker compose up -d`) รันอยู่จริง
 * ทดสอบผ่าน interface ของ operations module เท่านั้น (ไม่ mock db)
 */

const ACTOR: CaseActor = { userId: 'test-actor', role: 'officer', ipAddress: '203.0.113.1' };
const SUPERVISOR: CaseActor = { userId: 'test-supervisor', role: 'head' };

const createdCaseIds: string[] = [];

async function createTestCase(status: CaseStatus = 'pending') {
  const db = await getDb();
  const id = generateId();
  await db.insert(cases).values({
    id,
    status,
    title: `ทดสอบ applyCaseUpdate ${id}`,
    description: 'integration test',
    location: 'ตำบลหัวงัว',
    categoryId: 'test-category',
    submittedBy: 'test-citizen',
  });
  createdCaseIds.push(id);
  return id;
}

async function getCase(id: string) {
  const db = await getDb();
  const [row] = await db.select().from(cases).where(eq(cases.id, id)).limit(1);
  if (!row) throw new Error(`case ${id} not found`);
  return row;
}

async function getTimeline(caseId: string) {
  const db = await getDb();
  return db
    .select()
    .from(caseUpdates)
    .where(eq(caseUpdates.caseId, caseId))
    .orderBy(desc(caseUpdates.createdAt));
}

beforeAll(async () => {
  await getDb();
});

afterAll(async () => {
  const db = await getDb();
  if (createdCaseIds.length > 0) {
    await db.delete(caseUpdates).where(inArray(caseUpdates.caseId, createdCaseIds));
    await db.delete(auditLogs).where(inArray(auditLogs.resourceId, createdCaseIds));
    await db.delete(cases).where(inArray(cases.id, createdCaseIds));
  }
  await closeDb();
});

describe('schema default', () => {
  test('a case inserted without explicit status starts at pending', async () => {
    const id = await createTestCase();
    const row = await getCase(id);
    expect(row.status).toBe('pending');
  });
});

describe('applyCaseUpdate — status', () => {
  test('valid transition pending → received updates case, timeline, and audit atomically', async () => {
    const id = await createTestCase('pending');

    const result = await applyCaseUpdate(
      id,
      { kind: 'status', newStatus: 'received', comment: 'รับเรื่อง', isPublic: true },
      ACTOR,
    );

    expect(result).toEqual({ ok: true });
    const row = await getCase(id);
    expect(row.status).toBe('received');
    expect(row.closedAt).toBeNull();

    const timeline = await getTimeline(id);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({
      updateType: 'status_change',
      oldValue: 'pending',
      newValue: 'received',
      userId: ACTOR.userId,
    });

    const db = await getDb();
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe('update_case_status');
  });

  test('invalid transition pending → done is rejected and writes nothing', async () => {
    const id = await createTestCase('pending');

    const result = await applyCaseUpdate(
      id,
      { kind: 'status', newStatus: 'done', isPublic: true },
      ACTOR,
    );

    expect(result.ok).toBe(false);
    expect((await getCase(id)).status).toBe('pending');
    expect(await getTimeline(id)).toHaveLength(0);
  });

  test('closing (done) sets closedAt; reopening (done → in_progress) clears it', async () => {
    const id = await createTestCase('in_progress');

    await applyCaseUpdate(id, { kind: 'status', newStatus: 'done', isPublic: true }, ACTOR);
    expect((await getCase(id)).closedAt).toBeInstanceOf(Date);

    await applyCaseUpdate(id, { kind: 'status', newStatus: 'in_progress', isPublic: true }, ACTOR);
    expect((await getCase(id)).closedAt).toBeNull();
  });

  test('SYSTEM_ACTOR can close a done case (cron path)', async () => {
    const id = await createTestCase('done');

    const result = await applyCaseUpdate(
      id,
      { kind: 'status', newStatus: 'closed', comment: 'ปิดเรื่องอัตโนมัติ (เกิน 7 วัน)', isPublic: true },
      SYSTEM_ACTOR,
    );

    expect(result).toEqual({ ok: true });
    const row = await getCase(id);
    expect(row.status).toBe('closed');
    expect(row.closedAt).toBeInstanceOf(Date);

    const timeline = await getTimeline(id);
    expect(timeline[0]).toMatchObject({ userId: 'system', newValue: 'closed' });
  });

  test('unknown case id returns ไม่พบเรื่องที่ระบุ', async () => {
    const result = await applyCaseUpdate(
      generateId(),
      { kind: 'status', newStatus: 'received', isPublic: true },
      ACTOR,
    );
    expect(result).toEqual({ ok: false, error: 'ไม่พบเรื่องที่ระบุ' });
  });
});

describe('applyCaseUpdate — permissions', () => {
  test('officer cannot change department', async () => {
    const id = await createTestCase('received');

    const result = await applyCaseUpdate(
      id,
      { kind: 'department', departmentId: 'dept-x' },
      ACTOR,
    );

    expect(result.ok).toBe(false);
    expect((await getCase(id)).departmentId).toBeNull();
    expect(await getTimeline(id)).toHaveLength(0);
  });

  test('supervisor (head) can change department', async () => {
    const id = await createTestCase('received');

    const result = await applyCaseUpdate(
      id,
      { kind: 'department', departmentId: 'dept-x' },
      SUPERVISOR,
    );

    expect(result).toEqual({ ok: true });
    expect((await getCase(id)).departmentId).toBe('dept-x');
    expect((await getTimeline(id))[0]?.updateType).toBe('metadata_change');
  });

  test('checkPermission matrix: only department is supervisor-gated', async () => {
    expect((await checkPermission('officer', { kind: 'status', newStatus: 'received', isPublic: true })).ok).toBe(true);
    expect((await checkPermission('officer', { kind: 'assignment', officerId: null })).ok).toBe(true);
    expect((await checkPermission('officer', { kind: 'priority', priority: 'urgent' })).ok).toBe(true);
    expect((await checkPermission('officer', { kind: 'comment', comment: 'x', isPublic: false })).ok).toBe(true);
    expect((await checkPermission('officer', { kind: 'department', departmentId: null })).ok).toBe(false);
    for (const role of ['chief', 'head', 'superadmin']) {
      expect((await checkPermission(role, { kind: 'department', departmentId: null })).ok).toBe(true);
    }
  });
});

describe('applyCaseUpdate — priority and comment', () => {
  test('same priority is rejected without writes', async () => {
    const id = await createTestCase('received');

    const result = await applyCaseUpdate(id, { kind: 'priority', priority: 'normal' }, ACTOR);

    expect(result).toEqual({ ok: false, error: 'ความเร่งด่วนเหมือนเดิม' });
    expect(await getTimeline(id)).toHaveLength(0);
  });

  test('priority change writes case + timeline', async () => {
    const id = await createTestCase('received');

    const result = await applyCaseUpdate(id, { kind: 'priority', priority: 'urgent' }, ACTOR);

    expect(result).toEqual({ ok: true });
    expect((await getCase(id)).priority).toBe('urgent');
    expect((await getTimeline(id))[0]).toMatchObject({
      updateType: 'metadata_change',
      newValue: 'urgent',
    });
  });

  test('comment adds timeline entry without touching status', async () => {
    const id = await createTestCase('received');

    const result = await applyCaseUpdate(
      id,
      { kind: 'comment', comment: 'บันทึกภายใน', isPublic: false },
      ACTOR,
    );

    expect(result).toEqual({ ok: true });
    expect((await getCase(id)).status).toBe('received');
    const timeline = await getTimeline(id);
    expect(timeline[0]).toMatchObject({
      updateType: 'comment',
      comment: 'บันทึกภายใน',
      isPublic: false,
    });
  });
});

/**
 * § race ระหว่างผู้เขียนสองราย — เดิม applyCaseUpdate อ่านสถานะนอก transaction
 * แล้ว UPDATE โดยกรองแค่ id ทำให้ทั้งสองฝ่ายผ่าน assertTransition จากสถานะเดิม
 * (เช่น reviewing→rejected กับ reviewing→assigned) แล้วจบที่ rejected→assigned ซึ่งผิดกติกา
 * รันหลายรอบเพราะ race เป็นเรื่องจังหวะ — รอบเดียวอาจบังเอิญไม่ชน
 */
const RACE_ROUNDS = 5;

interface RaceSide {
  newStatus: CaseStatus;
  actor: CaseActor;
}

interface RaceScenario {
  name: string;
  initial: CaseStatus;
  a: RaceSide;
  b: RaceSide;
}

// ทั้งสองคู่ถูกเลือกให้ "ใครชนะก่อน อีกฝ่ายต้องถูกปฏิเสธ" ตาม ALLOWED_TRANSITIONS
const RACE_SCENARIOS: RaceScenario[] = [
  {
    name: 'two staff: reviewing → rejected vs reviewing → assigned',
    initial: 'reviewing',
    a: { newStatus: 'rejected', actor: ACTOR },
    b: { newStatus: 'assigned', actor: SUPERVISOR },
  },
  {
    name: 'cron vs staff: done → closed vs done → in_progress',
    initial: 'done',
    a: { newStatus: 'closed', actor: SYSTEM_ACTOR },
    b: { newStatus: 'in_progress', actor: ACTOR },
  },
];

describe('applyCaseUpdate — concurrent writers', () => {
  test.each(RACE_SCENARIOS)('$name — exactly one wins and timeline stays consistent', async ({ initial, a, b }) => {
    const db = await getDb();

    for (let round = 0; round < RACE_ROUNDS; round++) {
      const id = await createTestCase(initial);

      const [resultA, resultB] = await Promise.all([
        applyCaseUpdate(id, { kind: 'status', newStatus: a.newStatus, isPublic: true }, a.actor),
        applyCaseUpdate(id, { kind: 'status', newStatus: b.newStatus, isPublic: true }, b.actor),
      ]);

      const results = [resultA, resultB];
      expect(results.filter((r) => r.ok), `round ${round}: winners`).toHaveLength(1);

      // ฝ่ายแพ้ต้องถูกปฏิเสธโดย assertTransition (เหตุผลภาษาไทย) ไม่ใช่ error การบันทึกทั่วไป
      const loser = results.find((r) => !r.ok);
      expect(loser).toBeDefined();
      if (loser && !loser.ok) {
        expect(loser.error, `round ${round}: loser reason`).toMatch(/ไม่สามารถเปลี่ยน/);
      }

      const winnerStatus = resultA.ok ? a.newStatus : b.newStatus;
      expect((await getCase(id)).status, `round ${round}: final status`).toBe(winnerStatus);

      const statusChanges = (await getTimeline(id)).filter((u) => u.updateType === 'status_change');
      expect(statusChanges, `round ${round}: timeline`).toHaveLength(1);
      expect(statusChanges[0]).toMatchObject({ oldValue: initial, newValue: winnerStatus });

      const audits = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id));
      expect(audits.filter((row) => row.action === 'update_case_status'), `round ${round}: audit`).toHaveLength(1);
    }
  });

  test('non-conflicting concurrent updates (status + comment) both succeed — lock serializes, not rejects', async () => {
    const id = await createTestCase('received');

    const [statusResult, commentResult] = await Promise.all([
      applyCaseUpdate(id, { kind: 'status', newStatus: 'reviewing', isPublic: true }, ACTOR),
      applyCaseUpdate(id, { kind: 'comment', comment: 'บันทึกระหว่างตรวจสอบ', isPublic: false }, SUPERVISOR),
    ]);

    expect(statusResult).toEqual({ ok: true });
    expect(commentResult).toEqual({ ok: true });
    expect((await getCase(id)).status).toBe('reviewing');

    const timeline = await getTimeline(id);
    expect(timeline).toHaveLength(2);
    expect(timeline.map((u) => u.updateType).sort()).toEqual(['comment', 'status_change']);
  });
});

describe('applyCaseUpdate — budget amount and action details', () => {
  test('บันทึกยอดงบ + รายละเอียดการดำเนินการ เป็น internal พร้อม audit', async () => {
    const id = await createTestCase('in_progress');

    const amountResult = await applyCaseUpdate(id, { kind: 'budget_amount', budgetAmount: 15000 }, SUPERVISOR);
    expect(amountResult).toEqual({ ok: true });
    expect((await getCase(id)).budgetAmount).toBe(15000);

    const sameResult = await applyCaseUpdate(id, { kind: 'budget_amount', budgetAmount: 15000 }, SUPERVISOR);
    expect(sameResult.ok).toBe(false);

    const detailsResult = await applyCaseUpdate(
      id,
      { kind: 'action_details', actionDetails: 'เทคอนกรีตเสริมผิวทาง 50 เมตร' },
      SUPERVISOR,
    );
    expect(detailsResult).toEqual({ ok: true });
    expect((await getCase(id)).actionDetails).toBe('เทคอนกรีตเสริมผิวทาง 50 เมตร');

    const timeline = await getTimeline(id);
    const kinds = timeline.map((u) => [u.updateType, u.isPublic]);
    expect(kinds).toContainEqual(['metadata_change', false]);

    const db = await getDb();
    const audits = await db.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.resourceId, id));
    const actions = audits.map((a) => a.action);
    expect(actions).toContain('update_case_budget_amount');
    expect(actions).toContain('update_case_action_details');
  });

  test('officer เปลี่ยนยอดงบไม่ได้ (ต้อง supervisor)', async () => {
    const id = await createTestCase('in_progress');
    const result = await applyCaseUpdate(id, { kind: 'budget_amount', budgetAmount: 500 }, ACTOR);
    expect(result.ok).toBe(false);
  });
});

/**
 * F13: assignOfficer must verify officer status inside the transaction that writes the case
 * An officer disabled between form open and save must not receive an assignment
 */
describe('applyCaseUpdate - assignment to officer status (F13)', () => {
  test('assignment to a just-disabled officer is rejected, case and timeline unchanged', async () => {
    const db = await getDb();
    const caseId = await createTestCase('pending');

    // Create the officer, then disable it (simulating disable between form open and save)
    const officerId = generateId();
    await db.insert(users).values({
      id: officerId,
      email: 'f13-officer-' + officerId + '@placeholder.local',
      role: 'officer',
      isActive: false,
      fullName: 'F13 officer',
    });

    // Assignment to the now-disabled officer must be rejected
    const rejectResult = await applyCaseUpdate(caseId, { kind: 'assignment', officerId }, ACTOR);
    expect(rejectResult.ok).toBe(false);

    // case / timeline unchanged (no assignment entry, assignedTo stays null)
    const row = await getCase(caseId);
    expect(row.assignedTo).toBeNull();
    const timeline = await getTimeline(caseId);
    expect(timeline).toHaveLength(0);

    // cleanup user row
    await db.delete(users).where(eq(users.id, officerId));
  });

  test('assignment to a nonexistent officer id is rejected', async () => {
    const caseId = await createTestCase('pending');
    const rejectResult = await applyCaseUpdate(caseId, { kind: 'assignment', officerId: generateId() }, ACTOR);
    expect(rejectResult.ok).toBe(false);
    expect((await getCase(caseId)).assignedTo).toBeNull();
    expect(await getTimeline(caseId)).toHaveLength(0);
  });
});
