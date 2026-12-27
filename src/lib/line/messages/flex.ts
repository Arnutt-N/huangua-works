import { COPY } from '@/lib/copy';
import {
  STATUS_LABELS_TH_CITIZEN,
  isCaseStatus,
} from '../../cases/state-machine';
import type { LineQuickReply, LineOutgoingMessage } from '../types';

/**
 * ชุดสีมาตรฐานสำหรับ LINE Flex Message — ถอดจาก DESIGN.md และ src/styles/tokens.css
 * (blue 255 + off-white blue-tinted surface ตามกฎ No-Cream, ไม่มีโทนทอง)
 */
export const FLEX_THEME = {
  headerBg: '#134895',
  accent: '#2064C2',
  surface: '#F9FBFE',
  surfaceRaised: '#FFFFFF',
  surfaceSunken: '#EDF3FB',
  ink: '#111827',
  muted: '#576275',
  subtleOnDark: '#E2ECFC',
  border: '#CBD4E1',
  success: '#157A57',
  successSoft: '#E6F5EF',
  successInk: '#0F5C41',
  danger: '#B42318',
  dangerSoft: '#FEF2F2',
  dangerInk: '#911B12',
  slate: '#334155',
  pastNode: '#94A3B8',
  pastText: '#64748B',
  futureText: '#94A3B8',
} as const;

const ITEMS_PER_BUBBLE = 5;
const MAX_BUBBLES = 12; // เพดานสูงสุดของ LINE Carousel

/**
 * header มาตรฐานโทนน้ำเงินของระบบ — ใช้ร่วมกันทุก LINE Flex Message เพื่อความเป็นหนึ่งเดียว
 */
export function flexHeader(
  title: string,
  subtitle?: string,
  bgColor: string = FLEX_THEME.headerBg,
): Record<string, unknown> {
  const textContents: Record<string, unknown>[] = [
    { type: 'text', text: title, color: '#FFFFFF', size: 'lg', weight: 'bold', wrap: true },
  ];
  if (subtitle) {
    textContents.push({ type: 'text', text: subtitle, color: FLEX_THEME.subtleOnDark, size: 'xs', wrap: true });
  }

  return {
    type: 'box',
    layout: 'vertical',
    paddingAll: '16px',
    spacing: 'xs',
    backgroundColor: bgColor,
    contents: textContents,
  };
}

const NORMAL_STATUS_STAGES: ReadonlyArray<string> = [
  'รับเรื่องแล้ว',
  'ตรวจสอบและมอบหมาย',
  'กำลังดำเนินการ',
  'ดำเนินการเสร็จสิ้น',
];

function resolveStatusTimeline(status: string): {
  stages: ReadonlyArray<string>;
  activeIdx: number;
  statusColor: string;
  isRejected: boolean;
} {
  if (status === 'rejected') {
    return {
      stages: ['รับเรื่องแล้ว', 'ไม่อนุมัติ / ยุติเรื่อง'],
      activeIdx: 1,
      statusColor: FLEX_THEME.danger,
      isRejected: true,
    };
  }
  if (status === 'done' || status === 'closed') {
    return {
      stages: NORMAL_STATUS_STAGES,
      activeIdx: 3,
      statusColor: FLEX_THEME.success,
      isRejected: false,
    };
  }
  if (status === 'in_progress') {
    return {
      stages: NORMAL_STATUS_STAGES,
      activeIdx: 2,
      statusColor: '#0369A1',
      isRejected: false,
    };
  }
  if (status === 'reviewing' || status === 'awaiting_budget' || status === 'assigned') {
    return {
      stages: NORMAL_STATUS_STAGES,
      activeIdx: 1,
      statusColor: FLEX_THEME.accent,
      isRejected: false,
    };
  }
  return {
    stages: status === 'pending'
      ? [STATUS_LABELS_TH_CITIZEN.pending, ...NORMAL_STATUS_STAGES.slice(1)]
      : NORMAL_STATUS_STAGES,
    activeIdx: 0,
    statusColor: FLEX_THEME.accent,
    isRejected: false,
  };
}

