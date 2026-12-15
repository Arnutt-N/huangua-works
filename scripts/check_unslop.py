#!/usr/bin/env python3
"""ตรวจรูปแบบข้อความต้องห้ามใน commit message และไฟล์ข้อความที่ส่งเข้ามา

ตรวจ em dash และคำศัพท์ AI vocab ตามรายการใน skill unslop (rule 7 และ 13)
แหล่งข้อความคือ commit ของ branch ปัจจุบันเทียบกับ merge-base กับ origin/main
(ไม่มี origin/main ให้ใช้ main แทน) บวกไฟล์ที่ส่งเป็น argument เช่น body ของ PR

Usage:
  python3 scripts/check_unslop.py [--base <ref>] [file ...]
Exit 0 = สะอาด; 1 = พบจุดต้องแก้; 2 = ใช้การรันไม่ได้ (เช่นไม่อยู่ใน git repo และไม่มีไฟล์)
"""
import re
import subprocess
import sys

EM_DASH = "—"
FLAGGED = [
    "delve", "crucial", "pivotal", "underscore", "showcase", "landscape",
    "tapestry", "testament", "vibrant", "additionally", "facilitate", "leverage",
]
FLAGGED_RE = re.compile(r"\b(" + "|".join(FLAGGED) + r")\b", re.I)


def branch_commits(base):
    result = subprocess.run(
        ["git", "log", f"{base}..HEAD", "--format=%H %s%n%b%x1e"],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        return None
    records = []
    for chunk in result.stdout.split("\x1e"):
        chunk = chunk.strip("\n")
        if not chunk.strip():
            continue
        records.append(chunk)
    return records


def scan(label, text, findings):
    for lineno, line in enumerate(text.splitlines(), 1):
        if EM_DASH in line:
            findings.append(f"{label}:{lineno}: em dash — {line.strip()[:90]}")
        match = FLAGGED_RE.search(line)
        if match:
            findings.append(f"{label}:{lineno}: flagged word '{match.group(1)}' — {line.strip()[:90]}")


def main():
    args = sys.argv[1:]
    base = "origin/main"
    files = []
    i = 0
    while i < len(args):
        if args[i] == "--base":
            i += 1
            base = args[i]
        else:
            files.append(args[i])
        i += 1

    findings = []
    commits = branch_commits(base)
    if commits is None and base == "origin/main":
        commits = branch_commits("main")
    if commits is None:
        commits = []
        if not files:
            print("check_unslop: ไม่ได้อยู่ใน git repo และไม่มีไฟล์ให้ตรวจ", file=sys.stderr)
            return 2
    for idx, record in enumerate(commits):
        scan(f"commit#{idx + 1}", record, findings)

    for path in files:
        try:
            with open(path, encoding="utf-8") as fh:
                scan(path, fh.read(), findings)
        except OSError as exc:
            print(f"check_unslop: อ่านไฟล์ไม่ได้ {path}: {exc}", file=sys.stderr)
            return 2

    for finding in findings:
        print(finding)
    if findings:
        print(f"check_unslop: พบ {len(findings)} จุด")
        return 1
    print("check_unslop: สะอาด (ไม่มี em dash หรือคำต้องห้าม)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
