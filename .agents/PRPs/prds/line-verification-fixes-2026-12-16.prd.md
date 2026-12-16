# PRD — แก้ findings จากการตรวจ LINE 2026-12-16 (LF-01 ถึง LF-15)

## Problem

ประชาชนต้องแจ้งเรื่อง ติดตามผล และคุยกับเจ้าหน้าที่ผ่าน LINE OA ได้ตลอดช่องทาง เจ้าหน้าที่ต้องคุมบอท ตั้ง intent FAQ ริชเมนู และ broadcast ได้จากหน้าแอดมินโดยไม่ต้องแก้ฐานข้อมูลโดยตรง

การตรวจวันที่ 2026-12-16 รัน unit 78 ไฟล์ integration 26 ไฟล์ typecheck lint และเรียก LINE API แบบอ่านอย่างเดียว วัดได้ว่า token ใช้ได้จริง โควตาแบบจำกัดเดือนละ 300 ข้อความ และยอดใช้ขณะวัดเป็น 0 ไล่โค้ดและวัดผลร่วมกันพบข้อบกพร่องที่ปิดกั้นงานข้างต้นดังตาราง

| ID | ข้อบกพร่อง | ผลกระทบ | หลักฐาน |
|---|---|---|---|
| LF-01 | `bot_engine_v2` เปิดจาก settings API และหน้า settings ไม่ได้ ค่าเริ่มเป็น `false` ที่ `src/lib/line/settings.ts:39` และ engine อ่านที่ `src/lib/line/bot/engine.ts:654` | เจ้าหน้าที่แก้ intent ในหน้าแอดมินได้ แต่บอทไม่ใช้ intent จนกว่าจะแก้แถว `chat_settings` ใน DB ตรง | rg ทั้ง `src/` พบชื่อนี้แค่ใน settings.ts, engine.ts และเทส |
| LF-02 | `sendAdminReply` ไม่เช็คโหมดห้องและเจ้าของห้องที่เซิร์ฟเวอร์ หน้าจอล็อกไว้อย่างเดียวที่ `chat-area.tsx` | staff คนใดก็ยิงข้อความใส่ห้องบอทหรือห้องที่ปิดแล้วผ่าน API ได้ | ไล่โค้ด `src/lib/line/conversation/message-service.ts:216` |
| LF-03 | retry ของข้อความที่ค้างสถานะ `sending` คืนผลสำเร็จปลอมเมื่อแถวเก่า | ประชาชนไม่ได้รับข้อความ แต่หน้าจอบอกว่าส่งแล้ว | ชนิดผลมี `pending` ที่ `message-service.ts:209` และการเช็คซ้ำที่ `:247` |
| LF-04 | broadcast send route อัปเดตสถานะแบบไม่มีเงื่อนไขที่ `src/app/api/line/admin/broadcasts/[id]/send/route.ts:30` | ส่งซ้ำแถว `cancelled` หรือ `failed` ให้กลับมามีชีวิต batch ที่ fail แล้วเป็น terminal จึง fail ใหม่โดยไม่เรียก LINE | อ่านโค้ดจริงบรรทัด 26-30 |
| LF-05 | ข้อความต้อนรับตอนกดเพิ่มเพื่อนไม่สนธง `bot_enabled` | ปิดบอทแล้ว ผู้ใช้ใหม่ยังได้รับข้อความต้อนรับ | ไล่โค้ด `handleFollowEvent` ใน engine.ts |
| LF-06 | postback ยืนยันการแจ้งเรื่องและ CSAT ไม่เช็คโหมดห้องและธง `bot_enabled` | กดยืนยันส่งเคสได้แม้ห้องย้ายไปเจ้าหน้าที่ดูแลแล้ว | ไล่โค้ด `handlePostbackEvent` ใน engine.ts |
| LF-07 | ข้อความตอบของบอทไม่ broadcast ขึ้นห้องที่เจ้าหน้าที่เปิดค้างอยู่ | เจ้าหน้าที่ในห้องเดียวกันเห็นข้อความประชาชนสด แต่ไม่เห็นคำตอบบอทจนกว่าจะโหลดใหม่ | ไล่โค้ด `recordBotReplies` และตัว broadcast ใน message-service |
| LF-08 | ข้อความ flex location sticker แสดงเป็นคำว่า flex location sticker ในแชทเจ้าหน้าที่ | เจ้าหน้าที่อ่านบริบทเคสและ CSAT หลังโหลดใหม่ไม่ได้ | type `Message` ตัด `flexPayload` และ `locationData` ทิ้ง |
| LF-09 | verify-env ไม่เช็ค `LINE_CHANNEL_SECRET` และ `LINE_CHANNEL_ACCESS_TOKEN` | build ผ่านได้ทั้งที่ช่อง LINE มืดสนิทเมื่อ env หาย | อ่าน `scripts/verify-env.ts` |
| LF-10 | เช็คลิสต์ cron ใน `.env.example` มี 8 งาน ขาด `queue-notify` | ตั้ง cron-job.org ตามเช็คลิสต์ทำให้การแจ้งเตือนคิวไม่วิ่ง | เทียบ 9 cron routes จริงใน repo |
| LF-11 | เรียก LINE API บาง route ไม่ผ่าน circuit breaker และบางตัวไม่มี timeout และ `getProfile` ไม่ encode userId | LINE ล่มแล้วหน้าจอแอดมินค้างนานและ fail ช้า | ไล่โค้ด `src/lib/line/client.ts` |
| LF-12 | `getHeaders` ใส่ token ที่หายเป็นคำว่า undefined ใน Bearer | error ที่ LINE คืนอ่านยากและเสียรอบ retry เปล่า | ไล่โค้ด `client.ts:32` |
| LF-13 | canned response routes ไม่เขียน audit log และใช้สิทธิ์ `STAFF_ROLES` ที่กว้างกว่าระบบอื่น | การแก้ข้อความสำเร็จรูปตามรอยตรวจย้อนหลังไม่ได้ | ไล่โค้ด canned routes เทียบ intents routes |
| LF-14 | รายการห้องแชทตัดที่ 500 ห้องแบบเงียบ | ห้องเก่าเกิน 500 หายจากหน้าจอโดยไม่มีสัญญาณ | ไล่โค้ด `conversations/route.ts` |
| LF-15 | ชุดเทส conversation ดูเหมือนค้างหลังจบผลในรอบตรวจครั้งแรก แต่รันซ้ำบนเครื่องว่างจบปกติใน 11 วินาที exit 0 และแยกเดี่ยวทุกไฟล์ก็จบปกติ ไม่ reproduce เป็น defect | งานนี้เป็นเพียงการยืนยันซ้ำ ไม่ใช่การแก้โค้ดจนกว่าจะ reproduce ได้ | วัดซ้ำ 2026-12-16 ใน `.audit/iso-all2.log` (6 ไฟล์ 91 เคส exit 0) |

