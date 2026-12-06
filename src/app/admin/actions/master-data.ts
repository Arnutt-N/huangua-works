'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, ne, or } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import { cases, categories, departments, legacyResponsibleMap, users } from '@/lib/db/schema';
import { AUDIT_ACTIONS, logAudit } from '@/lib/audit';
import { generateId } from '@/lib/id';
import { requireStaff } from '@/lib/auth/require-staff';
import {
  categoryFormSchema,
  departmentFormSchema,
  toggleActiveFormSchema,
  validateFormData,
} from '@/lib/validation';
import { ADMIN_ROLES } from '@/lib/auth/roles';

/**
 * Server actions สำหรับข้อมูลหลัก — หน่วยงาน (departments) และหมวดหมู่ (categories)
 *
 * สองตารางนี้เป็น "โครง" ที่ทุกเรื่องแจ้งอ้างถึง การแก้จึงกระทบทั้งระบบ
 * จำกัดสิทธิ์ head/superadmin เหมือน /admin/users
 *
 * § ลบถาวรได้เฉพาะหน่วยงานที่ไม่มีใครอ้างถึงจาก 4 ที่ (cases.departmentId,
 * users.departmentId, categories.defaultDepartmentId, legacyResponsibleMap.departmentId)
 * ถ้ามีอ้างถึงให้ปิดใช้งาน (isActive=false) แทน ไม่งั้นเรื่องเก่าจะอ้างถึงของที่ไม่มีอยู่
 * รายงานย้อนหลังอ่านไม่ออก การปิดใช้งานทำให้หายจาก dropdown ฟอร์มใหม่ แต่เรื่องเดิมยังแสดงชื่อได้ถูกต้อง
 */

export interface MasterDataActionState {
  error: string | null;
  success?: string;
}

// ────────────────────────────────────────────────────────────────────────────
// หน่วยงาน
// ────────────────────────────────────────────────────────────────────────────

export async function saveDepartment(
  _prevState: MasterDataActionState,
  formData: FormData,
): Promise<MasterDataActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(ADMIN_ROLES);

  const v = validateFormData(departmentFormSchema, formData);
  if (!v.success) return { error: v.error };
  const { id, name, slug, description } = v.data;

  try {
    const db = await getDb();

    // name และ slug เป็น unique ทั้งคู่ — เช็คก่อนเพื่อคืนข้อความไทยแทน error ของ Postgres
    // ตอนแก้ไขต้องยกเว้นแถวตัวเอง ไม่งั้นบันทึกทับตัวเองไม่ได้
    const clash = await firstOrUndefined(
      db
        .select({ id: departments.id })
        .from(departments)
        .where(
          id
            ? and(
                or(eq(departments.name, name), eq(departments.slug, slug)),
                ne(departments.id, id),
              )
            : or(eq(departments.name, name), eq(departments.slug, slug)),
        )
        .limit(1),
    );
    if (clash) return { error: 'มีหน่วยงานที่ใช้ชื่อหรือ slug นี้แล้ว' };

    if (id) {
      await db
        .update(departments)
        .set({ name, slug, description: description || null })
        .where(eq(departments.id, id));
    } else {
      await db.insert(departments).values({
        id: generateId(),
        name,
        slug,
        description: description || null,
      });
    }
    await logAudit({
      userId: actor.id,
      action: id ? AUDIT_ACTIONS.DEPARTMENT_UPDATE : AUDIT_ACTIONS.DEPARTMENT_CREATE,
      resource: 'departments',
      resourceId: id,
      ipAddress,
      userAgent,
      metadata: { name, slug },
    });
  } catch (err) {
    console.error('[master-data] saveDepartment failed', err);
    return { error: 'บันทึกไม่สำเร็จ กรุณาลองใหม่' };
  }

  revalidatePath('/admin/master-data');
  return { error: null, success: id ? 'แก้ไขหน่วยงานเรียบร้อย' : 'เพิ่มหน่วยงานเรียบร้อย' };
}

