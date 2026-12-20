# คู่มือสำรองข้อมูล (Database Backup)

> **PDPA critical** — ระบบเก็บข้อมูลประชาชน (ชื่อ/เบอร์/ที่อยู่/เลขบัตรฯ) ต้องมีสำรองเผื่อ DB พัง/ถูกลบ/โดน ransomware

## สิ่งที่ต้องสำรอง

| อะไร | วิธี | ความถี่ |
|------|-----|--------|
| PostgreSQL database | `scripts/backup.sh` (pg_dump + gzip) | รายวัน |
| Environment variables (.env.production) | manual export + เก็บใน password manager | ทุกครั้งที่เปลี่ยน |
| Vercel project config | export ผ่าน Vercel CLI | เดือนละครั้ง |

## วิธีรัน backup

### 1. ตั้งค่า env vars

```bash
# ใน .env.local หรือ export ก่อนรัน
export DATABASE_URL="postgresql://user:pass@host:5432/dbname"
export BACKUP_DIR="./backups"           # default
export BACKUP_RETENTION_DAYS=7          # default
# optional: upload ไป external storage
export BACKUP_UPLOAD_URL="https://..."
export BACKUP_UPLOAD_TOKEN="..."
```

### 2. รัน manual

```bash
chmod +x scripts/backup.sh
./scripts/backup.sh
```

### 3. ตั้ง cron (แนะนำ cron-job.org เพราะ Vercel serverless ไม่มี persistent FS)

**Cron schedule:** `30 19 * * *` (02:30 UTC+7 ทุกวัน — หลัง cron stats-refresh)

cron-job.org payload:
- URL: `https://your-app.vercel.app/api/cron/backup` (ต้องสร้าง endpoint นี้เพิ่ม หรือรันจาก external host)
- Method: POST
- Headers: `Authorization: Bearer {CRON_SECRET}`

> ⚠️ **สำคัญ:** ถ้ารันจาก Vercel Serverless ต้องใช้ external storage (S3/R2/Backblaze) เพราะ filesystem เป็น ephemeral — ไฟล์ที่เขียนจะหายเมื่อ function ปิด

## วิธี restore

> ⚠️ ไฟล์ dump มี `--clean --if-exists` (DROP TABLE ก่อนสร้างใหม่) — restore ผิดฐานคือข้อมูลหายทันที
> ห้ามใช้ `DATABASE_URL` ของระบบจริงเป็นปลายทาง restore เด็ดขาด ต้องแยกปลายทางชัดเจนก่อนรัน

```bash
# 1. สร้าง DB ปลายทางแยก (ฐานที่ทิ้งได้ ไม่ใช่ DB ใช้งานจริง)
createdb huangua_restore

# 2. ตั้งปลายทาง restore แยกจาก DATABASE_URL และตรวจว่าเป็นฐานที่สร้างใหม่จริง
#    (เช็คทั้ง host/user และชื่อฐานปลายทางก่อน restore ทุกครั้ง)
export RESTORE_DATABASE_URL="postgresql://user:pass@host:5432/huangua_restore"
psql "$RESTORE_DATABASE_URL" -c "SELECT current_database(), current_user;"
# ต้องเห็นชื่อฐานเป็น huangua_restore (หรือชื่อปลายทางแยกที่ตั้งใจ) — ถ้าไม่ใช่ ให้หยุดทันที

# 3. แตกไฟล์ + restore (หยุดทันทีเมื่อเจอ error แทนที่จะรันต่อแบบเงียบ ๆ)
gunzip -c backups/huangua-YYYYMMDD-HHMMSS.sql.gz | psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1

# 4. ตรวจสอบหลัง restore
psql "$RESTORE_DATABASE_URL" -c "SELECT count(*) FROM cases;"
psql "$RESTORE_DATABASE_URL" -c "SELECT count(*) FROM users;"
```

## ตรวจสอบ backup

แต่ละไฟล์มี `.sha256` checksum คู่กัน — ใช้ตรวจ integrity:

```bash
sha256sum -c backups/huangua-YYYYMMDD-HHMMSS.sql.gz.sha256
```

## Retention policy

- default: **7 วัน** (เก็บ 7 ไฟล์ล่าสุด)
- ปรับได้ใน `BACKUP_RETENTION_DAYS`
- แนะนำ: สำเนา 1 ไฟล์/เดือน ไป cold storage (เช่น R2 standard) เก็บ 1 ปี เพื่อ audit trail

## PDPA compliance

- backup มีข้อมูล PII → ต้องเก็บในที่เข้ารหัส (encrypted at rest)
- การเข้าถึง backup ต้องบันทึก audit log
- การ restore ต้องได้รับอนุมัติจาก DPO
- ลบ backup เมื่อหมดความจำเป็น (ตาม retention policy)

## สิ่งที่ **ไม่** อยู่ใน backup นี้

- ไฟล์แนบ (attachments) — ในระยะแรก (Phase 1) สำรองเฉพาะฐานข้อมูล PostgreSQL ตามการตัดสินใจของเจ้าของระบบ (20 ธ.ค. 2569) และคงปิด cron `cleanup-audit-logs` ไว้ก่อน
- Vercel deployment logs — export แยก
- รหัสผ่านของ users — เก็บเป็น bcrypt hash ใน DB แล้ว (backup มี hash ไม่ใช่ plain text)