## Scope

| กลุ่มงาน | Findings | ผลลัพธ์ที่ผู้ใช้เห็น |
|---|---|---|
| Tranche A ความถูกต้องระดับ P0 | LF-01, LF-02, LF-03, LF-04 | ปิดเปิด intent จากหน้า settings ได้ เจ้าหน้าที่ส่งแชทผิดห้องไม่ได้ ข้อความค้างไม่โกหกว่าส่งแล้ว broadcast ที่ยกเลิกหรือพลาดแล้วส่งซ้ำไม่ได้ |
| Tranche B พฤติกรรมบอทให้ตรงกัน | LF-05, LF-06, LF-07, LF-08 | พฤติกรรม follow และ postback สอดคล้องกับธงปิดบอทและโหมดห้อง เจ้าหน้าที่เห็นคำตอบบอทสดและอ่านข้อความพิเศษได้ |
| Tranche C ความทนทานและ env as code | LF-09 ถึง LF-15 | build ฟ้องเมื่อ LINE env หาย รายการ cron ครบ เรียก LINE ทนทานขึ้น canned ทุกการแก้มี audit รายการห้องบอกเมื่อถูกตัด เทสจบโปรเซสสะอาด |

## Out of scope

- งาน operations ที่ไม่ใช่โค้ด รายการนี้เป็นเงื่อนไขของการพิสูจน์สด ไม่ใช่ task ในแผน
- ตั้ง `NEXT_PUBLIC_LIFF_ID` และ build ใหม่
- เตรียม S3 endpoint region bucket และ access key
- ยืนยันตาราง cron-job.org ครบ 9 งานและ URL webhook ใน LINE Developers Console
- ค่า `bot_enabled`, `bot_engine_v2`, `business_hours`, `welcome_message` บนฐานข้อมูล production
- หน้าเชื่อมเคสเข้าห้องแชทใน UI เพราะตอนนี้มีเฉพาะ API เป็นงานเพิ่มฟีเจอร์ ไม่ใช่การแก้บั๊ก
- endpoint `chatbot-stats` ที่ไม่มีผู้เรียกใน UI ตอนนี้ ตัดสินใจแยกต่างหากในด่านรีวิว
- การลบ dead exports เดิม เช่น `handleEvent`, `getRefollowCount`, `lineUserIdFromPlaceholderEmail`, `clearLineQuotaCache` ระบุไว้เฉย ๆ ไม่ลบในรอบนี้
- การแก้ schema และ migration ทุกข้อใน PRD นี้ปิดได้ในชั้นแอปพลิเคชัน

