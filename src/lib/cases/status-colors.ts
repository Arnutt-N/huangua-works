import type { CaseStatus } from './state-machine';

/**
 * แผนผังสีสถานะฉบับกลางฝั่ง presentation
 *
 * แหล่งเดียวของโดนัท แถบสัดส่วน CaseStatusBadge แถบวงจรขั้นตอน และสีหัว Flex ของ LINE
 *
 * § ไม่ใส่ใน state-machine.ts เพราะไฟล์นั้นเป็น derive source ที่ schema.ts
 * import ตรง ๆ class ฝั่ง presentation ไม่ควรอยู่ในกราฟ import ของ schema
 *
 * § ค่าเดิมย้ายมาตามตัวทุกช่องเมื่อรวมไฟล์นี้ ยกเว้นสี segment ของแถบวงจรที่ปรับ
 * ให้ตรงกับ fillVar ของตัวแทนขั้น screening และ resolved เข้มขึ้น ส่วน progress
 * ใช้ gold-ink เพื่อให้ทุกภาพบนแดชบอร์ดใช้โทนเดียวกัน
 *
 * § badge ของ pending ยังเป็นโทนกลาง bg-ink/5 ตามพฤติกรรมเดิม ขณะที่ fill ใช้
 * muted ทั้งคู่เป็นครอบครัวสีเทาโดยตั้งใจและรอการออกแบบรอบถัดไปหากต้องการรวมเป๊ะ
 */
export interface StatusColorEntry {
  /** CSS var สำหรับชิ้นโดนัทและ fill แถบสัดส่วน ต้องมีคู่ contrast ≥3:1 ใน CONTRAST_PAIRS */
  fillVar: string;
  /** class ของ CaseStatusBadge (พื้น soft + ตัวอักษร ink + ring) */
  badgeClass: string;
  /** class ไอคอนและตัวอักษรย้ำสีของขั้นในแถบวงจร */
  inkClass: string;
  /** class พื้น segment ในแถบวงจร */
  stackedClass: string;
  /** ค่าสี hex สำหรับหัว Flex ของ LINE (คนละระบบสีกับ token ฝั่งเว็บโดยตั้งใจ) */
  lineHex: string;
}

export const STATUS_COLORS: Record<CaseStatus, StatusColorEntry> = {
  pending: {
    fillVar: 'var(--color-muted)',
    badgeClass: 'bg-ink/5 text-ink ring-ink/15',
    inkClass: 'text-ink',
    stackedClass: 'bg-muted',
    lineHex: '#475569',
  },
  received: {
    fillVar: 'var(--color-accent-strong)',
    badgeClass: 'bg-accent-sunken text-accent-strong ring-accent-strong/20',
    inkClass: 'text-accent-strong',
    stackedClass: 'bg-accent-strong',
    lineHex: '#134895',
  },
  reviewing: {
    fillVar: 'var(--color-warning-ink)',
    badgeClass: 'bg-warning-soft text-warning-ink ring-warning-ink/20',
    inkClass: 'text-warning-ink',
    stackedClass: 'bg-warning-ink',
    lineHex: '#1E40AF',
  },
  awaiting_budget: {
    fillVar: 'var(--color-warning-ink)',
    badgeClass: 'bg-warning-soft text-warning-ink ring-warning-ink/20',
    inkClass: 'text-warning-ink',
    stackedClass: 'bg-warning-ink',
    lineHex: '#475569',
  },
  assigned: {
    fillVar: 'var(--color-warning-ink)',
    badgeClass: 'bg-warning-soft text-warning-ink ring-warning-ink/20',
    inkClass: 'text-warning-ink',
    stackedClass: 'bg-warning-ink',
    lineHex: '#2064C2',
  },
  in_progress: {
    fillVar: 'var(--color-gold-ink)',
    badgeClass: 'bg-warning-soft text-warning-ink ring-warning-ink/20',
    inkClass: 'text-warning-ink',
    stackedClass: 'bg-gold-ink',
    lineHex: '#0369A1',
  },
  done: {
    fillVar: 'var(--color-success-ink)',
    badgeClass: 'bg-success-soft text-success-ink ring-success-ink/20',
    inkClass: 'text-success-ink',
    stackedClass: 'bg-success-ink',
    lineHex: '#157A57',
  },
  closed: {
    fillVar: 'var(--color-success-ink)',
    badgeClass: 'bg-success-soft text-success-ink ring-success-ink/20',
    inkClass: 'text-success-ink',
    stackedClass: 'bg-success-ink',
    lineHex: '#334155',
  },
  rejected: {
    fillVar: 'var(--color-danger-ink)',
    badgeClass: 'bg-danger-soft text-danger-ink ring-danger-ink/20',
    inkClass: 'text-danger-ink',
    stackedClass: 'bg-danger-ink',
    lineHex: '#B42318',
  },
};

/** สถานะตัวแทนของแต่ละขั้นในแถบวงจร สำหรับดึงสีประจำขั้นจากแผนผังกลาง */
export const STAGE_REPRESENTATIVE = {
  intake: 'received',
  screening: 'reviewing',
  progress: 'in_progress',
  resolved: 'done',
} as const satisfies Record<string, CaseStatus>;

export type StatusStageId = keyof typeof STAGE_REPRESENTATIVE;
