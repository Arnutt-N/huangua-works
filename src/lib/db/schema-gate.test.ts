import { describe, expect, it } from 'vitest';
import {
  EXPECTATIONS,
  TARGET_SCHEMA,
  evaluateSchema,
  journalOrderViolations,
  type Catalog,
  type CatalogColumn,
} from './schema-gate';

const MIGRATIONS = [
  { tag: '0046_x', hash: 'h46' },
  { tag: '0047_y', hash: 'h47' },
];

function healthy(): Catalog {
  const columns: CatalogColumn[] = EXPECTATIONS.flatMap((e) =>
    e.kind === 'column'
      ? [{
          schema: TARGET_SCHEMA, table: e.table, name: e.name, dataType: e.dataType,
          notNull: e.notNull, defaultExpr: e.defaultIncludes ?? null,
        }]
      : [],
  );
  return {
    columns,
    indexes: [{
      schema: TARGET_SCHEMA, table: 'case_notifications', name: 'case_notifications_due_idx',
      definition: 'CREATE INDEX case_notifications_due_idx ON public.case_notifications USING btree (status, next_attempt_at)',
    }],
    constraints: [{
      schema: TARGET_SCHEMA, table: 'line_webhook_events', name: 'line_webhook_events_reply_state_check',
      definition: "CHECK ((reply_state = ANY (ARRAY['pending'::text, 'none'::text, 'expired'::text])))",
      validated: true,
    }],
    ledger: [{ hash: 'h46' }, { hash: 'h47' }],
  };
}

function run(catalog: Catalog, mode: 'migrated' | 'structure-only' = 'migrated') {
  return evaluateSchema({ catalog, requiredMigrations: MIGRATIONS, mode });
}

describe('evaluateSchema', () => {
  it('catalog ครบและ ledger มีทั้งสอง migration → ไม่มีปัญหา', () => {
    expect(run(healthy()).problems).toEqual([]);
  });

  it('ชื่อ column ถูกแต่ event_timestamp เป็น integer → ปฏิเสธพร้อมเหตุผล', () => {
    const c = healthy();
    c.columns.find((x) => x.name === 'event_timestamp')!.dataType = 'integer';
    expect(run(c).problems).toEqual([expect.stringContaining('event_timestamp type เป็น integer ต้องเป็น bigint')]);
  });

  it('nullability และ default ที่ผิดถูกปฏิเสธ', () => {
    const c = healthy();
    const sent = c.columns.find((x) => x.name === 'sent_channels')!;
    sent.notNull = false;
    sent.defaultExpr = null;
    const problems = run(c).problems;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('nullability');
    sent.notNull = true;
    expect(run(c).problems[0]).toContain('default');
  });

  it('object อยู่ schema อื่น → ถือว่าไม่มี', () => {
    const c = healthy();
    for (const col of c.columns) col.schema = 'staging';
    c.indexes[0]!.schema = 'staging';
    c.constraints[0]!.schema = 'staging';
    expect(run(c).problems.length).toBe(EXPECTATIONS.length);
  });

  it('CHECK ชื่อเดิมแต่ผูกกับตารางอื่น หรือนิยามต่าง หรือ not validated → ปฏิเสธ', () => {
    const wrongTable = healthy();
    wrongTable.constraints[0]!.table = 'other_table';
    expect(run(wrongTable).problems[0]).toContain('ไม่ผูกกับตาราง line_webhook_events');

    const wrongDef = healthy();
    wrongDef.constraints[0]!.definition = "CHECK ((reply_state = ANY (ARRAY['pending'::text, 'none'::text])))";
    expect(run(wrongDef).problems[0]).toContain('นิยามเป็น');

    const notValid = healthy();
    notValid.constraints[0]!.validated = false;
    expect(run(notValid).problems[0]).toContain('ยังไม่ validated');
  });

  it('นิยาม index ต่างจากที่โค้ดพึ่ง → ปฏิเสธ', () => {
    const c = healthy();
    c.indexes[0]!.definition = 'CREATE INDEX case_notifications_due_idx ON public.case_notifications USING btree (status)';
    expect(run(c).problems[0]).toContain('case_notifications_due_idx');
  });

  it('ledger เก่ากว่า 0046 → ระบุ migration ที่ขาด', () => {
    const c = healthy();
    c.ledger = [{ hash: 'h45' }];
    expect(run(c).problems).toEqual([
      'ledger ไม่มี migration 0046_x',
      'ledger ไม่มี migration 0047_y',
    ]);
  });

  it('ไม่มีตาราง ledger → รายงานพร้อมปัญหาโครงสร้างอื่น ไม่ล้มก่อนพิมพ์', () => {
    const c = healthy();
    c.ledger = null;
    c.columns = c.columns.filter((x) => x.name !== 'resolved_count');
    const problems = run(c).problems;
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('resolved_count');
    expect(problems[1]).toContain('ledger');
  });

  it('ledger มีแถวเดียวที่ไม่ใช่ migration ที่ต้องการ ไม่ผ่านเหมือนเดิม', () => {
    const c = healthy();
    c.ledger = [{ hash: 'unrelated' }];
    expect(run(c).problems).toHaveLength(2);
  });

  it('structure-only ไม่ตรวจ ledger และบอกว่าไม่ได้ verify', () => {
    const c = healthy();
    c.ledger = [];
    const r = run(c, 'structure-only');
    expect(r.problems).toEqual([]);
    expect(r.ledgerVerified).toBe(false);
  });

  it('index ที่ indisvalid/indisready เป็น false (ยังปรากฏใน pg_indexes) → ปฏิเสธ', () => {
    const c = healthy();
    c.indexes[0]!.valid = false;
    expect(run(c).problems[0]).toContain('ไม่ valid');
  });

  it('CHECK ที่ยอมรับทุกค่า ผ่านชื่อและผ่าน validated แต่ควรไม่ผ่านตัวตรวจนี้', () => {
    // § pg_get_constraintdef ของ CHECK ที่เขียนว่า reply_state IS NOT NULL ให้ข้อความแบบนี้ —
    //   ชื่อและสถานะ validated ถูก แต่ข้อความบอกว่าไม่จำกัดค่าใด ๆ ตัวตรวจต้องจับได้
    const c = healthy();
    c.constraints[0]!.definition = 'CHECK ((reply_state IS NOT NULL))';
    expect(run(c).problems[0]).toContain('ต้องจำกัด');
  });

  it('CHECK ที่ตามด้วย OR true (tautology) มี literal ครบแต่ต้องถูกปฏิเสธ', () => {
    const c = healthy();
    c.constraints[0]!.definition =
      "CHECK (((reply_state = ANY (ARRAY['pending'::text, 'none'::text, 'expired'::text])) OR true))";
    expect(run(c).problems[0]).toContain('tautology');
  });

  it('CHECK แบบปฏิเสธ <> ALL มี literal ครบแต่ต้องถูกปฏิเสธ', () => {
    const c = healthy();
    c.constraints[0]!.definition =
      "CHECK (((reply_state)::text <> ALL (ARRAY['pending'::text, 'none'::text, 'expired'::text])))";
    expect(run(c).problems[0]).toContain('tautology');
  });

  it('ledger มี created_at เป็น NULL → runner will re-apply ทุก migration ต้องถูกปฏิเสธ', () => {
    const c = healthy();
    c.ledger = [{ hash: 'h46', createdAt: 2_000 }, { hash: 'h47', createdAt: null }];
    const r = evaluateSchema({
      catalog: c,
      requiredMigrations: MIGRATIONS,
      journal: [{ tag: '0046_x', when: 2_000 }, { tag: '0047_y', when: 3_000 }],
      mode: 'migrated',
    });
    expect(r.problems.join('|')).toContain('created_at เป็น NULL');
  });
});