## Acceptance criteria

- settings API รับและคืน `bot_engine_v2` ได้ และหน้า settings ปิดเปิดค่านี้ได้โดยเจ้าหน้าที่ระดับ ADMIN
- `sendAdminReply` ปฏิเสธการส่งเข้าห้องที่โหมดไม่ใช่ `human_active` ด้วยผลลัพธ์แบบตายตัวที่ route แปลงเป็น HTTP 409
- retry ด้วย `clientTempId` เดิมบนแถว `sending` ที่เกินเวลาที่กำหนดต้องส่ง push ซ้ำจริง ไม่คืนผลสำเร็จปลอม
- broadcast send บนแถว `cancelled` และ `failed` คืน HTTP 409 และไม่เรียก LINE
- ปิด `bot_enabled` แล้ว follow ไม่สร้างข้อความต้อนรับ และกดยืนยัน postback ไม่สร้างเคสตามพฤติกรรมที่ด่านรีวิวเคาะ
- ข้อความตอบของบอทปรากฏในห้องที่เจ้าหน้าที่เปิดอยู่โดยไม่ต้องโหลดหน้าใหม่ผ่าน SSE
- ข้อความ flex location sticker แสดงข้อความอ่านรู้เรื่องแทนคำดิบในแชทเจ้าหน้าที่
- verify-env ฟ้องเมื่อ LINE env ของ production หายหรือสั้นผิดปกติ และยังฟ้อง LIFF ครึ่งเดียวเหมือนเดิม
- `.env.example` รายการ cron ครบ 9 งานรวม `queue-notify`
- ทุก task มี regression test ที่ตอนแรกแดงและแก้แล้วเขียว
- `npx tsc --noEmit` ผ่าน `npx eslint .` ไม่มี error ใหม่ `npx vitest run` ผ่านชุด unit และชุด LINE integration ผ่านเมื่อ Docker stack ขึ้นอยู่

## Constraints และ dependencies

