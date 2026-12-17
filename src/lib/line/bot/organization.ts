import { COPY } from '@/lib/copy';

export const LINE_BOT_NAME = 'กองช่าง ' + COPY.ORG_SHORT;

// § เปลี่ยนเฉพาะชื่อในแม่แบบคำตอบบอท ก่อนเติมชื่อผู้ใช้ ไม่แก้ข้อมูลส่วนกลางหรือชื่อหน่วยงานอื่น
export function formatBotName(template: string): string {
  return template.replaceAll(COPY.ORG_SHORT, (name, offset: number) => {
    const prefix = template.slice(0, offset);
    return /(?:กอง[ก-๙]+|สำนัก[ก-๙]+)\s*$/u.test(prefix) ? name : LINE_BOT_NAME;
  });
}
