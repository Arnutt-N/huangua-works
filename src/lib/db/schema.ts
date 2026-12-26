import {
  pgTable,
  text,
  timestamp,
  boolean,
  bigint,
  integer,
  jsonb,
  date,
  pgEnum,
  index,
  uniqueIndex,
  unique,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { ALL_STATUSES } from '../cases/state-machine';
import { ALL_BUDGET_STATUSES } from '../cases/budget';
import { ALL_ROLES } from '../auth/roles';
import { ALL_QUEUE_CATEGORIES, ALL_QUEUE_BOOKING_STATUSES } from '../queue/state-machine';
import { CONVERSATION_MODES } from '../line/chat-modes';
import { REPLY_OBJECT_TYPES } from '../line/reply-object-validation';
import type { BroadcastTarget } from '../line/broadcast-target';
import type { StoredSettlements } from '../notify/settlement';

/**
 * Schema — อบต.หัวงัว citizen-help (PostgreSQL)
 * P0 Foundation: core tables + audit + RLS simulation via application layer
 *
 * Migrated from SQLite dialect → PostgreSQL dialect (self-hosted via Docker).
 * - integer(timestamp) + unixepoch() → timestamp({ mode: 'date' }) + defaultNow()
 * - integer(boolean) → boolean
 * - text(json) → jsonb
 * - inline text enums → pgEnum
 * - UUID v7 PKs remain text('id').primaryKey() (app-generated)
 */

// ────────────────────────────────────────────────────────────────────────────
// § Enums
// ────────────────────────────────────────────────────────────────────────────

export const userRoleEnum = pgEnum('user_role', ALL_ROLES);

export const caseStatusEnum = pgEnum('case_status', ALL_STATUSES);

export const budgetStatusEnum = pgEnum('budget_status', ALL_BUDGET_STATUSES);

export const casePriorityEnum = pgEnum('case_priority', ['normal', 'urgent']);

export const updateTypeEnum = pgEnum('update_type', [
  'status_change',
  'assignment',
  'comment',
  'attachment',
  'metadata_change',
]);

export const conversationModeEnum = pgEnum('conversation_mode', CONVERSATION_MODES);

export const chatMessageTypeEnum = pgEnum('chat_message_type', [
  'text',
  'image',
  'file',
  'video',
  'audio',
  'location',
  'sticker',
  'flex',
  'template',
  'imagemap',
  'system',
]);

export const chatSenderEnum = pgEnum('chat_sender', [
  'user',
  'bot',
  'admin',
  'system',
]);

// ────────────────────────────────────────────────────────────────────────────
// § Users (ผู้ใช้งาน 5 บทบาท: citizen/officer/chief/head/superadmin)
// ────────────────────────────────────────────────────────────────────────────

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(), // UUID v7
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    email: text('email').notNull().unique(),
    role: userRoleEnum().notNull(),
    departmentId: text('department_id'), // FK departments.id (nullable สำหรับ citizen)
    // § หน่วยงานต้นสังกัดระดับองค์กร เผื่อสเกลหลาย อบต. ตอนนี้ค่าเดียวเสมอ
    orgId: text('org_id').notNull().default('huangua'),
    isActive: boolean('is_active').notNull().default(true),
    fullName: text('full_name').notNull(),
    phoneNumber: text('phone_number'),
    metadata: jsonb('metadata'), // JSON: { lastLoginAt, preferences, etc }
    // § bcrypt hash — null สำหรับ citizen (ไม่มี account login) และยังไม่ได้ตั้งรหัสผ่าน
    // ใช้แทน Supabase Auth (GoTrue) หลังย้าย stack เป็น plain Postgres + Auth.js v5
    passwordHash: text('password_hash'),
    // § ตัด session ค้างหลังเปลี่ยนรหัส — bump ทุกครั้งที่ตั้งรหัสใหม่ (admin reset / เปลี่ยนเอง / ลิงก์ reset)
    // JWT เก็บ snapshot ตอน login; resolveStaff เทียบกับค่านี้ ไม่ตรง = เตะออก
    passwordVersion: integer('password_version').notNull().default(1),
  },
  (table) => ({
    roleIdx: index('users_role_idx').on(table.role),
    deptIdx: index('users_department_id_idx').on(table.departmentId),
    orgIdx: index('users_org_id_idx').on(table.orgId),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Password Reset Tokens (รีเซ็ตรหัสผ่านด้วยตนเอง: token เดียวใช้ครั้งเดียว)
// เก็บเฉพาะ SHA-256 hash ของ token — plaintext token อยู่ในลิงก์อีเมลเท่านั้น
// ดังนั้น DB leak จึงไม่ทำให้ยึดบัญชีได้ (ต้องได้ token จากอีเมลด้วย)
// ────────────────────────────────────────────────────────────────────────────

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: text('id').primaryKey(), // UUID v7
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(), // SHA-256 hex ของ plaintext token
    expiresAt: timestamp('expires_at', { mode: 'date' }).notNull(), // now + 1h
    usedAt: timestamp('used_at', { mode: 'date' }), // null = ยังไม่ใช้
  },
  (table) => ({
    userIdIdx: index('password_reset_tokens_user_id_idx').on(table.userId),
    expiresAtIdx: index('password_reset_tokens_expires_at_idx').on(table.expiresAt),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Departments (หน่วยงาน: กองการศึกษา/กองคลัง/กองช่าง/สำนักปลัด/กำนัน-ผู้ใหญ่)
// ────────────────────────────────────────────────────────────────────────────

export const departments = pgTable(
  'departments',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    name: text('name').notNull().unique(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    color: text('color'), // oklch(...) for UI badge
    icon: text('icon'), // lucide icon name
    isActive: boolean('is_active').notNull().default(true),
    // § ดู users.orgId ประกอบ เผื่อสเกลหลาย อบต. ตอนนี้ค่าเดียวเสมอ
    orgId: text('org_id').notNull().default('huangua'),
  },
  (table) => ({
    orgIdx: index('departments_org_id_idx').on(table.orgId),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Categories (หมวดหมู่: ถนน/ไฟฟ้า/น้ำประปา/สิ่งแวดล้อม/สังคม/etc — 13 items)
// ────────────────────────────────────────────────────────────────────────────

export const categories = pgTable(
  'categories',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    name: text('name').notNull().unique(),
    slug: text('slug').notNull().unique(),
    description: text('description'),
    icon: text('icon'), // lucide icon
    defaultDepartmentId: text('default_department_id'), // FK departments.id
    estimatedDays: integer('estimated_days').default(7),
    isActive: boolean('is_active').notNull().default(true),
    // § ดู users.orgId ประกอบ เผื่อสเกลหลาย อบต. ตอนนี้ค่าเดียวเสมอ
    orgId: text('org_id').notNull().default('huangua'),
  },
  (table) => ({
    orgIdx: index('categories_org_id_idx').on(table.orgId),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Geography (จังหวัด/อำเภอ/ตำบล/หมู่บ้าน)
// ใช้ integer PK ตาม natural key ของ source dataset เพื่อให้ seed import รักษา
// id เดิม + FK integrity; ต่างจากตารางแอปที่ใช้ UUID v7 เพราะนี่คือ reference data
// แหล่งข้อมูล: provinces/districts/sub_districts — Dhanabhon/thailand-geodata (MIT)
//             villages — กรมการปกครอง catalog.dopa.go.th (Open Data Commons)
// ────────────────────────────────────────────────────────────────────────────

export const provinces = pgTable(
  'provinces',
  {
    id: integer('id').primaryKey(), // source PROVINCE_ID
    code: text('code').notNull(), // e.g. "46" (กาฬสินธุ์)
    nameTh: text('name_th').notNull(),
    nameEn: text('name_en').notNull(),
  },
  (table) => ({
    nameThIdx: index('provinces_name_th_idx').on(table.nameTh),
  })
);

export const districts = pgTable(
  'districts',
  {
    id: integer('id').primaryKey(), // source DISTRICT_ID
    provinceId: integer('province_id').notNull().references(() => provinces.id),
    code: text('code').notNull(),
    districtCode: text('district_code').notNull(), // e.g. "4607" (ยางตลาด)
    nameTh: text('name_th').notNull(),
    nameEn: text('name_en').notNull(),
  },
  (table) => ({
    provinceIdx: index('districts_province_id_idx').on(table.provinceId),
    nameThIdx: index('districts_name_th_idx').on(table.nameTh),
  })
);

export const subDistricts = pgTable(
  'sub_districts',
  {
    id: integer('id').primaryKey(), // source SUB_DISTRICT_ID
    districtId: integer('district_id').notNull().references(() => districts.id),
    code: text('code').notNull(),
    subDistrictCode: text('sub_district_code').notNull(), // e.g. "460701"
    nameTh: text('name_th').notNull(),
    nameEn: text('name_en').notNull(),
    postalCode: text('postal_code'),
    latitude: text('latitude'),
    longitude: text('longitude'),
  },
  (table) => ({
    districtIdx: index('sub_districts_district_id_idx').on(table.districtId),
    nameThIdx: index('sub_districts_name_th_idx').on(table.nameTh),
  })
);

export const villages = pgTable(
  'villages',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    subDistrictId: integer('sub_district_id').notNull().references(() => subDistricts.id),
    code: text('code').notNull(), // mcode e.g. "46010150"
    nameTh: text('name_th').notNull(),
    latitude: text('latitude'),
    longitude: text('longitude'),
  },
  (table) => ({
    subDistrictIdx: index('villages_sub_district_id_idx').on(table.subDistrictId),
    codeIdx: index('villages_code_idx').on(table.code),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Cases (เรื่องที่แจ้ง — state machine: pending→received→reviewing→assigned→in_progress→done→closed/rejected)
// ────────────────────────────────────────────────────────────────────────────

export const cases = pgTable(
  'cases',
  {
    id: text('id').primaryKey(), // UUID v7
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .notNull()
      .defaultNow(),

    // Status
    status: caseStatusEnum().notNull().default('pending'),
    priority: casePriorityEnum().notNull().default('normal'),

    // § สถานะงบประมาณแยกจาก status — status.awaiting_budget คือขั้นตอนงาน
    // ส่วน field นี้คือสถานะเงิน (งานเสร็จแต่เบิกงบไม่จบเป็นไปได้ จึงต้องแยกกัน)
    budgetStatus: budgetStatusEnum('budget_status').notNull().default('unspecified'),

    // Content
    title: text('title').notNull(),
    description: text('description').notNull(),
    location: text('location').notNull(), // address/landmark ไทย (รายละเอียดเพิ่มเติม เช่น จุดสังเกต/ถนน)

    // § ที่อยู่เชิงโครงสร้าง (cascading dropdown จาก geography tables)
    provinceId: integer('province_id').references(() => provinces.id),
    districtId: integer('district_id').references(() => districts.id),
    subDistrictId: integer('sub_district_id').references(() => subDistricts.id),
    villageId: integer('village_id').references(() => villages.id),
    village: text('village'), // free-text fallback (ชื่อหมู่บ้านที่ผู้ใช้พิมพ์เอง)

    categoryId: text('category_id').notNull(), // FK categories.id

    // Assignment
    submittedBy: text('submitted_by').notNull(), // FK users.id (citizen)
    assignedTo: text('assigned_to'), // FK users.id (officer)
    departmentId: text('department_id'), // FK departments.id
    // § ดู users.orgId ประกอบ เผื่อสเกลหลาย อบต. ตอนนี้ค่าเดียวเสมอ
    orgId: text('org_id').notNull().default('huangua'),

    // Tracking
    dueDate: timestamp('due_date', { mode: 'date' }),
    closedAt: timestamp('closed_at', { mode: 'date' }),

    // § citizen-facing tracking code: HG + 9 หลักสุ่ม (คล้าย EMS ไปรษณีย์ไทย)
    // null = เคสเก่าก่อนใช้ระบบนี้ → ปิด track (คืน 404)
    // lookup ผ่าน /api/cases/[id] ใช้ค่านี้แทน PK เพื่อไม่เปิดเผย UUID ที่เดาได้ (UUID v7 timestamp-ordered)
    trackingCode: text('tracking_code'),

    // § legacy import provenance (นำเข้าทะเบียน Excel ย้อนหลัง) — ทุกแถวนำเข้า
    // isHistorical = true เสมอ; cron close-stale ข้ามแถวกลุ่มนี้ ไม่ปิดอัตโนมัติ
    // sourceKey ผูก workbook_sha256 + sheet + row จาก staging (unique ห้ามซ้ำ)
    // legacySubmitterName เก็บชื่อดิบจาก Excel ไว้ให้ staff ดู (PII — ไม่ขึ้นจอประชาชน)
    sourceKey: text('source_key'),
    importBatchId: text('import_batch_id'), // FK import_batches.id
    legacySubmitterName: text('legacy_submitter_name'),
    // § ค่าดิบคอลัมน์ผู้รับผิดชอบจาก Excel — ใช้ตัดสินว่า map แถวไหนยังถูกอ้างอิง
    // (ลบ map ที่เรื่องย้อนหลังอ้างถึงไม่ได้ ต้องปิดใช้แทน)
    legacyResponsibleRaw: text('legacy_responsible_raw'),
    isHistorical: boolean('is_historical').notNull().default(false),
    // § งบประมาณที่ใช้ไป (บาท) — null = ยังไม่บันทึก กรอกโดย staff ภายหลังเท่านั้น
    // นำเข้าไม่เคยเติมยอดเงินเอง (Excel ไม่มีตัวเลข มีแต่โน้ตขั้นตอน)
    budgetAmount: integer('budget_amount'),
    // § รายละเอียดการดำเนินการ — นำเข้าจากคอลัมน์หมายเหตุของ Excel ตรงๆ
    // ต่างจาก description (รายละเอียดปัญหา) และไม่ขึ้นจอประชาชน (internal)
    actionDetails: text('action_details'),

    // Metadata
    attachments: jsonb('attachments'), // JSON array: [{ url, type, size }]
    metadata: jsonb('metadata'), // JSON: { coordinates, internalNotes, etc }
  },
  (table) => ({
    statusIdx: index('cases_status_idx').on(table.status),
    submittedByIdx: index('cases_submitted_by_idx').on(table.submittedBy),
    assignedToIdx: index('cases_assigned_to_idx').on(table.assignedTo),
    categoryIdx: index('cases_category_id_idx').on(table.categoryId),
    deptIdx: index('cases_department_id_idx').on(table.departmentId),
    orgIdx: index('cases_org_id_idx').on(table.orgId),
    provinceIdx: index('cases_province_id_idx').on(table.provinceId),
    districtIdx: index('cases_district_id_idx').on(table.districtId),
    subDistrictIdx: index('cases_sub_district_id_idx').on(table.subDistrictId),
    createdAtIdx: index('cases_created_at_idx').on(table.createdAt),
    closedAtIdx: index('cases_closed_at_closed_idx')
      .on(table.closedAt)
      .where(sql`status = 'closed' AND closed_at IS NOT NULL`),
    dueDateIdx: index('cases_due_date_idx')
      .on(table.dueDate)
      .where(sql`due_date IS NOT NULL`),
    // § partial unique index — เฉพาะ row ที่มี tracking_code (เคสใหม่); null (เคสเก่า) ไม่นับซ้ำ
    trackingCodeIdx: uniqueIndex('cases_tracking_code_idx')
      .on(table.trackingCode)
      .where(sql`tracking_code IS NOT NULL`),
    // § partial unique index — เฉพาะ row นำเข้าที่มี source_key; retry แบบ idempotent
    // ใช้ ON CONFLICT DO NOTHING แล้ว reconcile ยอด (รูปแบบเดียวกับ trackingCodeIdx)
    sourceKeyIdx: uniqueIndex('cases_source_key_idx')
      .on(table.sourceKey)
      .where(sql`source_key IS NOT NULL`),
    importBatchIdx: index('cases_import_batch_id_idx').on(table.importBatchId),
    historicalIdx: index('cases_is_historical_idx').on(table.isHistorical),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Case Updates (timeline: รับเรื่อง/มอบหมาย/ดำเนินการ/เสร็จ/ปิดเรื่อง)
// ────────────────────────────────────────────────────────────────────────────

export const caseUpdates = pgTable(
  'case_updates',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    caseId: text('case_id').notNull(), // FK cases.id
    userId: text('user_id').notNull(), // FK users.id (ผู้อัปเดต)

    updateType: updateTypeEnum('update_type').notNull(),

    oldValue: text('old_value'),
    newValue: text('new_value'),
    comment: text('comment'),
    attachments: jsonb('attachments'), // JSON array

    /**
     * ประชาชนเห็นได้หรือไม่ — default false (privacy by default)
     *
     * § เดิม default true ทำให้ทุก code path ที่ insert โดยไม่ระบุค่านี้กลายเป็น
     * "เผยแพร่สู่สาธารณะ" โดยอัตโนมัติ ซึ่งเป็นทิศทางที่ผิดสำหรับข้อมูลที่แก้คืนไม่ได้
     * — GET /api/cases/[id] เป็น endpoint สาธารณะที่ใครมีเลขติดตามก็เรียกได้
     *
     * ตอนนี้ call site ต้องระบุ true เองอย่างตั้งใจ (ปัจจุบันมีที่เดียวคือ
     * status_change ซึ่งผู้แจ้งควรได้รู้ว่าเรื่องถึงขั้นไหนแล้ว)
     */
    isPublic: boolean('is_public').notNull().default(false),
  },
  (table) => ({
    caseIdx: index('case_updates_case_id_idx').on(table.caseId),
    userIdx: index('case_updates_user_id_idx').on(table.userId),
    createdAtIdx: index('case_updates_created_at_idx').on(table.createdAt),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Import Batches + Legacy Responsible Map (นำเข้าทะเบียน Excel ย้อนหลัง)
// import_batches หนึ่งแถวต่อการ apply หนึ่ง workbook — sourceSha256 unique กันรันซ้ำ
// legacy_responsible_map ตัดสินโดยคน: ค่าดิบคอลัมน์ผู้รับผิดชอบ → department/staff
// แถวที่ยังไม่มี map ค้าง write_gate blocked ใน staging ต่อไป ไม่เข้า DB
// ────────────────────────────────────────────────────────────────────────────

export const importBatches = pgTable(
  'import_batches',
  {
    id: text('id').primaryKey(), // UUID v7
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    sourceSha256: text('source_sha256').notNull().unique(), // workbook hash จาก manifest
    fileName: text('file_name').notNull(),
    rowCount: integer('row_count').notNull(), // records ใน staging
    importedCount: integer('imported_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0), // sourceKey ซ้ำ (retry)
    operatorUserId: text('operator_user_id').notNull(), // staff ผู้สั่ง apply
    notes: text('notes'), // JSON: { resolutions, masterSha256, ... }
  },
  (table) => ({
    sourceSha256Idx: uniqueIndex('import_batches_source_sha256_idx').on(table.sourceSha256),
  })
);

export const legacyResponsibleMap = pgTable(
  'legacy_responsible_map',
  {
    raw: text('raw').primaryKey(), // ค่าดิบคอลัมน์ผู้รับผิดชอบ (normalized)
    departmentId: text('department_id'), // FK departments.id
    assignedTo: text('assigned_to'), // FK users.id (officer) — nullable
    // § ปิดใช้แทนการลบ — แถว inactive ถือว่ายังไม่ตัดสิน dry-run ค้าง blocked ต่อไป
    isActive: boolean('is_active').notNull().default(true),
    decidedBy: text('decided_by').notNull(), // staff ผู้ตัดสิน
    decidedAt: timestamp('decided_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    departmentIdx: index('legacy_responsible_map_department_id_idx').on(table.departmentId),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Audit Logs (การตรวจสอบ: ทุกการเข้าถึง sensitive data — PDPA compliance)
// ────────────────────────────────────────────────────────────────────────────

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),

    userId: text('user_id'), // FK users.id (nullable สำหรับ system events)
    action: text('action').notNull(), // 'view_case', 'update_case', 'export_data', etc
    resource: text('resource').notNull(), // 'cases', 'users', 'departments'
    resourceId: text('resource_id'), // FK ตาม resource

    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata'), // JSON: { changes, reason, etc }
  },
  (table) => ({
    userIdx: index('audit_logs_user_id_idx').on(table.userId),
    actionIdx: index('audit_logs_action_idx').on(table.action),
    resourceIdx: index('audit_logs_resource_idx').on(table.resource),
    createdAtIdx: index('audit_logs_created_at_idx').on(table.createdAt),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Consent Records (ความยินยอม PDPA: เก็บหลักฐานการยินยอม/ถอน)
// ────────────────────────────────────────────────────────────────────────────

export const consentRecords = pgTable(
  'consent_records',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),

    userId: text('user_id').notNull(), // FK users.id
    consentType: text('consent_type').notNull(), // 'data_collection', 'data_sharing', 'marketing'
    version: text('version').notNull(), // "1.0" (PDPA policy version)

    isGranted: boolean('is_granted').notNull(),
    grantedAt: timestamp('granted_at', { mode: 'date' }),
    revokedAt: timestamp('revoked_at', { mode: 'date' }),

    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata'),
  },
  (table) => ({
    userIdx: index('consent_records_user_id_idx').on(table.userId),
    typeIdx: index('consent_records_consent_type_idx').on(table.consentType),
  })
);

export const caseFeedback = pgTable(
  'case_feedback',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    // § เคสละ 1 ครั้ง (unique) — ตอบแล้วแก้ไม่ได้ ให้แล้วให้เลย
    caseId: text('case_id')
      .notNull()
      .unique()
      .references(() => cases.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(), // 1-5 (validate ที่ service)
    comment: text('comment'),
  },
  (table) => ({
    caseIdx: index('case_feedback_case_id_idx').on(table.caseId),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Deduplication Hashes (ป้องกันซ้ำซ้อน: HMAC-SHA256 ของ CID+title+description)
// ────────────────────────────────────────────────────────────────────────────

export const dedupHashes = pgTable(
  'dedup_hashes',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),

    hash: text('hash').notNull().unique(), // HMAC-SHA256 hex
    caseId: text('case_id').notNull(), // FK cases.id

    expiresAt: timestamp('expires_at', { mode: 'date' }).notNull(), // 7 วัน
  },
  (table) => ({
    // § hash มี UNIQUE constraint อยู่แล้ว — index ซ้ำถูก drop ใน 0043
    expiresAtIdx: index('dedup_hashes_expires_at_idx').on(table.expiresAt),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Case Stats Daily (materialized view simulation: สถิติรายวัน — refresh ทุก 00:00)
// ────────────────────────────────────────────────────────────────────────────

export const caseStatsDaily = pgTable(
  'case_stats_daily',
  {
    id: text('id').primaryKey(),
    date: date('date').notNull().unique(), // YYYY-MM-DD (ISO 8601)

    totalReceived: integer('total_received').notNull().default(0),
    totalClosed: integer('total_closed').notNull().default(0),
    totalRejected: integer('total_rejected').notNull().default(0),
    totalInProgress: integer('total_in_progress').notNull().default(0),

    avgResolutionDays: integer('avg_resolution_days'), // average (closedAt - createdAt) in days

    byDepartment: jsonb('by_department'), // JSON: { [deptId]: count }
    byCategory: jsonb('by_category'), // JSON: { [catId]: count }

    metadata: jsonb('metadata'), // JSON: { refreshedAt, dataSource, etc }
  },
);

// ────────────────────────────────────────────────────────────────────────────
// § LINE Chat (LINE Messaging API — live chat + agent/human handoff)
// ────────────────────────────────────────────────────────────────────────────

export const lineUsers = pgTable(
  'line_users',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    displayName: text('display_name'),
    pictureUrl: text('picture_url'),

    lineUserIdHash: text('line_user_id_hash').notNull(),
    lineUserIdEnc: text('line_user_id_enc').notNull(),
    lineUserIdHashV: integer('line_user_id_hash_v').notNull().default(1),

    linkedUserId: text('linked_user_id'),
    botState: jsonb('bot_state'),
    lastMessageAt: timestamp('last_message_at', { mode: 'date' }),
    metadata: jsonb('metadata'),
  },
  (table) => ({
    lineUserIdHashIdx: uniqueIndex('line_users_line_user_id_hash_idx').on(table.lineUserIdHash),
    linkedUserIdx: index('line_users_linked_user_id_idx').on(table.linkedUserId),
  })
);

// § ประวัติ follow/unfollow ต่อผู้ใช้ — refollowCount คำนวณจากแถว follow ไม่เก็บตัวเลขซ้ำ
// webhookEventId unique กัน LINE ส่ง event เดิมซ้ำหลัง Redis dedup TTL หมด
export const lineFriendEvents = pgTable(
  'line_friend_events',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    lineUserId: text('line_user_id')
      .notNull()
      .references(() => lineUsers.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    webhookEventId: text('webhook_event_id').notNull(),
  },
  (table) => ({
    webhookEventIdx: uniqueIndex('line_friend_events_webhook_event_id_idx').on(table.webhookEventId),
    lineUserIdx: index('line_friend_events_line_user_id_idx').on(table.lineUserId),
    eventCheck: check('line_friend_events_event_check', sql`${table.event} IN ('follow', 'unfollow')`),
  })
);

// § durability queue สำหรับ EVENT ที่ยัง commit effects ไม่เสร็จ — เก็บ raw userId เป็น hash เท่านั้น
// (payload ที่ jsonb เก็บจึงต้องแทนที่ source.userId ด้วย hash ก่อน insert)
export const lineWebhookEvents = pgTable(
  'line_webhook_events',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
    dedupKey: text('dedup_key').notNull().unique(),
    eventType: text('event_type').notNull(),
    lineUserIdHash: text('line_user_id_hash').notNull(),
    // § LINE ส่ง timestamp เป็น Unix milliseconds (13 ตัว) — integer(int4) รับไม่ไหว
    eventTimestamp: bigint('event_timestamp', { mode: 'number' }).notNull(),
    replyToken: text('reply_token'),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull().default('pending'),
    effectsCommittedAt: timestamp('effects_committed_at', { mode: 'date' }),
    pendingReplies: jsonb('pending_replies'),
    // § แยกสถานะการส่ง reply ออกจาก effects — 'none'=ไม่มี reply, 'pending'=รอส่ง,
    //   'expired'=token ใช้ไม่ได้แล้ว (terminal) กัน cron รีสตาร์ทแล้วส่งซ้ำไม่จบ
    replyState: text('reply_state', { enum: ['pending', 'none', 'expired', 'auth_failed', 'ambiguous'] }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    leaseUntil: timestamp('lease_until', { mode: 'date' }),
    // § § lease owner กัน worker เก่าที่ lease หมดแล้วกลับมา markDone/reclaim ของคนอื่น
    leaseOwner: text('lease_owner'),
  },
  (table) => ({
    eventTypeCheck: check('line_webhook_events_event_type_check',
      sql`${table.eventType} IN ('message', 'follow', 'unfollow', 'postback')`),
    statusCheck: check('line_webhook_events_status_check',
      sql`${table.status} IN ('pending', 'processing', 'done', 'failed')`),
    // § ตรงกับ CHECK ใน migration 0042 — ประกาศใน schema ด้วย ไม่งั้น snapshot/diff เพี้ยน (ข้อ 13)
    replyStateCheck: check('line_webhook_events_reply_state_check',
      sql`${table.replyState} IN ('pending', 'none', 'expired', 'auth_failed', 'ambiguous')`),
    // § กัน worker สองตัวเลือก event เดียวกัน / กัน event เก่าของ user เดียวข้าม event ใหม่
    pendingByUserIdx: index('line_webhook_events_pending_by_user_idx')
      .on(table.lineUserIdHash, table.eventTimestamp, table.id)
      .where(sql`status IN ('pending', 'processing')`),
    leaseIdx: index('line_webhook_events_lease_idx')
      .on(table.leaseUntil, table.createdAt)
      .where(sql`status = 'processing'`),
  })
);

export const chatConversations = pgTable(
  'chat_conversations',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    lineUserIdHash: text('line_user_id_hash').notNull(),
    mode: conversationModeEnum().notNull().default('bot_active'),

    assignedAdminId: text('assigned_admin_id'),
    assignedAt: timestamp('assigned_at', { mode: 'date' }),
    linkedCaseId: text('linked_case_id'),

    unreadAdmin: integer('unread_admin').notNull().default(0),
    lastMessageText: text('last_message_text'),
    lastMessageAt: timestamp('last_message_at', { mode: 'date' }),
    lastMessageSender: chatSenderEnum('last_message_sender'),

    resolvedAt: timestamp('resolved_at', { mode: 'date' }),
    adminNote: text('admin_note'),
    adminNoteUpdatedAt: timestamp('admin_note_updated_at', { mode: 'date' }),
    adminNoteUpdatedBy: text('admin_note_updated_by'),
    metadata: jsonb('metadata'),
  },
  (table) => ({
    lineUserIdHashIdx: uniqueIndex('chat_conversations_line_user_id_hash_idx').on(table.lineUserIdHash),
    modeIdx: index('chat_conversations_mode_idx').on(table.mode),
    assignedAdminIdx: index('chat_conversations_assigned_admin_id_idx').on(table.assignedAdminId),
    lastMessageAtIdx: index('chat_conversations_last_message_at_idx').on(table.lastMessageAt),
  })
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),

    conversationId: text('conversation_id').notNull(),
    sender: chatSenderEnum().notNull(),
    messageType: chatMessageTypeEnum('message_type').notNull().default('text'),

    textContent: text('text_content'),
    mediaUrl: text('media_url'),
    // § แหล่งความจริงของที่อยู่ไฟล์ (null = แถวก่อน migration หรือข้อความล้วน)
    // mediaUrl ยังถูกเขียนคู่กันไปก่อน — T4 จะเลิกเขียนหลัง cutover
    storageKey: text('storage_key'),
    flexPayload: jsonb('flex_payload'),
    locationData: jsonb('location_data'),

    lineMessageId: text('line_message_id'),
    adminUserId: text('admin_user_id'),
    clientTempId: text('client_temp_id'),
    metadata: jsonb('metadata'),
  },
  (table) => ({
    conversationIdx: index('chat_messages_conversation_id_idx').on(table.conversationId),
    createdAtIdx: index('chat_messages_created_at_idx').on(table.createdAt),
    lineMessageIdIdx: index('chat_messages_line_message_id_idx').on(table.lineMessageId),
    // § กัน redelivery แทรกซ้ำหลัง crash (find+insert แบบ check-then-act เดี่ยวๆ ไม่พอ)
    // partial unique: แถวบอท/แอดมินที่ line_message_id เป็น null ไม่โดนบังคับ
    lineMessageIdUid: uniqueIndex('chat_messages_line_message_id_uid_idx')
      .on(table.lineMessageId)
      .where(sql`line_message_id is not null`),
    clientTempIdIdx: uniqueIndex('chat_messages_client_temp_id_idx')
      .on(table.clientTempId)
      .where(sql`client_temp_id is not null`),
  })
);

export const chatFaq = pgTable(
  'chat_faq',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    question: text('question').notNull(),
    answer: text('answer').notNull(),
    keywords: jsonb('keywords').notNull(),
    categoryId: text('category_id'),
    isActive: boolean('is_active').notNull().default(true),
    hitCount: integer('hit_count').notNull().default(0),
    priority: integer('priority').notNull().default(0),
  },
  (table) => ({
    activeIdx: index('chat_faq_is_active_idx').on(table.isActive),
  })
);

export const chatSettings = pgTable(
  'chat_settings',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    key: text('key').notNull().unique(),
    value: jsonb('value').notNull(),
    description: text('description'),
  },
  (table) => ({
    keyIdx: uniqueIndex('chat_settings_key_idx').on(table.key),
  })
);

export const chatCsatResponses = pgTable(
  'chat_csat_responses',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),

    conversationId: text('conversation_id')
      .notNull()
      .references(() => chatConversations.id, { onDelete: 'cascade' }),
    // § รอบปิดที่โหวต — ห้อง reuse ได้ คะแนนจึง unique ต่อ (ห้อง, รอบปิด) ไม่ใช่ต่อห้อง
    // null สำหรับแถวเก่าก่อนมีคอลัมน์ (null ไม่ชนกันเอง)
    resolvedAt: timestamp('resolved_at', { mode: 'date' }),
    score: integer('score').notNull(),
  },
  (table) => ({
    // § unique/CHECK/FK ตรงกับ migration 0024+0027 เป๊ะ (constraint สร้าง backing index ให้เอง)
    // ไม่เช่นนั้น generate ครั้งหน้าจะออก index ซ้ำและพยายาม drop FK/CHECK
    cycleUid: unique('chat_csat_responses_cycle_uid').on(table.conversationId, table.resolvedAt),
    scoreCheck: check('chat_csat_responses_score_check', sql`"score" BETWEEN 1 AND 5`),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § System Settings (ตั้งค่ากลางทั้งระบบ: key คู่ value ชุดปิดตายผ่าน zod)
// รูปเดียวกับ chatSettings ด้านบน ต่างแค่ key อยู่ใน allowlist ของ system module
// ────────────────────────────────────────────────────────────────────────────

export const systemSettings = pgTable(
  'system_settings',
  {
    id: text('id').primaryKey(), // UUID v7
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    key: text('key').notNull().unique(),
    value: jsonb('value').notNull(),
    description: text('description'),
  },
  (table) => ({
    keyIdx: uniqueIndex('system_settings_key_idx').on(table.key),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § API Connections (ปลายทางเชื่อมต่อภายนอก: เก็บแค่ endpoint กับสถานะ)
// ห้ามเก็บ secret ดิบทุกกรณี secret อยู่ใน env ต่อไป provider กับ status เป็นค่าปิดตาย
// ────────────────────────────────────────────────────────────────────────────

export const apiConnections = pgTable(
  'api_connections',
  {
    id: text('id').primaryKey(), // UUID v7
    createdAt: timestamp('created_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' })
      .notNull()
      .defaultNow(),
    provider: text('provider').notNull().unique(), // line s3 smtp เท่านั้น
    endpoint: text('endpoint').notNull(), // ไม่มี secret ปน
    status: text('status').notNull().default('unknown'), // unknown connected degraded down
    lastCheckedAt: timestamp('last_checked_at', { mode: 'date' }),
    metadata: jsonb('metadata'),
  },
  (table) => ({
    providerIdx: uniqueIndex('api_connections_provider_idx').on(table.provider),
  })
);

export const chatCannedResponses = pgTable(
  'chat_canned_responses',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    title: text('title').notNull(),
    shortcut: text('shortcut'),
    content: text('content').notNull(),
    category: text('category').notNull().default('info'),
    usageCount: integer('usage_count').notNull().default(0),
    createdBy: text('created_by'),
    isActive: boolean('is_active').notNull().default(true),
  },
  (table) => ({
    shortcutIdx: uniqueIndex('chat_canned_responses_shortcut_idx')
      .on(table.shortcut)
      .where(sql`shortcut is not null`),
    activeIdx: index('chat_canned_responses_is_active_idx').on(table.isActive),
  })
);

export const chatAdminPrefs = pgTable(
  'chat_admin_prefs',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    adminUserId: text('admin_user_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    pinned: boolean('pinned').notNull().default(false),
    muted: boolean('muted').notNull().default(false),
  },
  (table) => ({
    adminConvIdx: uniqueIndex('chat_admin_prefs_admin_conv_idx').on(
      table.adminUserId,
      table.conversationId,
    ),
    conversationIdx: index('chat_admin_prefs_conversation_id_idx').on(table.conversationId),
  })
);

// § color เก็บเป็น token variant key (accent/gold/success/warning/danger/muted)
// ไม่เก็บ hex — บังคับให้ tag ทุกอันอยู่ในพาเลตของระบบและรองรับ dark mode ฟรี
export const chatTags = pgTable(
  'chat_tags',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),

    name: text('name').notNull().unique(),
    color: text('color').notNull().default('accent'),
  },
  (table) => ({
    nameIdx: uniqueIndex('chat_tags_name_idx').on(table.name),
  })
);

export const chatConversationTags = pgTable(
  'chat_conversation_tags',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),

    conversationId: text('conversation_id').notNull(),
    tagId: text('tag_id').notNull(),
  },
  (table) => ({
    convTagIdx: uniqueIndex('chat_conversation_tags_conv_tag_idx').on(
      table.conversationId,
      table.tagId,
    ),
    tagIdx: index('chat_conversation_tags_tag_id_idx').on(table.tagId),
  })
);

// ────────────────────────────────────────────────────────────────────────────
// § Chatbot Management (intent engine, reply objects, broadcast, rich menus)
// ────────────────────────────────────────────────────────────────────────────

/** ประเภท reply object — tuple ต้นทางเดียวที่ reply-object-validation.ts ทุกที่ derive จากที่นี่ */
export const replyObjectTypeEnum = pgEnum('reply_object_type', [...REPLY_OBJECT_TYPES]);

export const matchTypeEnum = pgEnum('match_type', [
  'exact',
  'starts_with',
  'contains',
  'regex',
]);

export const intentReplyTypeEnum = pgEnum('intent_reply_type', [
  'text',
  'reply_object',
]);

export const broadcastStatusEnum = pgEnum('broadcast_status', [
  'draft',
  'scheduled',
  'sending',
  'sent',
  'failed',
  'cancelled',
]);

export const richMenuStatusEnum = pgEnum('rich_menu_status', [
  'draft',
  'active',
  'inactive',
]);

export const mediaCategoryEnum = pgEnum('media_category', [
  'rich_menu',
  'image_message',
  'general',
]);

export const chatReplyObjects = pgTable(
  'chat_reply_objects',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    objectId: text('object_id').notNull().unique(),
    name: text('name'),
    category: text('category'),
    objectType: replyObjectTypeEnum('object_type').notNull(),
    payload: jsonb('payload').notNull(),
    altText: text('alt_text'),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: text('created_by'),
  },
  (table) => ({
    objectIdIdx: uniqueIndex('chat_reply_objects_object_id_idx').on(table.objectId),
    activeIdx: index('chat_reply_objects_is_active_idx').on(table.isActive),
  })
);

export const chatIntents = pgTable(
  'chat_intents',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    name: text('name').notNull().unique(),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
  },
  (table) => ({
    nameIdx: uniqueIndex('chat_intents_name_idx').on(table.name),
    activeIdx: index('chat_intents_is_active_idx').on(table.isActive),
  })
);

export const chatIntentKeywords = pgTable(
  'chat_intent_keywords',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),

    intentId: text('intent_id')
      .notNull()
      .references(() => chatIntents.id, { onDelete: 'cascade' }),
    keyword: text('keyword').notNull(),
    matchType: matchTypeEnum('match_type').notNull().default('contains'),
  },
  (table) => ({
    intentIdx: index('chat_intent_keywords_intent_id_idx').on(table.intentId),
  })
);

export const chatIntentResponses = pgTable(
  'chat_intent_responses',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),

    intentId: text('intent_id')
      .notNull()
      .references(() => chatIntents.id, { onDelete: 'cascade' }),
    replyType: intentReplyTypeEnum('reply_type').notNull().default('text'),
    textContent: text('text_content'),
    replyObjectId: text('reply_object_id').references(() => chatReplyObjects.id, {
      onDelete: 'set null',
    }),
    displayOrder: integer('display_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
  },
  (table) => ({
    intentIdx: index('chat_intent_responses_intent_id_idx').on(table.intentId),
    replyObjectIdx: index('chat_intent_responses_reply_object_id_idx').on(table.replyObjectId),
  })
);

export const chatBroadcasts = pgTable(
  'chat_broadcasts',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    content: jsonb('content').notNull(),
    title: text('title'),
    status: broadcastStatusEnum().notNull().default('draft'),
    // § target เป็น JSON discriminated union (all | line_user_ids ของ PK ภายใน) เดิมเป็น text 'all'
    target: jsonb('target').$type<BroadcastTarget>().notNull().default({ kind: 'all' }),
    scheduledAt: timestamp('scheduled_at', { mode: 'date' }),
    sentAt: timestamp('sent_at', { mode: 'date' }),
    totalRecipients: integer('total_recipients').notNull().default(0),
    successCount: integer('success_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    createdBy: text('created_by'),
    errorMessage: text('error_message'),
    // § leaseOwner ระบุ worker ที่อ้างสิทธิ์แถว — terminal write ต้องตรวจ owner ตัวเดิม
    //   เพื่อไม่ให้ worker เก่าที่ถูก requeue แล้วเขียนทับผลของ worker ใหม่
    leaseOwner: text('lease_owner'),
  },
  (table) => ({
    statusIdx: index('chat_broadcasts_status_idx').on(table.status),
    scheduledAtIdx: index('chat_broadcasts_scheduled_at_idx').on(table.scheduledAt),
  })
);

// § ผู้รับชุดที่ล้มครบ retry — เก็บเฉพาะ SHA-256 hash ของ raw LINE id ห้ามเก็บ raw id (สอดคล้อง T5)
export const chatBroadcastFailedRecipients = pgTable(
  'chat_broadcast_failed_recipients',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
    broadcastId: text('broadcast_id')
      .notNull()
      .references(() => chatBroadcasts.id, { onDelete: 'cascade' }),
    recipientHash: text('recipient_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
  },
  (table) => ({
    broadcastRecipientUnique: unique('chat_broadcast_failed_recipients_broadcast_recipient_uid').on(
      table.broadcastId,
      table.recipientHash
    ),
    broadcastIdx: index('chat_broadcast_failed_recipients_broadcast_id_idx').on(table.broadcastId),
  })
);

// § durable outbox — ต้อง insert ใน tx เดียวกับเรื่องเพื่อให้ rollback/replay ไม่ส่งแจ้งเตือนซ้ำ
export const caseNotifications = pgTable(
  'case_notifications',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
    caseId: text('case_id').notNull().references(() => cases.id, { onDelete: 'cascade' }),
    trackingCode: text('tracking_code').notNull(),
    title: text('title').notNull(),
    categoryName: text('category_name').notNull(),
    channel: text('channel').notNull(),
    location: text('location'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    // § ช่องทาง notify ที่ส่งสำเร็จแล้ว — retry ข้ามช่องเหล่านี้ กันส่งซ้ำช่องทางที่ sent (ข้อ 1)
    sentChannels: jsonb('sent_channels').$type<StoredSettlements>().notNull().default([]),
    // § lease/รอบลองใหม่ — worker ที่หยุดกลางรอบทิ้ง 'sending' ไว้ รอบถัดไป re-claim เมื่อ lease หมด
    leaseOwner: text('lease_owner'),
    claimedUntil: timestamp('claimed_until', { mode: 'date' }),
    nextAttemptAt: timestamp('next_attempt_at', { mode: 'date' }),
  },
  (table) => ({
    caseUnique: unique('case_notifications_case_uid').on(table.caseId),
    statusIdx: index('case_notifications_status_idx').on(table.status),
    // § due index รองรับการ re-claim งานที่ครบ nextAttemptAt (ล้มเหลวชั่วคราวแล้วรอ retry)
    dueIdx: index('case_notifications_due_idx').on(table.status, table.nextAttemptAt),
  })
);

// § #304 durable outbox แจ้งเปลี่ยนสถานะให้ประชาชนทาง LINE — 1 transition = 1 แถว (ไม่มี unique(case_id))
//   ต่างจาก case_notifications ที่เป็นแจ้งเรื่องใหม่ (1 เรื่อง 1 แถว); retryKey ส่งเป็น X-Line-Retry-Key ให้ LINE กันส่งซ้ำ
export const caseStatusNotifications = pgTable(
  'case_status_notifications',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
    caseId: text('case_id').notNull().references(() => cases.id, { onDelete: 'cascade' }),
    status: caseStatusEnum('status').notNull(),
    deliveryStatus: text('delivery_status').notNull().default('pending'),
    retryKey: text('retry_key').notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    leaseOwner: text('lease_owner'),
    claimedUntil: timestamp('claimed_until', { mode: 'date' }),
    nextAttemptAt: timestamp('next_attempt_at', { mode: 'date' }),
  },
  (table) => ({
    retryKeyUnique: unique('case_status_notifications_retry_key_uid').on(table.retryKey),
    dueIdx: index('case_status_notifications_due_idx').on(table.deliveryStatus, table.nextAttemptAt),
    caseIdx: index('case_status_notifications_case_idx').on(table.caseId),
  })
);

// § checkpoint ต่อชุด multicast — เก็บสมาชิก/retry key ตอนเตรียมส่ง จะได้ไม่คำนวณใหม่ตอน recovery
//   (raw id เก็บในรูป encrypt เหมือน line_users — ห้ามลง DB เป็น plaintext)
export const chatBroadcastBatches = pgTable(
  'chat_broadcast_batches',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
    broadcastId: text('broadcast_id').notNull().references(() => chatBroadcasts.id, { onDelete: 'cascade' }),
    batchIndex: integer('batch_index').notNull(),
    recipientIds: jsonb('recipient_ids').$type<string[]>(),
    recipientHashes: jsonb('recipient_hashes').$type<string[]>().notNull(),
    retryKey: text('retry_key').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { mode: 'date' }),
    lastError: text('last_error'),
    // § จำนวนผู้รับที่ส่งจริงของ batch accepted — เดิมเก็บใน Map ของ worker resume แล้วหาย (ข้อ 6)
    resolvedCount: integer('resolved_count'),
    // § F-001: เวลาของคำขอแรก เขียนครั้งเดียวตอน marker ก่อนยิง — TTL ของ retry key ต้องนับจากนี่เท่านั้น
    //   (updatedAt ถูกเขียนทับโดย defer/failed/accepted ทำให้ TTL นับช้ากว่าความจริง)
    firstAttemptAt: timestamp('first_attempt_at', { mode: 'date' }),
    // § F-005: hash ของ subset ที่ส่งจริงตามตำแหน่ง (ordered) เขียนครั้งแรกพร้อม marker
    //   รอบกู้ต้องเทียบ fingerprint นี้เป๊ะทุกตำแหน่งก่อน replay — จำนวนเท่ากันแต่คนละคนต้องไม่ผ่าน
    resolvedFingerprint: jsonb('resolved_fingerprint').$type<string[]>(),
  },
  (table) => ({
    broadcastBatchUnique: unique('chat_broadcast_batches_broadcast_batch_uid').on(table.broadcastId, table.batchIndex),
    broadcastIdx: index('chat_broadcast_batches_broadcast_id_idx').on(table.broadcastId),
    dueIdx: index('chat_broadcast_batches_due_idx').on(table.status, table.nextAttemptAt),
  })
);

export const richMenus = pgTable(
  'rich_menus',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    name: text('name').notNull(),
    chatBarText: text('chat_bar_text').notNull().default('เมนู'),
    config: jsonb('config').notNull(),
    lineRichMenuId: text('line_rich_menu_id').unique(),
    imageUrl: text('image_url'),
    status: richMenuStatusEnum().notNull().default('draft'),
    displayMode: text('display_mode').notNull().default('ALWAYS'),
    syncStatus: text('sync_status').notNull().default('pending'),
    lastSyncError: text('last_sync_error'),
    createdBy: text('created_by'),
    // § แสดงเมนูตามเวลา (J1) — null คู่ = manual (พฤติกรรมเดิม) มีค่าคือให้ cron tick จัดการ
    displayStartAt: timestamp('display_start_at', { mode: 'date' }),
    displayEndAt: timestamp('display_end_at', { mode: 'date' }),
  },
  (table) => ({
    statusIdx: index('rich_menus_status_idx').on(table.status),
    lineRichMenuIdIdx: uniqueIndex('rich_menus_line_rich_menu_id_idx')
      .on(table.lineRichMenuId)
      .where(sql`line_rich_menu_id IS NOT NULL`),
  })
);

export const richMenuAliases = pgTable(
  'rich_menu_aliases',
  {
    id: text('id').primaryKey(),
    // § alias_id เปลี่ยนเป้าได้อย่างเดียว (LINE PUT) ชื่อเอง immutable — validate
    // pattern ที่ `src/lib/contracts.ts` (`isValidAliasId`) ไม่ใช่ที่ schema
    aliasId: text('alias_id').notNull().unique(),
    // § RESTRICT: เมนูที่ alias ผูกอยู่ลบไม่ได้ก่อนลบ alias (กันเมนูลอย)
    richMenuId: text('rich_menu_id')
      .notNull()
      .references(() => richMenus.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
  },
  (table) => ({
    aliasMenuIdx: index('rich_menu_aliases_menu_idx').on(table.richMenuId),
  })
);

export const mediaFiles = pgTable(
  'media_files',
  {
    id: text('id').primaryKey(),
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),

    url: text('url').notNull(),
    // § แหล่งความจริงของที่อยู่ไฟล์ — url ยัง NOT NULL และเป็น fallback ของแถวก่อน backfill
    // ตอนนี้เขียนทั้งคู่; การปลด url เป็น nullable เป็นงานของ T4 (หลัง cutover + rollback window)
    storageKey: text('storage_key'),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    category: mediaCategoryEnum().notNull().default('general'),
    uploadedBy: text('uploaded_by'),
  },
  (table) => ({
    categoryIdx: index('media_files_category_idx').on(table.category),
    uploadedByIdx: index('media_files_uploaded_by_idx').on(table.uploadedBy),
  })
);

export const tierRoles = pgTable('tier_roles', {
  // § tier คือ 1 ใน 4 คีย์คงที่ (staff/case_supervisor/admin/superadmin) — ไม่ใช่บทบาทใหม่
  // สร้างบทบาทใหม่ยังต้องแก้ pgEnum (deploy) ข้อจำกัดนี้บันทึกใน PRD Phase 3
  tier: text('tier').primaryKey(),
  roles: text('roles').array().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),
});
// ────────────────────────────────────────────────────────────────────────────
// § Queue Bookings (จองคิวนัดช่าง — P2-03)
// ช่องทางประชาชนจองวัน/ช่วงเวลาให้ช่าง อบต. เข้าดูหน้างาน หรือติดต่อราชการ อบต. (P2-03)
// ────────────────────────────────────────────────────────────────────────────

export const queueCategoryEnum = pgEnum('queue_category', ALL_QUEUE_CATEGORIES);

export const queueBookingStatusEnum = pgEnum('queue_booking_status', ALL_QUEUE_BOOKING_STATUSES);

export const queueBookings = pgTable(
  'queue_bookings',
  {
    id: text('id').primaryKey(), // UUID v7 (generateId)
    createdAt: timestamp('created_at', { mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).notNull().defaultNow(),

    fullName: text('full_name').notNull(),
    phoneNumber: text('phone_number').notNull(), // ช่องทางติดต่อกลับ — บังคับ
    category: queueCategoryEnum('category').notNull().default('technician'),
    serviceType: text('service_type').notNull(), // ประเภทงานหรือเรื่องที่ติดต่อ
    note: text('note'), // รายละเอียดเพิ่มเติมจากผู้จอง
    villageId: text('village_id'), // หมู่บ้านสำหรับงานช่างลงพื้นที่ (FK villages.id)

    // § เก็บเป็น date (YYYY-MM-DD) ไม่ใช่ timestamp — คิวนัดอ้าง "วัน" ปฏิทินไทย
    // ไม่มีประเด็น timezone; slot แยกเป็นคอลัมน์ข้อความตาม QUEUE_SLOT_IDS
    bookingDate: date('booking_date').notNull(),
    slot: text('slot').notNull(),

    status: queueBookingStatusEnum().notNull().default('booked'),
    adminNote: text('admin_note'), // โน้ตภายในของเจ้าหน้าที่

    // § ข้อมูลแจ้งเตือน LINE แบบ pseudonymized ตาม PDPA
    lineUserIdHash: text('line_user_id_hash'),
    lineUserIdEnc: text('line_user_id_enc'),
    // § F-014: outbox — 'pending'=รอส่ง, 'sending'=worker กำลังส่ง, 'sent'/'failed'=terminal
    //   POST path ส่งทันทีและเขียนผล; แถวที่ค้าง pending/sending เกิน stale window ให้ cron รับช่วง
    lineNotificationStatus: text('line_notification_status'),
    lineNotificationAt: timestamp('line_notification_at', { mode: 'date' }),
    // § F-014: จำนวนครั้งที่ cron พยายามส่ง — ครบเพดานแล้วปิดเป็น failed ไม่วนไม่จบ
    lineNotificationAttempts: integer('line_notification_attempts').notNull().default(0),
  },
  (table) => ({
    dateIdx: index('queue_bookings_booking_date_idx').on(table.bookingDate),
    statusIdx: index('queue_bookings_status_idx').on(table.status),
    categoryIdx: index('queue_bookings_category_idx').on(table.category),
    // § กันจองซ้ำช่วงเดียวกันระดับ DB แยกตามหมวดหมู่ (หนึ่งหมวดหนึ่งช่วงรับหนึ่งคิว)
    // ยกเว้นคิวที่ยกเลิกแล้วให้จองทับได้ จึงต้องเป็น partial unique index
    slotTakenIdx: uniqueIndex('queue_bookings_date_slot_category_idx')
      .on(table.category, table.bookingDate, table.slot)
      .where(sql`status <> 'cancelled'`),
  })
);
