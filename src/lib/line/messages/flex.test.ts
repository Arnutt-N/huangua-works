import { describe, expect, it } from 'vitest';
import {
  caseStatusFlex,
  contactFlex,
  faqMenuFlex,
  handoffNotifyFlex,
  caseConfirmFlex,
  parseConfirmPostback,
  FLEX_THEME,
  type CaseConfirmSummary,
} from './flex';
import type { LineOutgoingMessage } from '../types';
import { BOT_CONSENT_NOTICE } from '../bot/case-flow';

type FlexMsg = Extract<LineOutgoingMessage, { type: 'flex' }>;

function asFlex(msg: LineOutgoingMessage): FlexMsg {
  if (msg.type !== 'flex') throw new Error('expected flex message');
  return msg;
}

describe('caseStatusFlex', () => {
  it.each([
    ['pending', 'รอรับเรื่อง', 'รับเรื่องแล้ว'],
    ['received', 'รับเรื่องแล้ว', 'รอรับเรื่อง'],
  ])('หัวการ์ดสองบรรทัดและขั้นแรกตรงกับสถานะ %s', (status, label, wrongLabel) => {
    const code = 'HG123456789';
    const msg = asFlex(caseStatusFlex(code, status, 'ไฟถนนดับ'));
    const header = msg.contents.header as { contents: { text: string }[] };
    expect(header.contents.map(row => row.text)).toEqual([code, `สถานะปัจจุบัน: ${label}`]);
    const body = msg.contents.body as { contents: unknown[] };
    const firstStep = JSON.stringify(body.contents[2]);
    expect(firstStep).toContain(label);
    expect(firstStep).toContain('กำลังอยู่ในขั้นตอนนี้');
    expect(firstStep).not.toContain(wrongLabel);
  });

  it('returns a flex message with type "flex"', () => {
    const msg = caseStatusFlex('HN123456789', 'received', 'ถนนพัง');
    expect(msg.type).toBe('flex');
  });

  it('includes tracking code in altText', () => {
    const msg = asFlex(caseStatusFlex('HN123456789', 'received', 'ถนนพัง'));
    expect(msg.altText).toContain('HN123456789');
  });

  it('includes Thai status label in altText', () => {
    const msg = asFlex(caseStatusFlex('HN123456789', 'received', 'ถนนพัง'));
    expect(msg.altText).toContain('รับเรื่องแล้ว');
  });

  it('uses bubble container structure with single #134895 header, single-line status, and unified contact button', () => {
    const statuses = ['pending', 'received', 'reviewing', 'assigned', 'in_progress', 'done', 'closed', 'rejected'];
    for (const s of statuses) {
      const msg = asFlex(caseStatusFlex('HN123456789', s, 'ถนนพัง'));
      const header = msg.contents.header as Record<string, unknown>;
      expect(header.backgroundColor).toBe(FLEX_THEME.headerBg);
    }

    const msg = asFlex(caseStatusFlex('HN123456789', 'received', 'ถนนพัง'));
    const contents = msg.contents as Record<string, unknown>;
    expect(contents.type).toBe('bubble');
    expect(contents).toHaveProperty('header');
    expect(contents).toHaveProperty('body');
    expect(contents).toHaveProperty('footer');

    const headerStr = JSON.stringify(contents.header);
    expect(headerStr).toContain('สถานะปัจจุบัน: รับเรื่องแล้ว');
    expect(headerStr).not.toContain('กองช่าง อบต.หัวงัว');

    const bodyStr = JSON.stringify(contents.body);
    expect(bodyStr).not.toContain('ความคืบหน้า');

    const footerButtons = (contents.footer as { contents: Array<{ action: Record<string, unknown> }> }).contents;
    expect(footerButtons[0]?.action).toEqual({
      type: 'message',
      label: 'ติดต่อกองช่าง',
      text: 'ติดต่อกองช่าง',
    });
  });

  it('embeds the title in the body contents', () => {
    const msg = asFlex(caseStatusFlex('HN123456789', 'received', 'ถนนพังหน้าบ้าน'));
    const body = msg.contents.body as { contents: Array<Record<string, unknown>> };
    const titleText = body.contents.find((c) => c.text === 'ถนนพังหน้าบ้าน');
    expect(titleText).toBeDefined();
  });

  it('falls back to raw status string for unknown status', () => {
    const msg = asFlex(caseStatusFlex('HN000000000', 'unknown_status', 'test'));
    expect(msg.altText).toContain('unknown_status');
  });

  it('maps all 8 known statuses to Thai labels', () => {
    const statuses = ['pending', 'received', 'reviewing', 'assigned', 'in_progress', 'done', 'closed', 'rejected'];
    for (const s of statuses) {
      const msg = asFlex(caseStatusFlex('HN000000000', s, 't'));
      expect(msg.altText).not.toContain(s + ':');
    }
  });

  it('keeps timeline circle (12px) and line (2px) geometry identical across statuses and applies past/current/future colors', () => {
    for (const s of ['received', 'in_progress', 'done', 'rejected']) {
      const msg = asFlex(caseStatusFlex('HN123456789', s, 'ถนนพัง'));
      const bodyContents = (msg.contents.body as { contents: Array<Record<string, unknown>> }).contents;
      const rows = bodyContents.filter((c) => c.type === 'box');
      expect(rows.length).toBeGreaterThan(0);

      for (const row of rows) {
        const cols = row.contents as Array<Record<string, unknown>>;
        const railItems = (cols[1] as { contents: Array<Record<string, unknown>> }).contents;
        const [topLine, circle, bottomLine] = railItems;
        expect(topLine).toMatchObject({ width: '2px', height: '6px', flex: 0 });
        expect(circle).toMatchObject({ width: '12px', height: '12px', borderWidth: '2px', flex: 0 });
        expect(bottomLine).toMatchObject({ width: '2px', flex: 1 });
      }
    }

    const inProgress = asFlex(caseStatusFlex('HN123456789', 'in_progress', 'ถนนพัง'));
    const rows = (inProgress.contents.body as { contents: Array<Record<string, unknown>> }).contents.filter(
      (c) => c.type === 'box',
    );
    expect(rows).toHaveLength(4);

    const inspectRow = (row: Record<string, unknown>) => {
      const cols = row.contents as Array<Record<string, unknown>>;
      const stepText = ((cols[0] as { contents: Array<Record<string, unknown>> }).contents[0])!;
      const railItems = (cols[1] as { contents: Array<Record<string, unknown>> }).contents;
      const labelText = ((cols[2] as { contents: Array<Record<string, unknown>> }).contents[0])!;
      return {
        stepColor: stepText.color,
        circleBg: railItems[1]!.backgroundColor,
        circleBorder: railItems[1]!.borderColor,
        bottomLineColor: railItems[2]!.backgroundColor,
        labelColor: labelText.color,
        labelWeight: labelText.weight,
      };
    };

    expect(inspectRow(rows[0]!)).toMatchObject({
      stepColor: FLEX_THEME.pastText,
      circleBg: FLEX_THEME.pastNode,
      circleBorder: FLEX_THEME.pastNode,
      bottomLineColor: FLEX_THEME.pastNode,
      labelColor: FLEX_THEME.pastText,
      labelWeight: 'regular',
    });
    expect(inspectRow(rows[1]!)).toMatchObject({
      stepColor: FLEX_THEME.pastText,
      circleBg: FLEX_THEME.pastNode,
      circleBorder: FLEX_THEME.pastNode,
      bottomLineColor: FLEX_THEME.pastNode,
      labelColor: FLEX_THEME.pastText,
      labelWeight: 'regular',
    });
    expect(inspectRow(rows[2]!)).toMatchObject({
      stepColor: FLEX_THEME.ink,
      circleBg: '#0369A1',
      circleBorder: '#0369A1',
      bottomLineColor: FLEX_THEME.border,
      labelColor: FLEX_THEME.ink,
      labelWeight: 'bold',
    });
    expect(inspectRow(rows[3]!)).toMatchObject({
      stepColor: FLEX_THEME.futureText,
      circleBg: FLEX_THEME.surface,
      circleBorder: FLEX_THEME.border,
      labelColor: FLEX_THEME.futureText,
      labelWeight: 'regular',
    });
  });
});

