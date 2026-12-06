import { eq } from 'drizzle-orm';
import { getDb } from '../db';
import { firstOrUndefined } from '../db/query-helpers';
import { cases, caseUpdates, users, type updateTypeEnum } from '../db/schema';
import { generateId } from '../id';
import { AUDIT_ACTIONS, logAudit, type AuditAction } from '../audit';
import { CASE_SUPERVISOR_ROLES } from '../auth/roles';
import { resolveTierRoles } from '../auth/tiers';
import { assertTransition, type CaseStatus } from './state-machine';
import { BUDGET_LABELS_TH, type BudgetStatus } from './budget';

type UpdateType = (typeof updateTypeEnum.enumValues)[number];

export type CasePatch =
  | { kind: 'status'; newStatus: CaseStatus; comment?: string | null; isPublic: boolean }
  | { kind: 'assignment'; officerId: string | null }
  | { kind: 'department'; departmentId: string | null }
  | { kind: 'priority'; priority: 'normal' | 'urgent' }
  | { kind: 'budget'; budgetStatus: BudgetStatus }
  | { kind: 'budget_amount'; budgetAmount: number | null }
  | { kind: 'action_details'; actionDetails: string | null }
  | { kind: 'comment'; comment: string; isPublic: boolean };

export interface CaseActor {
  userId: string;
  role: string;
  ipAddress?: string;
  userAgent?: string;
}

export type CaseOperationResult = { ok: true } | { ok: false; error: string };

// § actor สำหรับงานอัตโนมัติ (cron) — caseUpdates.userId/auditLogs.userId ไม่มี FK จริง
// § F11 'system' เป็น pseudo-role ที่ไม่ใช่ UserRole (ดู roles.ts) — ขอบเขต system actor
//   คือ bypass เฉพาะ patch ที่ไม่ผูก tier: cron close-stale เรียก kind 'status' เท่านั้น
//   patch ที่ tier คุม (department/budget/...) ยังถูกตรวจ حتیจำ actors role system
export const SYSTEM_ACTOR: CaseActor = { userId: 'system', role: 'system' };

/** § F11 patch ที่ต้องมีสิทธิ์ระดับ supervisor — ค่าเริ่มต้นคือ CASE_SUPERVISOR_ROLES
 *  แต่ตอนตรวจใช้ policy ที่ resolve จาก DB (tier matrix) ไม่ใช่ค่าคงที่นี้โดยตรง */
const PATCH_PERMISSIONS: Record<CasePatch['kind'], 'case_supervisor' | null> = {
  status: null,
  assignment: null,
  department: 'case_supervisor',
  priority: null,
  // § เรื่องเงินและรายละเอียดปฏิบัติงานให้ supervisor ขึ้นไปเท่านั้น
  // (สอดคล้องกับ changeBudget/changeBudgetAmount/changeActionDetails ใน actions)
  budget: 'case_supervisor',
  budget_amount: 'case_supervisor',
  action_details: 'case_supervisor',
  comment: null,
};

const PATCH_AUDIT_ACTIONS: Record<CasePatch['kind'], AuditAction> = {
  status: AUDIT_ACTIONS.UPDATE_CASE_STATUS,
  assignment: AUDIT_ACTIONS.ASSIGN_CASE,
  department: AUDIT_ACTIONS.CHANGE_CASE_DEPARTMENT,
  priority: AUDIT_ACTIONS.UPDATE_CASE_PRIORITY,
  budget: AUDIT_ACTIONS.UPDATE_CASE_BUDGET,
  budget_amount: AUDIT_ACTIONS.UPDATE_CASE_BUDGET_AMOUNT,
  action_details: AUDIT_ACTIONS.UPDATE_CASE_ACTION_DETAILS,
  comment: AUDIT_ACTIONS.ADD_CASE_COMMENT,
};

/**
 * § F11 ตรวจด้วย policy เดียวกับด่าน requireStaff — resolve tier matrix จาก DB ผ่าน
 * resolveTierRoles (ตัวเดียวกับที่ require-staff เรียก) ไม่ใช่ role list ที่ compile ไว้
 * officer ที่แอดมินเพิ่มเข้า tier case_supervisor จึงผ่านทั้งสองชั้น
 * อ่าน tier ไม่ได้ = fail-closed เหลือ superadmin (พฤติกรรมเดียวกับ require-staff)
 *
 * § async: call site เดิม (applyCaseUpdate) ต้อง await — ค่า role ยังมาจาก actor เหมือนเดิม
 */
