import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { assembleCombinedMarkdown, extractMermaidBlocks, findForbiddenTerms, MANUAL_ORDER, PMQA_NOTE, replaceMermaidWithImages } from './build-manual-lib';

const manual = resolve('docs/manual');
const dist = join(manual, 'dist');
const stem = join(dist, 'huangua-operations-manual');
const htmlPath = stem + '.tmp.html';

async function main() {
  const files = MANUAL_ORDER.map((name) => ({ name, content: readFileSync(join(manual, name), 'utf8') }));
  for (const { name, content } of files) {
    const issue = findForbiddenTerms(content)[0];
    if (issue) throw new Error(`${name}:${issue.line} พบคำที่ไม่อยู่ในขอบเขต`);
    const notes = content.split(/\r?\n/).filter((line) => line.trim() === PMQA_NOTE);
    if (notes.length !== Number(name === 'README.md')) throw new Error(`${name} มีหมายเหตุผิดจำนวน`);
    for (const [, asset] of content.matchAll(/!\[[^\]]*\]\((assets\/screenshots\/[\w-]+\.png)\)/g)) {
      if (!asset || !statSync(join(manual, asset)).size) throw new Error(`ไฟล์ภาพว่าง ${asset}`);
    }
  }
  const combined = assembleCombinedMarkdown(files);
  const diagrams = extractMermaidBlocks(combined);
  if (diagrams.length < 3) throw new Error('ต้องมีแผนผังอย่างน้อยสามภาพ');
  mkdirSync(join(manual, 'assets/diagrams'), { recursive: true });
  mkdirSync(dist, { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 2 });
    await page.route(/^https?:/, (route) => route.abort());
    await page.addScriptTag({ path: join(dist, 'tools/node_modules/mermaid/dist/mermaid.min.js') });
    const paths: string[] = [];
    for (const [index, diagram] of diagrams.entries()) {
      await page.evaluate(async ({ diagram, index }) => {
        type Renderer = {
          initialize(options: { startOnLoad: boolean }): void;
          render(id: string, text: string): Promise<{ svg: string }>;
        };
        const renderer = (window as Window & { mermaid?: Renderer }).mermaid;
        if (!renderer) throw new Error('ไม่พบ Mermaid');
        renderer.initialize({ startOnLoad: false });
        document.body.innerHTML = (await renderer.render(`diagram${index}`, diagram)).svg;
        await document.fonts.ready;
      }, { diagram, index });
      const relative = `assets/diagrams/diagram-${String(index + 1).padStart(2, '0')}.png`;
      await page.locator('svg').screenshot({ path: join(manual, relative), timeout: 15000 });
      paths.push(relative);
    }
    const md = stem + '.combined.md';
    writeFileSync(md, replaceMermaidWithImages(combined, paths), 'utf8');
    const args = [md, '--from=gfm', '--toc', '--toc-depth=3', `--resource-path=${manual}`];
    const docx = stem + '.docx';
    const pdf = stem + '.pdf';
    execFileSync('pandoc', [...args, '--to=docx', '-o', docx], { stdio: 'inherit' });
    execFileSync('pandoc', [...args, '--to=html5', '--standalone', '--embed-resources', '-o', htmlPath], { stdio: 'inherit' });
    await page.setContent(readFileSync(htmlPath, 'utf8'));
    await page.addStyleTag({ content: 'body{font-family:"TH Sarabun New",Sarabun,"Leelawadee UI",Tahoma,sans-serif;margin:0} img{max-width:100%;max-height:220mm;width:auto;height:auto;object-fit:contain} td,th{border:1px solid #888;padding:4px} table{border-collapse:collapse} figure,tr{break-inside:avoid}' });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (img) => img.decode()));
    });
    await page.pdf({ path: pdf, format: 'A4', printBackground: true, margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' } });
    for (const path of [docx, pdf]) {
      const { size } = statSync(path);
      if (!size) throw new Error('ไฟล์ส่งออกว่าง');
      console.log(path, size);
    }
  } finally {
    rmSync(htmlPath, { force: true });
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'สร้างคู่มือไม่สำเร็จ');
  process.exitCode = 1;
});