function buildStatusTimelineRows(status: string): Record<string, unknown>[] {
  const { stages, activeIdx, statusColor, isRejected } = resolveStatusTimeline(status);

  return stages.map((stageLabel, idx) => {
    const isCompleted = idx < activeIdx;
    const isCurrent = idx === activeIdx;
    const textColor = isCurrent ? FLEX_THEME.ink : isCompleted ? FLEX_THEME.pastText : FLEX_THEME.futureText;
    const nodeBorderColor = isCurrent ? statusColor : isCompleted ? FLEX_THEME.pastNode : FLEX_THEME.border;
    const nodeBgColor = isCurrent ? statusColor : isCompleted ? FLEX_THEME.pastNode : FLEX_THEME.surface;
    const topLineColor = idx === 0
      ? FLEX_THEME.surface
      : idx <= activeIdx
        ? FLEX_THEME.pastNode
        : FLEX_THEME.border;
    const bottomLineColor = idx === stages.length - 1
      ? FLEX_THEME.surface
      : idx < activeIdx
        ? FLEX_THEME.pastNode
        : FLEX_THEME.border;

    const detailContents: Record<string, unknown>[] = [
      {
        type: 'text',
        text: stageLabel,
        size: 'sm',
        weight: isCurrent ? 'bold' : 'regular',
        color: textColor,
        wrap: true,
      },
    ];

    if (isCurrent && !isRejected && status !== 'done' && status !== 'closed') {
      detailContents.push({
        type: 'text',
        text: 'กำลังอยู่ในขั้นตอนนี้',
        size: 'xs',
        color: statusColor,
        margin: 'xs',
      });
    } else if (isCurrent && (status === 'done' || status === 'closed')) {
      detailContents.push({
        type: 'text',
        text: status === 'closed' ? 'ปิดเรื่องเรียบร้อยแล้ว' : 'ดำเนินการเสร็จสิ้นแล้ว',
        size: 'xs',
        color: statusColor,
        margin: 'xs',
      });
    }

    return {
      type: 'box',
      layout: 'horizontal',
      spacing: 'md',
      margin: idx === 0 ? 'md' : 'none',
      contents: [
        {
          // § LINE Flex ไม่รองรับ width บน text โดยตรง — ครอบด้วย box width คงที่เพื่อให้คอลัมน์ตรงกันทุกแถว
          type: 'box',
          layout: 'vertical',
          width: '44px',
          flex: 0,
          paddingTop: '2px',
          contents: [
            {
              type: 'text',
              text: `ขั้น ${idx + 1}`,
              size: 'xs',
              color: textColor,
              weight: isCurrent ? 'bold' : 'regular',
            },
          ],
        },
        {
          // § รวมเส้นบน + จุดวงกลม + เส้นล่างไว้ในแถวเดียว เพื่อให้เส้นแนบสนิทกับวงกลมโดยไม่มีช่องว่างระหว่างแถว
          type: 'box',
          layout: 'vertical',
          width: '14px',
          flex: 0,
          alignItems: 'center',
          contents: [
            {
              type: 'box',
              layout: 'vertical',
              width: '2px',
              height: '6px',
              flex: 0,
              backgroundColor: topLineColor,
              contents: [],
            },
            {
              type: 'box',
              layout: 'vertical',
              width: '12px',
              height: '12px',
              flex: 0,
              cornerRadius: '30px',
              borderWidth: '2px',
              borderColor: nodeBorderColor,
              backgroundColor: nodeBgColor,
              contents: [],
            },
            {
              type: 'box',
              layout: 'vertical',
              width: '2px',
              flex: 1,
              backgroundColor: bottomLineColor,
              contents: [],
            },
          ],
        },
        {
          type: 'box',
          layout: 'vertical',
          flex: 1,
          paddingTop: '1px',
          paddingBottom: idx === stages.length - 1 ? '4px' : '16px',
          contents: detailContents,
        },
      ],
    };
  });
}