describe('faqMenuFlex', () => {
  function getBubbles(msg: LineOutgoingMessage): Array<Record<string, unknown>> {
    const contents = asFlex(msg).contents as { type: string; contents: Array<Record<string, unknown>> };
    expect(contents.type).toBe('carousel');
    return contents.contents;
  }

  function getBodyButtons(bubble: Record<string, unknown>): Array<Record<string, unknown>> {
    const body = bubble.body as { contents: Array<Record<string, unknown>> };
    return body.contents.filter((c) => c.type === 'button');
  }

  it('returns a flex carousel message', () => {
    const msg = faqMenuFlex([{ label: 'ถนน', value: 'cat-1' }]);
    expect(msg.type).toBe('flex');
    expect(asFlex(msg).contents.type).toBe('carousel');
  });

  it('has altText about category selection', () => {
    const msg = asFlex(faqMenuFlex([]));
    expect(msg.altText).toContain('หมวดหมู่');
  });

  it('chunks 13 categories + 2 service buttons inline into 3 bubbles without eyebrow or page counter', () => {
    const cats = Array.from({ length: 13 }, (_, i) => ({ label: `หมวด ${i + 1}`, value: `c${i + 1}` }));
    const bubbles = getBubbles(faqMenuFlex(cats));
    expect(bubbles).toHaveLength(3);
    expect(getBodyButtons(bubbles[0]!)).toHaveLength(5);
    expect(getBodyButtons(bubbles[1]!)).toHaveLength(5);
    expect(getBodyButtons(bubbles[2]!)).toHaveLength(5);

    const lastBubbleBody = (bubbles[2]!.body as { contents: Array<Record<string, unknown>> }).contents;
    expect(lastBubbleBody.some((c) => c.type === 'separator')).toBe(false);

    const lastButtons = getBodyButtons(bubbles[2]!);
    expect(lastButtons[3]?.action).toEqual({ type: 'message', label: 'ติดตามงาน', text: 'ติดตามงาน' });
    expect(lastButtons[4]?.action).toEqual({ type: 'message', label: 'ติดต่อกองช่าง', text: 'ติดต่อกองช่าง' });
    expect(lastButtons[3]?.style).toBe('secondary');
    expect(lastButtons[4]?.style).toBe('secondary');
    expect(lastButtons[3]?.color).toBe(FLEX_THEME.surfaceSunken);
    expect(lastButtons[4]?.color).toBe(FLEX_THEME.surfaceSunken);

    for (const b of bubbles) {
      expect(b.size).toBe('kilo');
      const header = b.header as Record<string, unknown>;
      expect(header.backgroundColor).toBe(FLEX_THEME.headerBg);
      const headerStr = JSON.stringify(header);
      expect(headerStr).not.toContain('กองช่าง อบต.หัวงัว');
      expect(headerStr).not.toContain('(หน้า');
    }
  });

  it('every category button uses action type "message" with label as text', () => {
    const cats = [
      { label: 'ถนน-ทางเท้า', value: 'c1' },
      { label: 'ไฟฟ้า', value: 'c2' },
      { label: 'น้ำประปา', value: 'c3' },
    ];
    const bubbles = getBubbles(faqMenuFlex(cats));
    expect(bubbles).toHaveLength(1);
    const buttons = getBodyButtons(bubbles[0]!);
    expect(buttons).toHaveLength(5);
    for (let i = 0; i < cats.length; i++) {
      const action = buttons[i]?.action as Record<string, unknown>;
      expect(action?.type).toBe('message');
      expect(action?.label).toBe(cats[i]!.label);
      expect(action?.text).toBe(cats[i]!.label);
    }
  });

  it('handles empty category list gracefully with 1 service bubble containing the 2 buttons', () => {
    const bubbles = getBubbles(faqMenuFlex([]));
    expect(bubbles).toHaveLength(1);
    const serviceButtons = getBodyButtons(bubbles[0]!);
    expect(serviceButtons).toHaveLength(2);
    expect(serviceButtons[0]?.action).toEqual({ type: 'message', label: 'ติดตามงาน', text: 'ติดตามงาน' });
    expect(serviceButtons[1]?.action).toEqual({ type: 'message', label: 'ติดต่อกองช่าง', text: 'ติดต่อกองช่าง' });
  });

  it('caps total carousel bubbles at LINE limit of 12 while keeping the 2 service buttons', () => {
    const cats = Array.from({ length: 70 }, (_, i) => ({ label: `หมวด ${i + 1}`, value: `c${i + 1}` }));
    const bubbles = getBubbles(faqMenuFlex(cats));
    expect(bubbles).toHaveLength(12);
    const lastButtons = getBodyButtons(bubbles.at(-1)!);
    expect(lastButtons.at(-2)?.action).toEqual({ type: 'message', label: 'ติดตามงาน', text: 'ติดตามงาน' });
    expect(lastButtons.at(-1)?.action).toEqual({ type: 'message', label: 'ติดต่อกองช่าง', text: 'ติดต่อกองช่าง' });
  });
});

