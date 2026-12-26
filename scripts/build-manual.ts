import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { assembleCombinedMarkdown, extractMermaidBlocks, findBrandingIssues, findForbiddenTerms, MANUAL_ORDER, PMQA_NOTE, replaceMermaidWithImages } from './build-manual-lib';

const manual = resolve('docs/manual');
const dist = join(manual, 'dist');
const stem = join(dist, 'huangua-operations-manual');
const tmp = join(dist, '_manual_tmp');

const DIAGRAM_CAPTIONS = [
  'ช่องทางรับเรื่องของ กองช่าง อบต.หัวงัว',
  'ขั้นตอนของเรื่องตั้งแต่แจ้งจนปิดเรื่อง',
  'สถานะของเรื่องและเส้นทางที่ระบบอนุญาต',
  'ลำดับชั้นสิทธิ์ผู้ใช้งานระบบ',
  'ขั้นตอนทำงานของเจ้าหน้าที่ตั้งแต่รับเรื่องจนปิดเรื่อง',
];

const SECTION_TITLES: Record<string, string> = {
  '00-executive-summary.md': 'ภาพรวมระบบและสิทธิ์การใช้งาน',
  '01-common-operations.md': 'งานพื้นฐานของเจ้าหน้าที่ทุกคน',
  '02-role-officer.md': 'เจ้าหน้าที่ รับเรื่องและดำเนินเรื่อง',
  '03-role-chief.md': 'หัวหน้างาน กำกับงานและงบประมาณ',
  '04-role-head.md': 'หัวหน้ากอง จัดการระบบและแชทบอท',
  '05-role-superadmin.md': 'ผู้ดูแลระบบ งานดูแลระดับสูง',
  '06-citizen-reference.md': 'คู่มือประชาชนและ LINE',
};

/** README front matter up to "## ภาคผนวก" + appendix tail become sections of their own. */
function readmeSplit(content: string): { front: string; appendix: string } {
  const at = content.indexOf('## ภาคผนวก');
  if (at < 0) throw new Error('README.md ไม่พบส่วนภาคผนวก');
  return { front: content.slice(0, at).trim() + '\n', appendix: content.slice(at).trim() + '\n' };
}

function validate(files: Array<{ name: string; content: string }>): void {
  for (const { name, content } of files) {
    const issue = findForbiddenTerms(content)[0];
    if (issue) throw new Error(`${name}:${issue.line} พบคำที่ไม่อยู่ในขอบเขต`);
    const brand = findBrandingIssues(content)[0];
    if (brand) throw new Error(`${name}:${brand.line} ต้องเรียกหน่วยงานว่ากองช่าง ${brand.term}`);
    const notes = content.split(/\r?\n/).filter((line) => line.trim() === PMQA_NOTE);
    if (notes.length !== Number(name === 'README.md')) throw new Error(`${name} มีหมายเหตุผิดจำนวน`);
    for (const [, asset] of content.matchAll(/!\[[^\]]*\]\((assets\/[\w/-]+\.png)\)/g)) {
      if (!asset || !statSync(join(manual, asset)).size) throw new Error(`ไฟล์ภาพว่าง ${asset}`);
    }
  }
}

async function renderDiagrams(page: import('@playwright/test').Page, diagrams: string[]): Promise<string[]> {
  await page.route(/^https?:/, (route) => route.abort());
  await page.addScriptTag({ path: join(dist, 'tools/node_modules/mermaid/dist/mermaid.min.js') });
  const paths: string[] = [];
  for (const [index, diagram] of diagrams.entries()) {
    await page.evaluate(async ({ diagram, index }) => {
      type Renderer = {
        initialize(options: { startOnLoad: boolean; theme?: string; themeVariables?: Record<string, string>; fontFamily?: string }): void;
        render(id: string, text: string): Promise<{ svg: string }>;
      };
      const renderer = (window as Window & { mermaid?: Renderer }).mermaid;
      if (!renderer) throw new Error('ไม่พบ Mermaid');
      renderer.initialize({
        startOnLoad: false,
        theme: 'base',
        fontFamily: '"Noto Sans Thai", sans-serif',
        themeVariables: {
          primaryColor: '#dfedff', primaryTextColor: '#0c121a', primaryBorderColor: '#0f64bf',
          lineColor: '#475569', secondaryColor: '#f2f7fd', tertiaryColor: '#f6f8fb',
          clusterBkg: '#f6f8fb', clusterBorder: '#c7ced8', fontSize: '15px',
        },
      });
      document.body.style.fontFamily = '"Noto Sans Thai", sans-serif';
      document.body.innerHTML = (await renderer.render(`diagram${index}`, diagram)).svg;
      await document.fonts.ready;
    }, { diagram, index });
    const relative = `assets/diagrams/diagram-${String(index + 1).padStart(2, '0')}.png`;
    await page.locator('svg').screenshot({ path: join(manual, relative), timeout: 15000 });
    paths.push(relative);
  }
  return paths;
}

