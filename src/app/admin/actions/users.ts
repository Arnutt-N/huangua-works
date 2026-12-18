'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import { passwordResetTokens, users } from '@/lib/db/schema';
import { AUDIT_ACTIONS, logAudit } from '@/lib/audit';
import { generateId } from '@/lib/id';
import { hashPassword } from '@/lib/password';
import { requireStaff } from '@/lib/auth/require-staff';
import {
  createUserFormSchema,
  updateUserRoleFormSchema,
  resetPasswordFormSchema,
  validateFormData,
} from '@/lib/validation';
import { ADMIN_ROLES, SUPERADMIN_ONLY, canGrantRole, type UserRole } from '@/lib/auth/roles';

/**
 * Server actions สำหรับจัดการ users (admin panel)
 *
 * สิทธิ์:
 *  - head/superadmin: สร้าง, ระงับ, เปลี่ยน role/department
 *  - superadmin: reset password
 *
 * ทุก action: requireStaff(supervisor) → validate → DB update → audit → revalidate
 */

export interface UserActionState {
  error: string | null;
  success?: string;
}

const GRANT_DENIED = 'เฉพาะผู้ดูแลระบบสูงสุดเท่านั้นที่กำหนดบทบาทผู้ดูแลระบบสูงสุดได้';

// ────────────────────────────────────────────────────────────────────────────
// 1. สร้าง user ใหม่
// ────────────────────────────────────────────────────────────────────────────

export async function createUser(
  _prevState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(ADMIN_ROLES);

  // § validate ด้วย zod (แทน manual email regex / role check / password length)
  const v = validateFormData(createUserFormSchema, formData);
  if (!v.success) return { error: v.error };
  const { email, fullName, role, departmentId, password } = v.data;

  if (!canGrantRole(actor.role, role)) {
    return { error: GRANT_DENIED };
  }

  // § เช็ค email ซ้ำ (zod validate format แล้ว แต่ uniqueness ต้องเช็ค DB)
  let existing;
  try {
    const db = await getDb();
    existing = await firstOrUndefined(
      db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1),
    );
  } catch (err) {
    console.error('[createUser] check email failed', err);
    return { error: 'เกิดข้อผิดพลาดในการตรวจสอบข้อมูลผู้ใช้' };
  }
  if (existing) {
    return { error: 'อีเมลนี้มีอยู่ในระบบแล้ว' };
  }

  const passwordHash = await hashPassword(password);
  const newUserId = generateId();
  const deptValue =
    departmentId && departmentId !== '__none__' ? departmentId : null;

  try {
    const db = await getDb();
    // § เขียนข้อมูลผู้ใช้และ audit ใน tx เดียว — audit ล้มต้อง rollback ทั้งก้อน
    await db.transaction(async (tx) => {
      await tx.insert(users).values({
        id: newUserId,
        email,
        fullName,
        role,
        departmentId: deptValue,
        passwordHash,
        isActive: true,
      });

      await logAudit({
        userId: actor.id,
        action: AUDIT_ACTIONS.CREATE_USER,
        resource: 'users',
        resourceId: newUserId,
        ipAddress,
        userAgent,
        metadata: { email, fullName, role },
      }, tx);
    });
  } catch (err) {
    console.error('[createUser] failed', err);
    return { error: 'เกิดข้อผิดพลาดในการสร้างผู้ใช้' };
  }

  revalidatePath('/admin/users');
  redirect('/admin/users?ok=created');
}

// ────────────────────────────────────────────────────────────────────────────
// 2. สลับสถานะ active/suspended
// ────────────────────────────────────────────────────────────────────────────

export async function toggleUserActive(
  _prevState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(ADMIN_ROLES);

  const userId = formData.get('userId');
  if (typeof userId !== 'string') {
    return { error: 'ข้อมูลไม่ครบถ้วน' };
  }

  // § ห้ามระงับตัวเอง
  if (userId === actor.id) {
    return { error: 'ไม่สามารถระงับบัญชีตัวเองได้' };
  }

  // § F-011: อ่าน-กลับค่า-เขียน-audit ใน transaction เดียวพร้อม row lock — toggle พร้อมกันต้องไม่เสียครั้ง
  //   และการระงับบัญชีต้องไม่ commit ระหว่างการตรวจสิทธิ์กับ write
  try {
    const db = await getDb();
    const outcome = await db.transaction(async (tx) => {
      const target = await firstOrUndefined(
        tx
          .select({ id: users.id, isActive: users.isActive, fullName: users.fullName, email: users.email, role: users.role })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1)
          .for('update'),
      );
      if (!target) return { kind: 'missing' as const };
      // § head ไม่ระงับ superadmin ได้ (superadmin เท่านั้นที่ระงับ superadmin ได้)
      if (target.role === 'superadmin' && actor.role !== 'superadmin') {
        return { kind: 'forbidden' as const };
      }

      const nextActive = !target.isActive;
      await tx
        .update(users)
        .set({ isActive: nextActive, updatedAt: new Date() })
        .where(eq(users.id, userId));

      await logAudit({
        userId: actor.id,
        action: nextActive ? AUDIT_ACTIONS.ACTIVATE_USER : AUDIT_ACTIONS.DEACTIVATE_USER,
        resource: 'users',
        resourceId: userId,
        ipAddress,
        userAgent,
        metadata: { fullName: target.fullName, email: target.email, previousState: target.isActive },
      }, tx);
      return { kind: 'toggled' as const, nextActive };
    });
    if (outcome.kind === 'missing') return { error: 'ไม่พบผู้ใช้' };
    if (outcome.kind === 'forbidden') return { error: 'ไม่สามารถระงับผู้ดูแลระบบได้ (ต้องการสิทธิ superadmin)' };
  } catch (err) {
    console.error('[toggleUserActive] failed', err);
    return { error: 'เกิดข้อผิดพลาดในการอัปเดต' };
  }

  revalidatePath('/admin/users');
  redirect('/admin/users?ok=toggled');
}

