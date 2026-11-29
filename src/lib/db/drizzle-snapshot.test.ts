import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import * as schema from './schema';

const META_DIR = join(process.cwd(), 'drizzle', 'meta');

interface Journal {
  entries: { idx: number; tag: string }[];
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

  it('schema ปัจจุบันไม่ต่างจาก snapshot ล่าสุด (generate ซ้ำแล้วไม่มี SQL เพิ่ม)', async () => {
    const snapshot = readJson<{ id: string }>(snapshotFile);
    const current = generateDrizzleJson(schema, snapshot.id);
    const statements = await generateMigration(snapshot as never, current);
    expect(statements).toEqual([]);
  }, 60_000);
});