- ใช้ `npx` เท่านั้นเพราะ `pnpm` ค้างในเครื่องนี้ตาม AGENTS.md
- คอมเมนต์และข้อความผู้ใช้เป็นภาษาไทย คอมเมนต์ที่อธิบายเหตผลของโค้ดขึ้นต้นด้วย `§`
- `getDb()` เป็น async lazy singleton ต้อง `await getDb()` ในฟังก์ชันไม่ใช้ที่ module scope
- ห้ามแก้ schema และ migration ในรอบนี้
- ค่าเริ่มของ `bot_engine_v2` ยังคง `false` การเปิดใช้ต้องมาจากการกดในหน้า settings ของผู้ดูแลเท่านั้น
- โควตา production วัดได้ว่าเดือนละ 300 ข้อความ การเปิด intent และข้อความตอบบอทกินโควตานี้ ผู้ดูแลต้องรู้ก่อนเปิด
- integration tests ต้องใช้ Postgres ที่ `DATABASE_URL` และ up-redis ผ่าน Upstash REST run ด้วย `--config vitest.integration.config.ts` เท่านั้น
- สาม suites ที่ต้องใช้ฐานข้อมูลแยกต้องการชื่อฐานข้อมูล `huangua_disposable_test` บน localhost และธง `BROADCAST_DISPOSABLE=1`, `HANDOFF_DISPOSABLE=1`, `LINE_TX_DISPOSABLE=1`
- เครื่องนี้มีบริการอื่นครอบพอร์ต 8080 อยู่ก่อนแล้ว รอบตรวจจึงส่ง Upstash URL ไปที่พอร์ต 8081 ของ compose stack แทน
- GitHub Actions ถูกปิดอยู่โดยตั้งใจ เกตจริงคือ local gates กับ Vercel preview

## Success metrics

- local gates ครบชุดเขียวบนเครื่องที่ Docker stack ขึ้นอยู่ `npx tsc --noEmit`, `npx eslint .`, `npx vitest run`, `npm run lint:ui`, ชุด LINE integration
- `npx tsx scripts/verify-env.ts` ออกด้วยรหัส 0 หลัง operations เติม `NEXT_PUBLIC_LIFF_ID` และ LINE env ครบ
- เช็คลิสต์สดบน staging ที่กดรอบเดียวเห็นผล ปิดและเปิด `bot_engine_v2` แล้ว intent ตอบและไม่ตอบตามค่า ส่งแชทเข้าห้องบอทแล้วได้ 409 กดส่ง broadcast ที่ยกเลิกแล้วได้ 409
- ไม่มีพฤติกรรมถดถอยในเส้นทาง FAQ การติดตามเคส และการแจ้งเรื่อง วัดจากเทสเดิมที่ต้องผ่านโดยไม่แก้ข้อความคาดหวังยกเว้นจุดที่ PRD ระบุว่าพฤติกรรมเปลี่ยน

## การตัดสินใจในด่านรีวิว (ยืนยันแล้ว 2026-12-16)

- A1 LF-05 และ LF-06 ยืนยันตามค่าเริ่ม follow ไม่ส่งข้อความต้อนรับเมื่อ `bot_enabled=false` และ confirm postback ต้องผ่านเมื่อบอทเปิดและห้องยังไม่ถูกเจ้าหน้าที่รับ ส่วน CSAT คงเดิมเพราะเป็นแบบสำรวจหลังปิดงาน
- A2 LF-02 เจ้าของห้องบังคับเฉพาะเมื่อห้องถูกมอบหมายแล้ว ถ้าห้องยังไม่มีผู้รับ เจ้าหน้าที่ staff คนใดก็รับงานด้วยการ claim โหมดก่อนส่งตาม UI ปัจจุบัน
- A3 หน้าเชื่อมเคสและ endpoint `chatbot-stats` เลื่อนออกนอก scope รอบนี้ ไม่ลบ endpoints ทิ้ง
- A4 LF-09 ยืนยัน fail เฉพาะ production และ fail ทุกสภาพแวดล้อมเมื่อตั้งค่าไว้แต่สั้นผิดปกติ เพื่อไม่ทำลายเครื่อง dev ที่ไม่ได้ใช้ LINE
- A5 โครงสร้างงานแก้เป็น stacked PR ต่อ tranche A B C บน branch แยกของตัวเอง