// ────────────────────────────────────────────────────────────────────────────
// 3. เปลี่ยน role/department
// ────────────────────────────────────────────────────────────────────────────

export async function updateUserRole(
  _prevState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(ADMIN_ROLES);

  const v = validateFormData(updateUserRoleFormSchema, formData);
  if (!v.success) return { error: v.error };
  const { userId, role, departmentId } = v.data;

  // § ห้ามเปลี่ยน role ตัวเอง (กัน self-escalation/de-escalation)
  if (userId === actor.id) {
    return { error: 'ไม่สามารถเปลี่ยนบทบาทตัวเองได้' };
  }

  // § head เลื่อนใครขึ้น superadmin ไม่ได้ (คู่กับด่าน target.role ด้านล่าง)
  if (!canGrantRole(actor.role, role)) {
    return { error: GRANT_DENIED };
  }

  let target;
  try {
    const db = await getDb();
    target = await firstOrUndefined(
      db.select({ id: users.id, role: users.role, fullName: users.fullName, email: users.email }).from(users).where(eq(users.id, userId)).limit(1),
    );
  } catch (err) {
    console.error('[updateUserRole] find user failed', err);
    return { error: 'เกิดข้อผิดพลาดในการตรวจสอบข้อมูลผู้ใช้' };
  }

  if (!target) {
    return { error: 'ไม่พบผู้ใช้' };
  }

  // § head ไม่แตะ superadmin ได้
  if (target.role === 'superadmin' && actor.role !== 'superadmin') {
    return { error: 'ไม่สามารถแก้ไขผู้ดูแลระบบได้' };
  }

  const deptValue = departmentId && departmentId !== '__none__' ? departmentId : null;

  try {
    const db = await getDb();
    // § เขียนข้อมูลผู้ใช้และ audit ใน tx เดียว — audit ล้มต้อง rollback ทั้งก้อน
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ role, departmentId: deptValue, updatedAt: new Date() })
        .where(eq(users.id, userId));

      await logAudit({
        userId: actor.id,
        action: AUDIT_ACTIONS.UPDATE_USER_ROLE,
        resource: 'users',
        resourceId: userId,
        ipAddress,
        userAgent,
        metadata: {
          fullName: target.fullName,
          email: target.email,
          previousRole: target.role,
          newRole: role,
          departmentId: deptValue,
        },
      }, tx);
    });
  } catch (err) {
    console.error('[updateUserRole] failed', err);
    return { error: 'เกิดข้อผิดพลาดในการอัปเดต' };
  }

  revalidatePath('/admin/users');
  redirect('/admin/users?ok=role');
}

// ────────────────────────────────────────────────────────────────────────────
// 4. รีเซ็ตรหัสผ่าน (superadmin เท่านั้น)
// ────────────────────────────────────────────────────────────────────────────

export async function resetPassword(
  _prevState: UserActionState,
  formData: FormData,
): Promise<UserActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(SUPERADMIN_ONLY);

  const v = validateFormData(resetPasswordFormSchema, formData);
  if (!v.success) return { error: v.error };
  const { userId, newPassword } = v.data;

  if (userId === actor.id) {
    return { error: 'ไม่สามารถรีเซ็ตรหัสผ่านตัวเองได้จากที่นี่' };
  }

  let target;
  try {
    const db = await getDb();
    target = await firstOrUndefined(
      db.select({ id: users.id, fullName: users.fullName, email: users.email, role: users.role }).from(users).where(eq(users.id, userId)).limit(1),
    );
  } catch (err) {
    console.error('[resetPassword] find user failed', err);
    return { error: 'เกิดข้อผิดพลาดในการตรวจสอบข้อมูลผู้ใช้' };
  }

  if (!target) {
    return { error: 'ไม่พบผู้ใช้' };
  }

  try {
    const db = await getDb();
    // § bcrypt อยู่นอก tx แต่ใน try เดิม เพื่อไม่ถือ connection ระหว่าง hash และคง error เดิม
    const passwordHash = await hashPassword(newPassword);
    // § เขียนข้อมูลผู้ใช้และ audit ใน tx เดียว — audit ล้มต้อง rollback ทั้งก้อน
    // § bump passwordVersion ตัด session เดิมทั้งหมดของบัญชีนี้ (กัน session หลุดใช้ต่อ)
    await db.transaction(async (tx) => {
      // § ยกเลิกลิงก์เดิมก่อนเขียนผู้ใช้ ตามลำดับล็อกเดียวกับ completePasswordReset
      await tx.update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
      const updated = await tx
        .update(users)
        .set({
          passwordHash,
          passwordVersion: sql`${users.passwordVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(users.id, userId), eq(users.isActive, true), ne(users.role, 'citizen')))
        .returning({ id: users.id });
      if (!updated.length) throw new Error('ต้องเป็นบัญชีเจ้าหน้าที่ที่เปิดใช้งานอยู่');

      await logAudit({
        userId: actor.id,
        action: AUDIT_ACTIONS.RESET_USER_PASSWORD,
        resource: 'users',
        resourceId: userId,
        ipAddress,
        userAgent,
        metadata: { fullName: target.fullName, email: target.email },
      }, tx);
    });
  } catch (err) {
    console.error('[resetPassword] failed', err);
    return { error: 'เกิดข้อผิดพลาดในการรีเซ็ตรหัสผ่าน' };
  }

  revalidatePath('/admin/users');
  redirect('/admin/users?ok=password');
}
