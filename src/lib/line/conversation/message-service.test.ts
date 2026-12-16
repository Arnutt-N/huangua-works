import { describe, expect, it } from 'vitest';
import { decideSendingRetry } from './message-service';

describe('decideSendingRetry', () => {
  const t0 = new Date('2026-01-01T00:00:00.000Z');
  const at = (ms: number) => new Date(t0.getTime() + ms);

  it('sent และค่าผิดปกติทุกแบบรวม undefined เป็น duplicate', () => {
    expect(decideSendingRetry('sent', t0, at(120_000))).toBe('duplicate');
    expect(decideSendingRetry(undefined, t0, at(120_000))).toBe('duplicate');
    expect(decideSendingRetry('weird-status', t0, at(120_000))).toBe('duplicate');
  });

  it('failed เป็น repush เสมอไม่ว่าอายุเท่าไร', () => {
    expect(decideSendingRetry('failed', t0, t0)).toBe('repush');
    expect(decideSendingRetry('failed', t0, at(120_000))).toBe('repush');
  });

  it('sending อายุน้อยกว่า 60 วินาทีเป็น pending ตรง 60 วินาทีพอดีเป็น repush', () => {
    expect(decideSendingRetry('sending', t0, at(59_000))).toBe('pending');
    expect(decideSendingRetry('sending', t0, at(60_000))).toBe('repush');
    expect(decideSendingRetry('sending', t0, at(120_000))).toBe('repush');
  });
});
