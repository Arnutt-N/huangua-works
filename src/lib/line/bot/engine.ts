import { and, eq, sql } from 'drizzle-orm';
import { getDb, type DbOrTx } from '@/lib/db';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import { lineUsers, chatConversations, chatMessages, lineWebhookEvents } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import type { LineWebhookEvent, LineMessageEvent, LineFollowEvent, LinePostbackEvent, LineOutgoingMessage, LineProfile } from '../types';
import type { ConversationMode } from '../chat-modes';
import { matchFaq } from './faq-matcher';
import { ingestLineMedia, type MediaIngestResult } from '../media-ingest';
import { LineApiError } from '../client';
import { csatThankYou, parseCsatPostback, recordCsatResponse, resolveCsatRoundTimestamp } from '../chat/csat';
import { matchIntent } from './intent-matcher';
import { ensureLineUser, findLineUserByRaw, lookupHash } from '../identity';
import { parseResponseText } from './response-parser';
import { photosPromptMessage,
  startCaseFlow,
  processCaseFlow,
  handleConfirmPostback,
  photoChoice,
  handleCaseGeoPostback,
  buildConfirmReply,
  type CaseFlowState,
} from './case-flow';
import { draftKeptNotice, hasCaseDraft, isNewCaseRequest, photoKeptNotice } from './case-draft';
import { geoPromptMessage, isGeoStep, parseGeoPostback } from './geo-flow';
import { commandText } from './command-text';
import { isHandoffCommand, isHandoffRequest, isStaffButtonText, triggerHandoff } from './handoff';
import { getWelcomeMessages } from './welcome';
import { getChatSetting, type ChatSettingsScope } from '../settings';
import { caseStatusFlex, contactFlex, parseConfirmPostback } from '../messages/flex';
import { getFaqReply } from '../messages/rich-menu';
import { findTrackableCaseStatus } from '@/lib/cases/citizen-access';
import { looksLikeTrackingCode, normalizeTrackingCode } from '@/lib/case-tracking';
import { COPY } from '@/lib/copy';
import { LINE_BOT_NAME, formatBotName } from './organization';
import { isGreeting } from './greeting';
import { isWithinBusinessHours, outsideBusinessHoursText } from '../business-hours';
import { getFollowCount, recordFriendEvent } from '../friend-events';
import {
  CLAIM_LEASE_MS,
  claimNextWebhookEvent,
  commitEffects,
  expireReply,
  markDone,
  markFailed,
  renewLease,
  restoreEvent,
  BarrierDeferred,
  LostLeaseError,
} from '../webhook-events';
import type { WebhookEventRow } from '../webhook-events';
import { runNow, type AfterCommit } from '../webhook-events';
import {
  changeMode,
  httpLineTransport,
  attachInboundMedia,
  findInboundByLineMessageId,
  isHumanHandled,
  recordInboundMessage,
  type InboundMessageType,
  type LineTransport,
} from '../conversation';
import { broadcast } from '../sse/broadcaster';

type Db = Awaited<ReturnType<typeof getDb>>;

/** bot reply writer ใช้ db ที่รับมา — helpers ทุกตัวใน effects ต้องอยู่ใน transaction เดียวกัน */
interface PersistedBotReply {
  id: string;
  createdAt: Date;
  reply: LineOutgoingMessage;
}

interface BotTurnResult {
  replies: LineOutgoingMessage[];
  persisted: PersistedBotReply[];
  conversationId: string;
}

const emptyTurn = (conversationId: string): BotTurnResult => ({ replies: [], persisted: [], conversationId });

async function persistBotReplies(db: DbOrTx, conversationId: string, replies: LineOutgoingMessage[]): Promise<PersistedBotReply[]> {
  if (replies.length === 0) return [];
  const inserted = await db.insert(chatMessages).values(
    replies.map((reply) => ({
      id: generateId(),
      conversationId,
      sender: 'bot' as const,
      messageType: reply.type,
      textContent: reply.type === 'text' ? reply.text : null,
      flexPayload: reply.type === 'flex' ? reply.contents : null,
      metadata: reply.type === 'text' || reply.type === 'flex' ? null : { reply },
    })),
  ).returning({ id: chatMessages.id, createdAt: chatMessages.createdAt });
  return inserted.map((row, i) => ({ id: row.id, createdAt: row.createdAt, reply: replies[i]! }));
}

/** § compatibility path — process ตรง (route ใช้ enqueue + processWebhookEvents แล้ว) */
export async function handleEvent(event: LineWebhookEvent, transport: LineTransport = httpLineTransport) {
  const db = await getDb();
  const replies = (await runEventEffects(db, event, transport)).replies;
  const replyToken = 'replyToken' in event ? event.replyToken : '';
  if (replies.length > 0 && replyToken) await transport.reply(replyToken, replies.slice(0, 5));
}

export interface PreparedExternalEffects {
  botEnabled: boolean;
  // § undefined = prepare แล้วแต่ LINE ไม่ตอบ/timeout — ห้ามกลับเข้า tx ไปดึงอีก (critical)
  profile: LineProfile | null | undefined;
  media?: MediaIngestResult;
}

