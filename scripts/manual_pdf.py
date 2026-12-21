"""Manual PDF helper: builds the paged HTML, extracts token pages with PyMuPDF, writes TOC bookmarks.

Modes (JSON on stdin):
  {"mode":"html","sections":[...],"pages":{...}|null} -> prints HTML document
  {"mode":"extract","pdf":"...","toc_file":"..."} -> prints {token: page} JSON, saves toc list
  {"mode":"finalize","pdf":"...","toc":[...],"pages":{...},"out":"..."} -> writes out PDF with bookmarks

Playwright rendering happens in scripts/build-manual.ts (Node); this file only formats and post-processes.
"""
from __future__ import annotations

import base64
import html as htmlmod
import json
import os
import re
import sys
from pathlib import Path

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parent))
from manual_pdf_chapters import transform_chapter  # noqa: E402

MANUAL = Path("docs/manual")
FONT_DIR = MANUAL / "assets/fonts"
BOOK_TITLE = "คู่มือปฏิบัติงาน กองช่าง อบต.หัวงัว"
PHONE = "043-601-494"
FONTS = [
    ("noto-thai-0E00.woff2", "U+0E00-0E7F"),
    ("noto-latin-basic.woff2", "U+0000-00FF,U+2000-206F"),
    ("noto-latin-ext.woff2", "U+0100-024F"),
]


def font_css() -> str:
    faces = []
    for name, rng in FONTS:
        b64 = base64.b64encode((FONT_DIR / name).read_bytes()).decode("ascii")
        faces.append(
            '@font-face{font-family:"Noto Sans Thai";src:url("data:font/woff2;base64,'
            + b64 + f'") format("woff2");font-weight:100 900;font-style:normal;unicode-range:{rng}}}'
        )
    return "\n".join(faces)


