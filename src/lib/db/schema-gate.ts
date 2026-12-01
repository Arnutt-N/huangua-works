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
  | { kind: 'index'; table: string; name: string; definitionIncludes: string }
  | { kind: 'check'; table: string; name: string; column: string; literals: string[] };

export const TARGET_SCHEMA = 'public';

export const EXPECTATIONS: Expectation[] = [
  { kind: 'column', table: 'case_notifications', name: 'lease_owner', dataType: 'text', notNull: false },
  { kind: 'column', table: 'case_notifications', name: 'claimed_until', dataType: 'timestamp without time zone', notNull: false },
  { kind: 'column', table: 'case_notifications', name: 'next_attempt_at', dataType: 'timestamp without time zone', notNull: false },
  { kind: 'column', table: 'case_notifications', name: 'sent_channels', dataType: 'jsonb', notNull: true, defaultIncludes: "'[]'::jsonb" },
  { kind: 'index', table: 'case_notifications', name: 'case_notifications_due_idx', definitionIncludes: '(status, next_attempt_at)' },
  { kind: 'column', table: 'chat_broadcast_batches', name: 'resolved_count', dataType: 'integer', notNull: false },
  { kind: 'column', table: 'line_webhook_events', name: 'event_timestamp', dataType: 'bigint', notNull: true },
  {
    kind: 'check',
    table: 'line_webhook_events',
    name: 'line_webhook_events_reply_state_check',
    column: 'reply_state',
    literals: ['pending', 'none', 'expired'],
  },
];

/** § migration ที่โค้ดปัจจุบันพึ่ง — ledger ของ env ที่ migrate จริงต้องมี hash ของไฟล์เหล่านี้ */
export const REQUIRED_MIGRATION_TAGS = [
  '0046_case_notifications_sent_channels',
  '0047_chat_broadcast_batches_resolved_count',
];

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
      const have = new Set(catalog.ledger.map((r) => r.hash));
      for (const m of requiredMigrations) {
        checked++;
        if (!have.has(m.hash)) problems.push(`ledger ไม่มี migration ${m.tag}`);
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
