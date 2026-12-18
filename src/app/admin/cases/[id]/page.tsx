import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Calendar, Clock, MapPin, User, Users } from 'lucide-react';
import { asc, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import {
  cases,
  caseUpdates,
  categories,
  departments,
  districts,
  provinces,
  subDistricts,
  users,
  villages,
} from '@/lib/db/schema';
import { requireStaff } from '@/lib/auth/require-staff';
import { canUseSupervisorAction } from '@/lib/auth/require-staff';
import { BUDGET_LABELS_TH } from '@/lib/cases/budget';
import { getActiveDepartments, getActiveOfficers } from '@/lib/queries/lookups';
import { AdminShell } from '@/components/admin/admin-shell';
import { STATUS_LABELS_TH } from '@/lib/cases/state-machine';
import { formatThaiDateTime } from '@/lib/thai-date';
import { CaseStatusBadge } from '@/components/ui/case-status-badge';
import { CaseDetailClient } from './case-detail-client';
import { safeInternalPath } from '@/lib/navigation';
import { CaseAttachments } from '@/components/admin/case-attachments';
import { isStorageConfigured, keyFromUrl, readUrlForKey } from '@/lib/storage';
import { parseResolutionPhotos } from '@/lib/cases/resolution-photos';

export const metadata: Metadata = { title: 'รายละเอียดเรื่อง' };

// § force-dynamic: ต้อง auth + query DB ต่อ request + ข้อมูลต้องสด (real-time)
export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string | string[] }>;
  // § FLOW-03: รับ return path ผ่าน safeInternalPath — ไม่ผ่าน redirect ของ server action (FLOW-04 ลบ redirect แล้ว)
}