BASE_CSS = r"""
:root{
  --blue:#0f64bf; --blue-strong:#0049a1; --blue-700:#0056aa;
  --blue-100:#dfedff; --blue-50:#f2f7fd;
  --ink:#0c121a; --muted:#4b5563; --line:#c7ced8; --line-soft:#e2e8f0;
  --sunken:#f6f8fb;
  --green:#0b7a55; --green-soft:#e3f6ee;
  --red:#b42318; --red-soft:#fdeceb;
}
@page{
  size: A4;
  margin: 21mm 16mm 18mm 16mm;
  @top-left{ content:"กองช่าง อบต.หัวงัว"; font-family:"Noto Sans Thai", sans-serif; font-size:8pt; color:var(--muted); vertical-align:bottom; padding-bottom:3mm; }
  @top-right{ content:"คู่มือปฏิบัติงาน กองช่าง อบต.หัวงัว"; font-family:"Noto Sans Thai", sans-serif; font-size:8pt; color:var(--muted); vertical-align:bottom; padding-bottom:3mm; }
  @bottom-center{ content:"หน้า " counter(page) " / " counter(pages); font-family:"Noto Sans Thai", sans-serif; font-size:8pt; color:var(--muted); vertical-align:top; padding-top:3mm; }
  @bottom-left{ content:"คู่มือปฏิบัติงาน กองช่าง อบต.หัวงัว"; font-family:"Noto Sans Thai", sans-serif; font-size:7.5pt; color:var(--muted); vertical-align:top; padding-top:3mm; }
}
@page cover{
  margin:0;
  @top-left{content:none} @top-right{content:none} @bottom-center{content:none} @bottom-left{content:none}
}
html,body{margin:0;padding:0}
body{
  font-family:"Noto Sans Thai", sans-serif;
  font-size:10.2pt; line-height:1.72; color:var(--ink);
  -webkit-print-color-adjust:exact; print-color-adjust:exact;
}
p{margin:0 0 5pt}
strong{font-weight:700; color:var(--ink)}
.chapter{ break-before:page; }
.chapter:first-of-type{ break-before:auto; }
.chapter-head{ border-bottom:2.5pt solid var(--blue); padding-bottom:8pt; margin-bottom:12pt; break-inside:avoid; break-after:avoid; }
.chapter-head, .chapter-head *{ break-inside:avoid; }
.chapter-kicker{ font-size:8.5pt; font-weight:700; color:var(--blue); letter-spacing:.6pt; margin-bottom:1pt; }
h1.chap-title{ font-size:22pt; line-height:1.3; margin:0; color:var(--blue-strong); font-weight:800; letter-spacing:-0.2pt; }
h2.sec{ font-size:14.5pt; line-height:1.4; margin:18pt 0 6pt; padding-left:9pt; border-left:4pt solid var(--blue); color:var(--ink); font-weight:800; break-after:avoid; }
h3.sec{ font-size:11.6pt; margin:12pt 0 4pt; color:var(--blue-700); font-weight:700; break-after:avoid; }
.pgtok{ font-size:1pt; color:transparent; }
ol.steps{ counter-reset:s; list-style:none; margin:4pt 0 8pt; padding:0; }
ol.steps > li{ position:relative; padding-left:26pt; margin:0 0 7pt; break-inside:avoid-page; }
ol.steps > li::before{
  counter-increment:s; content:counter(s);
  position:absolute; left:0; top:2pt; width:17pt; height:17pt; border-radius:50%;
  background:var(--blue); color:#fff; font-weight:800; font-size:9pt; line-height:17pt; text-align:center;
}
ul{ margin:4pt 0 8pt; padding-left:16pt; }
li{ margin-bottom:3pt; break-inside:avoid; }
blockquote.callout{
  margin:4pt 0 6pt; padding:5pt 9pt; border-radius:3pt;
  border-left:3.5pt solid var(--blue); background:var(--blue-50);
  break-inside:avoid; font-size:9.6pt; line-height:1.65;
}
blockquote.callout p{margin:0 0 3pt}
blockquote.callout .callout-hd{ font-weight:800; color:var(--blue-strong); margin:0 0 2pt; }
blockquote.callout .callout-hd::before{ content:""; display:inline-block; width:6pt; height:6pt; margin-right:5pt; border-radius:50%; background:currentColor; vertical-align:1pt; }
blockquote.callout-see{ border-left-color:var(--green); background:var(--green-soft); }
blockquote.callout-see .callout-hd{ color:var(--green); }
blockquote.callout-warn{ border-left-color:var(--red); background:var(--red-soft); }
blockquote.callout-warn .callout-hd{ color:var(--red); }
blockquote.callout-tip{ border-left-color:var(--blue); background:var(--blue-100); }
blockquote.callout-tip .callout-hd{ color:var(--blue-strong); }
blockquote{ margin:5pt 0 8pt; }
code{ font-family:"Noto Sans Thai", monospace; background:var(--sunken); padding:1pt 4pt; border-radius:2pt; font-size:9pt; color:var(--blue-strong); }
pre{ background:var(--sunken); border:0.8pt solid var(--line-soft); border-radius:3pt; padding:7pt 9pt; font-size:8.6pt; line-height:1.5; break-inside:avoid; white-space:pre-wrap; }
pre code{ background:none; padding:0; color:var(--ink); }
.tbl-wrap{ margin:6pt 0 10pt; }
table.md-table{ width:100%; border-collapse:collapse; font-size:8.8pt; line-height:1.5; }
table.md-table th{ background:var(--blue-strong); color:#fff; text-align:left; padding:5pt 6pt; font-weight:700; font-size:8.8pt; border:0.6pt solid var(--blue-strong); }
table.md-table td{ padding:3pt 6pt; border:0.6pt solid var(--line); vertical-align:top; }
table.md-table tr:nth-child(even) td{ background:var(--sunken); }
table.md-table tr{ break-inside:avoid; }
.appendix table.md-table td:first-child{ font-size:8pt; }
figure{ margin:0; }
figcaption{ font-size:8.4pt; color:var(--muted); text-align:center; margin-top:3pt; line-height:1.4; }
.figs{ margin:6pt 0 8pt; break-inside:avoid; }
.fig-single img{ display:block; max-width:100%; max-height:125mm; margin:0 auto; border:0.8pt solid var(--line-soft); border-radius:3pt; }
.fig-phone img{ display:block; max-height:150mm; max-width:100%; margin:0 auto; border:none; }
.fig-row{ display:flex; gap:8pt; align-items:flex-start; justify-content:center; }
.fig-row figure{ flex:1 1 0; max-width:46%; }
.fig-row img{ display:block; max-width:100%; max-height:115mm; margin:0 auto; border:0.8pt solid var(--line-soft); border-radius:3pt; }
img{ box-sizing:border-box; }

/* § ปกเต็มหน้า 210×297mm; เศษช่องขาวขอบขวา/ล่างเกิดจาก Chromium ย่อทั้งเอกสารให้พอดีกล่องพิมพ์
   เมื่อรูป .fig-single/.fig-row มี border 0.8pt ต่อท้ายความกว้าง 100% → img{box-sizing:border-box} แก้ที่ต้นเหตุ */
section.cover{ page:cover; width:210mm; height:297mm; position:relative; break-after:page; color:#fff; overflow:hidden;
  background:linear-gradient(160deg,#0049a1 0%,#0f64bf 52%,#2a7fd4 100%); }
.cover .rings{ position:absolute; right:-42mm; top:-42mm; width:128mm; height:128mm; }
.cover .rings i{ position:absolute; inset:0; border-radius:50%; border:1.1pt solid rgba(255,255,255,.16); }
.cover .rings i:nth-child(2){ inset:17mm; border-color:rgba(255,255,255,.24); }
.cover .rings i:nth-child(3){ inset:38mm; border:none; background:rgba(255,255,255,.09); }
.cover .edge{ position:absolute; inset:0; border:9mm solid rgba(255,255,255,.06); pointer-events:none; }
.cover .inner{ position:absolute; left:20mm; right:20mm; top:56mm; }
.cover .kicker{ display:flex; align-items:center; gap:8pt; font-size:11pt; font-weight:700; letter-spacing:.8pt; color:var(--blue-100); }
.cover .kicker i{ display:inline-block; width:18pt; height:3pt; background:var(--blue-100); border-radius:2pt; }
.cover h1{ font-size:40pt; line-height:1.22; margin:12mm 0 4mm; font-weight:800; letter-spacing:-0.6pt; color:#fff; }
.cover .sub{ font-size:15pt; line-height:1.5; color:var(--blue-100); margin:0 0 12mm; font-weight:600; }
.cover .rule{ width:34mm; height:2.2pt; background:var(--blue-100); margin-bottom:8mm; }
.cover .meta{ font-size:10.5pt; line-height:1.9; color:#eaf3ff; }
.cover .meta b{ color:#fff; font-weight:700; }
.cover .foot{ position:absolute; left:20mm; right:20mm; bottom:22mm; display:flex; justify-content:space-between; align-items:flex-end; font-size:9.5pt; color:var(--blue-100); border-top:0.8pt solid rgba(255,255,255,.35); padding-top:4mm; }

section.toc{ page:tocpage; }
section.ch-toc{ break-before:page; }
@page ch-toc{ @top-right{ content:"สารบัญ"; font-family:"Noto Sans Thai",sans-serif; font-size:8pt; color:#4b5563; vertical-align:bottom; padding-bottom:3mm; } }
section.toc h1{ font-size:22pt; color:var(--blue-strong); font-weight:800; margin:0 0 10pt; }
.toc-row{ display:flex; align-items:baseline; gap:4pt; margin:0 0 3pt; }
.toc-row .dots{ flex:1 1 auto; border-bottom:0.9pt dotted var(--line); min-width:12pt; }
.toc-row .pg{ font-weight:700; color:var(--blue-strong); min-width:14pt; text-align:right; }
.toc-row.lvl1{ font-size:11.2pt; font-weight:800; margin-top:9pt; color:var(--ink); }
.toc-row.lvl2{ margin-left:14pt; font-size:9.6pt; color:var(--ink); font-weight:600; }
.toc-row.lvl3{ margin-left:30pt; font-size:9pt; color:var(--muted); font-weight:400; }
.toc-note{ margin-top:12pt; font-size:8.5pt; color:var(--muted); }
"""