// ────────────────────────────────────────────────────────────────────────────
// หมวดหมู่
// ────────────────────────────────────────────────────────────────────────────

export async function saveCategory(
  _prevState: MasterDataActionState,
  formData: FormData,
): Promise<MasterDataActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(ADMIN_ROLES);

  const v = validateFormData(categoryFormSchema, formData);
  if (!v.success) return { error: v.error };
  const { id, name, slug, description, defaultDepartmentId, estimatedDays } = v.data;

  try {
    const db = await getDb();

    const clash = await firstOrUndefined(
      db
        .select({ id: categories.id })
        .from(categories)
        .where(
          id
            ? and(
                or(eq(categories.name, name), eq(categories.slug, slug)),
                ne(categories.id, id),
              )
            : or(eq(categories.name, name), eq(categories.slug, slug)),
        )
        .limit(1),
    );
    if (clash) return { error: 'มีหมวดหมู่ที่ใช้ชื่อหรือ slug นี้แล้ว' };

    const deptValue =
      defaultDepartmentId && defaultDepartmentId !== '__none__' ? defaultDepartmentId : null;

    // § ตรวจว่าหน่วยงานที่อ้างมีจริง — categories.default_department_id ไม่มี FK constraint
    // ในสคีมา ถ้าไม่ตรวจจะบันทึก id ที่ไม่มีอยู่ได้และหน้าอื่นจะ join ไม่เจอเงียบ ๆ
    if (deptValue) {
      const dept = await firstOrUndefined(
        db
          .select({ id: departments.id })
          .from(departments)
          .where(eq(departments.id, deptValue))
          .limit(1),
      );
      if (!dept) return { error: 'ไม่พบหน่วยงานที่เลือก' };
    }

    if (id) {
      await db
        .update(categories)
        .set({
          name,
          slug,
          description: description || null,
          defaultDepartmentId: deptValue,
          estimatedDays,
        })
        .where(eq(categories.id, id));
    } else {
      await db.insert(categories).values({
        id: generateId(),
        name,
        slug,
        description: description || null,
        defaultDepartmentId: deptValue,
        estimatedDays,
      });
    }
    await logAudit({
      userId: actor.id,
      action: id ? AUDIT_ACTIONS.CATEGORY_UPDATE : AUDIT_ACTIONS.CATEGORY_CREATE,
      resource: 'categories',
      resourceId: id,
      ipAddress,
      userAgent,
      metadata: { name, slug, estimatedDays },
    });
  } catch (err) {
    console.error('[master-data] saveCategory failed', err);
    return { error: 'บันทึกไม่สำเร็จ กรุณาลองใหม่' };
  }

  revalidatePath('/admin/master-data');
  return { error: null, success: id ? 'แก้ไขหมวดหมู่เรียบร้อย' : 'เพิ่มหมวดหมู่เรียบร้อย' };
}

// ────────────────────────────────────────────────────────────────────────────
// เปิด/ปิดใช้งาน (แทนการลบ)
// ────────────────────────────────────────────────────────────────────────────