describe('contactFlex', () => {
  it('shows contact info, tel button, and chat with staff button without eyebrow', () => {
    const msg = asFlex(contactFlex());
    const contents = msg.contents as Record<string, unknown>;
    expect(contents.type).toBe('bubble');
    const headerStr = JSON.stringify(contents.header);
    expect(headerStr).toContain('ติดต่อกองช่าง');
    expect(headerStr).not.toContain('กองช่าง อบต.หัวงัว');

    const bodyStr = JSON.stringify(contents.body);
    expect(bodyStr).toContain('043-601-494');

    const footerButtons = (contents.footer as { contents: Array<{ action: Record<string, unknown> }> }).contents;
    expect(footerButtons).toHaveLength(2);
    expect(footerButtons[0]?.action).toEqual({ type: 'uri', label: 'โทร. 043-601-494', uri: 'tel:043601494' });
    expect(footerButtons[1]?.action).toEqual({
      type: 'message',
      label: 'แชทกับเจ้าหน้าที่',
      text: 'แชทกับเจ้าหน้าที่',
    });
  });
});

describe('handoffNotifyFlex', () => {
  it('returns a flex message with royal blue header and no eyebrow', () => {
    const msg = asFlex(handoffNotifyFlex());
    expect(msg.type).toBe('flex');
    const header = msg.contents.header as Record<string, unknown>;
    expect(header.backgroundColor).toBe(FLEX_THEME.headerBg);
    expect(JSON.stringify(header)).not.toContain('กองช่าง อบต.หัวงัว');
  });

  it('altText mentions connecting to staff', () => {
    const msg = asFlex(handoffNotifyFlex());
    expect(msg.altText).toContain('เจ้าหน้าที่');
  });

  it('body contains a heading and a sub-text', () => {
    const msg = asFlex(handoffNotifyFlex());
    const body = msg.contents.body as { contents: Array<Record<string, unknown>> };
    expect(body.contents).toHaveLength(2);
    expect(body.contents[0]).toHaveProperty('weight', 'bold');
  });
});