def page_css(sections: list[dict]) -> str:
    out = ['@page tocpage{ @top-right{ content:"สารบัญ"; font-family:"Noto Sans Thai",sans-serif; font-size:8pt; color:#4b5563; vertical-align:bottom; padding-bottom:3mm; } }']
    for s in sections:
        name = f"pg{s['chapter']}"
        label = s["kicker"].replace('"', "")
        out.append(
            f"@page {name}{{ @top-right{{ content:\"{label}\"; font-family:\"Noto Sans Thai\",sans-serif; "
            "font-size:8pt; color:#4b5563; vertical-align:bottom; padding-bottom:3mm; } }"
        )
        out.append(f"section.ch{s['chapter']}{{ page:{name}; }}")
    return "\n".join(out)


def cover_html() -> str:
    return f"""
<section class="cover">
  <div class="rings" aria-hidden="true"><i></i><i></i><i></i></div>
  <div class="edge" aria-hidden="true"></div>
  <div class="inner">
    <div class="kicker"><i></i><span>คู่มือปฏิบัติงาน</span></div>
    <h1>กองช่าง<br>อบต.หัวงัว</h1>
    <div class="rule"></div>
    <p class="sub">ระบบรับเรื่องและติดตามเรื่องบริการสาธารณูปโภค<br>และระบบจองคิวนัดหมายออนไลน์</p>
    <div class="meta">
      <b>สำหรับ</b> เจ้าหน้าที่ กองช่าง อบต.หัวงัว และประชาชน<br>
      <b>โทรศัพท์</b> {PHONE}<br>
      <b>ที่ตั้ง</b> กองช่าง อบต.หัวงัว อำเภอยางตลาด จังหวัดกาฬสินธุ์
    </div>
  </div>
  <div class="foot"><span>ฉบับปรับปรุง 2569</span><span>เอกสารภายในและเผยแพร่ประชาชน</span></div>
</section>"""