export function caseStatusFlex(trackingCode: string, status: string, title: string): LineOutgoingMessage {
  const label = isCaseStatus(status) ? STATUS_LABELS_TH_CITIZEN[status] : status;

  return {
    type: 'flex',
    altText: `สถานะเรื่อง ${trackingCode}: ${label}`,
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '16px',
        spacing: 'xs',
        backgroundColor: FLEX_THEME.headerBg,
        contents: [
          { type: 'text', text: trackingCode, color: '#FFFFFF', size: 'xl', weight: 'bold' },
          {
            type: 'text',
            text: `สถานะปัจจุบัน: ${label}`,
            color: '#FFFFFF',
            size: 'sm',
            weight: 'bold',
            margin: 'sm',
            wrap: true,
          },
        ],
      },
      body: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surface,
        paddingAll: '16px',
        contents: [
          { type: 'text', text: title, wrap: true, size: 'md', weight: 'bold', color: FLEX_THEME.ink },
          { type: 'separator', margin: 'md', color: FLEX_THEME.border },
          ...buildStatusTimelineRows(status),
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surfaceRaised,
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            action: { type: 'message', label: 'ติดต่อกองช่าง', text: 'ติดต่อกองช่าง' },
            style: 'secondary',
            color: FLEX_THEME.surfaceSunken,
            height: 'sm',
          },
        ],
      },
    },
  };
}

type CarouselItem =
  | { kind: 'category'; label: string; value: string }
  | { kind: 'service'; label: string; text: string };

const MENU_SERVICE_ITEMS: ReadonlyArray<Extract<CarouselItem, { kind: 'service' }>> = [
  { kind: 'service', label: 'ติดตามงาน', text: 'ติดตามงาน' },
  { kind: 'service', label: 'ติดต่อกองช่าง', text: 'ติดต่อกองช่าง' },
];

function buildMenuBubble(items: CarouselItem[], isLast: boolean): Record<string, unknown> {
  const hasCategory = items.some((item) => item.kind === 'category');
  const bodyContents: Record<string, unknown>[] = items.map((item) => ({
    type: 'button',
    action: {
      type: 'message',
      label: item.label,
      text: item.kind === 'category' ? item.label : item.text,
    },
    style: 'secondary',
    color: FLEX_THEME.surfaceSunken,
    height: 'sm',
  }));

  return {
    type: 'bubble',
    size: 'kilo',
    header: hasCategory
      ? flexHeader(COPY.INTAKE_LABEL, 'เลือกหมวดหมู่')
      : flexHeader('บริการเพิ่มเติม', 'เลือกช่องทางที่ต้องการ'),
    body: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: FLEX_THEME.surface,
      paddingAll: '14px',
      spacing: 'sm',
      contents: bodyContents,
    },
    footer: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: FLEX_THEME.surfaceRaised,
      paddingAll: '12px',
      contents: [
        {
          type: 'text',
          text: isLast ? `โทร. ${COPY.ORG_PHONE} · จ-ศ 08:30-16:30` : 'ปัดซ้ายเพื่อดูรายการเพิ่มเติม',
          size: 'xs',
          color: FLEX_THEME.muted,
          align: 'center',
          wrap: true,
        },
      ],
    },
  };
}

export function faqMenuFlex(categories: { label: string; value: string }[]): LineOutgoingMessage {
  const maxCategories = MAX_BUBBLES * ITEMS_PER_BUBBLE - MENU_SERVICE_ITEMS.length;
  const items: CarouselItem[] = [
    ...categories.slice(0, maxCategories).map((c) => ({ kind: 'category' as const, label: c.label, value: c.value })),
    ...MENU_SERVICE_ITEMS,
  ];

  const chunks: CarouselItem[][] = [];
  for (let i = 0; i < items.length && chunks.length < MAX_BUBBLES; i += ITEMS_PER_BUBBLE) {
    chunks.push(items.slice(i, i + ITEMS_PER_BUBBLE));
  }

  return {
    type: 'flex',
    altText: 'เลือกหมวดหมู่เรื่องที่แจ้ง',
    contents: {
      type: 'carousel',
      contents: chunks.map((chunk, idx) => buildMenuBubble(chunk, idx === chunks.length - 1)),
    },
  };
}

