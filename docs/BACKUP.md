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
$env:DATABASE_URL = "postgresql://postgres.<project_ref>:<pass>@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres?sslmode=require"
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

## แผนระยะที่ 2: สำรองไฟล์แนบฝั่ง S3/R2 และเกณฑ์เปิด cron cleanup-audit-logs

> เอกสารนี้เป็นแผนงานสำหรับระยะถัดไป (ยังไม่เริ่มดำเนินการจริง) — ต่อยอดจาก Phase 1 ที่สำรองฐานข้อมูล PostgreSQL แบบเข้ารหัสขึ้น Google Drive แล้ว

### 1. ขอบเขตไฟล์แนบ (S3/R2)

- ระบบเก็บไฟล์แนบ (รูปจาก LINE และไฟล์ที่เจ้าหน้าที่อัปโหลดผ่าน `/admin/files`) บน object storage แบบ S3-compatible (Supabase Storage S3 หรือ Cloudflare R2) โดยบันทึก `storage_key` ไว้ในฐานข้อมูลและเปิดอ่านผ่าน presigned GET (`readUrlForKey()` ใน `src/lib/storage.ts`, TTL ค่าเริ่มต้น 300 วินาที และสูงสุด 900 วินาที)
- ตัวแปรสภาพแวดล้อมที่ต้องตรวจสอบก่อนเริ่มสำรองไฟล์แนบ: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (ดูรายละเอียดและข้อควรระวังเรื่อง key derivation / `verify-env.ts` / private bucket ใน [docs/S3-SETUP.md](./S3-SETUP.md))
- หากยังไม่มี bucket หรือ `isStorageConfigured()` คืน `false` ระบบจะยังไม่มีไฟล์แนบบน S3 ให้สำรอง จนกว่าจะเปิดใช้งานจริงและทดสอบอัปโหลดผ่าน `/admin/files` สำเร็จ

### 2. แนวทางสำรองไฟล์แนบ (S3/R2 -> Off-site)

1. **แยก credential สำหรับสำรองข้อมูล:** ตั้ง `rclone` S3 remote โดยใช้ access key แบบ read-only สำหรับงาน backup โดยเฉพาะ (ไม่ใช้ key เดียวกับ Production app ที่เขียน/ลบได้)
2. **ปลายทางนอกเครื่อง:** ซิงก์ไปยัง `gdrive:huangua-works-backups/attachments` หรือ Cloudflare R2 bucket สำรองที่แยก account/bucket จากต้นทาง
3. **คำสั่งซิงก์ที่ปลอดภัย:** ใช้ `rclone copy` หรือ `rclone sync --backup-dir <remote>/attachments-archive/<YYYYMMDD>` ห้ามใช้ `rclone sync` แบบลบปลายทางถาวรโดยไม่มี archive/versioning เพื่อป้องกันกรณีไฟล์ต้นทางถูกลบโดยพลาดแล้วสำเนาสำรองหายตาม
4. **การเข้ารหัสตาม PDPA:** แนะนำครอบปลายทางบน Google Drive ด้วย `rclone crypt` remote เพื่อให้ไฟล์แนบจากประชาชน (อาจมีรูปเอกสารราชการหรือข้อมูลระบุตัวตน) ถูกเข้ารหัสก่อนออกจากเครื่อง
5. **สคริปต์ที่วางแผน:** สร้าง `scripts/backup-attachments.ps1` (รันแบบ manual หรือตั้ง Windows Task Scheduler แยกตารางเวลาจาก DB backup) พร้อมบันทึกจำนวนไฟล์และขนาดรวมหลังจบแต่ละรอบ โดยไม่พิมพ์เนื้อหาไฟล์หรือ credential ใน log
6. **การซ้อมกู้คืนไฟล์แนบ:** ตรวจเทียบจำนวน object และขนาดรวมระหว่างต้นทางกับสำเนาสำรองเป็นระยะ และทดสอบกู้คืนไฟล์ตัวอย่างลง staging/bucket ทดสอบเพื่อยืนยันการเปิดอ่านผ่าน presigned GET URL
7. **หมายเหตุด้านปฏิบัติการ (`rclone` Google Drive):** อัปเกรด `rclone` remote `gdrive:` ให้ใช้ Google Drive OAuth `client_id` ของหน่วยงานเองก่อนที่ shared `client_id` ของ rclone จะถูกปลดระวางในปี 2026 (อ้างอิง `https://rclone.org/drive/#making-your-own-client-id`)

### 3. เกณฑ์ก่อนเปิด cron `cleanup-audit-logs`

`GET /api/cron/cleanup-audit-logs` (`src/app/api/cron/cleanup-audit-logs/route.ts`) ลบแถวใน `audit_logs` ที่เก่ากว่า `audit_retention_days` (ค่าเริ่มต้น `365` วัน) และตอบกลับเฉพาะจำนวนแถวที่ลบ ปัจจุบันคงปิดไว้บน cron-job.org และจะเปิดเมื่อผ่านเกณฑ์ครบทั้ง 4 ข้อ:

1. `scripts/backup-gdrive.ps1` รันรอบแรกสำเร็จและมีไฟล์ `.sql.gz.enc` คู่กับ `.sha256` บน `gdrive:huangua-works-backups/daily` อย่างสม่ำเสมอ
2. มีสำเนา snapshot รายเดือนใน `gdrive:huangua-works-backups/monthly` อย่างน้อย 1 รอบ และซ้อมถอดรหัสพร้อมตรวจ `sha256sum -c` ผ่านแล้ว
3. ยืนยันค่า `audit_retention_days` ใน system settings ว่าสอดคล้องกับนโยบายเก็บหลักฐานและ PDPA ของ อบต.หัวงัว (อย่างน้อย 365 วัน)
4. ตรวจอายุแถวเก่าสุดและปริมาณข้อมูลใน `audit_logs` ก่อนเปิดงานด้วยคำสั่ง read-only:
   ```sql
   SELECT min(created_at), count(*) FROM audit_logs;
   ```
   เพื่อประเมินจำนวนแถวที่จะถูกลบในรอบแรกและบันทึกผลไว้เป็นหลักฐาน
