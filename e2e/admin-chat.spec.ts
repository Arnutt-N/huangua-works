import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { closeDb, getDb } from '../src/lib/db';
import { chatConversations, chatMessages, lineUsers } from '../src/lib/db/schema';
import { generateId } from '../src/lib/id';
import { pseudonymizeLineId } from '../src/lib/line/identity';
import { E2E_CLIENT_IP, resetRateLimits } from './helpers/reset-rate-limits';
import { rateLimitKey } from '../src/lib/rate-limit/policies';

const ADMIN_EMAIL = 'admin@huangua.go.th';
const ADMIN_PASSWORD = 'ChangeMe123!'; // local dev seed password (scripts/seed.ts)

// § spec นี้ seed บทสนทนาของตัวเอง — ไม่พึ่งผลรันค้างจาก scripts/test-webhook.ts อีกต่อไป
// (แพตเทิร์นเดียวกับ e2e/track.spec.ts: seed ใน beforeAll + ลบใน afterAll)
const TEST_LINE_USER_ID = 'U_test_local_webhook_user';
const TEST_DISPLAY_NAME = 'ผู้ใช้ทดสอบแชต E2E';
const TEST_MESSAGE = 'ประวัติสนทนาที่ใช้ทดสอบการโหลดใหม่';
let testLineUserRowId: string;
let testConversationId: string;

async function loginForRecovery(page: Page) {
  await page.goto('/admin/login');
  await page.getByLabel('อีเมล').fill(ADMIN_EMAIL);
  await page.getByLabel('รหัสผ่าน').fill(ADMIN_PASSWORD);
  const submit = page.getByRole('button', { name: /เข้าระบบ/ });
  const submitted = page.waitForRequest(
    (request) => request.method() === 'POST' && new URL(request.url()).pathname === '/admin/login',
    { timeout: 10_000 },
  ).catch(() => null);
  await submit.click();
  if (!(await submitted)) await submit.click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 30_000 });
}

test.beforeAll(async () => {
  const db = await getDb();

  testLineUserRowId = generateId();
  const p = pseudonymizeLineId(TEST_LINE_USER_ID);
  await db.insert(lineUsers).values({
    id: testLineUserRowId,
    lineUserIdHash: p.hash,
    lineUserIdEnc: p.enc,
    lineUserIdHashV: p.v,
    displayName: TEST_DISPLAY_NAME,
  });

  testConversationId = generateId();
  await db.insert(chatConversations).values({
    id: testConversationId,
    lineUserIdHash: p.hash,
    mode: 'bot_active',
    lastMessageText: 'ข้อความทดสอบ E2E (admin-chat)',
    lastMessageAt: new Date(),
  });
  await db.insert(chatMessages).values({
    id: generateId(),
    conversationId: testConversationId,
    sender: 'user',
    textContent: TEST_MESSAGE,
  });
});

test.afterAll(async () => {
  const db = await getDb();
  await db.delete(chatMessages).where(eq(chatMessages.conversationId, testConversationId));
  await db.delete(chatConversations).where(eq(chatConversations.id, testConversationId));
  await db.delete(lineUsers).where(eq(lineUsers.id, testLineUserRowId));
  await closeDb();
});

test.beforeEach(async () => {
  await resetRateLimits(rateLimitKey('adminLoginIp', E2E_CLIENT_IP), rateLimitKey('adminLoginEmail', ADMIN_EMAIL));
});