export function contactFlex(): LineOutgoingMessage {
  return {
    type: 'flex',
    altText: `ติดต่อกองช่าง ${COPY.ORG_SHORT} โทร. ${COPY.ORG_PHONE}`,
    contents: {
      type: 'bubble',
      header: flexHeader('ติดต่อกองช่าง', `${COPY.ORG_SHORT} อ.ยางตลาด จ.กาฬสินธุ์`),
      body: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surface,
        paddingAll: '16px',
        spacing: 'sm',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            contents: [
              { type: 'text', text: 'เวลาทำการ', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
              { type: 'text', text: 'จ-ศ 08:30-16:30 น.', size: 'sm', color: FLEX_THEME.ink, weight: 'bold', flex: 5, wrap: true },
            ],
          },
          {
            type: 'box',
            layout: 'horizontal',
            contents: [
              { type: 'text', text: 'โทรศัพท์', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
              { type: 'text', text: COPY.ORG_PHONE, size: 'sm', color: FLEX_THEME.ink, weight: 'bold', flex: 5, wrap: true },
            ],
          },
          {
            type: 'box',
            layout: 'horizontal',
            contents: [
              { type: 'text', text: 'สถานที่', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
              { type: 'text', text: `${COPY.ORG_FULL} อ.ยางตลาด จ.กาฬสินธุ์`, size: 'sm', color: FLEX_THEME.ink, flex: 5, wrap: true },
            ],
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surfaceRaised,
        paddingAll: '14px',
        spacing: 'sm',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: `โทร. ${COPY.ORG_PHONE}`, uri: COPY.ORG_PHONE_TEL },
            style: 'secondary',
            color: FLEX_THEME.surfaceSunken,
            height: 'sm',
          },
          {
            type: 'button',
            action: { type: 'message', label: 'แชทกับเจ้าหน้าที่', text: 'แชทกับเจ้าหน้าที่' },
            style: 'primary',
            color: FLEX_THEME.headerBg,
            height: 'sm',
          },
        ],
      },
    },
  };
}

export function handoffNotifyFlex(): LineOutgoingMessage {
  return {
    type: 'flex',
    altText: 'กำลังเชื่อมต่อเจ้าหน้าที่',
    contents: {
      type: 'bubble',
      header: flexHeader('ติดต่อเจ้าหน้าที่'),
      body: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surface,
        paddingAll: '16px',
        contents: [
          { type: 'text', text: 'กำลังเชื่อมต่อเจ้าหน้าที่', weight: 'bold', size: 'md', color: FLEX_THEME.ink },
          { type: 'text', text: 'กรุณารอสักครู่ เจ้าหน้าที่จะตอบกลับโดยเร็วที่สุด', wrap: true, size: 'sm', color: FLEX_THEME.muted, margin: 'md' },
        ],
      },
    },
  };
}

// ─── ยืนยันเรื่อง (confirm bubble + ปุ่มแก้รายช่อง) ─────────────────────────

/** ช่องที่แก้จาก bubble ยืนยันได้ — ตรงกับ step ของ case-flow ทีละตัว */
export type ConfirmEditableField = 'category' | 'title' | 'description' | 'phone' | 'location' | 'photos';

/**
 * § postback protocol ของ bubble ยืนยัน — union ปิด (ไม่มี prefix match กว้างๆ)
 * engine แยก confirm:* ออกจาก postback อื่นด้วย parseConfirmPostback เท่านั้น
 */
export type CaseConfirmAction =
  | 'confirm:ok'
  | 'confirm:cancel'
  | 'confirm:edit:category'
  | 'confirm:edit:title'
  | 'confirm:edit:description'
  | 'confirm:edit:phone'
  | 'confirm:edit:location'
  | 'confirm:edit:photos';

/** ref = ลายนิ้วมือของข้อมูลบนการ์ด (draftRef) — null คือการ์ดรุ่นเก่าที่ปุ่มยังไม่พก ref */
export interface CaseConfirmPostback {
  action: CaseConfirmAction;
  ref: string | null;
}

