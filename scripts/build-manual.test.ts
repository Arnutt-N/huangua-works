import { expect, it } from 'vitest';
import { assembleCombinedMarkdown, extractMermaidBlocks, findForbiddenTerms, MANUAL_ORDER, replaceMermaidWithImages } from './build-manual-lib';

it('เรียงครบแปดบท', () => {
  expect(MANUAL_ORDER).toHaveLength(8);
  expect(MANUAL_ORDER[0]).toBe('README.md');
  expect(MANUAL_ORDER.at(-1)).toBe('06-citizen-reference.md');
});
it('คงข้อความไทยและลำดับแผนผัง', () => {
  const fence = '\x60\x60\x60';
  const text = fence + 'mermaid\r\n ก \r\n' + fence + '\n' + fence + 'mermaid\nข\n' + fence;
  expect(extractMermaidBlocks(text)).toEqual(['ก', 'ข']);
  expect(extractMermaidBlocks('ข้อความ')).toEqual([]);
  expect(replaceMermaidWithImages(text, ['a.png', 'b.png'])).toBe('![แผนผัง 1](a.png)\n![แผนผัง 2](b.png)');
  expect(() => replaceMermaidWithImages(text, ['a.png'])).toThrow();
});
it('ตรวจคำและหมายเหตุเฉพาะบรรทัด', () => {
  expect(findForbiddenTerms('แจ้งเรื่องใหม่และเลขติดตาม')).toEqual([]);
  expect(findForbiddenTerms('เลขติดตาม\r\nรหัสติดตาม')[0]).toMatchObject({ term: 'รหัสติดตาม', line: 2 });
  expect(findForbiddenTerms('ยกเว้นรายงาน PMQA 4.0 ระหว่างรอปรับเป็น LPA')).toEqual([]);
  expect(findForbiddenTerms('PMQA\nLPA\n043-xxx-xxx 043-123456')).toHaveLength(3);
});
it('คงตำแหน่งภาพและเส้นคั่นบท', () => {
  const image = '![ภาพ](assets/screenshots/home.png)';
  expect(assembleCombinedMarkdown([{ name: 'a', content: image }, { name: 'b', content: 'บทสอง' }])).toBe(image + '\n\n---\n\nบทสอง');
});
