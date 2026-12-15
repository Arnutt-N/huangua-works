#!/usr/bin/env node
// probe-tailwind.mjs — ตรวจว่าไปป์ไลน์ Tailwind จริงสร้างกฎ CSS ให้ข้อความที่คาดหวัง
//
// ใช้พิสูจน์ว่า arbitrary class ในโค้ดถูกสร้างเป็นกฎจริงแทนการเดา postcss ไม่ใช่
// dependency ตรงของโปรเจกต์นี้ จึง resolve ผ่าน @tailwindcss/postcss ที่ขึ้นกับมัน
//
// Usage:
//   node scripts/probe-tailwind.mjs --expect "<literal in generated CSS>" [--expect ...] [--absent "<literal>"]
// Exit 0 = ตรงตามคาดทั้งหมด, 1 = พบจุดไม่ตรง, 2 = ใช้ผิดรูปแบบ
import fs from 'node:fs';
import { createRequire } from 'node:module';

const argv = process.argv.slice(2);
const expects = [];
const absents = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--expect') expects.push(argv[++i]);
  else if (argv[i] === '--absent') absents.push(argv[++i]);
}
if (expects.length === 0 || expects.some((v) => v === undefined)) {
  console.error('usage: node scripts/probe-tailwind.mjs --expect "<literal>" [--expect ...] [--absent "<literal>"]');
  process.exit(2);
}

const require = createRequire(import.meta.url);
const twPath = require.resolve('@tailwindcss/postcss');
const requireFromTw = createRequire(twPath);
const postcssModule = requireFromTw('postcss');
const postcss = postcssModule.default ?? postcssModule;
const twModule = requireFromTw('@tailwindcss/postcss');
const tailwindcss = twModule.default ?? twModule;

const entry = 'src/styles/tokens.css';
const css = fs.readFileSync(entry, 'utf8');
const result = await postcss([tailwindcss()]).process(css, { from: entry });
const out = result.css;

let failures = 0;
for (const literal of expects) {
  if (out.includes(literal)) {
    console.log(`OK expect: ${literal.slice(0, 90)}`);
  } else {
    failures++;
    console.error(`MISS expect: ${literal.slice(0, 90)}`);
    const hits = out.split('\n').filter((l) => /grid-template|max-width|min-width/.test(l));
    console.log('diagnostic lines (กฎที่สร้างจริงใกล้เคียง):');
    for (const h of hits.slice(0, 8)) console.log('  |', h.trim().slice(0, 200));
  }
}
for (const literal of absents) {
  if (out.includes(literal)) {
    failures++;
    console.error(`FAIL absent (ห้ามมีแต่พบ): ${literal.slice(0, 90)}`);
  } else {
    console.log(`OK absent: ${literal.slice(0, 90)}`);
  }
}

console.log(failures > 0 ? 'PROBE FAILED' : 'PROBE PASSED');
process.exit(failures > 0 ? 1 : 0);