export async function checkPermission(role: string, patch: CasePatch): Promise<{ ok: boolean; reason?: string }> {
  const tier = PATCH_PERMISSIONS[patch.kind];
  if (!tier) return { ok: true };
  const allowed = (await resolveTierRoles(CASE_SUPERVISOR_ROLES)) ?? CASE_SUPERVISOR_ROLES;
  if (!(allowed as readonly string[]).includes(role)) {
    return { ok: false, reason: 'ไม่มีสิทธิ์ดำเนินการนี้ (ต้องเป็นหัวหน้าขึ้นไป)' };
  }
  return { ok: true };
}

export async function applyCaseUpdate(
  caseId: string,
  patch: CasePatch,
  actor: CaseActor,
): Promise<CaseOperationResult> {
  const perm = await checkPermission(actor.role, patch);
  if (!perm.ok) return { ok: false, error: perm.reason! };

  const db = await getDb();

  try {
    return await db.transaction(async (tx): Promise<CaseOperationResult> => {
      /**
       * § อ่าน + ตรวจ + เขียน ต้องอยู่ใน transaction เดียวและล็อกแถว (SELECT … FOR UPDATE)
       *
       * เดิมอ่าน current นอก transaction แล้ว UPDATE โดยกรองแค่ id — ผู้เขียนสองราย
       * (เจ้าหน้าที่สองคน หรือเจ้าหน้าที่กับ cron close-stale) อ่านได้สถานะเดิมพร้อมกัน
       * ผ่าน assertTransition ทั้งคู่ แล้วจบที่ transition ผิดกติกา เช่น rejected → assigned
       *
       * row lock ทำให้รายที่สองรอจนรายแรก commit แล้วอ่านสถานะล่าสุด (READ COMMITTED
       * คืน row version ใหม่หลังรอ lock) จึงถูก assertTransition ปฏิเสธด้วยเหตุผลภาษาไทยตามปกติ
       * ล็อกทุก patch kind ไม่ใช่แค่ status — priority ("เหมือนเดิม") และ oldValue ของ
       * assignment/department ก็อ่านจาก current เหมือนกัน
       */
      const current = await firstOrUndefined(
        tx
          .select({
            id: cases.id,
            status: cases.status,
            priority: cases.priority,
            budgetStatus: cases.budgetStatus,
            budgetAmount: cases.budgetAmount,
            actionDetails: cases.actionDetails,
            assignedTo: cases.assignedTo,
            departmentId: cases.departmentId,
            title: cases.title,
          })
          .from(cases)
          .where(eq(cases.id, caseId))
          .limit(1)
          .for('update')
      );

      // คืน error จากใน callback (ไม่ throw) — tx commit แบบไม่มีการเขียน และปล่อย lock ทันที
      if (!current) return { ok: false, error: 'ไม่พบเรื่องที่ระบุ' };

      // § F13: ตรวจสถานะเจ้าหน้าที่ภายใน transaction เดียวกับการเขียนเรื่อง — บัญชีที่ถูกปิด
      // หลังเปิดฟอร์มต้องรับงานไม่ได้ ปฏิเสธก่อนเขียน case/timeline/audit (ไม่ใช่อนุญาตให้เขียนแล้วค่อยรู้)
      if (patch.kind === 'assignment' && patch.officerId !== null) {
        // § F-011: FOR SHARE กันบัญชีถูกระงับ (UPDATE) commit ระหว่างตรวจ isActive กับบันทึกการมอบหมาย
        const officer = await firstOrUndefined(
          tx
            .select({ id: users.id, role: users.role, isActive: users.isActive })
            .from(users)
            .where(eq(users.id, patch.officerId))
            .limit(1)
            .for('share')
        );
        if (!officer) {
          return { ok: false, error: 'ไม่พบเจ้าหน้าที่ที่ระบุ' };
        }
        if (!officer.isActive || officer.role === 'citizen') {
          return {
            ok: false,
            error: 'บัญชีเจ้าหน้าที่นี้ถูกปิดใช้งานแล้ว — กรุณาเลือกเจ้าหน้าที่อื่น',
          };
        }
      }

      const timeline = buildTimeline(patch, current);
      if ('error' in timeline) return { ok: false, error: timeline.error };

      const updateSet = buildUpdateSet(patch, timeline);

      await tx.update(cases).set(updateSet).where(eq(cases.id, caseId));

      await tx.insert(caseUpdates).values({
        id: generateId(),
        caseId,
        userId: actor.userId,
        ...timeline.entry,
      });

      await logAudit({
        userId: actor.userId,
        action: PATCH_AUDIT_ACTIONS[patch.kind],
        resource: 'cases',
        resourceId: caseId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
        metadata: { title: current.title, ...timeline.auditMeta },
      }, tx);

      return { ok: true };
    });
  } catch (err) {
    console.error(`[applyCaseUpdate:${patch.kind}] failed`, err);
    return { ok: false, error: 'เกิดข้อผิดพลาดในการบันทึก กรุณาลองอีกครั้ง' };
  }
}

