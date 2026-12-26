import { createHash } from 'node:crypto';

/**
 * § ตัดสินว่า catalog ของฐานปลายทางตรงกับที่โค้ดพึ่งหรือไม่ — pure function ไม่แตะ DB
 *   เพื่อให้ fixture ที่ "ชื่อถูกแต่ type ผิด", "อยู่ schema อื่น", "ledger เก่ากว่า 0046" ทดสอบได้
 */

export interface CatalogColumn {
  schema: string;
  table: string;
  name: string;
  dataType: string;
  notNull: boolean;
  defaultExpr: string | null;
}

export interface CatalogIndex {
  schema: string;
  table: string;
  name: string;
  definition: string;
  /** เก็บภาพโครงสร้างล่าสุดที่ตรงกับนิยาม — pg_indexes ไม่รายงานค่านี้ */
  valid?: boolean;
}

export interface CatalogConstraint {
  schema: string;
  table: string;
  name: string;
  definition: string;
  validated: boolean;
}

export interface LedgerRow {
  hash: string;
  /** created_at ของ runner ที่บันทึกแถวนี้ — undefined = ledger รุ่นเก่าไม่มีคอลัมน์, null = มีคอลัมน์แต่ค่าเป็น NULL */
  createdAt?: number | null;
}

export interface Catalog {
  columns: CatalogColumn[];
  indexes: CatalogIndex[];
  constraints: CatalogConstraint[];
  /** null = ไม่มีตาราง drizzle.__drizzle_migrations เลย */
  ledger: LedgerRow[] | null;
}

export type Expectation =
  | { kind: 'column'; table: string; name: string; dataType: string; notNull: boolean; defaultIncludes?: string }
  | { kind: 'index'; table: string; name: string; definitionIncludes: string; predicateIncludes?: string }
  | { kind: 'check'; table: string; name: string; column: string; literals: string[] };

export const TARGET_SCHEMA = 'public';

export const EXPECTATIONS: Expectation[] = [
  { kind: 'column', table: 'case_notifications', name: 'lease_owner', dataType: 'text', notNull: false },
  { kind: 'column', table: 'case_notifications', name: 'claimed_until', dataType: 'timestamp without time zone', notNull: false },
  { kind: 'column', table: 'case_notifications', name: 'next_attempt_at', dataType: 'timestamp without time zone', notNull: false },
  { kind: 'column', table: 'case_notifications', name: 'sent_channels', dataType: 'jsonb', notNull: true, defaultIncludes: "'[]'::jsonb" },
  { kind: 'index', table: 'case_notifications', name: 'case_notifications_due_idx', definitionIncludes: '(status, next_attempt_at)' },
  { kind: 'column', table: 'chat_broadcast_batches', name: 'resolved_count', dataType: 'integer', notNull: false },
  // § migration 0050 — runtime อ่านคอลัมน์นี้ตัดสิน TTL/fingerprint ของ batch; ขาด = ส่ง broadcast ล้ม
  { kind: 'column', table: 'chat_broadcast_batches', name: 'first_attempt_at', dataType: 'timestamp without time zone', notNull: false },
  { kind: 'column', table: 'chat_broadcast_batches', name: 'resolved_fingerprint', dataType: 'jsonb', notNull: false },
  // § migration 0051 — outbox worker อ่าน/เขียนคอลัมน์นี้; ขาด = cron queue-notify 500
  { kind: 'column', table: 'queue_bookings', name: 'line_notification_attempts', dataType: 'integer', notNull: true, defaultIncludes: '0' },
  // § migration 0052 — outbox แจ้งเปลี่ยนสถานะทาง LINE; ขาดตาราง/คอลัมน์นี้จะเข้า fallback ไม่มี retry (#304)
  { kind: 'column', table: 'case_status_notifications', name: 'case_id', dataType: 'text', notNull: true },
  { kind: 'column', table: 'case_status_notifications', name: 'status', dataType: 'case_status', notNull: true },
  { kind: 'column', table: 'case_status_notifications', name: 'delivery_status', dataType: 'text', notNull: true, defaultIncludes: 'pending' },
  { kind: 'column', table: 'case_status_notifications', name: 'retry_key', dataType: 'text', notNull: true },
  { kind: 'column', table: 'case_status_notifications', name: 'attempts', dataType: 'integer', notNull: true, defaultIncludes: '0' },
  { kind: 'column', table: 'case_status_notifications', name: 'lease_owner', dataType: 'text', notNull: false },
  { kind: 'column', table: 'case_status_notifications', name: 'claimed_until', dataType: 'timestamp without time zone', notNull: false },
  { kind: 'column', table: 'case_status_notifications', name: 'next_attempt_at', dataType: 'timestamp without time zone', notNull: false },
  { kind: 'column', table: 'line_webhook_events', name: 'event_timestamp', dataType: 'bigint', notNull: true },
  {
    kind: 'check',
    table: 'line_webhook_events',
    name: 'line_webhook_events_reply_state_check',
    column: 'reply_state',
    // § migration 0050 ขยาย CHECK — ต้องตรงกับ schema.ts และ DDL ปลายทาง
    literals: ['pending', 'none', 'expired', 'auth_failed', 'ambiguous'],
  },
  // § queue_bookings (0022) — คิวหมายเวลาที่ runtime พึ่ง: ตารางต้องอยู่และคอลัมน์หลักตรง type
  { kind: 'column', table: 'queue_bookings', name: 'id', dataType: 'text', notNull: true },
  { kind: 'column', table: 'queue_bookings', name: 'status', dataType: 'queue_booking_status', notNull: true, defaultIncludes: 'booked' },
  { kind: 'column', table: 'queue_bookings', name: 'category', dataType: 'queue_category', notNull: true, defaultIncludes: 'technician' },
  { kind: 'column', table: 'queue_bookings', name: 'booking_date', dataType: 'date', notNull: true },
  { kind: 'column', table: 'queue_bookings', name: 'slot', dataType: 'text', notNull: true },
  // § 0049 index สำหรับรายงานเรื่อง — query reporting พึ่ง partial index เหล่านี้
  { kind: 'index', table: 'cases', name: 'cases_closed_at_closed_idx', definitionIncludes: '(closed_at) WHERE' },
  { kind: 'index', table: 'cases', name: 'cases_due_date_idx', definitionIncludes: '(due_date) WHERE' },
  // § F-002: partial unique index ที่ขั้นบันทึกการจองพึ่งตัดสินการชนกัน — ต้องยืนยัน uniqueness + predicate
  {
    kind: 'index',
    table: 'queue_bookings',
    name: 'queue_bookings_date_slot_category_idx',
    definitionIncludes: 'UNIQUE INDEX queue_bookings_date_slot_category_idx ON public.queue_bookings USING btree (category, booking_date, slot) WHERE',
    predicateIncludes: "<> 'cancelled'",
  },
];

