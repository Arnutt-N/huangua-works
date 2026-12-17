// § สร้างรูปแบบผิดหนึ่งตำแหน่งไว้ล่วงหน้า ให้ข้อความเดิมได้ผลเดิมทุกครั้ง
// จำกัดเฉพาะคำยาว ไม่เดาคำสั้น เช่น ดี หรือ hi ซึ่งอาจกลายเป็นคำอื่น
const greeting = 'สวัสดี';
const variants = new Set([greeting, 'หวัดดี', 'สวัดดี']);
for (let i = 0; i < greeting.length; i++) {
  const before = greeting.slice(0, i);
  const after = greeting.slice(i + 1);
  variants.add(before + after);
  variants.add(before + greeting[i] + greeting[i] + after);
  if (after) variants.add(before + after[0] + greeting[i] + after.slice(1));
}

export function isGreeting(normalized: string): boolean {
  const text = normalized.replace(/[\s!！.~🙏😊👋🏻-🏿]+$/u, '');
  if (/^(?:hi|hello)$/u.test(text)) return true;

  const stem = text.replace(/\s*(?:ครับ|คับ|ค่ะ|คะ|ค่า|จ้า|จ้ะ|จ๊ะ|ฮะ)$/u, '');
  if (stem === 'ดี') return text !== stem;
  // § ยอมให้กดพยัญชนะผิดหนึ่งตัวภายในคำ แต่ไม่ขยายไปถึงประโยคที่มีคำถามต่อท้าย
  return variants.has(stem) || /^ส(?:[ก-ฮ]ัสด|วั[ก-ฮ]ด|วัส[ก-ฮ])ี$/u.test(stem);
}