const CONFIRM_ACTIONS: ReadonlySet<string> = new Set<string>([
  'confirm:ok',
  'confirm:cancel',
  'confirm:edit:category',
  'confirm:edit:title',
  'confirm:edit:description',
  'confirm:edit:phone',
  'confirm:edit:location',
  'confirm:edit:photos',
]);

/** แยก postback ดิบที่ข้าม boundary (webhook) เข้ามา — `<action>` หรือ `<action>:<ref>` นอกนั้นคืน null */
export function parseConfirmPostback(data: string): CaseConfirmPostback | null {
  if (CONFIRM_ACTIONS.has(data)) return { action: data as CaseConfirmAction, ref: null };
  const cut = data.lastIndexOf(':');
  const action = data.slice(0, cut);
  const ref = data.slice(cut + 1);
  if (!CONFIRM_ACTIONS.has(action) || !/^[0-9a-f]{16}$/.test(ref)) return null;
  return { action: action as CaseConfirmAction, ref };
}

export interface CaseConfirmSummary {
  categoryName: string;
  title: string;
  description: string;
  phone: string;
  location: string;
  photoLabel: string;
}

const CONFIRM_FIELD_ROWS: ReadonlyArray<{ field: ConfirmEditableField; label: string; key: keyof CaseConfirmSummary }> = [
  { field: 'category', label: 'หมวดหมู่', key: 'categoryName' },
  { field: 'title', label: 'หัวข้อ', key: 'title' },
  { field: 'description', label: 'รายละเอียด', key: 'description' },
  { field: 'phone', label: 'เบอร์โทรติดต่อ', key: 'phone' },
  { field: 'location', label: 'ที่ตั้ง', key: 'location' },
  { field: 'photos', label: 'รูปแนบ', key: 'photoLabel' },
];

/**
 * § LINE จำกัด altText ที่ 1500 UTF-16 code units เกินแล้วปฏิเสธทั้งคำขอ (400) ข้อความอื่นใน
 * reply เดียวกันหายไปด้วย — ตัดเฉพาะคำตอบของผู้ใช้ ข้อความแจ้งทราบ PDPA ต้องอยู่ครบ
 * body ของ bubble ยังแสดงคำตอบเต็ม
 */
const ALT_TEXT_FIELD_MAX: Record<keyof CaseConfirmSummary, number> = {
  categoryName: 100,
  title: 180,
  description: 420,
  phone: 20,
  location: 180,
  photoLabel: 40,
};

