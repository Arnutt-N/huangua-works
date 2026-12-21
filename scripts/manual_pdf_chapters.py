"""Transform pandoc html5 fragments into manual chapters (callouts, steps, figures) for PDF build.

Reads JSON spec on stdin lines: {"chapter": int, "title": str, "html": str}
Outputs JSON to stdout: {"html": str, "toc": [{"level": int, "text": str, "id": str, "token": str}]}

Run with python -I? no, needs markdown_it installed; run plain python with PYTHONIOENCODING=utf-8.
"""
import html as htmlmod
import json
import re
import sys

from markdown_it import MarkdownIt

sys.stdout.reconfigure(encoding="utf-8")
sys.stdin.reconfigure(encoding="utf-8")

CALLOUT_RE = re.compile(r'^\s*<p><strong>(จะเห็น|ข้อควรระวัง|เคล็ดลับ|หมายเหตุ|สำคัญ|ตรวจสอบ):</strong>')
KIND = {
    "จะเห็น": ("see", "จะเห็น"),
    "ข้อควรระวัง": ("warn", "ข้อควรระวัง"),
    "เคล็ดลับ": ("tip", "เคล็ดลับ"),
    "หมายเหตุ": ("note", "หมายเหตุ"),
    "สำคัญ": ("warn", "สำคัญ"),
    "ตรวจสอบ": ("note", "ตรวจสอบ"),
}

_plain = MarkdownIt("commonmark", {"html": False})


def plain_text(fragment: str) -> str:
    txt = _plain.renderInline(fragment)
    txt = re.sub(r"<[^>]+>", "", txt)
    return htmlmod.unescape(txt).strip()


def callout_kind(blockquote_html: str):
    inner = blockquote_html[len("<blockquote>"):-len("</blockquote>")]
    m = CALLOUT_RE.match(inner)
    if not m:
        return None
    return KIND.get(m.group(1))


def transform_chapter(chapter: int, title: str, fragment: str):
    toc = []
    counter = {"n": 0}

    # chapter title comes from the chapter name, not the first markdown heading
    fragment = re.sub(r"<h1(\s[^>]*)?>.*?</h1>\s*", "", fragment, count=1, flags=re.S)

    def heading(m):
        level = int(m.group(1))
        text = m.group(3)
        counter["n"] += 1
        hid = f"ch{chapter}-h{counter['n']}"
        token = f"@@PG{chapter}_{counter['n']}@@"
        toc.append({
            "level": level,
            "text": plain_text(text),
            "id": hid,
            "token": token if level <= 3 else "",
        })
        cls = f" lvl{level}"
        if level == 1:
            return (f'<h1 class="chap-title{cls}" id="{hid}">'
                    f'<span class="pgtok" aria-hidden="true">{token}</span>{text}</h1>')
        tok = f'<span class="pgtok" aria-hidden="true">{token}</span>' if level <= 3 else ""
        return f'<h{level} class="sec{cls}" id="{hid}">{tok}{text}</h{level}>'

    out = re.sub(r"<h([1-6])(\s[^>]*)?>(.*?)</h\1>", heading, fragment, flags=re.S)

    def blockquote(m):
        bq = m.group(0)
        kind = callout_kind(bq)
        if not kind:
            return bq
        ident, label = kind
        bq = CALLOUT_RE.sub(f'<p class="callout-hd"><span class="callout-ic"></span>{label}</p><p class="callout-body">', bq, count=1)
        # second <p class="callout-body"> stays; mark all paragraphs after header
        inner = bq[len("<blockquote>"):-len("</blockquote>")]
        inner = inner.replace("<p>", '<p class="callout-body">')
        return f'<blockquote class="callout callout-{ident}">{inner}</blockquote>'

    out = re.sub(r"<blockquote>.*?</blockquote>", blockquote, out, flags=re.S)

    def figures(m):
        p = m.group(0)
        imgs = re.findall(r'<img src="([^"]+)" alt="([^"]*)"[^>]*/?>', p)
        if not imgs:
            return p
        if len(imgs) != len(re.findall(r"<img ", p)):
            return p
        only = re.sub(r"<img[^>]*/?>", "", p).replace("<p>", "").replace("</p>", "").strip()
        if only:
            return p
        cls = "fig-row" if len(imgs) > 1 else "fig-single"
        # § ตรวจจาก alt ด้วย เพราะ build_html inline รูปเป็น data URI ก่อนเรียก transform
        if len(imgs) == 1 and ("liff-phone" in imgs[0][0] or "โทรศัพท์" in imgs[0][1]):
            cls = "fig-phone"
        body = []
        for src, alt in imgs:
            if not alt:
                body.append(f'<figure><img src="{htmlmod.escape(src)}" alt=""></figure>')
            else:
                body.append(f'<figure><img src="{htmlmod.escape(src)}" alt="{htmlmod.escape(alt)}">'
                            f'<figcaption>{htmlmod.escape(alt)}</figcaption></figure>')
        return f'<div class="figs {cls}">{"".join(body)}</div>'

    out = re.sub(r"<p>\s*(?:<img[^>]*/?>\s*)+</p>", figures, out, flags=re.S)

    # tables: wrap for horizontal fit and mark header row via thead (already present)
    out = out.replace('<ol type="1">', '<ol class="steps">').replace('<ol start="', '<ol class="steps" start="')
    out = out.replace("<table>", '<div class="tbl-wrap"><table class="md-table">').replace("</table>", "</table></div>")

    # chapter header block: kicker + title handled by wrapper; hide h1 from normal flow styling via CSS
    return out, toc


def main():
    results = []
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        job = json.loads(line)
        chapter = int(job["chapter"])
        title = job["title"]
        out, toc = transform_chapter(chapter, title, job["html"])
        results.append({"chapter": chapter, "title": title, "html": out, "toc": toc})
    json.dump(results, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()