const EXTERNAL_TIMEOUT_MS = 5_000;
// § เพดานรอบ claim ต่อ processWebhookEvents หนึ่งครั้ง — กันวนลูปไม่จบ
//   ถ้า backlog ใหญ่กว่านี้คืนให้ cron/ping รอบถัดไปทำต่อ
const MAX_CLAIM_ROUNDS = 5;

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T | null> {
  // § I/O ภายนอกต้องมีเพดาน — ถ้า LINE ค้างห้ามปล่อย transaction/lock เปิดรอไม่รู้จบ
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // § timeout คืน null ให้ตรงชนิดและ error path — ผู้ชนะคือ null เสมอ ไม่ใช่ undefined
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), EXTERNAL_TIMEOUT_MS);
        // § กัน timeout เองค้าง process ถ้า I/O ตอบเร็วกว่า
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } catch (error) {
    console.error(`[line] ${label} failed`, error);
    return null;
  } finally {
    // § ยกเลิก timer เมื่อผลมาก่อน — เดิมไม่มี clearTimeout ทำให้ timer สะสมช่วง traffic สูง (ข้อ 12)
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** เรียกก่อนเข้า effects transaction — ทุก network I/O อยู่ที่นี่ ไม่ใช่ใน lock */
export async function prepareExternalEffects(
  event: LineWebhookEvent,
  transport: LineTransport,
): Promise<PreparedExternalEffects> {
  // § settings อ่านจาก DB ( cache ) ไม่ใช่ network — ไม่ต้อง timeout และห้าม fallback เป็น false
  const botEnabled = await getChatSetting('bot_enabled');
  if (botEnabled && event.type === 'message' && event.message.type !== 'sticker') {
    await withTimeout(transport.showTyping(event.source.userId ?? ''), 'showTyping');
  }
  // § ดึง profile เฉพาะเมื่อจำเป็น — ผู้ใช้เดิมที่มีชื่อแล้วไม่ต้องยิง LINE API ทุกข้อความ
  //   (ข้อ 11) follow ยังดึงเสมอเพราะข้อความต้อนรับใช้ชื่อ; ผู้ใช้ใหม่/ยังไม่มีชื่อดึงเพื่อ backfill
  let profile: LineProfile | null | undefined;
  const userId = event.source.userId;
  if (userId && (event.type === 'follow' || await shouldFetchProfile(userId))) {
    profile = await withTimeout(transport.getProfile(userId), 'getProfile');
  }
  // § media download/upload เป็น I/O ภายนอกเช่นกัน — ทำก่อน tx แล้วส่งผลเข้า effects
  const media = event.type === 'message' && ['image', 'file', 'video', 'audio'].includes(event.message.type)
    ? await ingestLineMedia(
        event.message.id,
        undefined,
        event.message.type === 'file' ? { knownSize: event.message.fileSize } : {},
      )
    : undefined;
  return { botEnabled, profile, media };
}

/**
 * § ต้องดึง profile ไหม — ผู้ใช้เดิมที่มี displayName แล้วไม่ต้อง (ประหยัด LINE API call
 *   ต่อทุกข้อความ) ผู้ใช้ใหม่/ยังไม่มีชื่อต้องดึงเพื่อ backfill ตอนสร้าง (ข้อ 11)
 */
async function shouldFetchProfile(lineUserId: string): Promise<boolean> {
  const db = await getDb();
  const existing = await findLineUserByRaw(db, lineUserId);
  // § ผู้ใช้ใหม่ → ดึง (ใช้ backfill ตอน ensureLineUser)
  if (!existing) return true;
  // § มีชื่อแล้ว → ไม่ต้องดึง ไม่ว่าครั้งไหน
  if (existing.displayName) return false;
  // § ยังไม่มีชื่อ → ดึงเฉพาะเมื่อพ้น cooldown 24 ชม. (กันยิงซ้ำเมื่อดึงไม่สำเร็จ)
  const meta = (existing.metadata as { profileCheckedAt?: string } | null) ?? null;
  const lastCheck = meta?.profileCheckedAt ? Date.parse(meta.profileCheckedAt) : 0;
  return Date.now() - lastCheck > PROFILE_RETRY_MS;
}

/**
 * § all-inbound DB effects อยู่ใน transaction เดียว ภายใต้ lock ต่อ user — external I/O
 * ถูก prepare ล่วงหน้า (worker) หรือเกิดนอก tx (compatibility path) เท่านั้น
 */
export async function runEventEffects(
  db: DbOrTx,
  event: LineWebhookEvent,
  transport: LineTransport = httpLineTransport,
  prepared?: PreparedExternalEffects,
  afterCommit: AfterCommit = runNow,
): Promise<BotTurnResult> {
  const userId = event.source.userId;
  // § ไม่มี userId = ไม่มีห้องและไม่มี conversationId ให้ broadcast — คืนผลว่างไว้ ห้ามเดาค่า
  if (!userId) return emptyTurn('');
  const settingsScope: ChatSettingsScope = {};

  // § bot ปิด → routeToStaffWhileBotDisabled ส่ง typing เอง — อย่าส่งซ้ำตรงนี้
  // § compatibility path ไม่มี prepared — เรียกตรงได้เพราะไม่มี tx/lock ครองอยู่
  if (!prepared) {
    const botEnabled = await getChatSetting('bot_enabled', db, settingsScope);
    if (botEnabled && event.type === 'message' && event.message.type !== 'sticker') {
      await transport.showTyping(userId);
    }
  }

  const lineUser = await getOrCreateLineUser(db, userId, transport, prepared);
  const conversation = await getOrCreateConversation(db, userId);

  switch (event.type) {
    case 'message': {
      return handleMessageEvent(db, event, lineUser.id, conversation.id, conversation.mode, prepared?.media, afterCommit, settingsScope);
    }
    case 'follow':
      return handleFollowEvent(db, event, lineUser.id, conversation.id, transport, prepared, settingsScope);
    case 'postback':
      return handlePostbackEvent(db, event, conversation.id, conversation.mode, settingsScope);
    case 'unfollow':
      // § บันทึก event อย่างเดียว ไม่ตอบกลับ (unfollow ไม่มี replyToken ให้ใช้อยู่แล้ว)
      await recordFriendEvent(db, lineUser.id, 'unfollow', event.webhookEventId).catch(() => false);
      return emptyTurn(conversation.id);
  }
}

export interface ProcessWebhookResult {
  attempted: number;
  done: number;
  retried: number;
  failed: number;
  deferred: number;
  /** คำตอบที่ส่งไม่ได้ถาวร เช่น ไม่มี reply token หรือ LINE ปฏิเสธ */
  expired: number;
  /** § LINE ปฏิเสธเพราะสิทธิ์/การตั้งค่าบริการ (401/403) — แยกจาก token หมดอายุ ให้ผู้ดูแลเห็นสาเหตุจริง */
  replyAuthFailed: number;
  /** § LINE รับ reply แล้วแต่บันทึกผลไม่สำเร็จ และ token ถูกใช้ไปแล้ว — ผลของคำตอบแรกไม่ทราบแน่ชัด */
  replyAmbiguous: number;
  /** § เสีย lease ก่อนได้ทำงาน — แยกจาก deferred เพราะงานยังไม่ถูกใครทำ */
  lostOwnership: number;
}

/**
 * § recovery + inline processing ทางเดียว: ตาม timestamp แล้ว id เสมอ หนึ่ง try/catch ต่อ event
 * ก่อน commit ถ้าพัง → pending row ยังอยู่ (retry ไม่ duplicate inbound)
 * หลัง commit ถ้าพัง → pendingReplies ยังอยู่ (retry ส่ง reply โดยไม่ทำ effects ซ้ำ)
 * § F7: drain ใน HTTP request ต้องไม่ยืมเวลาเกิน lease — เริ่ม claim รอบใหม่ได้เฉพาะเมื่อ
 *   เวลาที่เหลือของเพดาน drain (ไม่เกิน CLAIM_LEASE_MS ซึ่งเป็นอายุ lease ของแถวที่ claim ใหม่)
 *   ยังพอสำหรับประมวลผลอย่างน้อยหนึ่งแถว (ESTIMATED_ROW_MS) — แถวท้ายชุดจะได้ไม่ถูก claim
 *   พร้อม lease ที่ใกล้หมดก่อนเริ่มงาน
 *   budgetMs = เพดานเวลาทั้งหมดของ drain นี้ (route กำหนดตามเวลาที่ request มี); undefined = ใช้ CLAIM_LEASE_MS
 */
export async function processWebhookEvents(
  limit = 20,
  transport: LineTransport = httpLineTransport,
  budgetMs?: number,
): Promise<ProcessWebhookResult> {
  const result = { attempted: 0, done: 0, retried: 0, failed: 0, deferred: 0, expired: 0, replyAuthFailed: 0, replyAmbiguous: 0, lostOwnership: 0 };
  const drainCap = budgetMs !== undefined ? Math.min(budgetMs, CLAIM_LEASE_MS) : CLAIM_LEASE_MS;
  const drainDeadline = Date.now() + drainCap;
  // § F-003: claim ต้องไม่เกินเวลาที่เหลือ — จำนวนแถวที่ claim ถูกจำกัดด้วยเพดานเดียวกับ headroom
  //   (ทุกแถวที่ claim จะถูกประมวลผลจนจบ; แถวท้ายจึงต้องพอดีกับ budget ไม่ใช่เริ่มหลังเลย deadline)
  // § เพดานต่อแถวสำหรับเทียบ headroom — ค่าคงที่ ไม่ใช่สถิติ เพื่อให้เทสต์กำหนดเวลาได้
  const ESTIMATED_ROW_MS = 5_000;
  const hasHeadroomForRow = () => drainDeadline - Date.now() >= ESTIMATED_ROW_MS;
  let claimed = hasHeadroomForRow() ? await claimNextWebhookEvent(limit) : [];
  // § ดึงรอบถัดไปหลังทุก claim — webhook เดียวอาจมี event หลายตัวของผู้ใช้เดิม
  //   predecessor filter กัน event ที่สองไว้ ถ้าหยุดที่ snapshot แรกจะรอ cron 5 นาที
  //   เกินช่วง reply token 1 นาทีของ LINE (ข้อ 5) — วนจนหมดงานหรือถึงเพดาน
  let rounds = 0;
  while (claimed.length > 0 && rounds < MAX_CLAIM_ROUNDS) {
    rounds++;
    for (const row of claimed) {
    result.attempted++;
    // § claim ต้องมี owner — ไม่มี owner ห้ามแตะแถวหรือเปลี่ยนสถานะใด ๆ
    if (!row.leaseOwner) {
      result.deferred++;
      continue;
    }
    let outcome: ProcessOneOutcome;
    try {
      outcome = await processOne(row, row.leaseOwner, transport);
    } catch (error) {
      if (!await renewLease(row.id, row.leaseOwner)) {
        // § เสีย lease ระหว่างทาง → คนอื่นรับช่วงไปแล้ว ห้ามมาเขียนสถานะ/ reply ทับ
        result.lostOwnership++;
      } else if (error instanceof BarrierDeferred) {
        // § event เก่ายังไม่ commit — คืน pending พร้อมคืน attempts ที่ claim เพิ่ม
        //   เดิมคืน pending เฉย ๆ ทำให้ attempts สะสมจากการ defer ไปตัดสิน terminal ตอน markFailed ภายหลัง
        result.deferred++;
        await releaseLease(row.id, row.leaseOwner, row.attempts);
      } else if (error instanceof LostLeaseError) {
        // § หมด lease ระหว่างรอ lock — คนอื่นรับช่วงไปแล้ว ห้ามแตะแถวนี้
        result.lostOwnership++;
      } else {
        console.error('[line-webhook] event failed', { id: row.id, error });
        await markFailed(row.id, row.attempts, row.leaseOwner);
        if (row.attempts >= 5) result.failed++;
        else result.retried++;
      }
      continue;
    }
    // § นับจาก outcome ที่ processOne ยืนยัน — done = terminal write ที่ owner เขียนสำเร็จ
    //   เดิมนับ done ทุกครั้งที่ processOne คืนค่า ทำให้ event ที่เสีย lease ก่อนเริ่มงานถูกนับเป็น done
    if (outcome.kind === 'done') result.done++;
    else if (outcome.kind === 'lost-ownership') result.lostOwnership++;
    else if (outcome.kind === 'expired') result.expired++;
    else if (outcome.kind === 'reply-auth-failed') result.replyAuthFailed++;
    else if (outcome.kind === 'reply-ambiguous') result.replyAmbiguous++;
    else result.deferred++;
    }
    // § ตรวจเพดานก่อน claim รอบถัดไป — เดิม claim ท้ายลูปแม้ครบเพดาน ทำให้ event ที่ 6
    //   ถูก claim เป็น processing แล้วไม่มีการประมวลผล (ข้อ 3) รอ lease 60 วินาทีก่อนกลับเข้าคิว
    if (rounds >= MAX_CLAIM_ROUNDS) break;
    // § F7: หมด headroom แล้วหยุด — cron/ping รอบถัดไปรับงานต่อ ไม่ทิ้งแถวที่ claim แล้วไม่ได้ทำ
    if (!hasHeadroomForRow()) break;
    claimed = await claimNextWebhookEvent(limit);
  }
  return result;
}

/**
 * § คืน event เป็น pending พร้อมคืน attempts ที่ claim เพิ่ม — barrier defer ไม่ใช่ความล้มเหลว
 *   จึงไม่ควรนับเข้าสู่ backoff หรือเพดาน terminal (ผู้เรียกส่ง row.attempts มาให้เช็ค owner เอง)
 */
export async function releaseLease(id: string, owner: string, claimedAttempts?: number): Promise<boolean> {
  const db = await getDb();
  const rows = await db.update(lineWebhookEvents)
    .set({
      status: 'pending',
      leaseUntil: null,
      leaseOwner: null,
      // § ลด attempts เฉพาะกรณีที่ claim เพิ่มมาแล้วไม่ได้เริ่มประมวลผล — กันไม่ให้ลบของคนอื่น
      ...(claimedAttempts !== undefined ? { attempts: sql`greatest(${lineWebhookEvents.attempts} - 1, 0)` } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(lineWebhookEvents.id, id), eq(lineWebhookEvents.leaseOwner, owner)))
    .returning({ id: lineWebhookEvents.id });
  return rows.length > 0;
}

type ProcessOneOutcome = {
  kind: 'done' | 'deferred' | 'lost-ownership' | 'expired' | 'reply-auth-failed' | 'reply-ambiguous';
};

async function processOne(
  row: WebhookEventRow,
  owner: string,
  transport: LineTransport,
): Promise<ProcessOneOutcome> {
  const db = await getDb();

  // § ต่ออายุ lease ก่อนแตะแถว — ownership เป็น capability ที่ต้องมีทุกขั้นตอน ไม่ใช่แค่ตอน claim
  if (!await renewLease(row.id, owner)) return { kind: 'lost-ownership' };

  // § recovery หลัง effects commit — ส่ง pendingReplies ซ้ำโดยไม่ทำ effects อีก
  if (row.replyState === 'none' && row.effectsCommittedAt) {
    if (!await markDone(row.id, owner, 'none')) return { kind: 'lost-ownership' };
    return { kind: 'done' };
  }
  if (row.replyState === 'expired') {
    return { kind: await expireReply(row.id, owner) ? 'expired' : 'lost-ownership' };
  }
  if (row.pendingReplies && row.pendingReplies.length > 0) {
    return { kind: await dispatchReply(row, transport, owner, row.pendingReplies) };
  }

  // § restore เป็น read-only — ทำนอก tx เพื่อเอา raw id ไป prepare I/O โดยไม่ครอง connection/lock
  const restored = await restoreEvent(db, row);
  const prepared = await prepareExternalEffects(restored, transport);
  if (!await renewLease(row.id, owner)) return { kind: 'lost-ownership' };

  let committedReplies: LineOutgoingMessage[] = [];
  // § จับ persisted ไว้ใน closure ของ commitEffects — broadcast เกิดหลัง commit และส่งสำเร็จเท่านั้น ไม่ใช่ในนี้
  let committedPersisted: PersistedBotReply[] = [];
  let committedConversationId = '';
  // § เก็บ side effect (SSE) ไว้จน transaction commit — rollback แล้วต้องไม่มี event หลุดออกไป
  const postCommit: (() => void)[] = [];
  const afterCommit: AfterCommit = (fn) => postCommit.push(fn);
  try {
    await db.transaction(async (tx) => {
      const outcome = await commitEffects(tx, row, async () => {
        const out = await runEventEffects(tx, restored, transport, prepared, afterCommit);
        committedPersisted = out.persisted;
        committedConversationId = out.conversationId;
        return { replies: out.replies };
      });
      committedReplies = outcome?.replies ?? [];
    });
  } catch (error) {
    // § commitEffects ยืนยันแล้วว่าไม่มี terminal write — เสีย lease หรือ barrier ถือเป็น deferred
    if (error instanceof LostLeaseError) return { kind: 'lost-ownership' };
    throw error; // § BarrierDeferred ต้องปล่อย lease ที่ caller
  }
  // § commit แล้วเท่านั้น — หน้าจอเจ้าหน้าที่เห็นเฉพาะสิ่งที่อยู่ใน DB
  for (const fn of postCommit) {
    try {
      fn();
    } catch (error) {
      console.error('[line-webhook] post-commit notification failed', { id: row.id, error });
    }
  }
  if (!await renewLease(row.id, owner)) return { kind: 'lost-ownership' };

  if (committedReplies.length > 0) {
    return { kind: await dispatchReply(row, transport, owner, committedReplies, { conversationId: committedConversationId, persisted: committedPersisted }) };
  }
  return { kind: await markDone(row.id, owner, 'none') ? 'done' : 'lost-ownership' };
}

/**
 * § ส่ง reply แล้วปิด event — แยก HTTP error ที่ token ใช้ไม่ได้ออกจาก error ชั่วคราว
 *   เดิม error ทุกชนิดถูกส่ง markFailed เหมือนกัน ทำให้ 400/401 (token หมดอายุ) ถูก retry
 *   ซ้ำจน LINE ปฏิเสธ (reply token ใช้ได้ครั้งเดียวต่อ webhook event — LINE messaging-api reference)
 * § คืน 'expired' ไม่ใช่ 'done' — token ที่ใช้ไม่ได้คือ reply ที่ผู้ใช้ไม่ได้รับ ต้องเห็นในผลรวม
 *   (เดิม 401 ทั้งระบบถูกรายงาน done 1 failed 0) และต้อง log ให้เห็นว่า LINE ปฏิเสธ
 * § F5: แยกสาเหตุให้ผู้ดูแล — 401/403 = สิทธิ์/การตั้งค่าบริการ (reply-auth-failed)
 *   400 ที่ token นี้เคยถูกส่งไปแล้วแต่ checkpoint ล้ม = ผลไม่แน่ชัด (reply-ambiguous) ไม่ใช่ token หมดอายุ
 *   ทั้งสองกรณียังปิดเป็น terminal ด้วย expireReply และห้ามส่งข้อความซ้ำผ่านช่องทางอื่น (push)
 * คืน lost-ownership เมื่อ terminal write แพ้การเช็ค owner
 */
async function dispatchReply(
  row: WebhookEventRow,
  transport: LineTransport,
  owner: string,
  messages: LineOutgoingMessage[],
  broadcastOpts?: { conversationId: string; persisted: PersistedBotReply[] },
): Promise<ProcessOneOutcome['kind']> {
  if (!row.replyToken) return await expireReply(row.id, owner) ? 'expired' : 'lost-ownership';
  try {
    await transport.reply(row.replyToken, messages.slice(0, 5));
  } catch (error) {
    const status = error instanceof LineApiError ? error.status : undefined;
    if (status === 401 || status === 403) {
      // § error ระดับบริการ ไม่ใช่ token หมดอายุ — ต้องเห็นใน log/ผลรวมแยกจาก expired
      // § F-007: บันทึก reply_state='auth_failed' — เหตุผลต้องไม่หายหลัง log หมดอายุ
      console.error('[line-webhook] reply rejected: channel auth/permission', { id: row.id, status });
      return await expireReply(row.id, owner, 'auth_failed') ? 'reply-auth-failed' : 'lost-ownership';
    }
    if (status === 400 && row.attempts > 1) {
      // § attempts > 1 = เคย claim มาก่อน: คำขอแรกอาจถูก LINE รับไปแล้วแต่ checkpoint (markDone) ล้ม
      //   token ใช้ได้ครั้งเดียว จึงแยกจาก token หมดอายุไม่ได้ — รายงานว่าผลไม่แน่ชัด ห้ามส่งซ้ำ
      // § F-007: บันทึก reply_state='ambiguous'
      console.error('[line-webhook] reply token already used after an unrecorded first send — outcome ambiguous', { id: row.id, attempts: row.attempts });
      return await expireReply(row.id, owner, 'ambiguous') ? 'reply-ambiguous' : 'lost-ownership';
    }
    if (status === 400) {
      console.error('[line-webhook] reply token unusable', { id: row.id, status });
      return await expireReply(row.id, owner, 'expired') ? 'expired' : 'lost-ownership';
    }
    throw error;
  }
  // § F5: markDone อาจล้มหลัง LINE รับ reply แล้ว — token ถูกใช้ไปแล้ว การ retry รอบหน้าจะได้ 400
  //   ซึ่ง dispatchReply แยกเป็น reply-ambiguous; ห้าม fallback ไป push ซ้ำผ่านช่องทางอื่น
  if (!await renewLease(row.id, owner)) return 'lost-ownership';
  if (!await markDone(row.id, owner, 'pending')) return 'lost-ownership';
  if (broadcastOpts) {
    for (const p of broadcastOpts.persisted.slice(0, 5)) {
      broadcast({
        type: 'new_message',
        conversationId: broadcastOpts.conversationId,
        payload: {
          id: p.id,
          conversationId: broadcastOpts.conversationId,
          sender: 'bot',
          messageType: p.reply.type,
          textContent: p.reply.type === 'text' ? p.reply.text : null,
          hasMedia: false,
          metadata: p.reply.type === 'text' || p.reply.type === 'flex' ? null : { reply: p.reply },
          flexPayload: p.reply.type === 'flex' ? p.reply.contents : null,
          locationData: null,
          createdAt: p.createdAt.toISOString(),
        },
      });
    }
  }
  return 'done';
}

const PROFILE_RETRY_MS = 24 * 60 * 60 * 1000; // ลองดึงโปรไฟล์ที่พลาดซ้ำได้วันละครั้ง

async function getOrCreateLineUser(
  db: DbOrTx,
  lineUserId: string,
  transport: LineTransport,
  prepared?: PreparedExternalEffects,
) {
  const existing = await findLineUserByRaw(db, lineUserId);
  // § prepare แล้วต้องไม่ยิง LINE ซ้ำใน lock แม้ได้ null (timeout) — ใช้ prepared object แยก state
  const getProfile = async () => prepared
    ? prepared.profile ?? null
    : await transport.getProfile(lineUserId).catch(() => null);

  if (existing) {
    // backfill โปรไฟล์ให้ user เก่าที่ยังไม่มีชื่อ (best-effort — พังไม่ล้ม flow)
    // gate ด้วย profileCheckedAt กันยิง LINE API ซ้ำทุกข้อความเมื่อดึงไม่สำเร็จ
    const meta = (existing.metadata as { profileCheckedAt?: string } | null) ?? null;
    const lastCheck = meta?.profileCheckedAt ? Date.parse(meta.profileCheckedAt) : 0;
    const due = Date.now() - lastCheck > PROFILE_RETRY_MS;
    if (!existing.displayName && due) {
      const profile = await getProfile();
      await db
        .update(lineUsers)
        .set({
          ...(profile
            ? { displayName: profile.displayName, pictureUrl: profile.pictureUrl ?? null }
            : {}),
          metadata: { ...(meta ?? {}), profileCheckedAt: new Date().toISOString() },
        })
        .where(eq(lineUsers.id, existing.id));
    }
    return existing;
  }

  // § identity ต้องผ่าน ensureLineUser ตัวเดียวกับ ingress — ห้าม pseudonymize ซ้ำที่นี่
  const user = await ensureLineUser(db, lineUserId);
  // § กันยิง getProfile ซ้ำทุกข้อความเมื่อ ingress สร้าง user ไว้แล้วแต่ยังไม่มีชื่อ
  const meta = (user.metadata as { profileCheckedAt?: string } | null) ?? null;
  const due = !user.displayName && Date.now() - (meta?.profileCheckedAt ? Date.parse(meta.profileCheckedAt) : 0) > PROFILE_RETRY_MS;
  if (due) {
    const profile = await getProfile();
    await db.update(lineUsers)
      .set({
        ...(profile ? { displayName: profile.displayName, pictureUrl: profile.pictureUrl ?? null } : {}),
        metadata: { ...meta, profileCheckedAt: new Date().toISOString() },
      })
      .where(eq(lineUsers.id, user.id));
  }
  return { id: user.id, botState: user.botState ?? null };
}

async function getOrCreateConversation(db: DbOrTx, lineUserId: string) {
  const hash = lookupHash(lineUserId);
  const [found] = await db
    .select()
    .from(chatConversations)
    .where(eq(chatConversations.lineUserIdHash, hash))
    .limit(1);
  if (found) {
    return found;
  }

  const id = generateId();
  // § race เดียวกับ getOrCreateLineUser — ON CONFLICT แล้วอ่านแถวผู้ชนะ
  const inserted = await db.insert(chatConversations).values({ id, lineUserIdHash: hash, })
    .onConflictDoNothing({ target: chatConversations.lineUserIdHash })
    .returning({ id: chatConversations.id });
  const winnerId = inserted[0]?.id ?? (await firstOrUndefined(
    db.select({ id: chatConversations.id }).from(chatConversations)
      .where(eq(chatConversations.lineUserIdHash, hash)).limit(1),
  ))?.id ?? id;
  const [winner] = await db.select().from(chatConversations).where(eq(chatConversations.id, winnerId)).limit(1);
  return winner ?? { id: winnerId, mode: 'bot_active' as const };
}

async function handleMessageEvent(
  db: DbOrTx,
  event: LineMessageEvent,
  lineUserPk: string,
  conversationId: string,
  mode: ConversationMode,
  preparedMedia?: MediaIngestResult,
  afterCommit: AfterCommit = runNow,
  settingsScope?: ChatSettingsScope,
): Promise<BotTurnResult> {
  const msg = event.message;
  const messageType: InboundMessageType = msg.type === 'image' ? 'image'
    : msg.type === 'file' ? 'file'
    : msg.type === 'video' ? 'video'
    : msg.type === 'audio' ? 'audio'
    : msg.type === 'location' ? 'location'
    : msg.type === 'sticker' ? 'sticker'
    : 'text';

  // § duplicate path: redelivery ผ่าน durable queue แล้วจะเจอ dedupKey เดิม (ON CONFLICT DO NOTHING)
  // จึงไม่ต้อง repairDuplicate — effects commit แล้ว row เดิมมี pendingReplies/done ให้ส่งต่อ
  const dup = await findInboundByLineMessageId(db, msg.id);
  if (dup) return emptyTurn(conversationId);

  // § record-first: บันทึกแถวข้อความก่อนดึงสื่อเสมอ — crash กลาง ingest จะเหลือแถวให้ redelivery
  // เห็น ไม่ใช่หายทั้งข้อความ (dedup mark ก่อน process จึงต้องมีแถวรอก่อน) ingest เสร็จค่อยแนบทับ
  // ด้วย id เดิม (client แทนที่ด้วย id ไม่ขึ้นซ้ำ) ทุกทางล้มของ ingest จบที่ skipped ไม่ throw
  const isMedia = msg.type === 'image' || msg.type === 'file' || msg.type === 'video' || msg.type === 'audio';

  // § อ่าน bot_enabled ก่อนบันทึกข้อความ — ถ้าบอทปิด ข้อความนี้ไม่มีใครตอบอัตโนมัติ
  // จึงต้องนับเป็น unread ของเจ้าหน้าที่ (เดิม reset เป็น 0 เพราะถือว่าบอทตอบแล้ว)
  const botEnabled = await getChatSetting('bot_enabled', db, settingsScope);
  const staffHandling = isHumanHandled(mode);

  // § ใช้ db ที่รับมา (tx ได้) — ทุก write ต้อง commit/rollback พร้อม effects transaction
  // ตัวมัน idempotent ด้วย lineMessageId unique อยู่แล้ว retry จึงไม่ซ้ำ
  const { messageId, isNew } = await recordInboundMessage(db, {
    conversationId,
    mode,
    messageType,
    textContent: msg.type === 'text' ? msg.text : null,
    mediaUrl: null,
    mediaMetadata: msg.type === 'sticker'
      ? { stickerId: msg.stickerId, packageId: msg.packageId }
      : null,
    locationData: msg.type === 'location'
      ? { title: msg.title, address: msg.address, latitude: msg.latitude, longitude: msg.longitude }
      : null,
    lineMessageId: msg.id,
    countUnread: staffHandling || !botEnabled,
  }, afterCommit);
  if (!isNew) return emptyTurn(conversationId);

  let image: MediaIngestResult | undefined;
  if (isMedia) {
    const ingested = preparedMedia ?? await ingestLineMedia(
      msg.id,
      undefined,
      msg.type === 'file' ? { knownSize: msg.fileSize } : {},
    );
    if (msg.type === 'image') image = ingested;
    if (ingested.kind === 'stored') {
      await attachInboundMedia(db, messageId, conversationId, messageType, ingested.url, {
        contentType: ingested.contentType,
        sizeBytes: ingested.sizeBytes,
        ...(msg.type === 'file' ? { fileName: msg.fileName } : {}),
      }, afterCommit);
    } else {
      await attachInboundMedia(db, messageId, conversationId, messageType, null, { skipped: ingested.reason }, afterCommit);
    }
  }

  if (staffHandling) return emptyTurn(conversationId);

  if (!botEnabled) {
    return routeToStaffWhileBotDisabled(db, conversationId, afterCommit);
  }

  const routed = await routeBotMessage(db, event, msg.type === 'text' ? msg.text : null, lineUserPk, conversationId, new Date(), afterCommit, settingsScope, image);
  if (routed.state !== undefined) await updateBotState(db, lineUserPk, routed.state);
  const persisted = await persistBotReplies(db, conversationId, routed.replies);
  return { replies: routed.replies, persisted, conversationId };
}

export const BOT_DISABLED_TEXT =
  'ขณะนี้ระบบตอบกลับอัตโนมัติปิดให้บริการชั่วคราว\nได้ส่งข้อความของท่านถึงเจ้าหน้าที่แล้ว เจ้าหน้าที่จะตอบกลับโดยเร็วที่สุดในเวลาทำการ';

// § บอทปิด → ย้ายห้องเข้าคิวเจ้าหน้าที่ (waiting_handoff) ผ่าน changeMode ของ c4
// ห้าม UPDATE mode ตรง — สอง event ที่อ่าน bot_active พร้อมกันจะส่ง notice สองครั้งและทับห้องที่ admin claim แทรก
// ตอบ notice เฉพาะผู้ที่ changeMode สำเร็จ (changed: true) คนที่แพ้ race ไม่ตอบซ้ำ
async function routeToStaffWhileBotDisabled(db: DbOrTx, conversationId: string, afterCommit: AfterCommit = runNow): Promise<BotTurnResult> {
  const changed = await changeMode(db, conversationId, 'waiting_handoff', {}, afterCommit);
  if (!changed.ok || !changed.changed) return emptyTurn(conversationId);

  const replies: LineOutgoingMessage[] = [{ type: 'text', text: BOT_DISABLED_TEXT }];
  const persisted = await persistBotReplies(db, conversationId, replies);
  return { replies, persisted, conversationId };
}

export async function routeBotMessage(
  db: Db,
  event: LineMessageEvent,
  text: string | null,
  lineUserPk: string,
  conversationId: string,
  now: Date = new Date(),
  afterCommit: AfterCommit = runNow,
  settingsScope?: ChatSettingsScope,
  image?: MediaIngestResult,
): Promise<{ replies: LineOutgoingMessage[]; state?: CaseFlowState | null }> {
  // § ตัดสินใจ route อย่างเดียว — ห้ามเขียน botState ที่นี่ (เขียนตอน commitEffects เท่านั้น)
  //   ข้อยกเว้นเดียวคือ handoff ที่เรียก changeMode ผ่าน triggerHandoff พร้อม afterCommit
  //   (SSE ถูก defer จน commit) — ไม่ใช่ pure function ตามชื่อเดิม
  // § ใช้เวลา LINE เพื่อไม่ให้เวลารอคิวกินช่วงเลือกรูป
  const recentForSender = (state: CaseFlowState | null) =>
    event.source.type === 'user' && state?.owner === lineUserPk && state.conversationId === conversationId;
  const recentAtEvent = (state: CaseFlowState | null) =>
    (recentForSender(state) ? state?.recent ?? [] : []).filter(({ at }) =>
      event.timestamp >= at && event.timestamp - at <= 300_000);
  if (!text) {
    if (event.message.type === 'image') {
      const [user] = await db.select().from(lineUsers).where(eq(lineUsers.id, lineUserPk)).limit(1);
      const state = user?.botState as CaseFlowState | null;
      if ((!state || state.step === 'recentPhotos' || state.step === 'choosePhotos') && event.source.type === 'user') {
        if (image?.kind !== 'stored' || !image.contentType.startsWith('image/')) {
          return { replies: [{ type: 'text', text: 'บันทึกรูปไม่สำเร็จ กรุณาส่งรูปอีกครั้ง' }] };
        }
        const choosing = state?.step === 'choosePhotos' && recentForSender(state)
          && event.timestamp >= (state.choiceAt ?? Infinity) && event.timestamp - state.choiceAt! <= 300_000;
        const recent = choosing ? [...(state.recent ?? [])]
          : state?.step === 'recentPhotos' ? recentAtEvent(state) : [];
        if (recent.some(item => item.photo.url === image.url)) return { replies: [] };
        if (recent.length >= 5) return { replies: [{ type: 'text', text: 'ครบ 5 รูปแล้ว รูปล่าสุดไม่ได้เพิ่มครับ' }] };
        recent.push({ at: event.timestamp, photo: { url: image.url, type: image.contentType, size: image.sizeBytes } });
        if (choosing) return { state: { ...state, recent }, replies: [photoChoice(recent.length)] };
        return {
          state: { step: 'recentPhotos', owner: lineUserPk, conversationId, recent },
          replies: [{ type: 'text', text: 'รับรูปแล้ว พิมพ์ "แจ้งเรื่องใหม่" ภายใน 5 นาทีเพื่อเลือกแนบรูปครับ' }],
        };
      }
      if (state?.step && state.step !== 'recentPhotos' && state.step !== 'choosePhotos') {
        const photos = state.attachments ?? [];
        if (image?.kind !== 'stored' || !image.contentType.startsWith('image/')) {
          return { replies: [{ type: 'text', text: 'บันทึกรูปไม่สำเร็จ กรุณาส่งรูปอีกครั้งก่อนยืนยัน' }] };
        }
        if (photos.some((photo) => photo.url === image.url)) {
          return { replies: [{ type: 'text', text: 'แนบรูปนี้ไว้แล้วครับ' }] };
        }
        if (photos.length >= 5) {
          return { replies: [{ type: 'text', text: 'แนบครบ 5 รูปแล้วครับ รูปล่าสุดจึงไม่ได้เพิ่มในเรื่องนี้' }] };
        }
        const attachments = [...photos, { url: image.url, type: image.contentType, size: image.sizeBytes }];
        const next = state.step === 'confirm'
          ? 'พิมพ์ "ยืนยัน" เพื่อส่งเรื่อง หรือ "ยกเลิก"'
          : state.editingField ? `ตอบคำถามขั้นนี้เพื่อกลับไปหน้าสรุปได้เลยครับ` : 'ตอบคำถามก่อนหน้าเพื่อแจ้งเรื่องต่อได้เลยครับ';
        const updated = { ...state, attachments };
        const attached: LineOutgoingMessage = { type: 'text', text: 'แนบรูปแล้ว ' + attachments.length + '/5 รูป ' + next };
        return {
          state: updated,
          // § รูปใหม่ทำให้ปุ่มบนการ์ดเดิมใช้ไม่ได้ (draftRef เปลี่ยน) — ต้องส่งการ์ดใหม่ให้กด
          //   ขั้น photos ส่งปุ่ม quickReply ให้กดไปหน้าสรุปได้ทันทีแทน
          replies: state.step === 'confirm'
            ? [attached, buildConfirmReply(updated)]
            : state.step === 'photos' ? [photosPromptMessage(updated)]
            : isGeoStep(state.step) ? [await geoPromptMessage(db, updated)] : [attached],
        };
      }
    }
    if (event.message.type === 'location') {
      const [user] = await db.select().from(lineUsers).where(eq(lineUsers.id, lineUserPk)).limit(1);
      const botState = user?.botState as CaseFlowState | null;
      if (botState?.step === 'location') {
        const loc = event.message;
        const locText = loc.address ?? `${loc.latitude},${loc.longitude}`;
        // § ส่งพิกัดเป็นคำตอบจุดสังเกต — ถ้าเลือกพิกัดผิดกดแก้ไขจากหน้าสรุปได้ทันที
        const result = await processCaseFlow(db, locText, botState, event.source.userId);
        return { replies: result.replies, state: result.state };
      }
      if (botState && isGeoStep(botState.step)) {
        // § ส่งพิกัดเร็วกว่าขั้นจุดสังเกต — บอกตรงๆ ว่ายังไม่บันทึกพิกัด และส่งการ์ดขั้นปัจจุบันให้ทำต่อ
        return {
          replies: [
            { type: 'text', text: 'ยังไม่ได้ถามจุดสังเกตนะครับ ขอเลือกจังหวัด/อำเภอ/ตำบล/หมู่บ้านจากตัวเลือกก่อน เดี๋ยวขั้นถัดไปจะให้ส่งพิกัดหรือจุดสังเกตครับ' },
            await geoPromptMessage(db, botState),
          ],
          state: botState,
        };
      }
    }
    return { replies: [{ type: 'text', text: 'ได้รับแล้วครับ (รองรับข้อความและ location) พิมพ์ "แจ้งเรื่องใหม่" เพื่อเริ่มแจ้งเรื่อง' }] };
  }

  const normalized = text.trim().toLowerCase();
  const command = commandText(text);

  const [user] = await db.select().from(lineUsers).where(eq(lineUsers.id, lineUserPk)).limit(1);
  const botState = user?.botState as CaseFlowState | null;
  // § มีฉบับร่าง = ข้อความเป็นคำตอบของคำถามปัจจุบัน คำสั่งทั่วไปต้องตรงเต็มคำเท่านั้น และห้าม
  //   ล้างฉบับร่างจากตรงนี้ — "แจ้งเรื่องใหม่" ระหว่างกรอกให้ processCaseFlow ถามก่อนแทนที่
  const drafting = hasCaseDraft(botState);
  const leaveCategoryMenu = botState?.step === 'category' && !drafting ? { state: null as CaseFlowState | null } : {};
  // § choosePhotos ของผู้ใช้คนนี้ให้ processCaseFlow ถามก่อนแทนที่ — ห้าม startCaseFlow ล้างรูปที่รอเลือก
  const ownPhotoChoice = botState?.step === 'choosePhotos' && recentForSender(botState);
  if (!drafting && !ownPhotoChoice && isNewCaseRequest(text)) {
    const recent = botState?.step === 'recentPhotos' ? recentAtEvent(botState) : [];
    if (recent.length) return {
      state: { ...botState, step: 'choosePhotos', recent, choiceAt: event.timestamp },
      replies: [photoChoice(recent.length)],
    };
    const { state, reply } = await startCaseFlow(db);
    return { replies: [reply], state };
  }

  if (normalized.startsWith('ติดตาม')) {
    // § รองรับคำลงท้ายแบบ "นะคะ" / "นะครับ" ด้วย ให้เท่ากับ "ครับ" — เฉพาะสายติดตามนี้ ไม่แตะ commandText กลาง
    const trackClean = text.trim().toLowerCase().replace(/[.\s]*(?:นะ)?(?:ครับ|คับ|ค่ะ|คะ)[.\s]*$/i, '').replace(/\.+$/, '');
    const code = trackClean
      .replace(/^ติดตาม(?:งาน|เรื่อง|สถานะ)?\s*:?/, '')
      .replace(/[\s.]+$/g, '')
      .trim()
      .toUpperCase();
    if (!code) return { replies: [{ type: 'text', text: 'กรุณาระบุเลขติดตาม เช่น "ติดตาม HG123456789"' }], ...leaveCategoryMenu };
    // § ระหว่างกรอก "ติดตาม" ตามด้วยเลข แม้พิมพ์ผิดรูปแบบ เป็นคำสั่ง — ตามด้วยข้อความอื่นเป็นคำตอบ ปล่อยให้ case flow
    if (!drafting || normalizeTrackingCode(code) || looksLikeTrackingCode(code)) return { replies: await trackCase(db, code), ...leaveCategoryMenu };
  }

  if (command === 'ติดต่อกองช่าง') {
    return { replies: [contactFlex()], ...leaveCategoryMenu };
  }

  // § ปุ่ม rich menu "คำถามที่พบบ่อย" ส่งข้อความนี้ — เดิมไม่มี handler ตก
  // fallback "ไม่เข้าใจคำถาม" (audit พบ) จัดการตรงนี้เลยให้ตอบ FAQ ได้จริง
  // § match แบบ exact เท่านั้น — includes('faq') เดิมกว้างเกิน (audit: ข้อความ
  // อื่นที่มี substring โดน short-circuit ข้าม handoff/case-flow recovery)
  if (command === COPY.FAQ_LABEL || command === 'faq') {
    return { replies: [getFaqReply()] };
  }

  if (botState?.step === 'recentPhotos' && ['ยกเลิก', 'cancel'].includes(command)) {
    return { state: null, replies: [{ type: 'text', text: 'ยกเลิกการใช้รูปแล้วครับ' }] };
  }
  const inFlow = botState && botState.step !== 'recentPhotos' && (botState.step !== 'choosePhotos' || recentForSender(botState));
  // § เมนูหมวดจับ keyword แบบ includes ได้เพราะข้อความขั้นนี้ไม่ใช่เนื้อความของเรื่อง
  const wantsStaff = inFlow && (await isHandoffCommand(text, db, settingsScope)
    || (botState.step === 'category' && await isHandoffRequest(text, db, settingsScope)));
  if (wantsStaff) {
    const hours = await getChatSetting('business_hours', db, settingsScope);
    const open = isWithinBusinessHours(hours, now);
    const replies: LineOutgoingMessage[] = open
      ? await triggerHandoff(db, conversationId, afterCommit)
      : [{ type: 'text', text: outsideBusinessHoursText(hours) }];
    let kept = replies;
    if (drafting) kept = [...replies, draftKeptNotice(open)];
    else if (botState.step === 'choosePhotos') kept = [...replies, photoKeptNotice(open)];
    return { ...leaveCategoryMenu, replies: kept };
  }
  if (inFlow) {
    const result = await processCaseFlow(db, text, botState, event.source.userId, event.timestamp);
    return { replies: result.replies, state: result.state };
  }

  // § ปุ่มติดต่อเจ้าหน้าที่ของระบบต้องชนะ intent/FAQ (เช่นคีย์เวิร์ด 'ติดต่อ') และไม่ขึ้นกับ handoff_keywords
  //   แต่ข้อความที่พิมพ์เองยังปล่อยให้ intent/FAQ ตอบก่อนเหมือนเดิม
  if (isStaffButtonText(text)) {
    const hours = await getChatSetting('business_hours', db, settingsScope);
    if (!isWithinBusinessHours(hours, now)) {
      return { replies: [{ type: 'text', text: outsideBusinessHoursText(hours) }] };
    }
    return { replies: await triggerHandoff(db, conversationId, afterCommit) };
  }

  const engineV2 = await getChatSetting('bot_engine_v2', db, settingsScope);
  if (engineV2) {
    const intentResult = await matchIntent(text, db);
    if (intentResult) {
      return {
        replies: intentResult.responses.map((message) =>
          message.type === 'text' ? { ...message, text: formatBotName(message.text) } : message,
        ),
      };
    }
  }

  const faqResult = await matchFaq(db, text);
  if (faqResult) {
    return { replies: await parseResponseText(formatBotName(faqResult.answer), db) };
  }

  if (await isHandoffRequest(text, db, settingsScope)) {
    // § นอกเวลาทำการไม่ย้ายเข้า waiting_handoff — ไม่งั้นบอทจะเงียบทั้งคืน (แม้ผู้ใช้พิมพ์
    // "ติดตาม …") จนเจ้าหน้าที่เข้างาน บอกตรง ๆ ว่านอกเวลาแล้วให้ใช้บริการอัตโนมัติไปก่อน
    const hours = await getChatSetting('business_hours', db, settingsScope);
    if (!isWithinBusinessHours(hours, now)) {
      return { replies: [{ type: 'text', text: outsideBusinessHoursText(hours) }] };
    }
    return { replies: await triggerHandoff(db, conversationId, afterCommit) };
  }

  // § ให้คำตอบที่เจ้าหน้าที่กำหนดและการส่งต่อเจ้าหน้าที่มีสิทธิ์ก่อนเมนูทักทาย
  if (isGreeting(normalized)) {
    return { replies: [{
      type: 'text',
      text: [
        `สวัสดีครับ 🙏 ยินดีต้อนรับสู่ ${LINE_BOT_NAME}`,
        'วันนี้ต้องการให้ช่วยเรื่องใดครับ พิมพ์ได้เลย',
        '',
        '📝 แจ้งเรื่องใหม่',
        '🔍 ติดตาม ตามด้วยเลขเรื่อง เช่น ติดตาม HG123456789',
        `📋 ${COPY.FAQ_LABEL}`,
        '👨‍💼 ติดต่อเจ้าหน้าที่',
      ].join('\n'),
    }] };
  }

  return { replies: [{
    type: 'text',
    text: 'ขออภัยครับ ไม่เข้าใจคำถาม\n\nลองพิมพ์:\n• "แจ้งเรื่องใหม่" — แจ้งเรื่อง\n• "ติดตาม HGxxxxxxxxx" — ตรวจสอบสถานะ\n• "ติดต่อเจ้าหน้าที่" — พูดคุยกับเจ้าหน้าที่',
  }] };
}

async function trackCase(db: Db, trackingCode: string): Promise<LineOutgoingMessage[]> {
  // § normalize (เลขที่พิมพ์มีเว้นวรรค เช่น HG 4837 2915 6) + กติกาความยินยอม + audit
  // อยู่ใน citizen-access — เดิมบอทค้นตรงไม่เช็คความยินยอม เรื่องที่เจ้าของถอนแล้ว
  // ยังโชว์หัวเรื่อง+สถานะผ่านแชทได้ ทั้งที่เว็บตอบ 404
  const view = await findTrackableCaseStatus(trackingCode, { channel: 'line_bot' }, db);
  if (!view) {
    return [{ type: 'text', text: `ไม่พบเรื่องเลข ${trackingCode} กรุณาตรวจสอบเลขติดตามอีกครั้ง` }];
  }
  return [caseStatusFlex(view.trackingCode, view.status, view.title)];
}

// § เขียนได้เฉพาะใน transaction ตอน commitEffects — ห้ามเรียกจาก routeBotMessage
async function updateBotState(db: DbOrTx, lineUserPk: string, state: CaseFlowState | null) {
  await db
    .update(lineUsers)
    .set({ botState: state, updatedAt: new Date() })
    .where(eq(lineUsers.id, lineUserPk));
}

async function handleFollowEvent(
  db: DbOrTx,
  event: LineFollowEvent,
  lineUserPk: string,
  conversationId: string,
  transport: LineTransport,
  prepared?: PreparedExternalEffects,
  settingsScope?: ChatSettingsScope,
): Promise<BotTurnResult> {
  // § บันทึก friend event ก่อน (best-effort) เพื่อให้ {follow_count} รวมครั้งนี้ — พังห้ามล้ม welcome
  await recordFriendEvent(db, lineUserPk, 'follow', event.webhookEventId).catch(() => false);
  const botEnabled = prepared?.botEnabled ?? await getChatSetting('bot_enabled', db, settingsScope);
  if (!botEnabled) return emptyTurn(conversationId);
  const followCount = await getFollowCount(db, lineUserPk).catch(() => null);
  // § โปรไฟล์ดึงแบบ best-effort — พังหรือไม่มียังต้องส่ง welcome ต่อ (display_name ว่าง)
  const profile = prepared
    ? prepared.profile ?? null
    : await transport.getProfile(event.source.userId).catch(() => null);
  const replies = await getWelcomeMessages({ displayName: profile?.displayName ?? null, followCount }, db, settingsScope);

  const persisted = await persistBotReplies(db, conversationId, replies.slice(0, 1));

  return { replies, persisted, conversationId };
}

async function handlePostbackEvent(db: DbOrTx, event: LinePostbackEvent, conversationId: string, mode: ConversationMode, settingsScope?: ChatSettingsScope): Promise<BotTurnResult> {
  await db.insert(chatMessages).values({
    id: generateId(),
    conversationId,
    sender: 'user',
    messageType: 'system',
    textContent: `[postback] ${event.postback.data}`,
    metadata: event.postback.params ?? null,
  });

  // § § barrier-forced message vs postback: ถ้า postback มาก่อน message ที่ยังไม่ commit effects
  // ต้องไม่ record postback (log) ก่อน — commitEffects จะ throw BarrierDeferred และ rollback transaction
  const csatData = parseCsatPostback(event.postback.data);
  if (csatData) {
    // § ให้คะแนนห้องของคนกดเท่านั้น — conversationId มาจาก session ของผู้กด
    //   ผูกกับรอบปิดที่ปุ่มออกให้ (roundRef); ปุ่มรุ่นเก่าไม่มี ref รับเฉพาะรอบปิดเดียว (ข้อ 10)
    const resolvedAt = await resolveCsatRoundTimestamp(db, conversationId, csatData.roundRef);
    const recorded = await recordCsatResponse(db, conversationId, csatData.score, resolvedAt);
    // § กดซ้ำไม่ตอบขอบคุณซ้ำ — คะแนนแถวแรกชนะแล้ว thank-you มีในประวัติแล้ว
    if (recorded.kind === 'recorded') {
      const thanks: LineOutgoingMessage[] = [{ type: 'text', text: csatThankYou(recorded.score) }];
      const persisted = await persistBotReplies(db, conversationId, thanks);
      return { replies: thanks, persisted, conversationId };
    }
    return emptyTurn(conversationId);
  }

  const confirmData = parseConfirmPostback(event.postback.data);
  const geoData = confirmData ? null : parseGeoPostback(event.postback.data);
  if (!confirmData && !geoData) return emptyTurn(conversationId);

  // § gate อยู่หลัง CSAT เท่านั้น — ห้องที่ปิดงานแล้วอยู่ในมือเจ้าหน้าที่เป็นปกติ แบบสำรวจต้องไม่โดนบล็อกตาม confirm
  const botEnabled = await getChatSetting('bot_enabled', db, settingsScope);
  if (!botEnabled || isHumanHandled(mode)) {
    const replies: LineOutgoingMessage[] = [{ type: 'text', text: 'เจ้าหน้าที่กำลังดูแลเรื่องนี้ต่อค่ะ' }];
    const persisted = await persistBotReplies(db, conversationId, replies);
    return { replies, persisted, conversationId };
  }

  const lineUser = await findLineUserByRaw(db, event.source.userId);
  const botState = (lineUser?.botState as CaseFlowState | null) ?? null;
  // § การ์ดเก่าก็ต้องได้คำตอบ — เงียบแล้วประชาชนไม่รู้ว่ากดติดหรือเรื่องถูกส่งไปแล้ว
  const result = confirmData
    ? await handleConfirmPostback(db, confirmData, botState, event.source.userId)
    : await handleCaseGeoPostback(db, geoData!, botState);

  if (lineUser) {
    await updateBotState(db, lineUser.id, result.state);
  }
  // § persist-ก่อน-reply เหมือนสาย message — persist อยู่ใน transaction, reply อยู่นอก
  const persisted = await persistBotReplies(db, conversationId, result.replies);
  return { replies: result.replies, persisted, conversationId };
}