describe('journalOrderViolations · เวลา ledger ที่ runner ใช้', () => {
  it('journal ที่ when เพิ่มขึ้นตามลำดับ → ไม่มีปัญหา', () => {
    expect(journalOrderViolations([
      { tag: '0021', when: 100 },
      { tag: '0022', when: 200 },
      { tag: '0023', when: 300 },
    ])).toEqual([]);
  });

  it('journal ที่ when ถอยหลัง (0022 ก่อน 0021) → ระบุ tag ที่ผิดลำดับ', () => {
    // § เคสจริงในอดีต: 0022_queue_bookings มี when ต่ำกว่า 0021_feedback_rating_check
    //   ทำให้ runner ข้าม 0022 เมื่อ ledger อยู่ที่ 0021 — journal จริงถูกซ่อมแล้ว
    //   (drizzle-snapshot.test.ts pin ลำดับจริง) แต่ฟังก์ชันต้องจับการถอยหลังได้เสมอ
    expect(journalOrderViolations([
      { tag: '0021', when: 1_791_913_156_179 },
      { tag: '0022', when: 1_791_485_406_301 },
      { tag: '0023', when: 1_792_180_161_657 },
    ])).toEqual(['0022']);
  });

  it('ledger created_at ต่ำกว่า journal high-water → runner จะ apply migration ค้างซ้ำ', () => {
    const c = healthy();
    c.ledger = [{ hash: 'h46', createdAt: 1_000 }, { hash: 'h47', createdAt: 1_000 }];
    const r = evaluateSchema({
      catalog: c,
      requiredMigrations: MIGRATIONS,
      journal: [{ tag: '0046_x', when: 2_000 }, { tag: '0047_y', when: 3_000 }],
      mode: 'migrated',
    });
    expect(r.problems.join('|')).toContain('high-water');
  });

  it('ledger created_at สูงกว่า journal high-water และ hash ครบ → ผ่าน', () => {
    const c = healthy();
    c.ledger = [{ hash: 'h46', createdAt: 3_000 }, { hash: 'h47', createdAt: 3_000 }];
    const r = evaluateSchema({
      catalog: c,
      requiredMigrations: MIGRATIONS,
      journal: [{ tag: '0046_x', when: 2_000 }, { tag: '0047_y', when: 3_000 }],
      mode: 'migrated',
    });
    expect(r.problems).toEqual([]);
  });

  it('ledger รุ่นเก่าที่ไม่มี created_at → ข้ามการเทียบเวลา ไม่ถือว่าผ่านหรือไม่ผ่าน', () => {
    const c = healthy();
    c.ledger = [{ hash: 'h46' }, { hash: 'h47' }];
    const r = evaluateSchema({
      catalog: c,
      requiredMigrations: MIGRATIONS,
      journal: [{ tag: '0046_x', when: 2_000 }],
      mode: 'migrated',
    });
    expect(r.problems).toEqual([]);
  });

  it('คำสั่งที่ต้องการไม่มี journal → ยังรายงานเหมือนเดิม ไม่พังด้วย undefined', () => {
    const c = healthy();
    c.ledger = [{ hash: 'h46' }];
    const r = evaluateSchema({ catalog: c, requiredMigrations: MIGRATIONS, mode: 'migrated' });
    expect(r.problems).toEqual(['ledger ไม่มี migration 0047_y']);
  });
});