def toc_html(toc: list[dict], pages: dict[str, str] | None) -> str:
    rows = []
    for item in toc:
        lvl = min(item["level"], 3)
        pg = (pages or {}).get(item["token"], "") if item["token"] else ""
        dots = '<span class="dots"></span>' if item["token"] else ""
        rows.append(
            f'<div class="toc-row lvl{lvl}"><span class="t">{htmlmod.escape(item["text"])}</span>'
            f'{dots}<span class="pg">{pg}</span></div>'
        )
    return '<section class="toc"><h1>สารบัญ</h1><div class="toc-list">' + "".join(rows) + \
        '<p class="toc-note">เลขหน้าในสารบัญตรงกับเลขหน้าด้านล่างของทุกบท</p></section>'


def inline_images(fragment: str) -> str:
    from io import BytesIO

    from PIL import Image

    def repl(match: re.Match) -> str:
        rel = match.group(1)
        path = MANUAL / rel
        if not path.is_file():
            return match.group(0)
        img = Image.open(path).convert("RGB")
        # screenshot JPEG quality: print A4 at ~900px wide is plenty; keeps the PDF small
        if "liff-phone" in rel:
            img.thumbnail((900, 1800), Image.LANCZOS)
        else:
            img.thumbnail((1400, 1400), Image.LANCZOS)
        buf = BytesIO()
        img.save(buf, "JPEG", quality=82, optimize=True)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return f'src="data:image/jpeg;base64,{b64}"'
    return re.sub(r'src="(assets/[\w/-]+\.(?:png|jpe?g))"', repl, fragment)


