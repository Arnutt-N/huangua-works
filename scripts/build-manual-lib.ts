export const MANUAL_ORDER = [
  'README.md', '00-executive-summary.md', '01-common-operations.md', '02-role-officer.md',
  '03-role-chief.md', '04-role-head.md', '05-role-superadmin.md', '06-citizen-reference.md',
] as const;
export const PMQA_NOTE = 'ยกเว้นรายงาน PMQA 4.0 ระหว่างรอปรับเป็น LPA';

const mermaidBlocks = () => /^ {0,3}`{3}mermaid[^\S\r\n]*\r?\n([\s\S]*?)^ {0,3}`{3}[^\S\r\n]*(?=\r?$)/gm;

export function extractMermaidBlocks(md: string): string[] {
  return Array.from(md.matchAll(mermaidBlocks()), (match) => (match[1] ?? '').trim());
}

export function replaceMermaidWithImages(md: string, imagePaths: string[], altPrefix = 'แผนผัง'): string {
  if (extractMermaidBlocks(md).length !== imagePaths.length) {
    throw new Error('จำนวนแผนผังและไฟล์ภาพไม่ตรงกัน');
  }
  let index = 0;
  return md.replace(mermaidBlocks(), () => {
    const path = imagePaths[index++];
    return `![${altPrefix} ${index}](${path})`;
  });
}

export function findForbiddenTerms(md: string): Array<{ term: string; line: number; context: string }> {
  const terms = /แจ้งเหตุออนไลน์|แจ้งเหตุ|แจ้งปัญหา|ติดตามงาน|เช็คเรื่อง|คำร้อง|รหัสติดตามงาน|รหัสติดตาม|จัดการคำร้อง|043-xxx-xxx|043-123456|PMQA/gi;
  return md.split(/\r?\n/).flatMap((context, index) => context.trim() === PMQA_NOTE ? [] :
    Array.from(context.matchAll(terms), ([term]) => ({ term, line: index + 1, context })));
}

export function assembleCombinedMarkdown(files: Array<{ name: string; content: string }>): string {
  return files.map(({ content }) => content.trim()).join('\n\n---\n\n');
}

export const BOOK_TITLE = 'คู่มือปฏิบัติงาน กองช่าง อบต.หัวงัว';

/** ชื่อหน่วยงานต้องมี "กองช่าง" นำทุกครั้งที่เอ่ยถึง */
export function findBrandingIssues(md: string): Array<{ term: string; line: number }> {
  const terms = /(?<!กองช่าง )(?:อบต\.หัวงัว|องค์การบริหารส่วนตำบลหัวงัว)/g;
  return md.split(/\r?\n/).flatMap((context, index) =>
    Array.from(context.matchAll(terms), ([term]) => ({ term, line: index + 1 })));
}
