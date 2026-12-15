import { describe, expect, it } from 'vitest';
import { ALL_STATUSES } from './state-machine';
import { STATUS_COLORS, STAGE_REPRESENTATIVE } from './status-colors';

describe('STATUS_COLORS', () => {
  it('ครบทุกสถานะและทุกช่องมีค่าตรงรูปแบบ', () => {
    expect(Object.keys(STATUS_COLORS).sort()).toEqual([...ALL_STATUSES].sort());
    for (const [status, entry] of Object.entries(STATUS_COLORS)) {
      expect(entry.fillVar, status).toMatch(/^var\(--color-[a-z0-9-]+\)$/);
      expect(entry.badgeClass.length, status).toBeGreaterThan(0);
      expect(entry.inkClass.length, status).toBeGreaterThan(0);
      expect(entry.stackedClass.startsWith('bg-'), status).toBe(true);
      expect(entry.lineHex, status).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it('ตัวแทนขั้นวงจรชี้สถานะที่มีจริงและสี fill ไม่ซ้ำข้ามขั้น', () => {
    const representatives = Object.values(STAGE_REPRESENTATIVE);
    for (const status of representatives) {
      expect(ALL_STATUSES).toContain(status);
    }
    const stageFills = representatives.map((s) => STATUS_COLORS[s].fillVar);
    expect(new Set(stageFills).size).toBe(stageFills.length);
  });
});
