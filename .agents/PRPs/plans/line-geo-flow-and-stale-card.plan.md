# PRP-Plan: โฟลวที่ตั้งแบบ LIFF + แก้ปุ่มเก่า

## ไฟล์ที่สร้าง / แก้
1. `src/lib/line/messages/flex.ts`
   - `CaseConfirmSummary.location` ใช้ข้อความที่ตั้งรวม (จังหวัด › อำเภอ › ตำบล › หมู่บ้าน + จุดสังเกต)
   - แถวใน `caseConfirmFlex` ใส่ `action: postback` ที่ box ด้านนอก แทนปุ่ม button ซ้อน (ให้คลิกได้ทั้งแถว)
   - เพิ่ม `geoChoiceFlex(title, subtitle, rows: Array<{label, data}>, extraText?)` สำหรับการ์ดเลือก geography แต่ละขั้น (ปุ่ม secondary สูง sm เรียงใน body, quickReply แนบใน wrapper message ได้ใน `case-flow` หรือใส่ใน flex bubble โดยตรง — Flex bubble รองรับ `quickReply`? ใน LINE Flex ต้องอยู่ที่ message level ของ `type: 'flex'` ใช่ — `LineOutgoingMessage` รองรับ quickReply? ตรวจ `src/lib/line/types.ts`)
2. `src/lib/line/bot/geo-flow.ts` (ใหม่)
   - `GeoLevel = 'province' | 'district' | 'subdistrict' | 'village' | 'location'`
   - `parseGeoPostback(data)` — รับ `geo:pick:<level>:<id>` (id เป็น positive int) และ `geo:page:<level>:<page>` (page >= 0) คืน discriminated union หรือ null
   - `geoPromptMessage(db, state, page)` — โหลดตัวเลือกจาก `provinces`/`districts`/`subDistricts`/`villages` ตามค่าพ่อใน state จัดปุ่มลัด (กาฬสินธุ์ / ยางตลาด / หัวงัว) ขึ้นก่อน แบ่งหน้าละ 6 รายการ ส่ง Flex card (`geoChoiceFlex`) + ปุ่ม quickReply ของขั้น (ถัดไป/ก่อนหน้า ใช้ postback ใน quickReply หรือ message text `ถัดไป`/`ก่อนหน้า` — ใช้ postback ใน quickReply ได้ แต่ต้องดู type)
   - `handleGeoPostback(db, data, state)` — ถ้า state ไม่ตรง `level` คืน state เดิม + ข้อความ + `currentGeoPrompt` ของ state ปัจจุบัน; ถ้าตรง ตรวจ id ว่าอยู่ในลูกของค่าพ่อใน DB จริง (ป้องกันปุ่มอำเภอจากคนละจังหวัด) แล้วอัปเดต state + เดินต่อลำดับ
   - `handleGeoText(db, text, state)` — รับคำค้นหาชื่อ/เลือกชื่อตรง/`ถัดไป`/`ก่อนหน้า`/`ข้าม`/`ย้อนกลับ`/พิมพ์หมู่บ้านเอง (เฉพาะ `village`)/คำจุดสังเกต (`location`)
3. `src/lib/line/bot/case-flow.ts` (CRLF)
   - `CaseFlowState` เพิ่ม fields: `provinceId`, `provinceName`, `districtId`, `districtName`, `subDistrictId`, `subDistrictName`, `villageId`, `village`, step `'province'|'district'|'subdistrict'|'village'|'locationMenu'`, `locationEditFrom?: 'province'|'district'|'subdistrict'|'village'|'location'`, `geoPage?: number`
   - เชื่อม `case 'phone'` (เดินหน้าไป `province` แทน `location`) และขั้นย่อย geography ผ่าน helper ใน `geo-flow.ts`
   - `locationMenu` รับข้อความจาก quickReply: `แก้จังหวัด`, `แก้อำเภอ`, `แก้ตำบล`, `แก้หมู่บ้าน`, `แก้จุดสังเกต`, `กลับหน้าสรุป`
   - `buildConfirmReply` ใช้ `formatLocationSummary(state)` รวมที่อยู่
   - `submitLineCase` ส่ง `provinceId`, `districtId`, `subDistrictId`, `villageId`, `village`, `location` เข้า `createCaseInTx`
   - `handleConfirmPostback` เคส `confirm:edit:location` ไป `locationMenu` (ไม่ใช่ `location` เดิม)
   - `staleCardReplies`: ถ้า `state && state.step !== 'recentPhotos' && state.step !== 'choosePhotos'` ให้ตอบว่าปุ่มใบนี้ใช้ไม่ได้ ข้อมูลยังอยู่ พร้อม `currentQuestion(db, state)` เสมอ — ไม่ตกลงไปหา "ไม่มีเรื่องที่รอส่ง"
4. `src/lib/line/bot/case-draft.ts` — `draftRef` เพิ่ม 5 ฟิลด์ geography/village
5. `src/lib/line/bot/engine.ts` — ใน `handlePostbackEvent` เช็ก `parseGeoPostback(data)` ควบคู่ `parseConfirmPostback` แล้วเรียก `handleGeoPostback` ภายใต้ gate `botEnabled` และ `!isHumanHandled(mode)` เดียวกัน; ใน `routeBotMessage` ก่อนส่งข้อความเข้า `processCaseFlow` ตรวจ location pin ที่ขั้น `location` เหมือนเดิม (ยังอยู่ใน processCaseFlow ได้ถ้า engine ส่ง `locText` เข้ามาตอน `botState?.step === 'location'` อยู่แล้ว)

## ทดสอบ
- Unit `geo-flow.test.ts` ใหม่: ปุ่มลัดกาฬสินธุ์/ยางตลาด/หัวงัว, แบ่งหน้า, พิมพ์ค้นหา, พิมพ์หมู่บ้านเอง/ข้าม, ข้ามจุดสังเกต, ปุ่ม postback ขั้นเก่าไม่มีผล
- `case-flow.test.ts`: ปรับโฟลว location เดิมที่คาด `location` ไป `photos` ตรงๆ ให้ผ่าน geography chain (mock DB query ของ geography tables ใน `makeThenable` ให้คืนแถวตามตาราง — ปัจจุบัน `mockDb` คืน `[]` ให้ตารางที่ไม่ใช่ categories ซึ่งจะทำให้ geography ไม่มีตัวเลือก ต้องเพิ่ม fixture จังหวัด/อำเภอ/ตำบล/หมู่บ้านจำลอง)
- Integration: รัน LINE/intake integration ที่เกี่ยวข้องกับ Docker ชั่วคราว