/**
 * § F1 marker — ปัญหาที่ต้อง reconcile ledger (created_at ใน ledger ไม่ตรงกับ when ใน journal ปัจจุบัน)
 *   ก่อนรัน migrate: journal 0022 เคยเปลี่ยน when 1791485406301 → 1792000000000 หลังเผยแพร่
 *   ledger ที่ลงด้วยค่าเดิมจึงถือ when เก่า — ตรวจ high-water จับไม่เจอ รัน migrate ซ้ำแล้ว CREATE TYPE ชน
 */
export const RECONCILE_MARKER = '[reconcile] ';

export function isLedgerReconcileProblem(problem: string): boolean {
  return problem.startsWith(RECONCILE_MARKER);
}

export function migrationHash(sqlText: string): string {
  return createHash('sha256').update(sqlText).digest('hex');
}

export type GateMode = 'migrated' | 'structure-only';

export interface GateInput {
  catalog: Catalog;
  /** tag → hash ของไฟล์ SQL ที่ runner จะบันทึกลง ledger */
  requiredMigrations: { tag: string; hash: string }[];
  /**
   * รายการ entry ทั้งไฟล์ของ _journal.json — runner เทียบ created_at ของ ledger กับ when
   * แล้ว apply ยอดที่ต่ำกว่าซ้ำ hash อย่างเดียวไม่พอ และ when ที่ไม่เพิ่มขึ้นตามลำดับก็ทำให้ข้าม/apply ซ้ำ
   */
  journal?: { tag: string; when: number }[];
  mode: GateMode;
}

export interface GateResult {
  problems: string[];
  checked: number;
  ledgerVerified: boolean;
}

function literalsOf(definition: string): string[] {
  return [...definition.matchAll(/'([^']*)'/g)].map((m) => m[1]!).sort();
}

