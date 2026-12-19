import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildQueueConfirmationMessage,
  buildQueueStatusUpdateMessage,
  dispatchPendingQueueBookingNotifications,
  sendQueueBookingConfirmation,
  sendQueueBookingStatusUpdate,
  type QueueBookingNotifyTarget,
} from './queue-booking-notify';
import { getDb } from '@/lib/db';
import { queueBookings } from '@/lib/db/schema';
import { pushMessage } from '@/lib/line/client';
import { decryptLineId } from '@/lib/line/identity';
import { getChatSetting } from '@/lib/line/settings';

vi.mock('@/lib/line/client', () => ({
  pushMessage: vi.fn(),
}));

vi.mock('@/lib/line/identity', () => ({
  decryptLineId: vi.fn(),
}));

vi.mock('@/lib/line/settings', () => ({
  getChatSetting: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(),
}));

describe('queue-booking-notify', () => {
  const sampleBooking: QueueBookingNotifyTarget = {
    id: 'book-01',
    fullName: 'สมชาย ใจดี',
    phoneNumber: '0812345678',
    category: 'technician',
    serviceType: 'ไฟฟ้าสาธารณะดับ',
    bookingDate: '2026-11-10',
    slot: 'slot_1',
    note: 'หน้าบ้าน',
    villageName: 'หมู่ 1 บ้านหัวงัว',
    lineUserIdEnc: 'encrypted-line-user-id',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.LINE_CHANNEL_ACCESS_TOKEN = 'test-channel-token';
    vi.mocked(getChatSetting).mockResolvedValue(true);
    vi.mocked(decryptLineId).mockReturnValue('U1234567890abcdef');
    vi.mocked(pushMessage).mockResolvedValue(undefined);
  });

  describe('buildQueueConfirmationMessage', () => {
    it('สร้างข้อความยืนยันสำหรับหมวดช่าง (technician)', () => {
      const msg = buildQueueConfirmationMessage(sampleBooking);
      expect(msg.type).toBe('flex');
      expect(msg.altText).toContain('ยืนยันการจองคิวนัดหมาย');
      expect(msg.altText).toContain('ไฟฟ้าสาธารณะดับ');
      expect(JSON.stringify(msg)).toContain('ลงพื้นที่ตรวจหน้างาน');
      expect(JSON.stringify(msg)).toContain('หมู่ 1 บ้านหัวงัว');
    });

    it('สร้างข้อความยืนยันสำหรับหมวดราชการ (government)', () => {
      const govBooking: QueueBookingNotifyTarget = {
        ...sampleBooking,
        category: 'government',
        serviceType: 'ขออนุญาตก่อสร้างอาคาร',
        villageName: null,
      };
      const msg = buildQueueConfirmationMessage(govBooking);
      expect(msg.type).toBe('flex');
      expect(JSON.stringify(msg)).toContain('ณ ที่ทำการ อบต.หัวงัว');
      expect(JSON.stringify(msg)).toContain('งานติดต่อราชการทั่วไป');
    });
  });

  describe('buildQueueStatusUpdateMessage', () => {
    it('สร้างข้อความอัปเดตสถานะยืนยันแล้ว', () => {
      const msg = buildQueueStatusUpdateMessage(sampleBooking, 'confirmed');
      expect(msg.type).toBe('flex');
      expect(msg.altText).toContain('ยืนยันแล้ว');
      expect(JSON.stringify(msg)).toContain('เจ้าหน้าที่ยืนยันนัดหมายเรียบร้อยแล้ว');
    });

    it('สร้างข้อความอัปเดตสถานะเสร็จสิ้น', () => {
      const msg = buildQueueStatusUpdateMessage(sampleBooking, 'done');
      expect(msg.type).toBe('flex');
      expect(msg.altText).toContain('เสร็จแล้ว');
      expect(JSON.stringify(msg)).toContain('ดำเนินการตามนัดหมายเสร็จสิ้นเรียบร้อย');
    });

    it('สร้างข้อความอัปเดตสถานะยกเลิกพร้อมเหตุผล', () => {
      const msg = buildQueueStatusUpdateMessage(sampleBooking, 'cancelled', 'ติดภารกิจด่วน');
      expect(msg.type).toBe('flex');
      expect(msg.altText).toContain('ยกเลิกแล้ว');
      expect(JSON.stringify(msg)).toContain('เหตุผลการยกเลิก: ติดภารกิจด่วน');
    });

    it('สร้างข้อความอัปเดตสถานะยกเลิกเมื่อไม่มีเหตุผล', () => {
      const msg = buildQueueStatusUpdateMessage(sampleBooking, 'cancelled', null);
      expect(msg.type).toBe('flex');
      expect(JSON.stringify(msg)).toContain('เจ้าหน้าที่ได้ยกเลิกคิวนัดหมาย');
    });
  });

  describe('sendQueueBookingConfirmation', () => {
    it('ส่ง push สำเร็จเมื่อ config และ token ครบถ้วน', () => {
      return expect(sendQueueBookingConfirmation(sampleBooking)).resolves.toBe('sent').then(() => {
        expect(pushMessage).toHaveBeenCalledWith('U1234567890abcdef', expect.any(Array));
      });
    });

    it("คืน 'failed' เมื่อไม่มี LINE_CHANNEL_ACCESS_TOKEN", async () => {
      delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
      const res = await sendQueueBookingConfirmation(sampleBooking);
      expect(res).toBe('failed');
      expect(pushMessage).not.toHaveBeenCalled();
    });

    it("คืน 'failed' เมื่อ lineUserIdEnc เป็น null", async () => {
      const res = await sendQueueBookingConfirmation({ ...sampleBooking, lineUserIdEnc: null });
      expect(res).toBe('failed');
      expect(pushMessage).not.toHaveBeenCalled();
    });

    it("คืน 'disabled' เมื่อ line_notify_enabled ปิดอยู่ (ไม่ใช่การส่งที่ล้ม)", async () => {
      vi.mocked(getChatSetting).mockResolvedValue(false);
      const res = await sendQueueBookingConfirmation(sampleBooking);
      expect(res).toBe('disabled');
      expect(pushMessage).not.toHaveBeenCalled();
    });

    it("คืน 'failed' เมื่อถอดรหัส lineUserIdEnc ไม่สำเร็จ", async () => {
      vi.mocked(decryptLineId).mockImplementation(() => {
        throw new Error('decryption failed');
      });
      const res = await sendQueueBookingConfirmation(sampleBooking);
      expect(res).toBe('failed');
      expect(pushMessage).not.toHaveBeenCalled();
    });

    it("คืน 'failed' และไม่ throw เมื่อ pushMessage เกิด error", async () => {
      vi.mocked(pushMessage).mockRejectedValue(new Error('LINE API 500'));
      const res = await sendQueueBookingConfirmation(sampleBooking);
      expect(res).toBe('failed');
    });
  });

  describe('sendQueueBookingStatusUpdate', () => {
    it('ส่ง push อัปเดตสถานะสำเร็จ', async () => {
      const res = await sendQueueBookingStatusUpdate(sampleBooking, 'confirmed');
      expect(res).toBe(true);
      expect(pushMessage).toHaveBeenCalledWith('U1234567890abcdef', expect.any(Array));
    });

    it('คืน false และไม่ throw เมื่อ pushMessage เกิด error', async () => {
      vi.mocked(pushMessage).mockRejectedValue(new Error('LINE API 400 user blocked'));
      const res = await sendQueueBookingStatusUpdate(sampleBooking, 'cancelled', 'ยกเลิก');
      expect(res).toBe(false);
    });
  });
describe('F-014 · dispatchPendingQueueBookingNotifications — outbox worker', () => {
  function stubDb(claimed: Record<string, unknown>[], done: (id: string) => boolean = () => true) {
    const updateCalls: { status?: string }[] = [];
    let phase = -1;
    const db = {
      // § worker เลือก id ที่จำกัดจำนวนก่อน แล้ว UPDATE เฉพาะ id เหล่านั้น
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({ limit: vi.fn(async () => claimed.map((c) => ({ id: c.id }))) })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((v: Record<string, unknown>) => {
          // § sweep ปิด failed (phase -1) มาก่อน claim — ตอบเปล่า ไม่นับเป็น write-back
          if (phase === -1) { phase = 0; return { where: vi.fn(async () => []) }; }
          if (phase === 0) {
            const claimWhere = vi.fn(() => {
              phase = 1;
              return {
                returning: vi.fn(async () => claimed),
                then: (resolve: (v: unknown) => void) => resolve(claimed),
              };
            });
            return { where: claimWhere, returning: vi.fn(async () => claimed) };
          }
          updateCalls.push(v);
          return {
            where: vi.fn(() => ({
              returning: vi.fn(async () => (done(String(claimed[0]?.id)) ? [{ id: String(claimed[0]?.id) }] : [])),
            })),
            returning: vi.fn(async () => []),
          };
        }),
      })),
    };
    return { db, updateCalls };
  }

  it('claim แล้วส่งสำเร็จ → เขียน sent', async () => {
    const { db, updateCalls } = stubDb([
      {
        id: 'b1', fullName: 'สมชาย', phoneNumber: '0812345678', category: 'technician',
        serviceType: 'งาน', bookingDate: '2026-11-10', slot: 'slot_1', note: null,
        lineUserIdEnc: 'enc', lineNotificationAttempts: 0,
      },
    ]);
    vi.mocked(getDb).mockResolvedValue(db as never);

    const result = await dispatchPendingQueueBookingNotifications();

    expect(result.sent).toBe(1);
    expect(updateCalls.at(-1)).toMatchObject({ lineNotificationStatus: 'sent' });
  });

  it('push ล้มและ attempts ครบเพดาน → failed', async () => {
    vi.mocked(pushMessage).mockRejectedValue(new Error('LINE down'));
    const { db, updateCalls } = stubDb([
      {
        id: 'b2', fullName: 'สมชาย', phoneNumber: '0812345678', category: 'technician',
        serviceType: 'งาน', bookingDate: '2026-11-10', slot: 'slot_1', note: null,
        lineUserIdEnc: 'enc', lineNotificationAttempts: 3,
      },
    ]);
    vi.mocked(getDb).mockResolvedValue(db as never);

    const result = await dispatchPendingQueueBookingNotifications();

    expect(result.failed).toBe(1);
    expect(updateCalls.at(-1)).toMatchObject({ lineNotificationStatus: 'failed' });
  });

  it('push ล้มแต่ attempts ยังไม่ครบ → pending (รอรอบถัดไป)', async () => {
    vi.mocked(pushMessage).mockRejectedValue(new Error('LINE down'));
    const { db, updateCalls } = stubDb([
      {
        id: 'b3', fullName: 'สมชาย', phoneNumber: '0812345678', category: 'technician',
        serviceType: 'งาน', bookingDate: '2026-11-10', slot: 'slot_1', note: null,
        lineUserIdEnc: 'enc', lineNotificationAttempts: 0,
      },
    ]);
    vi.mocked(getDb).mockResolvedValue(db as never);

    const result = await dispatchPendingQueueBookingNotifications();

    expect(result.pending).toBe(1);
    expect(updateCalls.at(-1)).toMatchObject({ lineNotificationStatus: 'pending' });
  });

  it('ไม่มี LINE token → skipped ทั้งหมด ไม่ยิง LINE', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', '');
    const result = await dispatchPendingQueueBookingNotifications();
    expect(result).toEqual({ sent: 0, failed: 0, pending: 0, skipped: 0 });
    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('แปลง villageId เป็น villageName ใน Flex message รอบ cron', async () => {
    const { db } = stubDb([
      {
        id: 'b-village', fullName: 'สมชาย', phoneNumber: '0812345678', category: 'technician',
        serviceType: 'ไฟฟ้าสาธารณะดับ', bookingDate: '2026-12-25', slot: 'slot_1', note: null,
        villageId: '46070203', lineUserIdEnc: 'enc', lineNotificationAttempts: 1,
      },
    ]);
    vi.mocked(getDb).mockResolvedValue(db as never);

    const result = await dispatchPendingQueueBookingNotifications();

    expect(result.sent).toBe(1);
    expect(pushMessage).toHaveBeenCalledTimes(1);
    const serialized = JSON.stringify(vi.mocked(pushMessage).mock.calls[0]?.[1]);
    expect(serialized).toContain('หมู่ 3 บ้านลาดสระบัว');
  });
});

});
