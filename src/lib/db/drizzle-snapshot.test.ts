import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import * as schema from './schema';
import { journalOrderViolations } from './schema-gate';

const META_DIR = join(process.cwd(), 'drizzle', 'meta');

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(META_DIR, file), 'utf8')) as T;
}

describe('drizzle snapshot', () => {
  const journal = readJson<Journal>('_journal.json');
  const last = journal.entries[journal.entries.length - 1]!;
  const snapshotFile = `${last.tag.slice(0, 4)}_snapshot.json`;

  it('journal ล่าสุดมี snapshot ของตัวเอง', () => {
    expect(existsSync(join(META_DIR, snapshotFile)), `${snapshotFile} ขาด`).toBe(true);
  });

  it('journal when เพิ่มขึ้นตามลำดับจริง — runner ไม่ข้ามหรือ apply migration ซ้ำ', () => {
    // § 0022_queue_bookings เคยมี when ต่ำกว่า 0021 ทำให้ verify-schema ล้มทุก DB
    //   (ประวัติศาสตร์ถูกแก้ when แล้ว) test นี้กันการถอยหลังกลับมา
    expect(journalOrderViolations(journal.entries)).toEqual([]);
  });

  it('schema ปัจจุบันไม่ต่างจาก snapshot ล่าสุด (generate ซ้ำแล้วไม่มี SQL เพิ่ม)', async () => {
    const snapshot = readJson<{ id: string }>(snapshotFile);
    const current = generateDrizzleJson(schema, snapshot.id);
    const statements = await generateMigration(snapshot as never, current);
    expect(statements).toEqual([]);
  }, 60_000);
});