function checkExpectation(e: Expectation, catalog: Catalog): string | null {
  const label = `${TARGET_SCHEMA}.${e.table}.${e.name}`;
  if (e.kind === 'column') {
    const col = catalog.columns.find((c) => c.schema === TARGET_SCHEMA && c.table === e.table && c.name === e.name);
    if (!col) return `${label} (column) ไม่มีใน schema ${TARGET_SCHEMA}`;
    if (col.dataType !== e.dataType) return `${label} type เป็น ${col.dataType} ต้องเป็น ${e.dataType}`;
    if (col.notNull !== e.notNull) return `${label} nullability เป็น ${col.notNull ? 'NOT NULL' : 'NULL'} ต้องเป็น ${e.notNull ? 'NOT NULL' : 'NULL'}`;
    if (e.defaultIncludes && !(col.defaultExpr ?? '').includes(e.defaultIncludes)) {
      return `${label} default เป็น ${col.defaultExpr ?? '(ไม่มี)'} ต้องมี ${e.defaultIncludes}`;
    }
    return null;
  }
  if (e.kind === 'index') {
    const idx = catalog.indexes.find((i) => i.schema === TARGET_SCHEMA && i.table === e.table && i.name === e.name);
    if (!idx) return `${label} (index) ไม่มีใน schema ${TARGET_SCHEMA}`;
    // § index ที่ indisvalid/indisready เป็น false (หลัง CREATE INDEX CONCURRENTLY ล้ม) ยังปรากฏใน pg_indexes
    //   แต่ planner ไม่ใช้และ uniqueness ไม่บังคับ — pg_indexes ไม่รายงานจึงต้องอ่าน pg_index และเก็บเป็น valid
    if (idx.valid === false) return `${label} (index) ไม่ valid — สร้างไม่สำเร็จหรืออยู่ระหว่างสร้าง`;
    if (!idx.definition.includes(e.definitionIncludes)) return `${label} นิยามเป็น ${idx.definition} ต้องมี ${e.definitionIncludes}`;
    // § F-002: predicate ต้องยกเว้นแถวยกเลิกจริง (ไม่ใช่แค่มีคำว่า WHERE) — UNIQUE อยู่ใน definitionIncludes แล้ว
    if (e.predicateIncludes && !idx.definition.includes(e.predicateIncludes)) {
      return `${label} (index) predicate ต้องมี ${e.predicateIncludes} — นิยามเป็น ${idx.definition}`;
    }
    return null;
  }
  const con = catalog.constraints.find((c) => c.schema === TARGET_SCHEMA && c.table === e.table && c.name === e.name);
  if (!con) return `${label} (check) ไม่ผูกกับตาราง ${e.table} ใน schema ${TARGET_SCHEMA}`;
  if (!con.validated) return `${label} (check) ยังไม่ validated`;
  // § CHECK รูป tautology (`OR true`) หรือรูปปฏิเสธ (`<>`, `!=`, `NOT`) มี literal ครบและผ่านชื่อ
  //   แต่ไม่ได้จำกัดค่าให้อยู่ในรายการ — ตรวจรูปนิยามก่อนเทียบ literal
  if (/<>|!=|\bnot\b|\bor\s+true\b/i.test(con.definition)) {
    return `${label} (check) ต้องจำกัด ${e.column} ด้วยรายการที่อนุญาต — นิยามเป็น ${con.definition} (tautology/negation)`;
  }
  const expected = [...e.literals].sort();
  const actual = literalsOf(con.definition);
  if (!con.definition.includes(e.column) || actual.join('|') !== expected.join('|')) {
    return `${label} (check) นิยามเป็น ${con.definition} ต้องจำกัด ${e.column} เป็น ${expected.join(', ')}`;
  }
  return null;
}

/**
 * § runner ของ drizzle apply เฉพาะ migration ที่ folderMillis (journal `when`) > created_at ล่าสุดใน ledger
 *   และไม่ตรวจ hash ซ้ำ — journal ที่ when ไม่เพิ่มขึ้นตามลำดับจึงทำให้ runner ข้ามหรือ apply ซ้ำได้เงียบ ๆ
 */
export function journalOrderViolations(journal: readonly { tag: string; when: number }[]): string[] {
  const violations: string[] = [];
  for (let i = 1; i < journal.length; i++) {
    if (journal[i]!.when <= journal[i - 1]!.when) {
      violations.push(journal[i]!.tag);
    }
  }
  return violations;
}