function formatAge(date: Date, now: number): string {
  const diffMinutes = Math.floor((now - date.getTime()) / 60_000);
  if (diffMinutes < 1) return 'เมื่อครู่';
  if (diffMinutes < 60) return `${diffMinutes} นาที`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} ชม.`;
  return `${Math.floor(diffHours / 24)} วัน`;
}

interface RawAttachment {
  key?: string;
  url?: string;
  type?: string;
  size?: number;
  name?: string;
}

/**
 * § แยก parse โครงสร้าง attachments ทั้งแบบ modern ({ key, type, size }) และ legacy ({ url, type, size })
 */
function parseAttachments(raw: unknown): Array<{ key: string; type: string; size: number; name?: string }> {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    const items: Array<{ key: string; type: string; size: number; name?: string }> = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const obj = item as RawAttachment;
      const key = obj.key || (obj.url ? keyFromUrl(obj.url) : null);
      if (key && typeof key === 'string') {
        items.push({
          key,
          type: typeof obj.type === 'string' ? obj.type : 'image/jpeg',
          size: typeof obj.size === 'number' ? obj.size : 0,
          name: typeof obj.name === 'string' ? obj.name : key.split('/').pop(),
        });
      }
    }
    return items;
  } catch {
    return [];
  }
}

export default async function CaseDetailPage({ params, searchParams }: PageProps) {
  const { user: staffUser } = await requireStaff();
  const { id: caseId } = await params;
  const { return: returnParam } = await searchParams;
  const backHref = safeInternalPath(Array.isArray(returnParam) ? returnParam[0] : returnParam, '/admin/reports');

  const db = await getDb();

  // § รัน query ที่เป็นอิสระต่อกันแบบขนาน (caseRow, timeline, officers, departments, canSupervise)
  // เพื่อลดจำนวน round-trip ไปยังฐานข้อมูลจาก 6+ รอบซ้อนเหลือเพียง 2 รอบ
  const [caseRow, timeline, officers, deptRows, canSupervise] = await Promise.all([
    // fetch case + relations ใน query เดียว (leftJoin เพราะไม่มี Drizzle relations())
    firstOrUndefined(
      db
        .select({
          id: cases.id,
          trackingCode: cases.trackingCode,
          title: cases.title,
          description: cases.description,
          location: cases.location,
          status: cases.status,
          priority: cases.priority,
          budgetStatus: cases.budgetStatus,
          budgetAmount: cases.budgetAmount,
          actionDetails: cases.actionDetails,
          createdAt: cases.createdAt,
          updatedAt: cases.updatedAt,
          dueDate: cases.dueDate,
          closedAt: cases.closedAt,
          categoryId: cases.categoryId,
          categoryName: categories.name,
          submittedBy: cases.submittedBy,
          submitterName: users.fullName,
          submitterPhone: users.phoneNumber,
          assignedTo: cases.assignedTo,
          departmentId: cases.departmentId,
          departmentName: departments.name,
          village: cases.village,
          provinceName: provinces.nameTh,
          districtName: districts.nameTh,
          subDistrictName: subDistricts.nameTh,
          villageName: villages.nameTh,
          attachments: cases.attachments,
          metadata: cases.metadata,
        })
        .from(cases)
        .leftJoin(categories, eq(cases.categoryId, categories.id))
        .leftJoin(departments, eq(cases.departmentId, departments.id))
        .leftJoin(users, eq(cases.submittedBy, users.id))
        .leftJoin(provinces, eq(cases.provinceId, provinces.id))
        .leftJoin(districts, eq(cases.districtId, districts.id))
        .leftJoin(subDistricts, eq(cases.subDistrictId, subDistricts.id))
        .leftJoin(villages, eq(cases.villageId, villages.id))
        // § join users ของ query นี้คือ "ผู้แจ้ง" (submittedBy) เท่านั้น — ชื่อผู้รับผิดชอบดึงแยกด้วย inArray ด้านล่าง
        // ห้ามเพิ่ม select ฟิลด์ชื่อผู้รับผิดชอบจาก join นี้ (เคยมี assigneeName ที่ได้ชื่อผู้แจ้งโดยไม่ตั้งใจ)
        .where(eq(cases.id, caseId))
        .limit(1)
    ),
    // fetch timeline (case_updates) — ทั้ง public + internal (เจ้าหน้าที่เห็นได้หมด)
    db
      .select({
        id: caseUpdates.id,
        createdAt: caseUpdates.createdAt,
        updateType: caseUpdates.updateType,
        oldValue: caseUpdates.oldValue,
        newValue: caseUpdates.newValue,
        comment: caseUpdates.comment,
        isPublic: caseUpdates.isPublic,
        userId: caseUpdates.userId,
      })
      .from(caseUpdates)
      .where(eq(caseUpdates.caseId, caseId))
      .orderBy(asc(caseUpdates.createdAt)),
    // fetch officers ในระบบ (active, role != citizen) สำหรับ dropdown มอบหมาย
    getActiveOfficers(db),
    // fetch departments สำหรับ dropdown (เฉพาะ active)
    getActiveDepartments(db),
    // § compute ครั้งเดียวแล้ว reuse — helper อ่าน DB ห้าม await ซ้ำ 4 ครั้งต่อ render
    canUseSupervisorAction(staffUser.role),
  ]);

  if (!caseRow) {
    notFound();
  }

  // § ดึงและเซ็น URL รูปถ่ายหลักฐานแบบขนาน — ล้อม per-item try/catch เพื่อไม่ให้หน้าเคสล่มถ้ามีรูปใดรูปหนึ่งผิดพลาด
  const storageConfigured = isStorageConfigured();
  const rawAttachments = parseAttachments(caseRow.attachments);
  const signedAttachments = storageConfigured
    ? await Promise.all(
        rawAttachments.map(async (att) => {
          try {
            const url = await readUrlForKey(att.key, { disposition: 'inline', expiresIn: 900 });
            return { ...att, url };
          } catch (err) {
            console.error(`[case-detail] เซ็น URL ล้มเหลวสำหรับ key=${att.key}:`, err);
            return { ...att, url: null };
          }
        })
      )
    : rawAttachments.map((att) => ({ ...att, url: null }));

  // § ดึงและเซ็น URL ภาพถ่ายผลการดำเนินงานของเจ้าหน้าที่ (ก่อนทำ / หลังทำ)
  const rawResolutionPhotos = parseResolutionPhotos(caseRow.metadata);
  const signedResolutionPhotos = storageConfigured
    ? await Promise.all(
        rawResolutionPhotos.map(async (photo) => {
          try {
            const url = await readUrlForKey(photo.key, { disposition: 'inline', expiresIn: 900 });
            return { ...photo, url };
          } catch (err) {
            console.error(`[case-detail] เซ็น URL ล้มเหลวสำหรับ resolution photo key=${photo.key}:`, err);
            return { ...photo, url: null };
          }
        }),
      )
    : rawResolutionPhotos.map((photo) => ({ ...photo, url: null }));

  // § รวม assignedTo และผู้ทำรายการใน timeline เข้าด้วยกันแล้วดึงชื่อจาก users ในครั้งเดียวด้วย inArray (แก้ N+1)
  const userIdsToFetch = [
    ...new Set([
      ...timeline.map((t) => t.userId),
      ...(caseRow.assignedTo ? [caseRow.assignedTo] : []),
    ]),
  ];
  const actorRows =
    userIdsToFetch.length === 0
      ? []
      : await db
          .select({ id: users.id, fullName: users.fullName, role: users.role })
          .from(users)
          .where(inArray(users.id, userIdsToFetch));
  const actorMap = new Map(actorRows.map((a) => [a.id, a]));
  const assigneeName = caseRow.assignedTo ? (actorMap.get(caseRow.assignedTo)?.fullName ?? null) : null;

  // filter officers: เจ้าหน้าที่ทั่วไปเห็นทุกคน (admin สามารถมอบหมายข้ามหน่วยงานได้ใน MVP)
  const officerOptions = officers.map((o) => ({
    id: o.id,
    fullName: o.fullName,
    role: o.role,
  }));

  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();

  const canChangeDepartment = canSupervise;
  const canChangeBudget = canSupervise;
  const canChangeBudgetAmount = canSupervise;
  const canChangeActionDetails = canSupervise;

  return (
    <AdminShell user={staffUser} active="reports" title="รายละเอียดเรื่อง">
      {/* breadcrumb */}
      <Link
        href={backHref}
        className="inline-flex min-h-touch items-center gap-2 text-sm font-medium text-muted transition-colors hover:text-accent-strong"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        กลับไปหน้าจัดการเรื่อง
      </Link>

      {/* หัวเรื่อง + meta — การ์ด glass ใบเดียวแทนข้อความลอยบนพื้นเปล่า */}
      <header className="glass-panel mt-2 rounded-xl p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="font-mono">{caseRow.id}</span>
              {caseRow.trackingCode && (
                <span className="rounded-pill bg-accent-sunken px-2 py-0.5 font-mono font-semibold text-accent-strong ring-1 ring-accent-strong/20 ring-inset">
                  {caseRow.trackingCode}
                </span>
              )}
              {caseRow.priority === 'urgent' && (
                <span className="rounded-pill bg-danger-soft px-2 py-0.5 font-semibold text-danger-ink ring-1 ring-danger-ink/20 ring-inset">
                  ฉุกเฉิน
                </span>
              )}
              {caseRow.budgetStatus !== 'unspecified' && (
                <span className="rounded-pill bg-warning-soft px-2 py-0.5 font-semibold text-warning-ink ring-1 ring-warning-ink/20 ring-inset">
                  {BUDGET_LABELS_TH[caseRow.budgetStatus]}
                </span>
              )}
            </div>
            <h1 className="mt-2 text-2xl font-bold text-ink sm:text-3xl">
              {caseRow.title}
            </h1>
          </div>
          <CaseStatusBadge status={caseRow.status} />
        </div>

        {/* meta grid */}
        <dl className="mt-6 grid gap-4 border-t border-border pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <MetaItem icon={<Calendar className="h-4 w-4" />} label="วันที่รับเรื่อง">
            {formatThaiDateTime(caseRow.createdAt)}
            <span className="ml-1 text-muted">
              ({formatAge(caseRow.createdAt, now)})
            </span>
          </MetaItem>
          {caseRow.dueDate && (
            <MetaItem icon={<Clock className="h-4 w-4" />} label="กำหนดเสร็จ">
              {formatThaiDateTime(caseRow.dueDate)}
            </MetaItem>
          )}
          {caseRow.categoryName && (
            <MetaItem label="หมวดหมู่">{caseRow.categoryName}</MetaItem>
          )}
          {caseRow.departmentName && (
            <MetaItem label="หน่วยงาน">{caseRow.departmentName}</MetaItem>
          )}
          {assigneeName && (
            <MetaItem icon={<User className="h-4 w-4" />} label="ผู้รับผิดชอบ">
              {assigneeName}
            </MetaItem>
          )}
          {caseRow.submitterName && (
            <MetaItem icon={<Users className="h-4 w-4" />} label="ผู้แจ้ง">
              {caseRow.submitterName}
            </MetaItem>
          )}
        </dl>

        {/* location + description */}
        <div className="mt-6 space-y-4 border-t border-border pt-5">
          <div>
            <h2 className="mb-2 text-sm font-bold text-muted">ที่ตั้ง</h2>
            <div className="flex items-start gap-2 text-sm text-ink">
              <MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-accent" aria-hidden="true" />
              <div className="space-y-1">
                {(caseRow.provinceName || caseRow.districtName || caseRow.subDistrictName) && (
                  <p>
                    {[caseRow.subDistrictName, caseRow.districtName, caseRow.provinceName]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {(caseRow.villageName || caseRow.village) && <p>หมู่บ้าน: {caseRow.villageName || caseRow.village}</p>}
                {caseRow.location && <p className="text-muted">{caseRow.location}</p>}
              </div>
            </div>
          </div>
          <div>
            <h2 className="mb-2 text-sm font-bold text-muted">รายละเอียด</h2>
            <p className="whitespace-pre-wrap text-sm text-ink">{caseRow.description}</p>
          </div>
          {caseRow.actionDetails && (
            <div>
              <h2 className="mb-2 text-sm font-bold text-muted">รายละเอียดการดำเนินการ (ภายใน)</h2>
              <p className="whitespace-pre-wrap text-sm text-ink">{caseRow.actionDetails}</p>
            </div>
          )}

          {/* § ภาพถ่ายหรือเอกสารประกอบที่ประชาชนแนบมา */}
          <div className="pt-2">
            <CaseAttachments attachments={signedAttachments} storageConfigured={storageConfigured} />
          </div>
        </div>
      </header>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_1fr]">
        {/* ซ้าย: actions */}
        <section aria-label="การจัดการเรื่อง">
          <h2 className="mb-4 text-lg font-bold text-ink">การจัดการเรื่อง</h2>
          <CaseDetailClient
            caseId={caseRow.id}
            currentStatus={caseRow.status}
            currentPriority={caseRow.priority}
            currentBudgetStatus={caseRow.budgetStatus}
            currentBudgetAmount={caseRow.budgetAmount}
            currentActionDetails={caseRow.actionDetails}
            currentAssignedTo={caseRow.assignedTo}
            currentDepartmentId={caseRow.departmentId}
            officers={officerOptions}
            departments={deptRows}
            canChangeDepartment={canChangeDepartment}
            canChangeBudget={canChangeBudget}
            canChangeBudgetAmount={canChangeBudgetAmount}
            canChangeActionDetails={canChangeActionDetails}
            resolutionPhotos={signedResolutionPhotos}
            storageConfigured={storageConfigured}
          />
        </section>

        {/* ขวา: timeline */}
        <section aria-label="ไทม์ไลน์">
          <h2 className="mb-4 text-lg font-bold text-ink">ไทม์ไลน์</h2>
          {timeline.length === 0 ? (
            <p className="glass-panel rounded-xl px-4 py-8 text-center text-sm text-muted shadow-sm">
              ยังไม่มีความคืบหน้า — เริ่มด้วยการเปลี่ยนสถานะหรือเพิ่มความคืบ
            </p>
          ) : (
            <ol className="space-y-3">
              {timeline.map((entry) => {
                const actor = actorMap.get(entry.userId);
                return (
                  <li
                    key={entry.id}
                    className="glass-panel rounded-xl p-4 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-2 text-xs text-muted">
                      <span>
                        {actor?.fullName ?? 'ระบบ'} ·{' '}
                        <span className="font-medium">{entry.updateType}</span>
                      </span>
                      <time dateTime={entry.createdAt.toISOString()}>
                        {formatThaiDateTime(entry.createdAt)}
                      </time>
                    </div>
                    <div className="mt-2 text-sm text-ink">
                      {entry.updateType === 'status_change' && (
                        <p>
                          {entry.oldValue && STATUS_LABELS_TH[entry.oldValue as keyof typeof STATUS_LABELS_TH]
                            ? STATUS_LABELS_TH[entry.oldValue as keyof typeof STATUS_LABELS_TH]
                            : entry.oldValue}
                          {' → '}
                          {entry.newValue && STATUS_LABELS_TH[entry.newValue as keyof typeof STATUS_LABELS_TH]
                            ? STATUS_LABELS_TH[entry.newValue as keyof typeof STATUS_LABELS_TH]
                            : entry.newValue}
                        </p>
                      )}
                      {entry.updateType === 'assignment' && (
                        <p>
                          มอบหมาย: {entry.oldValue} → {entry.newValue}
                        </p>
                      )}
                      {entry.comment && (
                        <p className="mt-1 whitespace-pre-wrap">{entry.comment}</p>
                      )}
                      {/* § ติดป้ายทั้งสองฝั่ง ไม่ใช่เฉพาะ "ภายใน"
                          เดิมมีแต่ป้าย "ภายใน" ทำให้รายการที่เผยแพร่แล้วดูเหมือนรายการ
                          ธรรมดาที่ไม่มีป้ายอะไร เจ้าหน้าที่จึงไล่ดูย้อนหลังไม่ออกว่า
                          มีอันไหนที่เผยแพร่ไปโดยไม่ตั้งใจ ซึ่งเป็นความผิดพลาดที่แก้คืนไม่ได้ */}
                      {entry.isPublic ? (
                        <span className="mt-2 inline-block rounded-pill bg-accent-sunken px-2 py-0.5 text-xs font-semibold text-accent-strong ring-1 ring-accent-strong/20 ring-inset">
                          เผยแพร่แล้ว
                        </span>
                      ) : (
                        <span className="mt-2 inline-block rounded-pill bg-warning-soft px-2 py-0.5 text-xs font-semibold text-warning-ink ring-1 ring-warning-ink/20 ring-inset">
                          ภายใน
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </AdminShell>
  );
}

function MetaItem({
  icon,
  label,
  children,
}: {
  icon?: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg bg-surface-sunken/60 px-3 py-2.5">
      <dt className="flex items-center gap-1.5 text-xs font-semibold text-muted">
        {icon && <span className="text-accent-strong">{icon}</span>}
        {label}
      </dt>
      <dd className="mt-1 text-sm font-medium text-ink">{children}</dd>
    </div>
  );
}