function clipForAltText(summary: CaseConfirmSummary, key: keyof CaseConfirmSummary): string {
  const value = summary[key];
  const max = ALT_TEXT_FIELD_MAX[key];
  if (value.length <= max) return value;
  // ตัดครึ่งตัวแรกของ surrogate pair ที่ค้างท้าย ไม่ให้อีโมจิขาดครึ่ง
  return `${value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/**
 * bubble สรุปก่อนส่งเรื่อง — 6 แถวช่อง (รวมเบอร์โทรและรูปแนบ) + ปุ่มแก้ไขรายช่อง + ยืนยัน/ยกเลิก
 *
 * § consentNotice (ข้อความแจ้งทราบ PDPA) ส่งเข้ามาเป็น param จาก case-flow เพื่อเลี่ยง
 * import cycle — ข้อความนี้แสดงทั้งใน body และ altText
 */
export function caseConfirmFlex(
  summary: CaseConfirmSummary,
  consentNotice: string,
  ref: string,
): LineOutgoingMessage {
  const altText =
    `สรุปเรื่องที่แจ้ง:\n\nหมวดหมู่: ${clipForAltText(summary, 'categoryName')}\nหัวข้อ: ${clipForAltText(summary, 'title')}\nรายละเอียด: ${clipForAltText(summary, 'description')}\nเบอร์โทรติดต่อ: ${clipForAltText(summary, 'phone')}\nสถานที่: ${clipForAltText(summary, 'location')}\nรูปแนบ: ${clipForAltText(summary, 'photoLabel')}\n\n${consentNotice}\n\nกดปุ่ม "ยืนยัน" เพื่อส่งเรื่อง หรือพิมพ์ "ยืนยัน" / "ยกเลิก" ได้เช่นกัน`;

  return {
    type: 'flex',
    altText,
    contents: {
      type: 'bubble',
      header: flexHeader('สรุปเรื่องที่แจ้ง', 'ตรวจสอบข้อมูลก่อนกดยืนยันส่งเรื่อง'),
      body: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surface,
        paddingAll: '16px',
        spacing: 'md',
        contents: [
          // § action ที่ box ทั้งแถว (ไม่ซ้อน button ใน box ที่มี action) — แตะตรงไหนก็แก้ช่องนั้นได้
          ...CONFIRM_FIELD_ROWS.map((row) => ({
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            paddingTop: '6px',
            paddingBottom: '6px',
            action: {
              type: 'postback',
              label: 'แก้ไข',
              data: `confirm:edit:${row.field}:${ref}`,
              displayText: `แก้${row.label}`,
            },
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                flex: 5,
                contents: [
                  { type: 'text', text: row.label, size: 'xs', color: FLEX_THEME.muted },
                  { type: 'text', text: summary[row.key], wrap: true, size: 'sm', weight: 'bold', color: FLEX_THEME.ink },
                ],
              },
              {
                type: 'text',
                text: 'แก้ไข',
                size: 'sm',
                weight: 'bold',
                color: FLEX_THEME.accent,
                flex: 2,
                align: 'end',
                gravity: 'center',
              },
            ],
          })),
          { type: 'separator', margin: 'md', color: FLEX_THEME.border },
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: FLEX_THEME.surfaceSunken,
            cornerRadius: 'md',
            paddingAll: '12px',
            margin: 'md',
            contents: [
              { type: 'text', text: consentNotice, wrap: true, size: 'xs', color: FLEX_THEME.muted },
            ],
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surfaceRaised,
        paddingAll: '14px',
        spacing: 'sm',
        contents: [
          {
            type: 'button',
            action: {
              type: 'postback',
              label: 'ยืนยันส่งเรื่อง',
              data: `confirm:ok:${ref}`,
              displayText: 'ยืนยัน',
            },
            style: 'primary',
            color: FLEX_THEME.headerBg,
            height: 'sm',
          },
          {
            type: 'button',
            action: {
              type: 'postback',
              label: 'ยกเลิก',
              data: `confirm:cancel:${ref}`,
              displayText: 'ยกเลิก',
            },
            style: 'secondary',
            color: FLEX_THEME.surfaceSunken,
            height: 'sm',
          },
        ],
      },
    },
  };
}

/** ปุ่มเลือกตัวเลือก geography (postback `geo:pick:...`) — label ต้องสั้นไม่ตัดบนจอ */
export interface GeoChoiceItem {
  label: string;
  data: string;
  highlight?: boolean;
}

/** การ์ดเลือกที่ตั้ง (จังหวัด/อำเภอ/ตำบล/หมู่บ้าน) แบบ jsk-app: หัวการ์ดน้ำเงิน + ปุ่มตัวเลือกในตัว + quickReply */
export function geoChoiceFlex(
  title: string,
  subtitle: string,
  items: ReadonlyArray<GeoChoiceItem>,
  quickReply: LineQuickReply,
): LineOutgoingMessage {
  return {
    type: 'flex',
    altText: `${title}\n${items.map((item) => `- ${item.label}`).join('\n')}`,
    // § ห้ามส่ง quickReply.items ว่าง — LINE ตอบ 400 แล้วทั้งการ์ดไม่ถึงผู้ใช้
    ...(quickReply.items.length ? { quickReply } : {}),
    contents: {
      type: 'bubble',
      header: flexHeader(title, subtitle),
      body: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surface,
        paddingAll: '14px',
        spacing: 'sm',
        contents: items.map((item) => ({
          type: 'button',
          style: item.highlight ? 'primary' : 'secondary',
          ...(item.highlight ? { color: FLEX_THEME.headerBg } : { color: FLEX_THEME.surfaceSunken }),
          height: 'sm',
          action: {
            type: 'postback',
            label: item.label,
            data: item.data,
            displayText: item.label,
          },
        })),
      },
    },
  };
}