export function evaluateSchema({ catalog, requiredMigrations, journal, mode }: GateInput): GateResult {
  const problems: string[] = [];
  for (const e of EXPECTATIONS) {
    const problem = checkExpectation(e, catalog);
    if (problem) problems.push(problem);
  }

  let checked = EXPECTATIONS.length;
  const ledgerVerified = mode === 'migrated';
  if (ledgerVerified) {
    if (catalog.ledger === null) {
      problems.push('ledger drizzle.__drizzle_migrations ไม่มี — env นี้ไม่เคย migrate ด้วย runner');
    } else {
      // § F2 — hash อย่างเดียวไม่พอ: ถ้ามี journal ก็ต้องเทียบ created_at ของแถว migration นั้นกับ when ปัจจุบัน
      //   เป็นคู่ เพราะ ledger ที่ลงด้วย journal รุ่นเก่ายังถือ when เดิม (F1: 0022 เปลี่ยน when หลังเผยแพร่)
      // § hash ซ้ำได้เมื่อเคย apply ซ้ำ — ใช้ created_at ใหม่สุดต่อ hash ให้ตรงกับ high-water ของ runner
      const newestByHash = new Map<string, number>();
      for (const row of catalog.ledger) {
        if (typeof row.createdAt !== 'number' || !Number.isFinite(row.createdAt)) continue;
        const prev = newestByHash.get(row.hash);
        if (prev === undefined || row.createdAt > prev) newestByHash.set(row.hash, row.createdAt);
      }
      const presentHashes = new Set(catalog.ledger.map((r) => r.hash));
      const journalByTag = new Map(journal?.map((j) => [j.tag, j.when]) ?? []);
      for (const m of requiredMigrations) {
        checked++;
        if (!presentHashes.has(m.hash)) {
          problems.push(`ledger ไม่มี migration ${m.tag}`);
          continue;
        }
        const when = journalByTag.get(m.tag);
        const createdAt = newestByHash.get(m.hash);
        if (when === undefined || createdAt === undefined) continue;
        // § F1 signature: created_at เก่ากว่า journal when ปัจจุบัน = ledger ลงด้วย journal รุ่นเดิม
        if (createdAt < when) {
          problems.push(
            `${RECONCILE_MARKER}ledger time for tag ${m.tag} is older than current journal when `
            + `(created_at ${createdAt}, when ${when}) — reconcile ledger before running migrate `
            + '(แก้ไข created_at ให้ตรงกับ when ปัจจุบัน ก่อนรัน migrate)'
            + ' — มิฉะนั้น runner จะ apply migration นี้ซ้ำและชน DDL เดิม',
          );
        }
        // § F-002: created_at สูงกว่า when = ledger ถูกแก้ไม่ตรง journal; runner จะข้าม migration ถัดไปตามขอบเวลา
        //   (เดิม gate ยอมรับค่านี้โดยไม่รายงาน)
        if (createdAt > when) {
          problems.push(
            `${RECONCILE_MARKER}ledger time for tag ${m.tag} is newer than current journal when `
            + `(created_at ${createdAt}, when ${when}) — ledger ไม่ตรง journal; `
            + 'แถวนี้จะทำให้ runner ข้าม migration ถัดไป (แก้ created_at ให้ตรง when ก่อนรัน migrate)',
          );
        }
      }
      // § F-002: ledger row ที่ hash ไม่ตรง journal ใด ๆ = ประวัติ migration ที่ไม่มีใน repo (แก้มือ/หลุด branch)
      if (journal && journal.length > 0) {
        const knownHashes = new Set(requiredMigrations.map((m) => m.hash));
        const extras = catalog.ledger.filter((r) => !knownHashes.has(r.hash));
        if (extras.length > 0) {
          checked++;
          problems.push(`ledger มี ${extras.length} แถวที่ hash ไม่ตรงกับ migration ใน journal — ประวัติที่ไม่รู้จัก`);
        }
      }

      if (journal && journal.length > 0) {
        checked++;
        for (const tag of journalOrderViolations(journal)) {
          problems.push(`journal when ไม่เพิ่มขึ้นที่ ${tag} — runner จะข้ามหรือ apply migration ซ้ำ`);
        }
        // § runner เทียบ created_at ล่าสุดของ ledger กับ when ของทุก entry — ต่ำกว่า high-water คือมี migration ค้าง
        //   ที่ runner จะ apply ซ้ำ (หรือข้ามถ้าเป็น entry ที่ when ต่ำกว่ายอดเดิม); ledger รุ่นเก่าไม่มี created_at จึงข้ามการเทียบ
        // § NULL created_at อันตรายกว่า legacy: ORDER BY created_at DESC = NULLS FIRST ทำให้ runner เห็น created_at = 0
        //   แล้ว apply migration ทั้งหมดซ้ำ — ต้องไม่ถูกตัดทิ้งเงียบ ๆ
        if (catalog.ledger.some((r) => r.createdAt === null)) {
          problems.push('ledger มี created_at เป็น NULL — runner จะเห็นเป็น 0 แล้ว apply migration ทั้งหมดซ้ำ');
        }
        const createdAts = catalog.ledger
          .map((r) => r.createdAt)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        if (createdAts.length > 0) {
          const ledgerHigh = Math.max(...createdAts);
          const journalHigh = Math.max(...journal.map((j) => j.when));
          if (ledgerHigh < journalHigh) {
            problems.push(`ledger created_at ล่าสุด ${ledgerHigh} ต่ำกว่า journal high-water ${journalHigh} — runner จะ apply migration ที่ค้างซ้ำ`);
          }
        }
      }
    }
  }
  return { problems, checked, ledgerVerified };
}
