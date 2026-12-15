import { describe, expect, it } from 'vitest';
import { missingChartPairs } from '../../../scripts/check-chart-pairs';

describe('chart fill pairs', () => {
  it('ทุกสี fill ของกราฟสถานะมีคู่ contrast ≥3:1 และมี token จริง', () => {
    expect(missingChartPairs()).toEqual([]);
  });
});