async function main() {
  const files = MANUAL_ORDER.map((name) => ({ name, content: readFileSync(join(manual, name), 'utf8') }));
  const readme = files.find((f) => f.name === 'README.md');
  if (!readme) throw new Error('ไม่พบ README.md');
  if (!readme.content.split(/\r?\n/)[0]?.includes('กองช่าง อบต.หัวงัว')) throw new Error('ชื่อเรื่องคู่มือต้องมี กองช่าง อบต.หัวงัว');
  validate(files);

  const combined = assembleCombinedMarkdown(files);
  const diagrams = extractMermaidBlocks(combined);
  if (diagrams.length < 3) throw new Error('ต้องมีแผนผังอย่างน้อยสามภาพ');
  mkdirSync(join(manual, 'assets/diagrams'), { recursive: true });
  mkdirSync(dist, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });

  const fontDir = join(manual, 'assets/fonts');
  for (const font of ['noto-thai-0E00.woff2', 'noto-latin-basic.woff2', 'noto-latin-ext.woff2']) {
    if (!statSync(join(fontDir, font)).size) throw new Error(`ไม่พบฟอนต์ ${font}`);
  }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 2 });
    const diagramPaths = await renderDiagrams(page, diagrams);
    await page.close();

    const md = stem + '.combined.md';
    writeFileSync(md, replaceMermaidWithImages(combined, diagramPaths), 'utf8');

    const docx = stem + '.docx';
    execFileSync('pandoc', [md, '--from=gfm', '--toc', '--toc-depth=3', `--resource-path=${manual}`, '--to=docx', '-o', docx], { stdio: 'inherit' });
    try {
      execFileSync('python', ['scripts/manual_docx.py', docx], { stdio: 'inherit' });
    } catch (error: unknown) {
      console.warn('ข้ามการตกแต่ง DOCX:', error instanceof Error ? error.message : error);
    }

    const { front, appendix } = readmeSplit(readme.content);
    writeFileSync(join(tmp, 'front.md'), front, 'utf8');
    writeFileSync(join(tmp, 'appendix.md'), appendix, 'utf8');
    const frag = (file: string) => execFileSync('pandoc', [file, '--from=gfm', '--to=html5', '--wrap=none', `--resource-path=${manual}`], { encoding: 'utf8' });

    // diagram PNGs are numbered in MANUAL_ORDER across README then chapters; swap the mermaid fences
    // in each section markdown for its diagram image so the PDF and DOCX show the same pictures.
    let diagramIndex = 0;
    const fragWithDiagrams = (sourceMd: string, outName: string) => {
      const blocks = extractMermaidBlocks(sourceMd).length;
      const withImages = replaceMermaidWithImages(sourceMd, diagramPaths.slice(diagramIndex, diagramIndex + blocks));
      const captions = DIAGRAM_CAPTIONS.slice(diagramIndex, diagramIndex + blocks);
      let captionIndex = 0;
      const captioned = withImages.replace(/!\[แผนผัง \d+\]\(assets\/diagrams\/[^)]+\)/g, (m) => {
        const cap = captions[captionIndex++];
        return cap ? m.replace(/!\[แผนผัง \d+\]/, `![${cap}]`) : m;
      });
      diagramIndex += blocks;
      const withImages2 = captioned;
      const file = join(tmp, outName);
      writeFileSync(file, withImages2, 'utf8');
      return frag(file);
    };

    const sections = [
      { chapter: 0, kicker: 'บทนำ', title: 'ก่อนเริ่มอ่านคู่มือ', html: fragWithDiagrams(front, 'front-d.md') },
      ...MANUAL_ORDER.filter((n) => n !== 'README.md').map((name, i) => ({
        chapter: i + 1,
        kicker: `บทที่ ${i + 1}`,
        title: SECTION_TITLES[name] ?? name,
        html: fragWithDiagrams(readFileSync(join(manual, name), 'utf8'), `ch-${name}`),
      })),
      { chapter: 11, kicker: 'ภาคผนวก', title: 'ตารางสิทธิ์และข้อมูลเทคนิค', html: fragWithDiagrams(appendix, 'appendix-d.md') },
    ];
    const py = (spec: unknown) => JSON.parse(execFileSync('python', ['scripts/manual_pdf.py'], {
      input: JSON.stringify(spec),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })) as { html?: string; toc?: Array<{ level: number; text: string; token: string }>; pages?: Record<string, string>; page_count?: number };

    const pass1 = py({ mode: 'html', sections, pages: null });
    const pdfPage = await browser.newPage();
    await pdfPage.setContent(pass1.html ?? '', { waitUntil: 'load' });
    await pdfPage.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => undefined)));
    });
    const pass1Pdf = join(tmp, 'pass1.pdf');
    await pdfPage.pdf({ path: pass1Pdf, format: 'A4', printBackground: true, preferCSSPageSize: true });
    await pdfPage.close();

    const tocFile = join(tmp, 'pages.json');
    const { pages } = py({ mode: 'extract', pdf: pass1Pdf, toc_file: tocFile });
    const pass2 = py({ mode: 'html', sections, pages: pages ?? {} });
    const pdfPage2 = await browser.newPage();
    await pdfPage2.setContent(pass2.html ?? '', { waitUntil: 'load' });
    await pdfPage2.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => undefined)));
    });
    const pass2Pdf = join(tmp, 'final.pdf');
    await pdfPage2.pdf({ path: pass2Pdf, format: 'A4', printBackground: true, preferCSSPageSize: true, tagged: true });
    await pdfPage2.close();

    const pdf = stem + '.pdf';
    const summary = py({ mode: 'finalize', pdf: pass2Pdf, toc: pass2.toc ?? [], pages: pages ?? {}, out: pdf });
    console.log('PDF หน้า', summary.page_count, 'สารบัญ', (summary as { toc?: unknown[] }).toc?.length ?? 0, 'รายการ');

    for (const path of [docx, pdf]) {
      const { size } = statSync(path);
      if (!size) throw new Error('ไฟล์ส่งออกว่าง');
      console.log(path, size);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'สร้างคู่มือไม่สำเร็จ');
  process.exitCode = 1;
});