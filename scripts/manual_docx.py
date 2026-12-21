"""Decorate the pandoc-generated DOCX: Thai font, colours, header/footer, cover page.

Usage: python scripts/manual_docx.py docs/manual/dist/huangua-operations-manual.docx
Requires python-docx. If unavailable, fails loudly and build-manual.ts skips it with a warning.
"""
from __future__ import annotations

import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor

sys.stdout.reconfigure(encoding="utf-8")

FONT = "Noto Sans Thai"
FALLBACK = "TH Sarabun New"
BLUE = RGBColor(0x00, 0x49, 0xA1)
BLUE_MID = RGBColor(0x0F, 0x64, 0xBF)
MUTED = RGBColor(0x4B, 0x55, 0x63)
INK = RGBColor(0x0C, 0x12, 0x1A)
GREEN = RGBColor(0x0B, 0x7A, 0x55)
RED = RGBColor(0xB4, 0x23, 0x18)


def set_font(style, name: str, size: float | None = None, bold: bool | None = None, color: RGBColor | None = None) -> None:
    style.font.name = name
    rpr = style.element.get_or_add_rPr()
    fonts = rpr.find(qn("w:rFonts"))
    if fonts is None:
        fonts = OxmlElement("w:rFonts")
        rpr.append(fonts)
    for attr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        fonts.set(qn(attr), name)
    if size is not None:
        style.font.size = Pt(size)
    if bold is not None:
        style.font.bold = bold
    if color is not None:
        style.font.color.rgb = color


def shade(paragraph, fill: str) -> None:
    ppr = paragraph._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    ppr.append(shd)


def border_left(paragraph, color: str, size: int = 18) -> None:
    ppr = paragraph._p.get_or_add_pPr()
    borders = OxmlElement("w:pBdr")
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), str(size))
    left.set(qn("w:space"), "6")
    left.set(qn("w:color"), color)
    borders.append(left)
    ppr.append(borders)


def add_field(run, instr: str) -> None:
    fld = OxmlElement("w:fldSimple")
    fld.set(qn("w:instr"), instr)
    t = OxmlElement("w:t")
    t.text = "1"
    r = OxmlElement("w:r")
    r.append(t)
    fld.append(r)
    run._r.addnext(fld)


def add_cover(doc: Document) -> None:
    anchor = doc.paragraphs[0]
    lines = [
        ("คู่มือปฏิบัติงาน", 16, BLUE_MID, True, 200),
        ("กองช่าง อบต.หัวงัว", 34, BLUE, True, 60),
        ("ระบบรับเรื่องและติดตามเรื่องบริการสาธารณูปโภค", 14, INK, False, 260),
        ("และระบบจองคิวนัดหมายออนไลน์", 14, INK, False, 0),
        ("สำหรับเจ้าหน้าที่ กองช่าง อบต.หัวงัว และประชาชน", 11, MUTED, False, 140),
        ("โทรศัพท์ 043-601-494", 11, MUTED, False, 0),
        ("ฉบับปรับปรุง 2569", 10, MUTED, False, 240),
    ]
    for text, size, color, bold, before in lines:
        p = anchor.insert_paragraph_before()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(before / 20)
        run = p.add_run(text)
        run.font.size = Pt(size)
        run.font.bold = bold
        run.font.color.rgb = color
        rpr = run._r.get_or_add_rPr()
        fonts = OxmlElement("w:rFonts")
        for attr in ("w:ascii", "w:hAnsi", "w:cs"):
            fonts.set(qn(attr), FONT)
        rpr.append(fonts)
    anchor.insert_paragraph_before().add_run().add_break(WD_BREAK.PAGE)


def add_header_footer(doc: Document) -> None:
    for section in doc.sections:
        section.different_first_page_header_footer = True
        header = section.header
        hp = header.paragraphs[0] if header.paragraphs else header.add_paragraph()
        hp.text = ""
        run = hp.add_run("กองช่าง อบต.หัวงัว")
        run.font.size = Pt(8)
        run.font.color.rgb = MUTED
        run.font.name = FONT
        hp.alignment = WD_ALIGN_PARAGRAPH.LEFT
        footer = section.footer
        fp = footer.paragraphs[0] if footer.paragraphs else footer.add_paragraph()
        fp.text = ""
        fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r1 = fp.add_run("หน้า ")
        r1.font.size = Pt(8)
        r1.font.color.rgb = MUTED
        r2 = fp.add_run()
        add_field(r2, "PAGE")
        r3 = fp.add_run(" / ")
        r3.font.size = Pt(8)
        r3.font.color.rgb = MUTED
        r4 = fp.add_run()
        add_field(r4, "NUMPAGES")
        for r in (r1, r3):
            r.font.name = FONT


def style_doc(doc: Document) -> None:
    for name in ("Normal", "Body Text", "First Paragraph", "Compact"):
        if name in [s.name for s in doc.styles]:
            set_font(doc.styles[name], FONT, 10.5, color=INK)
    if "Normal" in [s.name for s in doc.styles]:
        doc.styles["Normal"].paragraph_format.space_after = Pt(4)
        doc.styles["Normal"].paragraph_format.line_spacing = 1.35
    for name, size, color in (("Heading 1", 20, BLUE), ("Heading 2", 14, INK), ("Heading 3", 11.5, BLUE_MID)):
        if name in [s.name for s in doc.styles]:
            set_font(doc.styles[name], FONT, size, True, color)
            doc.styles[name].paragraph_format.space_before = Pt(14 if name != "Heading 1" else 0)
            doc.styles[name].paragraph_format.space_after = Pt(6)
            doc.styles[name].paragraph_format.keep_with_next = True
    if "Block Text" in [s.name for s in doc.styles]:
        set_font(doc.styles["Block Text"], FONT, 9.5, color=INK)


def decorate_callouts(doc: Document) -> None:
    for p in doc.paragraphs:
        text = p.text.strip()
        if p.style.name == "Block Text":
            low = text[:12]
            if low.startswith("จะเห็น:"):
                shade(p, "E3F6EE")
                border_left(p, "0B7A55")
            elif low.startswith(("ข้อควรระวัง:", "สำคัญ:")):
                shade(p, "FDECEB")
                border_left(p, "B42318")
            else:
                shade(p, "F2F7FD")
                border_left(p, "0F64BF")


def main() -> None:
    path = Path(sys.argv[1])
    doc = Document(str(path))
    style_doc(doc)
    decorate_callouts(doc)
    add_header_footer(doc)
    add_cover(doc)
    doc.save(str(path))
    print("DOCX ตกแต่งแล้ว", path)


if __name__ == "__main__":
    main()