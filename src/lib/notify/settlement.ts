import type { NotifyChannel, NotifyDelivery } from './types';

/**
 * § ผลสุดท้ายต่อช่องทางของ outbox แจ้งเตือน — เก็บใน case_notifications.sent_channels (jsonb)
 *   sent / skipped / permanent_failure ล้วนเป็นสถานะสุดท้าย ห้ามเรียกช่องทางนั้นซ้ำ
 *   รูปเดิมที่เป็น string[] (รายชื่อช่องที่ sent) อ่านได้ผ่าน readSettlements
 */

export const NOTIFY_CHANNELS: readonly NotifyChannel[] = ['telegram', 'discord', 'line_oa'];

export type SettlementState = 'sent' | 'skipped' | 'permanent_failure';

export interface ChannelSettlement {
  state: SettlementState;
  error?: string;
}

export type ChannelSettlements = Partial<Record<NotifyChannel, ChannelSettlement>>;

export type StoredSettlements = ChannelSettlements | string[];

export function readSettlements(raw: StoredSettlements | null | undefined): ChannelSettlements {
  if (!raw) return {};
  if (Array.isArray(raw)) {
    const legacy: ChannelSettlements = {};
    for (const name of raw) {
      if ((NOTIFY_CHANNELS as readonly string[]).includes(name)) legacy[name as NotifyChannel] = { state: 'sent' };
    }
    return legacy;
  }
  return raw;
}

export function unsettledChannels(settled: ChannelSettlements): NotifyChannel[] {
  return NOTIFY_CHANNELS.filter((c) => !settled[c]);
}

export interface DeliveryOutcome {
  status: 'sent' | 'failed' | 'pending';
  error?: string;
  retry: boolean;
  settlements: ChannelSettlements;
}

/**
 * § ตัดสินสถานะแถวจากผลรอบนี้ร่วมกับผลสุดท้ายที่เก็บไว้:
 *   - มีช่องทางที่ยัง retry ได้ → pending (retry เฉพาะช่องที่ยังไม่ settled)
 *   - ไม่มีเหลือและมี permanent_failure → failed พร้อมสาเหตุ
 *   - ที่เหลือต้องมีหลักฐานว่าส่งสำเร็จอย่างน้อยหนึ่งช่องทาง รวมถึงรอบก่อน
 *   ช่องที่ขอส่งแต่ไม่มีผลกลับมาถือเป็น retryable ไม่ใช่สำเร็จ
 */
export function decideOutcome(
  previous: ChannelSettlements,
  requested: readonly NotifyChannel[],
  deliveries: readonly NotifyDelivery[],
): DeliveryOutcome {
  const settlements: ChannelSettlements = { ...previous };
  const retryable: string[] = [];
  const answered = new Set<NotifyChannel>();

  for (const d of deliveries) {
    answered.add(d.channel);
    if (d.status === 'sent') settlements[d.channel] = { state: 'sent' };
    else if (d.status === 'skipped') settlements[d.channel] = { state: 'skipped' };
    else if (d.retryable) retryable.push(`${d.channel}: ${d.error ?? 'retryable'}`);
    else settlements[d.channel] = { state: 'permanent_failure', error: `${d.channel}: ${d.error ?? 'failed'}` };
  }
  for (const channel of requested) {
    if (!answered.has(channel) && !settlements[channel]) retryable.push(`${channel}: ไม่มีผลตอบกลับ`);
  }

  const permanent = NOTIFY_CHANNELS
    .map((c) => settlements[c])
    .filter((s): s is ChannelSettlement => s?.state === 'permanent_failure')
    .map((s) => s.error ?? 'failed');

  if (retryable.length > 0) {
    return { status: 'pending', retry: true, error: [...retryable, ...permanent].join('; '), settlements };
  }
  if (permanent.length > 0) {
    return { status: 'failed', retry: false, error: permanent.join('; '), settlements };
  }
  if (!NOTIFY_CHANNELS.some((channel) => settlements[channel]?.state === 'sent')) {
    return { status: 'failed', retry: false, error: 'ไม่มีช่องทางที่ส่งสำเร็จ', settlements };
  }
  return { status: 'sent', retry: false, settlements };
}
