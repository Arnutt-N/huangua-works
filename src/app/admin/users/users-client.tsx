'use client';

import { useActionState, useState } from 'react';
import {
  UserPlus,
  KeyRound,
  Power,
  Pencil,
  AlertCircle,
  CheckCircle2,
  Loader2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Textarea } from '@/components/ui/field';
import { FieldError } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { RoleBadge, ROLE_LABELS_TH } from '@/components/admin/role-badge';
import { ConfirmDialog } from '@/components/admin/confirm-dialog';
import {
  ToastProvider,
  ToastViewport,
  Toast,
  ToastTitle,
  ToastClose,
} from '@/components/ui/toast';
import {
  createUser,
  toggleUserActive,
  updateUserRole,
  resetPassword,
  type UserActionState,
} from '@/app/admin/actions/users';
import { ALL_ROLES, STAFF_ROLES, type UserRole } from '@/lib/auth/roles';
import { updateTierRoles, type TierActionState } from '@/app/admin/actions/tiers';
import type { TierKey } from '@/lib/auth/tiers';

interface UserRow {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  departmentId: string | null;
  departmentName: string | null;
  isActive: boolean;
  createdAt: Date;
}

interface DepartmentOption {
  id: string;
  name: string;
}

interface UsersClientProps {
  users: UserRow[];
  departments: DepartmentOption[];
  canResetPassword: boolean;
  currentUserId: string;
  // § null = อ่าน tier ไม่ได้ชั่วคราว (PR #118 finding A) — ตารางผู้ใช้ยังทำงาน ปิดแค่ tier editor
  tierMatrix: Record<TierKey, string[]> | null;
}

const initial: UserActionState = { error: null };

const ROLE_OPTIONS: { value: UserRole; label: string }[] = STAFF_ROLES.map((r) => ({
  value: r,
  label: ROLE_LABELS_TH[r],
}));

