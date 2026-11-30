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
    if (!idx.definition.includes(e.definitionIncludes)) return `${label} นิยามเป็น ${idx.definition} ต้องมี ${e.definitionIncludes}`;
    return null;
  }
  const con = catalog.constraints.find((c) => c.schema === TARGET_SCHEMA && c.table === e.table && c.name === e.name);
  if (!con) return `${label} (check) ไม่ผูกกับตาราง ${e.table} ใน schema ${TARGET_SCHEMA}`;
  if (!con.validated) return `${label} (check) ยังไม่ validated`;
  const expected = [...e.literals].sort();
  const actual = literalsOf(con.definition);
  if (!con.definition.includes(e.column) || actual.join('|') !== expected.join('|')) {
    return `${label} (check) นิยามเป็น ${con.definition} ต้องจำกัด ${e.column} เป็น ${expected.join(', ')}`;
  }
  return null;
}

export function evaluateSchema({ catalog, requiredMigrations, mode }: GateInput): GateResult {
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
    }
  }
  return { problems, checked, ledgerVerified };
}