export async function toggleActive(
  prevStateOrFormData: MasterDataActionState | FormData,
  maybeFormData?: FormData,
): Promise<MasterDataActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(ADMIN_ROLES);

  const formData = maybeFormData instanceof FormData ? maybeFormData : (prevStateOrFormData as FormData);
  const v = validateFormData(toggleActiveFormSchema, formData);
  if (!v.success) return { error: v.error };
  const { id, kind } = v.data;

  let next = false;
  try {
    const db = await getDb();
    const table = kind === 'department' ? departments : categories;

    // § F-011: อ่าน-กลับค่า-เขียน-audit ใน transaction เดียวพร้อม row lock — เดิมอ่านนอก tx
    //   ทำให้ toggle พร้อมกันเสียหนึ่งครั้ง หรือ audit ล้มแล้วสถานะเปลี่ยนไปแล้ว
    const outcome = await db.transaction(async (tx) => {
      const row = await firstOrUndefined(
        tx.select({ isActive: table.isActive, name: table.name }).from(table).where(eq(table.id, id)).limit(1).for('update'),
      );
      if (!row) return null;

      const nextActive = !row.isActive;
      await tx.update(table).set({ isActive: nextActive }).where(eq(table.id, id));

      await logAudit({
        userId: actor.id,
        action: nextActive
          ? (kind === 'department' ? AUDIT_ACTIONS.DEPARTMENT_ACTIVATE : AUDIT_ACTIONS.CATEGORY_ACTIVATE)
          : (kind === 'department' ? AUDIT_ACTIONS.DEPARTMENT_DEACTIVATE : AUDIT_ACTIONS.CATEGORY_DEACTIVATE),
        resource: kind === 'department' ? 'departments' : 'categories',
        resourceId: id,
        ipAddress,
        userAgent,
        metadata: { name: row.name },
      }, tx);
      return nextActive;
    });
    if (outcome === null) return { error: 'ไม่พบข้อมูลที่ระบุ' };
    next = outcome;
  } catch (err) {
    console.error('[master-data] toggle failed', err);
    return { error: 'สลับสถานะไม่สำเร็จ กรุณาลองใหม่' };
  }

  revalidatePath('/admin/master-data');
  return { error: null, success: next ? 'เปิดใช้งานแล้ว' : 'ปิดใช้งานแล้ว' };
}

// ────────────────────────────────────────────────────────────────────────────
// ลบหน่วยงานถาวร (เฉพาะที่ไม่มีใครอ้างถึง — มีอ้างถึงให้ปิดใช้งานแทน)
// ────────────────────────────────────────────────────────────────────────────

export async function deleteDepartment(
  _prevState: MasterDataActionState,
  formData: FormData,
): Promise<MasterDataActionState> {
  const { user: actor, ipAddress, userAgent } = await requireStaff(ADMIN_ROLES);

  const id = String(formData.get('id') ?? '').trim();
  if (!id) return { error: 'ไม่พบหน่วยงานที่ระบุ' };

  try {
    const db = await getDb();
    const target = await firstOrUndefined(
      db.select({ id: departments.id, name: departments.name }).from(departments).where(eq(departments.id, id)).limit(1),
    );
    if (!target) return { error: 'ไม่พบหน่วยงานที่ระบุ' };

    // § ลบไม่ได้ถ้ามีอ้างถึงจาก 4 ที่ — ให้ปิดใช้งานแทน (pattern เดียวกับ responsible)
    const refs = await Promise.all([
      firstOrUndefined(db.select({ id: cases.id }).from(cases).where(eq(cases.departmentId, id)).limit(1)),
      firstOrUndefined(db.select({ id: users.id }).from(users).where(eq(users.departmentId, id)).limit(1)),
      firstOrUndefined(db.select({ id: categories.id }).from(categories).where(eq(categories.defaultDepartmentId, id)).limit(1)),
      firstOrUndefined(db.select({ raw: legacyResponsibleMap.raw }).from(legacyResponsibleMap).where(eq(legacyResponsibleMap.departmentId, id)).limit(1)),
    ]);
    if (refs.some(Boolean)) return { error: 'ลบหน่วยงานนี้ไม่ได้ เนื่องจากมีเรื่อง ผู้ใช้ หมวดหมู่ หรือแผนที่อ้างถึงอยู่ ให้ปิดใช้งานแทน' };

    await db.delete(departments).where(eq(departments.id, id));
    await logAudit({
      userId: actor.id,
      action: AUDIT_ACTIONS.DEPARTMENT_DELETE,
      resource: 'departments',
      resourceId: id,
      ipAddress,
      userAgent,
      metadata: { name: target.name },
    });
  } catch (err) {
    console.error('[master-data] deleteDepartment failed', err);
    return { error: 'ลบข้อมูลไม่สำเร็จ กรุณาลองใหม่' };
  }
  revalidatePath('/admin/master-data');
  return { error: null, success: 'ลบหน่วยงานแล้ว' };
}