def build_html(spec: dict) -> dict:
    sections = []
    all_toc = []
    for s in spec["sections"]:
        out, toc = transform_chapter(s["chapter"], s["title"], inline_images(s["html"]))
        kicker = htmlmod.escape(s["kicker"])
        token = f"@@PG{s['chapter']}_0@@"
        title_html = (f'<h1 class="chap-title" id="ch{s["chapter"]}-title">'
                      f'<span class="pgtok" aria-hidden="true">{token}</span>{htmlmod.escape(s["title"])}</h1>')
        head_html = f'<div class="chapter-head"><div class="chapter-kicker">{kicker}</div>{title_html}</div>' + out
        toc.insert(0, {"level": 1, "text": s["title"], "id": f"ch{s['chapter']}-title", "token": token})
        sections.append({**s, "html": head_html})
        all_toc.extend(t for t in toc if t["level"] <= 3)
    body_parts = [f'<section class="chapter ch{s["chapter"]}">{s["html"]}</section>' for s in sections]
    # the TOC section carries .chapter so the named-page break rules apply uniformly
    toc_section = toc_html(all_toc, spec.get("pages")).replace('<section class="toc">', '<section class="toc chapter ch-toc">')
    body = cover_html() + toc_section + "".join(body_parts)
    css = BASE_CSS + page_css(sections)
    doc = (f'<!doctype html><html lang="th"><head><meta charset="utf-8"><title>{htmlmod.escape(BOOK_TITLE)}</title>'
           f'<style>{font_css()}\n{css}</style></head><body>{body}</body></html>')
    return {"html": doc, "toc": all_toc}


def extract(spec: dict) -> dict:
    doc = pymupdf.open(spec["pdf"])
    found: dict[str, str] = {}
    for pno in range(len(doc)):
        for m in re.finditer(r"@@PG\d+_\d+@@", doc[pno].get_text()):
            found.setdefault(m.group(0), str(pno + 1))
    doc.close()
    Path(spec["toc_file"]).write_text(json.dumps(found, ensure_ascii=False), encoding="utf-8")
    return {"pages": found}


def finalize(spec: dict) -> dict:
    doc = pymupdf.open(spec["pdf"])
    raw = []
    previous = 0
    for item in spec["toc"]:
        pg = spec["pages"].get(item["token"])
        if not pg:
            continue
        level = min(item["level"], 3)
        # outline level cannot jump by more than one below its parent; tighten as needed
        level = max(1, min(level, previous + 1))
        previous = level
        raw.append([level, item["text"], int(pg)])
    # a trailing sub-heading with no later sibling would dangle; trim to valid tree
    entries = []
    for i, (lvl, text, pg) in enumerate(raw):
        nxt = raw[i + 1][0] if i + 1 < len(raw) else 0
        if nxt > lvl + 1:
            continue
        entries.append([lvl, text, pg])
    doc.set_toc(entries)
    # scrub the invisible page tokens so copied text and search never show @@PG..@@
    tokens = [item["token"] for item in spec["toc"] if item.get("token")]
    for pno in range(len(doc)):
        page = doc[pno]
        if "@@PG" not in page.get_text():
            continue
        # § search the whole token, not just its "@@PG" prefix: redacting the prefix
        # leaves the "_12@@" tail visible in copied text
        for token in tokens:
            for hit in page.search_for(token):
                page.add_redact_annot(hit, fill=False)
        page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)
    # § เขียนลงไฟล์ชั่วคราวก่อนแล้วค่อยแทนที่: ถ้าโปรแกรมอ่าน PDF เปิดไฟล์ปลายทางค้างอยู่
    # การ save ทับจะได้ Permission denied และเสีย PDF รอบก่อนไปด้วย; os.replace ล้มเหลวแล้วไฟล์เดิมยังครบ
    out = spec["out"]
    staged = out + ".new"
    try:
        doc.save(staged, garbage=3, deflate=True)
        doc.close()
        os.replace(staged, out)
    except PermissionError:
        if os.path.exists(staged):
            os.remove(staged)
        raise SystemExit(f"ไม่สามารถเขียนทับ {out} ได้ เพราะไฟล์ถูกเปิดค้างอยู่ในโปรแกรมอื่น ปิดไฟล์แล้วรันใหม่")
    count = len(doc)
    doc.close()
    return {"toc": entries, "page_count": count}


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
    spec = json.load(sys.stdin)
    mode = spec["mode"]
    if mode == "html":
        result = build_html(spec)
    elif mode == "extract":
        result = extract(spec)
    elif mode == "finalize":
        result = finalize(spec)
    else:
        raise SystemExit(f"unknown mode {mode}")
    json.dump(result, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()