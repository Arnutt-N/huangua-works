#!/usr/bin/env tsx
import { config } from 'dotenv';
import { and, count, eq } from 'drizzle-orm';
import { getDb, closeDb } from '../src/lib/db';
import {
  users,
  departments,
  categories,
  provinces,
  districts,
  subDistricts,
  villages,
  chatIntents,
} from '../src/lib/db/schema';

// โหลด .env.local ก่อน แล้ว fallback เป็น .env
config({ path: '.env.local', override: false });
config({ path: '.env', override: false });

/**
 * verify-seed-data.ts - ตรวจสอบความสมบูรณ์ของ Master Data ในฐานข้อมูล
 * ออกแบบเพื่อความปลอดภัย:
 * - Read-only (SELECT count(*) เท่านั้น ไม่มีการเขียนหรือแก้ไขข้อมูล)
 * - ไม่เปิดเผยข้อมูล PII หรือ Token ออกหน้าจอ (มาสก์อีเมล)
 * - ปิด connection pool เสมอ (try/finally closeDb) ป้องกันคำสั่งค้าง
 */

function maskEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const name = parts[0]!;
  const domain = parts[1]!;
  const visible = name.slice(0, 2);
  return `${visible}***@${domain}`;
}

async function main() {
  console.log('============================================================');
  console.log(' ตรวจสอบข้อมูลตั้งต้น (Master Data Verification) - อบต.หัวงัว');
  console.log('============================================================\n');

  let hasErrors = false;

  try {
    const db = await getDb();

    // 1. ตรวจสอบ Superadmin
    // § launch L10: นับเฉพาะบัญชีที่เปิดใช้งาน — เดิมนับทุกบัญชีและสุ่มหยิบ 3 แถวแรกหา active
    //   ระบบที่มี superadmin แต่ปิดใช้งานทั้งหมดจึงเคยขึ้น PASS ทั้งที่ไม่มีใครเข้า admin ได้
    const [adminCount] = await db
      .select({ count: count() })
      .from(users)
      .where(eq(users.role, 'superadmin'));

    const [activeAdminCount] = await db
      .select({ count: count() })
      .from(users)
      .where(and(eq(users.role, 'superadmin'), eq(users.isActive, true)));

    const superadminTotal = adminCount?.count ?? 0;
    const activeTotal = activeAdminCount?.count ?? 0;
    if (activeTotal > 0) {
      const [activeAdmin] = await db
        .select({ email: users.email })
        .from(users)
        .where(and(eq(users.role, 'superadmin'), eq(users.isActive, true)))
        .limit(1);
      const emailMasked = activeAdmin ? maskEmail(activeAdmin.email) : 'none';
      console.log(`[PASS] Superadmin: พบบัญชีผู้ดูแลระบบสูงสุดที่เปิดใช้งาน ${activeTotal} บัญชี จากทั้งหมด ${superadminTotal} บัญชี (ตัวอย่าง: ${emailMasked})`);
    } else if (superadminTotal > 0) {
      console.log(`[FAIL] Superadmin: พบบัญชีทั้งหมด ${superadminTotal} บัญชีแต่ปิดใช้งานทั้งหมด — ไม่มีผู้ดูแลเข้าใช้ระบบได้ (เปิดใช้งานบัญชี superadmin อย่างน้อยหนึ่งบัญชี)`);
      hasErrors = true;
    } else {
      console.log('[FAIL] Superadmin: ไม่พบบัญชี superadmin ในระบบ (ต้องรัน npx tsx scripts/seed.ts)');
      hasErrors = true;
    }

    // 2. ตรวจสอบหน่วยงาน (Departments)
    const [deptCount] = await db.select({ count: count() }).from(departments);
    const totalDepts = deptCount?.count ?? 0;
    if (totalDepts > 0) {
      console.log(`[PASS] Departments: พบหน่วยงานทั้งหมด ${totalDepts} หน่วยงาน`);
    } else {
      console.log('[FAIL] Departments: ไม่พบข้อมูลหน่วยงาน (ต้องรัน npx tsx scripts/seed.ts)');
      hasErrors = true;
    }

    // 3. ตรวจสอบหมวดหมู่เรื่อง (Categories)
    const [catCount] = await db.select({ count: count() }).from(categories);
    const totalCats = catCount?.count ?? 0;
    if (totalCats > 0) {
      console.log(`[PASS] Categories: พบหมวดหมู่เรื่องทั้งหมด ${totalCats} หมวดหมู่`);
    } else {
      console.log('[FAIL] Categories: ไม่พบข้อมูลหมวดหมู่ (ต้องรัน npx tsx scripts/seed.ts)');
      hasErrors = true;
    }

    // 4. ตรวจสอบข้อมูลภูมิศาสตร์ (Geodata)
    const [provCount] = await db.select({ count: count() }).from(provinces);
    const [distCount] = await db.select({ count: count() }).from(districts);
    const [subDistCount] = await db.select({ count: count() }).from(subDistricts);
    const [villageCount] = await db.select({ count: count() }).from(villages);

    const totalProv = provCount?.count ?? 0;
    const totalDist = distCount?.count ?? 0;
    const totalSubDist = subDistCount?.count ?? 0;
    const totalVillages = villageCount?.count ?? 0;

    // § launch L10: ภูมิศาสตร์เป็นข้อมูลบังคับของฟอร์มแจ้งเรื่อง — ไม่ครบคือ FAIL ไม่ใช่ WARN
    //   (เดิมขึ้น SUCCESS ทั้งที่ผู้แจ้งเลือกหมู่บ้านไม่ได้)
    if (totalProv > 0 && totalDist > 0 && totalSubDist > 0) {
      console.log(
        `[PASS] Geodata (จังหวัด/อำเภอ/ตำบล): ${totalProv} จังหวัด, ${totalDist} อำเภอ, ${totalSubDist} ตำบล`,
      );
    } else {
      console.log('[FAIL] Geodata (จังหวัด/อำเภอ/ตำบล): ข้อมูลภูมิศาสตร์ยังไม่ครบ (รัน npx tsx scripts/seed-geodata.ts)');
      hasErrors = true;
    }

    if (totalVillages > 0) {
      console.log(`[PASS] Villages: พบหมู่บ้าน ${totalVillages.toLocaleString('th-TH')} หมู่บ้าน`);
    } else {
      console.log('[FAIL] Villages: ยังไม่มีข้อมูลหมู่บ้าน (รัน npx tsx scripts/seed-villages.ts)');
      hasErrors = true;
    }

    // 5. ตรวจสอบข้อมูล Chatbot FAQ
    const [faqCount] = await db.select({ count: count() }).from(chatIntents);
    const totalFaq = faqCount?.count ?? 0;
    if (totalFaq > 0) {
      console.log(`[PASS] Chatbot FAQ: พบ Intent สำหรับตอบคำถามประชาชน ${totalFaq} รายการ`);
    } else {
      console.log('[INFO] Chatbot FAQ: ยังไม่มี Intent คำถาม-คำตอบ (รัน npx tsx scripts/seed-faq.ts)');
    }

    console.log('\n------------------------------------------------------------');
    if (hasErrors) {
      console.log('[RESULT] FAILED: ข้อมูลหลักยังไม่พร้อมสำหรับ Production');
      process.exitCode = 1;
    } else {
      console.log('[RESULT] SUCCESS: ข้อมูล Master Data ครบถ้วนพร้อมใช้งาน');
    }
    console.log('------------------------------------------------------------\n');
  } catch (err) {
    console.error('\n[ERROR] ไม่สามารถเชื่อมต่อฐานข้อมูลได้:', err);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

void main();