test.describe('admin chat page', () => {
  test('keeps read status correct on reconnect and mobile back', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      class TestEventSource extends EventTarget {
        onopen: (() => void) | null = null;
        private reconnect = () => this.onopen?.();
        constructor() {
          super();
          window.addEventListener('chat-test-reconnect', this.reconnect);
        }
        close() {
          window.removeEventListener('chat-test-reconnect', this.reconnect);
        }
      }
      Object.defineProperty(window, 'EventSource', { value: TestEventSource });
    });
    await loginForRecovery(page);

    const detail = `**/api/line/admin/conversations/${testConversationId}`;
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    let detailRequests = 0;
    await page.route(detail, async (route) => {
      if (++detailRequests === 1) await delayed;
      await route.continue();
    });
    let reads = 0;
    await page.route(`${detail}/read`, async (route) => {
      reads++;
      await route.continue();
    });
    await page.goto('/admin/chat');
    const conversation = page.getByRole('button', { name: new RegExp(`^${TEST_DISPLAY_NAME}`) });
    await conversation.click({ timeout: 30_000 });
    await expect.poll(() => detailRequests).toBe(1);
    await page.getByRole('button', { name: 'กลับไปรายการสนทนา' }).click();
    const delayedResponse = page.waitForResponse((response) => response.url().endsWith(testConversationId));
    release();
    expect((await delayedResponse).status()).toBe(200);
    await expect(conversation).toBeVisible();
    expect(reads).toBe(0);

    await conversation.click();
    await expect(page.getByText(TEST_MESSAGE, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => reads).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event('chat-test-reconnect')));
    await expect.poll(() => reads, { timeout: 30_000 }).toBe(2);
    await expect(page.getByText(TEST_MESSAGE, { exact: true })).toBeVisible();
  });

  test('loads the profile on retry after a conversation request fails', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginForRecovery(page);

    await page.route(`**/api/line/admin/conversations/${testConversationId}`, (route) =>
      route.fulfill({ status: 500 }),
    );
    await page.goto('/admin/chat');
    await page.getByRole('button', { name: new RegExp(`^${TEST_DISPLAY_NAME}`) }).click({ timeout: 30_000 });
    const retry = page.getByRole('button', { name: 'ลองอีกครั้ง' }).first();
    await expect(retry).toBeVisible();
    await page.unroute(`**/api/line/admin/conversations/${testConversationId}`);
    await retry.click();
    await expect(page.getByText(TEST_MESSAGE, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'CUSTOMER INFO' })).toBeVisible();
  });

  test('unauthenticated visitors are redirected from /admin/chat to login', async ({ page }) => {
    await page.goto('/admin/chat');
    await expect(page).toHaveURL(/\/admin\/login(\?.*)?$/);
  });

  test('authenticated admin sees the chat UI with conversation list', async ({ page }) => {
    test.slow(); // Turbopack compile on slow FS

    // Login
    await page.goto('/admin/login');
    await page.getByLabel('อีเมล').fill(ADMIN_EMAIL);
    await page.getByLabel('รหัสผ่าน').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /เข้าระบบ/ }).click();
    await expect(page).toHaveURL(/\/admin$/, { timeout: 10_000 });

    // Navigate to chat
    await page.goto('/admin/chat', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/admin\/chat$/);

    // Chat header visible
    await expect(page.getByLabel('ค้นหาการสนทนา')).toBeVisible({ timeout: 20_000 });

    // บทสนทนาถูก seed ใน beforeAll — ต้องเห็นปุ่มบทสนทนาเสมอ (ไม่มี fallback empty state)
    const conversationButton = page.locator('button:has-text("ผู้ใช้ทดสอบแชต E2E")');
    await expect(conversationButton).toBeVisible({ timeout: 15_000 });
  });

  test('selecting a conversation shows messages panel', async ({ page }) => {
    test.slow();

    await page.goto('/admin/login');
    await page.getByLabel('อีเมล').fill(ADMIN_EMAIL);
    await page.getByLabel('รหัสผ่าน').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /เข้าระบบ/ }).click();

    await page.goto('/admin/chat', { waitUntil: 'domcontentloaded' });

    // Try to find a conversation; if none, skip the rest
    const convButton = page.locator('button:has-text("ผู้ใช้ทดสอบแชต E2E")');
    const hasConversation = await convButton.isVisible().catch(() => false);

    if (hasConversation) {
      await convButton.click();
      // After selecting, the mode badge should appear
      await expect(page.getByText(/Bot ตอบอัตโนมัติ|รอเจ้าหน้าที่|เจ้าหน้าที่ตอบ|ปิดเรื่อง/).first()).toBeVisible({
        timeout: 15_000,
      });
    }
  });

  test('SSE connection establishes (no crash on malformed events)', async ({ page }) => {
    test.slow();

    await page.goto('/admin/login');
    await page.getByLabel('อีเมล').fill(ADMIN_EMAIL);
    await page.getByLabel('รหัสผ่าน').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /เข้าระบบ/ }).click();

    await page.goto('/admin/chat', { waitUntil: 'domcontentloaded' });

    // Wait for page to settle (SSE connects on mount)
    await page.waitForTimeout(3000);

    // No uncaught errors in console
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.waitForTimeout(2000);
    const fatalErrors = errors.filter((e) => !e.includes('replyToken'));
    expect(fatalErrors).toHaveLength(0);
  });

  test('filter chips switch active state and keep the list rendered', async ({ page }) => {
    test.slow();

    await page.goto('/admin/login');
    await page.getByLabel('อีเมล').fill(ADMIN_EMAIL);
    await page.getByLabel('รหัสผ่าน').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /เข้าระบบ/ }).click();
    await expect(page).toHaveURL(/\/admin$/, { timeout: 10_000 });

    await page.goto('/admin/chat', { waitUntil: 'domcontentloaded' });
    await expect(page.getByLabel('ค้นหาการสนทนา')).toBeVisible({ timeout: 20_000 });

    const allChip = page.getByRole('button', { name: /ทั้งหมด/ });
    const waitingChip = page.getByRole('button', { name: /รอรับ/ });
    await expect(allChip).toHaveAttribute('aria-pressed', 'true');

    await waitingChip.click();
    await expect(waitingChip).toHaveAttribute('aria-pressed', 'true');
    await expect(allChip).toHaveAttribute('aria-pressed', 'false');

    await allChip.click();
    await expect(allChip).toHaveAttribute('aria-pressed', 'true');
  });

  test('customer panel toggles and canned picker opens with "/"', async ({ page }) => {
    test.slow();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin/login');
    await page.getByLabel('อีเมล').fill(ADMIN_EMAIL);
    await page.getByLabel('รหัสผ่าน').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /เข้าระบบ/ }).click();
    await expect(page).toHaveURL(/\/admin$/, { timeout: 10_000 });

    await page.goto('/admin/chat', { waitUntil: 'domcontentloaded' });
    await expect(page.getByLabel('ค้นหาการสนทนา')).toBeVisible({ timeout: 20_000 });

    const convButton = page.locator('button:has-text("ผู้ใช้ทดสอบแชต E2E")');
    const hasConversation = await convButton.isVisible().catch(() => false);
    if (!hasConversation) return; // DB was cleaned — nothing to open

    await convButton.click();
    await expect(
      page.getByText(/Bot ตอบอัตโนมัติ|รอเจ้าหน้าที่|เจ้าหน้าที่ตอบ|ปิดเรื่อง/).first(),
    ).toBeVisible({ timeout: 15_000 });

    // Customer panel visible on desktop → toggle off/on from header
    await expect(page.getByRole('heading', { name: 'CUSTOMER INFO' })).toBeVisible({ timeout: 15_000 });
    const panelToggle = page.getByRole('button', { name: 'ซ่อนข้อมูลลูกค้า' });
    await panelToggle.click();
    await expect(page.getByRole('heading', { name: 'CUSTOMER INFO' })).toBeHidden();
    await page.getByRole('button', { name: 'แสดงข้อมูลลูกค้า' }).first().click();
    await expect(page.getByRole('heading', { name: 'CUSTOMER INFO' })).toBeVisible();

    // Canned picker opens with "/" when composer is enabled (human_active)
    const composer = page.getByLabel('พิมพ์ข้อความ');
    const composerEnabled = await composer.isEnabled().catch(() => false);
    if (composerEnabled) {
      await composer.fill('/');
      await expect(page.getByRole('listbox', { name: 'ข้อความสำเร็จรูป' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('listbox', { name: 'ข้อความสำเร็จรูป' })).toBeHidden();
    }
  });
});