type TimelineEntry = {
  updateType: UpdateType;
  oldValue?: string | null;
  newValue?: string | null;
  comment?: string | null;
  isPublic: boolean;
};

type TimelineResult =
  | { entry: TimelineEntry; auditMeta: Record<string, unknown>; updateSet?: Record<string, unknown> }
  | { error: string };

/**
 * § export เพื่อให้ทดสอบ privacy invariant ได้โดยไม่ต้องมี DB
 * ฟังก์ชันนี้เป็น pure — รับ patch + สถานะปัจจุบัน คืน entry ที่จะเขียน
 * การที่มันเคยเป็น private ทำให้ invariant "assignment ต้องไม่ public" ทดสอบไม่ได้เลย
 * นอกจากผ่าน integration test ที่ต้องมี Postgres จริง (ไม่รันใน CI)
 */
export function buildTimeline(
  patch: CasePatch,
  current: { status: string; priority: string; budgetStatus: string; budgetAmount: number | null; actionDetails: string | null; assignedTo: string | null; departmentId: string | null },
): TimelineResult {
  switch (patch.kind) {
    case 'status': {
      const transition = assertTransition(current.status as CaseStatus, patch.newStatus);
      if (!transition.ok) return { error: transition.reason ?? 'การเปลี่ยนสถานะไม่ถูกต้อง' };

      // § FLOW-02: ตรวจสอบเงื่อนไขสถานะ 'assigned' (มอบหมายแล้ว) ต้องมีผู้รับผิดชอบเสมอ
      if (patch.newStatus === 'assigned' && !current.assignedTo) {
        return {
          error:
            'ไม่สามารถเปลี่ยนเป็นสถานะ "มอบหมายแล้ว" ได้เนื่องจากยังไม่ได้ระบุเจ้าหน้าที่รับผิดชอบ (กรุณาระบุเจ้าหน้าที่ก่อน)',
        };
      }

      const isClosing = patch.newStatus === 'closed' || patch.newStatus === 'done';
      const isRejected = patch.newStatus === 'rejected';

      return {
        entry: {
          updateType: 'status_change',
          oldValue: current.status,
          newValue: patch.newStatus,
          comment: patch.comment,
          isPublic: patch.isPublic,
        },
        auditMeta: { from: current.status, to: patch.newStatus },
        updateSet: {
          status: patch.newStatus,
          closedAt: isClosing || isRejected ? new Date() : null,
        },
      };
    }

    case 'assignment': {
      // § FLOW-02: ห้ามยกเลิกผู้รับผิดชอบขณะเรื่องอยู่ในสถานะ 'assigned' (ป้องกันสถานะมอบหมายแต่ไม่มีคนรับ)
      if (patch.officerId === null && current.status === 'assigned') {
        return {
          error:
            'ไม่สามารถยกเลิกผู้รับผิดชอบขณะเรื่องอยู่ในสถานะ "มอบหมายแล้ว" ได้ (กรุณาเปลี่ยนสถานะเรื่องกลับเป็น "กำลังตรวจสอบ" ก่อนยกเลิกการมอบหมาย)',
        };
      }

      const oldValue = current.assignedTo ?? '(ยังไม่มอบหมาย)';
      const newValue = patch.officerId ?? '(ยังไม่มอบหมาย)';
      return {
        entry: {
          updateType: 'assignment',
          oldValue,
          newValue,
          /**
           * § ต้องเป็น internal — oldValue/newValue คือ users.id (UUID) ของเจ้าหน้าที่
           *
           * เดิมตั้ง isPublic: true ทำให้ UUID ของเจ้าหน้าที่ถูกส่งออกทาง
           * GET /api/cases/[id] ซึ่งเป็น endpoint สาธารณะ ใครมีเลขติดตามก็เรียกได้
           * โดยไม่ต้องล็อกอิน — ขัดกับ comment ที่หัวไฟล์ route นั้นเองที่ระบุว่า
           * ต้องไม่ส่ง assignedOfficer ออกไป
           *
           * ประชาชนควรเห็นแค่ "สถานะเปลี่ยนแล้ว" ไม่ใช่ว่าใครเป็นคนรับผิดชอบ
           * ถ้าวันหน้าต้องการแสดงชื่อเจ้าหน้าที่จริง ให้สร้าง entry แยกที่เก็บ
           * ข้อความอ่านง่ายแทน raw ID และผ่านการตัดสินใจเชิงนโยบายก่อน
           */
          isPublic: false,
        },
        auditMeta: { from: oldValue, to: newValue },
        updateSet: { assignedTo: patch.officerId },
      };
    }

    case 'department': {
      const oldValue = current.departmentId ?? '(ไม่ระบุ)';
      const newValue = patch.departmentId ?? '(ไม่ระบุ)';
      return {
        entry: {
          updateType: 'metadata_change',
          oldValue,
          newValue,
          comment: 'เปลี่ยนหน่วยงานที่รับผิดชอบ',
          // § เหตุผลเดียวกับ assignment — oldValue/newValue เป็น departments.id (UUID)
          // ประชาชนได้ประโยชน์จาก comment ที่อ่านออก ไม่ใช่ ID ดิบของตารางภายใน
          isPublic: false,
        },
        auditMeta: { from: current.departmentId, to: patch.departmentId },
        updateSet: { departmentId: patch.departmentId },
      };
    }

    case 'priority': {
      if (current.priority === patch.priority) {
        return { error: 'ความเร่งด่วนเหมือนเดิม' };
      }
      return {
        entry: {
          updateType: 'metadata_change',
          oldValue: current.priority,
          newValue: patch.priority,
          comment: patch.priority === 'urgent' ? 'ปรับเป็นเรื่องด่วน' : 'ปรับเป็นเรื่องปกติ',
          isPublic: true,
        },
        auditMeta: { from: current.priority, to: patch.priority },
        updateSet: { priority: patch.priority },
      };
    }

    case 'budget': {
      if (current.budgetStatus === patch.budgetStatus) {
        return { error: 'สถานะงบประมาณเหมือนเดิม' };
      }
      return {
        entry: {
          updateType: 'metadata_change',
          oldValue: current.budgetStatus,
          newValue: patch.budgetStatus,
          // § ค่าที่เก็บเป็น enum ภาษาอังกฤษ ('unspecified'/'has_budget') ไม่ใช่ข้อความอ่านออก
          // และ /track ไม่แสดง field งบประมาณ — จึงเป็น internal เหมือน assignment
          // (ต่างจาก priority ที่ผู้แจ้งควรได้รู้) comment ภาษาไทยมีไว้ให้เจ้าหน้าที่อ่านใน timeline
          comment: `เปลี่ยนสถานะงบประมาณเป็น "${BUDGET_LABELS_TH[patch.budgetStatus]}"`,
          isPublic: false,
        },
        auditMeta: { from: current.budgetStatus, to: patch.budgetStatus },
        updateSet: { budgetStatus: patch.budgetStatus },
      };
    }

    case 'budget_amount': {
      if (current.budgetAmount === patch.budgetAmount) {
        return { error: 'ยอดงบประมาณเท่าเดิม' };
      }
      const label =
        patch.budgetAmount === null ? 'ล้างยอดงบประมาณ' : `บันทึกงบประมาณที่ใช้ ${patch.budgetAmount.toLocaleString('th-TH')} บาท`;
      return {
        entry: {
          updateType: 'metadata_change',
          oldValue: current.budgetAmount === null ? null : String(current.budgetAmount),
          newValue: patch.budgetAmount === null ? null : String(patch.budgetAmount),
          comment: label,
          // § ตัวเลขเงินเป็น internal — ไม่ขึ้น /track (เหตุผลเดียวกับ budget)
          isPublic: false,
        },
        auditMeta: { from: current.budgetAmount, to: patch.budgetAmount },
        updateSet: { budgetAmount: patch.budgetAmount },
      };
    }

    case 'action_details': {
      if ((current.actionDetails ?? '') === (patch.actionDetails ?? '')) {
        return { error: 'รายละเอียดการดำเนินการเหมือนเดิม' };
      }
      return {
        entry: {
          updateType: 'metadata_change',
          oldValue: current.actionDetails,
          newValue: patch.actionDetails,
          comment: 'อัปเดตรายละเอียดการดำเนินการ',
          // § เนื้อหาปฏิบัติงานอาจมีชื่อคน/เบอร์โทร — internal เสมอ
          isPublic: false,
        },
        auditMeta: { length: patch.actionDetails?.length ?? 0 },
        updateSet: { actionDetails: patch.actionDetails },
      };
    }

    case 'comment': {
      return {
        entry: {
          updateType: 'comment',
          comment: patch.comment,
          isPublic: patch.isPublic,
        },
        auditMeta: { isPublic: patch.isPublic, length: patch.comment.length },
      };
    }
  }
}

function buildUpdateSet(
  patch: CasePatch,
  timeline: Extract<TimelineResult, { entry: TimelineEntry }>,
): Record<string, unknown> {
  const base: Record<string, unknown> = { updatedAt: new Date() };
  if (timeline.updateSet) Object.assign(base, timeline.updateSet);
  return base;
}