## แนวทางสำรองข้อมูลแบบฟรี (Phase 1, 0 บาท/เดือน)

1. **ตัวเชื่อมต่อ `pg_dump`:** ใช้ **Supabase Session Pooler พอร์ต `5432`** (IPv4 ใช้งานได้ และไม่ใช้ transaction pooler พอร์ต `6543` สำหรับ `pg_dump`)
2. **คำสั่ง `pg_dump`:** ต้องใส่ `--schema=public` (แก้ไว้ใน `scripts/backup.sh` แล้ว) เพื่อไม่ให้ extension ภายในของ Supabase เช่น `supabase_vault` ทำให้ `psql -v ON_ERROR_STOP=1` ล้มเหลวเมื่อกู้คืนบน PostgreSQL 17 มาตรฐาน
3. **เข้ารหัสก่อนส่งออกนอกเครื่องตาม PDPA:**
   ```bash
   openssl enc -aes-256-cbc -pbkdf2 -salt -in backups/huangua-YYYYMMDD-HHMMSS.sql.gz -out backups/huangua-YYYYMMDD-HHMMSS.sql.gz.enc
   ```
   ลบทิ้งไฟล์ `.sql.gz` ที่ยังไม่เข้ารหัสทันทีหลังอัปโหลดสำเร็จ
4. **พื้นที่เก็บนอกเครื่อง (ฟรี):** ใช้ `rclone` ซิงก์เฉพาะไฟล์ `.enc` และ `.sha256` ไปยัง Cloudflare R2 free tier (10 GB/เดือน) หรือ Google Drive / OneDrive เก็บรายวัน 7 วัน และสำเนารายเดือน 1 ปี
5. **การกำกับดูแล PDPA:** การ restore ต้องได้รับอนุมัติจากเจ้าของระบบหรือ DPO, ต้องตรวจ `SELECT current_database(), current_user;` ก่อนรัน `psql` เสมอ และต้องลบไฟล์ dump ชั่วคราวทันทีหลังตรวจสอบเสร็จ

### รันสำรองขึ้น Google Drive แบบ manual ด้วย `scripts/backup-gdrive.ps1`

```powershell
# ต้องเปิด Docker Desktop และมี rclone remote ชื่อ gdrive:
$env:DATABASE_URL = "postgresql://<user>:<pass>@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres?sslmode=require"
$env:BACKUP_PASSPHRASE = "<strong-passphrase>"
powershell -ExecutionPolicy Bypass -File .\scripts\backup-gdrive.ps1
```

- สคริปต์สร้างไฟล์ `.sql.gz.enc` + `.sha256` อัปโหลดเฉพาะไฟล์เข้ารหัสขึ้น `gdrive:huangua-works-backups/daily` (และ `monthly` ทุกวันที่ 1)
- ลบไฟล์ `.sql.gz` ที่ยังไม่เข้ารหัสทิ้งอัตโนมัติใน `finally`
- ยังไม่ตั้ง Windows Task Scheduler ตามความต้องการของผู้ดูแลระบบ

### ถอดรหัสไฟล์สำรองก่อน restore

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -in backups/huangua-YYYYMMDD-HHMMSS.sql.gz.enc -out backups/huangua-YYYYMMDD-HHMMSS.sql.gz
```

## บันทึกผลการซ้อมกู้คืนจริง (20 ธ.ค. 2569 เวลาไทย)

ซ้อม `pg_dump` จาก Production (read-only ผ่าน Supabase Session Pooler พอร์ต `5432`) และกู้คืนด้วย `psql -v ON_ERROR_STOP=1` ลง container ชั่วคราว `postgres:17-alpine` ฐานแยก `huangua_restore_drill` (Docker `29.4.3`, `--dns 1.1.1.1`):

- **รอบแรก (ไม่ใส่ `--schema=public`):** `pg_dump` ผ่าน (`64,302 ms`, `2,630,766` ไบต์, `sha256sum OK`) แต่ restore ล้มเหลวที่ `ERROR: extension "supabase_vault" is not available` จึงแก้ `scripts/backup.sh` เพิ่ม `--schema=public`
- **รอบยืนยัน (ใส่ `--schema=public`):**
  - `pg_dump` + `gzip -9`: `51,021 ms`, ขนาด `2,576,205` ไบต์ (~2.46 MiB), `sha256sum -c`: `OK`
  - Target guard: `huangua_restore_drill|postgres`
  - Restore (`psql -v ON_ERROR_STOP=1 -q`): `4,499 ms`, exit code `0`
  - ความตรงกันของโครงสร้างและจำนวนแถว:
    - `public` tables: Production `44` / Drill `44` (ตรงกัน)
    - `public` indexes: Production `164` / Drill `164` (ตรงกัน)
    - `cases`: `280` / `280` · `users`: `58` / `58` · `queue_bookings`: `1` / `1` · `line_users`: `8` / `8` · `audit_logs`: `485` / `485` · `case_updates`: `286` / `286` (ตรงกันทั้งหมด)
  - การล้างข้อมูลชั่วคราว: ลบ `/tmp/drill.sql.gz*` และถอด container `huangua-restore-drill` ทันทีหลังจบการตรวจ (`container_removed: true`, `temp_files_deleted: true`)
  - หมายเหตุ: ไม่มีการพิมพ์ credential หรือข้อมูลส่วนบุคคล (PII) ในผลซ้อม และไม่ได้แตะข้อมูล Production