describe('parseConfirmPostback', () => {
  const ACTIONS = [
    'confirm:ok',
    'confirm:cancel',
    'confirm:edit:category',
    'confirm:edit:title',
    'confirm:edit:description',
    'confirm:edit:location',
    'confirm:edit:phone',
    'confirm:edit:photos',
  ];

  it.each(ACTIONS)('%s พร้อม ref', (action) => {
    expect(parseConfirmPostback(`${action}:0123456789abcdef`)).toEqual({ action, ref: '0123456789abcdef' });
  });

  it.each(ACTIONS)('%s จากการ์ดรุ่นเก่า → ref เป็น null', (action) => {
    expect(parseConfirmPostback(action)).toEqual({ action, ref: null });
  });

  it.each([
    'faq:select:1',
    'confirm:delete',
    'confirm:delete:0123456789abcdef',
    'confirm:ok:',
    'confirm:ok:0123456789abcde',
    'confirm:ok:0123456789abcdef0',
    'confirm:ok:0123456789abcdeg',
    'confirm:ok:0123456789abcdef:x',
    '',
  ])('"%s" → null', (data) => {
    expect(parseConfirmPostback(data)).toBeNull();
  });
});

describe('caseConfirmFlex', () => {
  const summary: CaseConfirmSummary = {
    categoryName: 'ถนน-ทางเท้า',
    title: 'ถนนพังหน้าบ้าน',
    description: 'มีหลุมบ่อใหญ่กลางถนน',
    phone: '0812345678',
    photoLabel: 'ไม่แนบรูป',
    location: 'หน้าวัดหัวงัว หมู่ 3',
  };
  // § ข้อความยินยอมสมมติของเทสต์ — wiring กับ BOT_CONSENT_NOTICE จริงตรวจที่ case-flow.test.ts
  const consent = 'การกดยืนยันถือว่ายินยอมให้เก็บข้อมูล ติดต่อ 043-601-494';
  const ref = '0123456789abcdef';

  function bodyContents(msg: LineOutgoingMessage) {
    return (asFlex(msg).contents.body as { contents: Array<Record<string, unknown>> }).contents;
  }

  function footerContents(msg: LineOutgoingMessage) {
    return (asFlex(msg).contents.footer as { contents: Array<Record<string, unknown>> }).contents;
  }

  /** เก็บ action postback ทั้ง bubble (แถวช่อง + footer) */
  function postbackActions(msg: LineOutgoingMessage): Array<{ label: unknown; data: unknown }> {
    const c = asFlex(msg).contents as {
      body: { contents: Array<Record<string, unknown>> };
      footer: { contents: Array<Record<string, unknown>> };
    };
    const out: Array<{ label: unknown; data: unknown }> = [];
    const visit = (node: Record<string, unknown>) => {
      const action = node.action as Record<string, unknown> | undefined;
      if (action?.type === 'postback') out.push({ label: action.label, data: action.data });
      const kids = node.contents as Array<Record<string, unknown>> | undefined;
      kids?.forEach(visit);
    };
    [...c.body.contents, ...c.footer.contents].forEach(visit);
    return out;
  }

  it('returns a bubble flex message with royal blue header and no eyebrow', () => {
    const msg = asFlex(caseConfirmFlex(summary, consent, ref));
    expect(msg.contents.type).toBe('bubble');
    expect(msg.contents).toHaveProperty('header');
    const header = msg.contents.header as Record<string, unknown>;
    expect(header.backgroundColor).toBe(FLEX_THEME.headerBg);
    expect(JSON.stringify(header)).not.toContain('กองช่าง อบต.หัวงัว');
    expect(msg.contents).toHaveProperty('body');
    expect(msg.contents).toHaveProperty('footer');
  });

  it('has one edit button per field with short non-truncating label "แก้ไข"', () => {
    const actions = postbackActions(caseConfirmFlex(summary, consent, ref));
    const edits = actions.filter((a) => typeof a.data === 'string' && a.data.startsWith('confirm:edit:'));
    expect(edits.map((a) => a.data).sort()).toEqual([
      `confirm:edit:category:${ref}`,
      `confirm:edit:description:${ref}`,
      `confirm:edit:location:${ref}`,
      `confirm:edit:phone:${ref}`,
      `confirm:edit:photos:${ref}`,
      `confirm:edit:title:${ref}`,
    ]);
    for (const edit of edits) {
      expect(edit.label).toBe('แก้ไข');
    }
  });

  it('footer has confirm (confirm:ok) and cancel (confirm:cancel) buttons', () => {
    const buttons = footerContents(caseConfirmFlex(summary, consent, ref));
    expect(buttons).toHaveLength(2);
    const datas = buttons.map((b) => (b.action as Record<string, unknown>).data);
    expect(datas).toEqual([`confirm:ok:${ref}`, `confirm:cancel:${ref}`]);
  });

  it('body shows all 4 field values', () => {
    const flat = JSON.stringify(bodyContents(caseConfirmFlex(summary, consent, ref)));
    for (const value of Object.values(summary)) {
      expect(flat).toContain(value);
    }
  });

  it('altText carries the full summary including the consent wording', () => {
    const msg = asFlex(caseConfirmFlex(summary, consent, ref));
    expect(msg.altText).toContain('สรุปเรื่องที่แจ้ง');
    for (const value of Object.values(summary)) {
      expect(msg.altText).toContain(value);
    }
    expect(msg.altText).toContain(consent);
  });

  // § LINE ปฏิเสธทั้งคำขอ (400) ถ้า altText เกิน 1500 UTF-16 code units — ประชาชนจะไม่ได้รับอะไรเลย
  it('altText stays within the LINE limit for long answers, keeping the consent wording and the full body', () => {
    const long = { categoryName: 'ห'.repeat(5000), title: 'ก'.repeat(5000), description: 'ข'.repeat(5000), phone: '0812345678', location: 'ค'.repeat(5000), photoLabel: 'แนบแล้ว 3 รูป' };
    const realConsent = `รูปแนบ 5 รูป\n${BOT_CONSENT_NOTICE}`;
    const msg = asFlex(caseConfirmFlex(long, realConsent, ref));
    expect(msg.altText.length).toBeLessThanOrEqual(1500);
    expect(msg.altText).toContain(realConsent);
    expect(msg.altText).toContain('พิมพ์ "ยืนยัน" / "ยกเลิก"');
    expect(JSON.stringify(bodyContents(msg))).toContain(long.description);
  });

  it('แสดงจำนวนรูปและเบอร์โทรใน altText และแถวสรุป', () => {
    const msg = asFlex(caseConfirmFlex({ ...summary, photoLabel: 'แนบแล้ว 3 รูป' }, consent, ref));
    expect(msg.altText).toContain('รูปแนบ: แนบแล้ว 3 รูป');
    expect(msg.altText).toContain('เบอร์โทรติดต่อ: 0812345678');
    expect(JSON.stringify(bodyContents(msg))).toContain('แนบแล้ว 3 รูป');
  });

  it('altText never cuts an emoji in half', () => {
    for (const pad of ['', 'ก']) {
      const msg = asFlex(caseConfirmFlex({ ...summary, description: pad + '😀'.repeat(2000) }, consent, ref));
      expect(msg.altText.isWellFormed()).toBe(true);
    }
  });

  it('ปุ่มยืนยันส่งเรื่องใช้สีเดียวกับส่วนหัวการ์ด', () => {
    const primary = footerContents(caseConfirmFlex(summary, consent, ref)).find((node) => node.style === 'primary');
    expect(primary).toMatchObject({ type: 'button', color: FLEX_THEME.headerBg });
  });
});
