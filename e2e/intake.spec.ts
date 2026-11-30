import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { closeDb, getDb } from '../src/lib/db';
import { cases, consentRecords, dedupHashes, users } from '../src/lib/db/schema';
import { fillGeographyCascade, loadFirstGeography, type Geography } from './helpers/geography';
import { E2E_CLIENT_IP, resetRateLimits } from './helpers/reset-rate-limits';
import { rateLimitKey } from '../src/lib/rate-limit/policies';

const TEST_CID = '1101200563040';
const TEST_EMAIL = `cid-${TEST_CID}@placeholder.local`;
const createdCaseIds: string[] = [];

let geo: Geography;

test.beforeAll(async () => {
  // ::1 คือ IP ที่ request จาก Playwright (ผ่าน localhost) เห็นจริงบนเครื่องนี้
  await resetRateLimits(rateLimitKey('submit', E2E_CLIENT_IP));

  geo = await loadFirstGeography();
});

test.afterAll(async () => {
  const db = await getDb();
  for (const id of createdCaseIds) {
    // § อ่านผู้แจ้งจากเคสก่อนลบ เพราะอีเมลจริงสร้างจาก HMAC ของ CID
    const submitters = await db.select({ userId: cases.submittedBy }).from(cases).where(eq(cases.id, id));
    await db.delete(dedupHashes).where(eq(dedupHashes.caseId, id));
    for (const { userId } of submitters) {
      await db.delete(consentRecords).where(eq(consentRecords.userId, userId));
    }
    await db.delete(cases).where(eq(cases.id, id));
  }
  await db.delete(users).where(eq(users.email, TEST_EMAIL));
  await closeDb();
});

test('submitting an empty form shows validation errors without a network call', async ({ page }) => {
  await page.goto('/intake');
  await page.getByRole('button', { name: 'ส่งเรื่อง' }).click();

  await expect(page.getByText('กรุณากรอกชื่อ-นามสกุล', { exact: true })).toBeVisible();
  await expect(page.getByText('เลขบัตรประชาชนไม่ถูกต้อง (13 หลัก)', { exact: true })).toBeVisible();
  await expect(page.getByText('กรุณายินยอมให้เก็บข้อมูลก่อนส่งเรื่อง', { exact: true })).toBeVisible();
});

test('golden path: filling and submitting creates a real case', async ({ page }) => {
  test.slow();
  await page.goto('/intake');
  await page.waitForLoadState('networkidle');

  await page.getByLabel('ชื่อ - นามสกุล').fill('ทดสอบ E2E Playwright');
  await page.getByLabel('เลขบัตรประชาชน 13 หลัก').fill(TEST_CID);
  await expect(page.getByLabel('หมวดเรื่อง')).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('หมวดเรื่อง').click();
  await page.getByRole('option').first().click();
  await page.getByLabel('หัวเรื่อง').fill(`ทดสอบ E2E intake ${Date.now()}`);
  await page.getByLabel('รายละเอียด', { exact: true }).fill('ทดสอบฟอร์มแจ้งเรื่องผ่าน Playwright E2E ถาวร');
  await page.getByLabel('รายละเอียดเพิ่มเติม / จุดสังเกต').fill('ทดสอบ ตำบลหัวงัว');

  await fillGeographyCascade(page, geo);

  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'ส่งเรื่อง' }).click();

  await expect(page.getByRole('heading', { name: 'รับเรื่องเรียบร้อย' })).toBeVisible({
    timeout: 30_000,
  });

  // § อ่าน tracking code (HG...) และ caseId (UUID — เก็บไว้ใน data attribute สำหรับ cleanup)
  const trackingCodeEl = page.getByTestId('tracking-code');
  const trackingCode = (await trackingCodeEl.textContent())?.trim();
  expect(trackingCode).toMatch(/^HG\d{9}$/);
  const caseId = await trackingCodeEl.getAttribute('data-case-id');
  expect(caseId).toBeTruthy();
  if (caseId) createdCaseIds.push(caseId);

  await expect(page.getByRole('link', { name: 'ติดตามเรื่องนี้' })).toHaveAttribute(
    'href',
    `/track?id=${trackingCode}`
  );
});
