/**
 * citizen-access — การเข้าถึง "เรื่อง" ของประชาชนทุกช่องทาง (เว็บ / บอท LINE / LIFF)
 * ผ่าน interface เดียว
 *
 * ข้างในรวม: ระบุตัวตนเจ้าของเรื่อง (CID / LINE), นโยบายความยินยอม, ตัด PII ก่อนแสดง,
 * audit การเข้าดูและการถอนความยินยอม — route / บอท / หน้า LIFF เป็นแค่ผู้เรียก
 * § ห้าม query cases ฝั่งประชาชนเองนอก module นี้ (เดิมสามช่องทางเช็คความยินยอมไม่เท่ากัน
 * บอทแสดงหัวเรื่องของเรื่องที่เจ้าของถอนความยินยอมแล้วได้)
 */
export { resolveCitizen, type CitizenIdentity } from './identity';
export { recordIntakeConsent, type IntakeConsentVia } from './consent-policy';
export {
  findTrackableCase,
  findTrackableCaseStatus,
  latestSubmittedTrackingCode,
  listMyCases,
  type MyCaseItem,
  type TrackedCaseStatus,
  type TrackedCaseView,
  type ViewContext,
} from './view';
export { withdrawCaseConsent, type OwnershipProof, type WithdrawResult } from './withdraw';