export function UsersClient({
  users,
  departments,
  canResetPassword,
  currentUserId,
  tierMatrix,
}: UsersClientProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState<string | null>(null);
  const [confirmUserId, setConfirmUserId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ userId: string; message: string } | null>(null);

  const confirmUser = users.find((u) => u.id === confirmUserId) ?? null;

  async function handleConfirmToggle(): Promise<void> {
    if (!confirmUser) return;
    setPendingId(confirmUser.id);
    const formData = new FormData();
    formData.set('userId', confirmUser.id);
    try {
      // § toggleUserActive redirect('/admin/users?ok=toggled') เมื่อสำเร็จ — redirect() โยน
      // NEXT_REDIRECT จึงไม่มีค่าคืนในเส้นทางนั้น (res เป็น undefined ได้) ต้องอ่านแบบ optional
      // ไม่งั้น TypeError ใน console ทั้งที่ผู้ใช้เห็นการ navigate ปกติ
      const res = await toggleUserActive({ error: null }, formData);
      if (res?.error) {
        setActionError({ userId: confirmUser.id, message: res.error });
      }
    } catch (err) {
      if (
        err instanceof Error &&
        'digest' in err &&
        typeof (err as { digest?: string }).digest === 'string' &&
        (err as { digest: string }).digest.startsWith('NEXT_REDIRECT')
      ) {
        throw err;
      }
      setActionError({
        userId: confirmUser.id,
        message: err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการดำเนินการ',
      });
    } finally {
      setPendingId(null);
      setConfirmUserId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted">
          ทั้งหมด <strong className="text-ink">{users.length.toLocaleString('th-TH')}</strong> บัญชี
        </p>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button type="button" size="sm" disabled={pendingId !== null}>
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              เพิ่มผู้ใช้
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>เพิ่มผู้ใช้ใหม่</DialogTitle>
              <DialogDescription>
                สร้างบัญชีเจ้าหน้าที่ใหม่ — ผู้ใช้จะเข้าสู่ระบบด้วยอีเมลและรหัสผ่านนี้
              </DialogDescription>
            </DialogHeader>
            <CreateUserForm
              departments={departments}
              onSuccess={() => setCreateOpen(false)}
            />
          </DialogContent>
        </Dialog>
      </div>

      <div className="glass-panel overflow-hidden rounded-xl shadow-sm">
        <div className="hidden border-b border-border bg-surface-sunken/60 px-4 py-3 text-xs font-semibold text-muted sm:grid sm:grid-cols-[2fr_1.5fr_1fr_1fr_auto] sm:gap-4">
          <span>ชื่อ · อีเมล</span>
          <span>บทบาท</span>
          <span>หน่วยงาน</span>
          <span>สถานะ</span>
          <span>จัดการ</span>
        </div>
        <ul>
          {users.map((u) => (
            <li
              key={u.id}
              className="border-b border-border px-4 py-4 transition-colors duration-normal ease-out-expo last:border-0 hover:bg-accent-sunken/60 sm:grid sm:grid-cols-[2fr_1.5fr_1fr_1fr_auto] sm:items-center sm:gap-4"
            >
              {/* Name + email */}
              <div className="min-w-0">
                <p className="truncate font-semibold text-ink" title={u.fullName}>{u.fullName}</p>
                <p className="mt-0.5 truncate text-sm text-muted" title={u.email}>{u.email}</p>
                <p className="mt-1 text-xs text-muted sm:hidden">
                  {u.departmentName ?? '—'} · {u.isActive ? 'ใช้งาน' : 'ระงับ'}
                </p>
              </div>

              {/* Role */}
              <div className="mt-2 sm:mt-0">
                <RoleBadge role={u.role} />
              </div>

              {/* Department */}
              <span className="mt-1 hidden text-sm text-muted sm:mt-0 sm:block">
                {u.departmentName ?? '—'}
              </span>

              {/* Status */}
              <div className="mt-2 sm:mt-0">
                <span
                  className={
                    u.isActive
                      ? 'inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-success-ink'
                      : 'inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-danger-ink'
                  }
                >
                  <span
                    className={
                      u.isActive
                        ? 'h-2 w-2 flex-none rounded-full bg-success'
                        : 'h-2 w-2 flex-none rounded-full bg-danger'
                    }
                    aria-hidden="true"
                  />
                  {u.isActive ? 'ใช้งาน' : 'ระงับ'}
                </span>
              </div>

              {/* Actions */}
              <div className="mt-3 flex flex-wrap items-center gap-2 sm:mt-0 sm:justify-end">
                {/* Toggle active */}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={u.id === currentUserId || pendingId !== null}
                  aria-busy={pendingId === u.id}
                  aria-label={u.isActive ? 'ระงับบัญชี' : 'เปิดใช้งานบัญชี'}
                  onClick={() => {
                    setActionError(null);
                    setConfirmUserId(u.id);
                  }}
                >
                  {pendingId === u.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Power className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">
                    {u.isActive ? 'ระงับ' : 'เปิดใช้'}
                  </span>
                </Button>
                {actionError?.userId === u.id && <FormError>{actionError.message}</FormError>}

                {/* Edit role/dept */}
                <Dialog
                  open={editOpen === u.id}
                  onOpenChange={(open) => setEditOpen(open ? u.id : null)}
                >
                  <DialogTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={u.id === currentUserId || pendingId !== null}
                      aria-label="แก้ไขบทบาท"
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                      <span className="hidden sm:inline">แก้ไข</span>
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>แก้ไขบทบาท: {u.fullName}</DialogTitle>
                      <DialogDescription>
                        เปลี่ยนบทบาทและหน่วยงานของผู้ใช้ — มีผลทันที
                      </DialogDescription>
                    </DialogHeader>
                    <EditRoleForm
                      user={u}
                      departments={departments}
                      onSuccess={() => setEditOpen(null)}
                    />
                  </DialogContent>
                </Dialog>

                {/* Reset password (superadmin only) */}
                {canResetPassword && u.id !== currentUserId && u.isActive && u.role !== 'citizen' && (
                  <Dialog
                    open={resetOpen === u.id}
                    onOpenChange={(open) => setResetOpen(open ? u.id : null)}
                  >
                    <DialogTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pendingId !== null}
                        aria-label="รีเซ็ตรหัสผ่าน"
                      >
                        <KeyRound className="h-4 w-4" aria-hidden="true" />
                        <span className="hidden sm:inline">รีเซ็ตรหัสผ่าน</span>
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>รีเซ็ตรหัสผ่าน: {u.fullName}</DialogTitle>
                        <DialogDescription>
                          ยืนยันตัวตนของเจ้าหน้าที่ก่อนรีเซ็ต รหัสผ่านเดิมและลิงก์รีเซ็ตเก่าจะใช้ไม่ได้ ทุกอุปกรณ์ต้องเข้าสู่ระบบใหม่
                        </DialogDescription>
                      </DialogHeader>
                      <ResetPasswordForm
                        userId={u.id}
                        onSuccess={() => setResetOpen(null)}
                      />
                    </DialogContent>
                  </Dialog>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
      {/* § key ตามข้อมูลใหม่ — save แล้วฟอร์มรีเซ็ต ไม่ทับของใหม่เงียบ (round-2 verdict) */}
      <TierMatrixCard key={JSON.stringify(tierMatrix)} tierMatrix={tierMatrix} />
      <ConfirmDialog
        open={confirmUser !== null}
        onClose={() => {
          if (pendingId === null) setConfirmUserId(null);
        }}
        onConfirm={() => void handleConfirmToggle()}
        title={confirmUser?.isActive ? 'ระงับบัญชี' : 'เปิดใช้งานบัญชี'}
        description={
          confirmUser?.isActive
            ? `ผู้ใช้ ${confirmUser.fullName} จะเข้าสู่ระบบไม่ได้จนกว่าจะเปิดใช้งานใหม่`
            : `เปิดใช้งานบัญชีของ ${confirmUser?.fullName ?? ''} อีกครั้ง`
        }
        confirmText="ยืนยัน"
        danger={confirmUser?.isActive ?? false}
        busy={pendingId !== null}
      />
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Forms (inside dialogs)
// ────────────────────────────────────────────────────────────────────────────

function CreateUserForm({
  departments,
  onSuccess,
}: {
  departments: DepartmentOption[];
  onSuccess: () => void;
}) {
  const [state, action, pending] = useActionState(createUser, initial);

  return (
    <form action={action} className="space-y-4">
      <div>
        <Label htmlFor="cu-fullName">ชื่อ-นามสกุล</Label>
        <Input id="cu-fullName" name="fullName" required autoComplete="name" placeholder="เช่น นายสมชาย ใจดี" />
      </div>
      <div>
        <Label htmlFor="cu-email">อีเมล</Label>
        <Input
          id="cu-email"
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder="officer@huangua.go.th"
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="cu-role">บทบาท</Label>
          <Select name="role" defaultValue="officer">
            <SelectTrigger id="cu-role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="cu-department">หน่วยงาน</Label>
          <Select name="departmentId" defaultValue="__none__">
            <SelectTrigger id="cu-department">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">(ไม่ระบุ)</SelectItem>
              {departments.map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div>
        <Label htmlFor="cu-password">รหัสผ่านชั่วคราว</Label>
        <Input
          id="cu-password"
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          placeholder="อย่างน้อย 8 ตัวอักษร"
        />
        <p className="mt-1.5 text-xs text-muted">
          ผู้ใช้จะเข้าสู่ระบบด้วยรหัสผ่านนี้ — แนะนำให้แจ้งผ่านช่องทางปลอดภัย
        </p>
      </div>
      {state.error && <FormError>{state.error}</FormError>}
      <div className="flex justify-end gap-2 pt-2">
        <Button type="submit" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              กำลังสร้าง...
            </>
          ) : (
            'สร้างบัญชี'
          )}
        </Button>
      </div>
    </form>
  );
}

function EditRoleForm({
  user,
  departments,
  onSuccess,
}: {
  user: UserRow;
  departments: DepartmentOption[];
  onSuccess: () => void;
}) {
  const [state, action, pending] = useActionState(updateUserRole, initial);

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="userId" value={user.id} />
      <div>
        <Label htmlFor="er-role">บทบาท</Label>
        <Select name="role" defaultValue={user.role}>
          <SelectTrigger id="er-role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLE_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label htmlFor="er-department">หน่วยงาน</Label>
        <Select name="departmentId" defaultValue={user.departmentId ?? '__none__'}>
          <SelectTrigger id="er-department">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__none__">(ไม่ระบุ)</SelectItem>
            {departments.map((d) => (
              <SelectItem key={d.id} value={d.id}>
                {d.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {state.error && <FormError>{state.error}</FormError>}
      <div className="flex justify-end gap-2 pt-2">
        <Button type="submit" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              กำลังบันทึก...
            </>
          ) : (
            'บันทึก'
          )}
        </Button>
      </div>
    </form>
  );
}

function ResetPasswordForm({
  userId,
  onSuccess,
}: {
  userId: string;
  onSuccess: () => void;
}) {
  const [state, action, pending] = useActionState(resetPassword, initial);

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="userId" value={userId} />
      <p className="text-sm text-muted">
        ส่งรหัสใหม่ให้เจ้าหน้าที่เป็นการส่วนตัว แล้วให้เปลี่ยนทันทีใน “โปรไฟล์ของฉัน”
      </p>
      <div>
        <Label htmlFor="rp-newPassword">รหัสผ่านใหม่</Label>
        <Input
          id="rp-newPassword"
          name="newPassword"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          placeholder="อย่างน้อย 8 ตัวอักษร"
        />
      </div>
      {state.error && <FormError>{state.error}</FormError>}
      <div className="flex justify-end gap-2 pt-2">
        <Button type="submit" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              กำลังรีเซ็ต...
            </>
          ) : (
            'รีเซ็ตรหัสผ่าน'
          )}
        </Button>
      </div>
    </form>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

function FormError({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="alert"
      className="flex w-full basis-full items-start gap-2 rounded-md border border-danger-ink/30 bg-danger-soft px-3 py-2 text-sm font-semibold text-danger-ink sm:w-auto sm:basis-auto"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />
      {children}
    </p>
  );
}

/** success toast สำหรับ users page (Radix Toast Viewport) */
export function UserSuccessToast({ ok }: { ok: string | null }) {
  const [closedKey, setClosedKey] = useState<string | null>(null);

  if (!ok || closedKey === ok) return null;
  const messages: Record<string, string> = {
    created: 'สร้างบัญชีเรียบร้อย',
    toggled: 'อัปเดตสถานะเรียบร้อย',
    role: 'อัปเดตบทบาทเรียบร้อย',
    password: 'รีเซ็ตรหัสผ่านเรียบร้อย',
  };
  const msg = messages[ok] ?? 'บันทึกเรียบร้อย';
  return (
    <ToastProvider swipeDirection="right">
      <Toast
        open={true}
        onOpenChange={(isOpen) => {
          if (!isOpen) setClosedKey(ok);
        }}
        variant="success"
        className="flex items-center gap-2"
      >
        <CheckCircle2 className="h-4 w-4 flex-none text-success-ink" aria-hidden="true" />
        <ToastTitle className="text-sm font-semibold text-success-ink">{msg}</ToastTitle>
        <ToastClose
          aria-label="ปิดการแจ้งเตือน"
          className="ml-auto rounded-md p-1 text-success-ink/70 hover:text-success-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-strong"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </ToastClose>
      </Toast>
      <ToastViewport />
    </ToastProvider>
  );
}

const TIER_ROWS: { key: TierKey; label: string; locked?: boolean }[] = [
  { key: 'staff', label: 'เจ้าหน้าที่ทั่วไป (เข้า admin)' },
  { key: 'case_supervisor', label: 'งานเคส (เปลี่ยนหน่วยงาน)' },
  { key: 'admin', label: 'บริหารระบบ (จัดการผู้ใช้)' },
  { key: 'superadmin', label: 'ผู้ดูแลสูงสุด', locked: true },
];

// § derive จาก ALL_ROLES ที่เดียว (ไม่ hardcode ซ้ำ — interrogate A-10)
const TIER_ROLE_OPTIONS: UserRole[] = ALL_ROLES.filter((r): r is UserRole => r !== 'citizen');

/**
 * การ์ดสมาชิก tier — head แก้ได้ทุก tier ยกเว้น superadmin (ล็อกสองชั้น)
 * § controlled checkboxes + key รีเซ็ตเมื่อข้อมูลใหม่มา (ไม่จับ DOM ตรง — interrogate B-16)
 * § superadmin ติ๊กค้าง disabled พร้อมป้ายบังคับ (ไม่หลอกว่าเอาออกได้ — interrogate D-11)
 */
function TierMatrixCard({ tierMatrix }: { tierMatrix: Record<TierKey, string[]> | null }) {
  const [state, action, pending] = useActionState(updateTierRoles, { error: null } as TierActionState);
  const [checks, setChecks] = useState<Record<string, string[]>>(() => tierMatrix ?? {});
  // § hook ข้างบนเรียกเหมือนเดิมทุก render (กฎ hooks) — null แสดงการ์ดปิดใช้งานแทนฟอร์ม
  if (!tierMatrix) {
    return (
      <section aria-label="สิทธิ์ตาม tier" className="glass-panel rounded-xl p-6 shadow-sm">
        <h2 className="text-xl font-semibold">สิทธิ์ตาม tier</h2>
        <p className="mt-1 text-sm text-muted">
          อ่านค่าจากฐานข้อมูลไม่ได้ชั่วคราว ส่วนนี้ปิดใช้งาน — จัดการผู้ใช้ได้ตามปกติ
        </p>
      </section>
    );
  }
  return (
    <section aria-label="สิทธิ์ตาม tier" className="glass-panel rounded-xl p-6 shadow-sm">
      <h2 className="text-xl font-semibold">สิทธิ์ตาม tier</h2>
      <p className="mt-1 text-sm text-muted">
        ติ๊กบทบาทที่มีสิทธิ์ในแต่ละ tier — มีผลภายใน ~1 นาทีทุก process
        (เอาติ๊กออกหมด = บันทึกไม่ได้, superadmin อยู่ทุก tier เสมอ)
      </p>
      <form action={action} className="mt-4 space-y-4">
        {TIER_ROWS.map((row) => (
          <fieldset key={row.key} disabled={row.locked} className="rounded-lg border border-border/50 p-3">
            <legend className="px-1 text-sm font-medium">
              {row.label} {row.locked && <span className="text-xs text-muted">(ล็อก)</span>}
            </legend>
            <div className="flex flex-wrap gap-3">
              {TIER_ROLE_OPTIONS.map((r) => {
                const forced = r === 'superadmin' && !row.locked;
                const checked = forced || (checks[row.key] ?? []).includes(r);
                return (
                  <label key={r} className="inline-flex min-h-touch items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      aria-label={`${row.label}: ${ROLE_LABELS_TH[r]}${forced ? ' (บังคับ)' : ''}`}
                      checked={checked}
                      disabled={forced || row.locked}
                      onChange={(e) => {
                        const current = new Set(checks[row.key] ?? []);
                        if (e.target.checked) current.add(r);
                        else current.delete(r);
                        setChecks((prev) => ({ ...prev, [row.key]: [...current] }));
                      }}
                    />
                    {ROLE_LABELS_TH[r]}
                    {forced && <span className="text-xs text-muted">(บังคับ)</span>}
                  </label>
                );
              })}
            </div>
            <input type="hidden" name={`tier:${row.key}`} aria-label={`สมาชิก tier ${row.label}`} value={(checks[row.key] ?? []).join(',')} readOnly />
          </fieldset>
        ))}
        {state.error && <FieldError>{state.error}</FieldError>}
        {state.success && <p role="status" className="text-sm text-success">{state.success}</p>}
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'กำลังบันทึก...' : 'บันทึกสิทธิ์'}
        </Button>
      </form>
    </section>
  );
}
