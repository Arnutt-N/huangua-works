# backup-gdrive.ps1 — สำรอง PostgreSQL แบบเข้ารหัส AES-256 และอัปโหลดขึ้น Google Drive (rclone)
#
# ตัวแปรสภาพแวดล้อมที่ต้องตั้งก่อนรัน:
#   DATABASE_URL          (required) Supabase Session Pooler พอร์ต 5432 (ใช้ username รูปแบบ postgres.<project_ref>)
#   BACKUP_PASSPHRASE     (required) รหัสผ่านเข้ารหัสไฟล์สำรอง (ห้าม hardcode ในสคริปต์)
#   BACKUP_DIR            (optional) โฟลเดอร์เก็บไฟล์ในเครื่อง (default: .\backups)
#   BACKUP_REMOTE         (optional) rclone remote path (default: gdrive:huangua-works-backups)
#   BACKUP_RETENTION_DAYS (optional) จำนวนวันเก็บรายวัน (default: 7)
#
# ตัวอย่างการใช้งาน:
#   $env:DATABASE_URL = "postgresql://postgres.<project_ref>:<pass>@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres?sslmode=require"
#   $env:BACKUP_PASSPHRASE = "<strong-passphrase>"
#   powershell -ExecutionPolicy Bypass -File .\scripts\backup-gdrive.ps1

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($env:DATABASE_URL)) {
  throw 'DATABASE_URL is required (use Supabase Session Pooler port 5432).'
}
if ([string]::IsNullOrWhiteSpace($env:BACKUP_PASSPHRASE)) {
  throw 'BACKUP_PASSPHRASE is required.'
}

$BackupDir = if ($env:BACKUP_DIR) { $env:BACKUP_DIR } else { Join-Path (Get-Location) 'backups' }
$BackupRemote = if ($env:BACKUP_REMOTE) { $env:BACKUP_REMOTE.TrimEnd('/') } else { 'gdrive:huangua-works-backups' }
$RetentionDays = if ($env:BACKUP_RETENTION_DAYS) { [int]$env:BACKUP_RETENTION_DAYS } else { 7 }

foreach ($cmd in 'docker', 'rclone', 'wsl') {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
    throw "Required command not found: $cmd"
  }
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

$Timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$DayOfMonth = Get-Date -Format 'dd'
$BaseName = "huangua-$Timestamp"
$PlainGzPath = Join-Path $BackupDir "$BaseName.sql.gz"
$EncPath = Join-Path $BackupDir "$BaseName.sql.gz.enc"
$ShaPath = "$EncPath.sha256"

try {
  Write-Host "[$(Get-Date -Format 's')] Starting pg_dump (--schema=public) via postgres:17-alpine..."
  $env:SRC_DB_URL = $env:DATABASE_URL
  & docker run --rm --dns 1.1.1.1 -e SRC_DB_URL -v "${BackupDir}:/backup" postgres:17-alpine `
    sh -ec "pg_dump `"`$SRC_DB_URL`" --schema=public --no-owner --no-privileges --clean --if-exists --no-tablespaces -f /tmp/dump.sql && gzip -9 -c /tmp/dump.sql > `"/backup/$BaseName.sql.gz`" && rm -f /tmp/dump.sql"
  if ($LASTEXITCODE -ne 0) {
    throw "pg_dump failed with exit code $LASTEXITCODE"
  }
  if (-not (Test-Path $PlainGzPath) -or (Get-Item $PlainGzPath).Length -lt 100) {
    throw "pg_dump produced an empty or missing archive: $PlainGzPath"
  }

  Write-Host "[$(Get-Date -Format 's')] Encrypting backup with OpenSSL AES-256-CBC (PBKDF2) via WSL..."
  $PlainFwd = $PlainGzPath -replace '\\', '/'
  $EncFwd = $EncPath -replace '\\', '/'
  $WslPlainRaw = (& wsl wslpath -a $PlainFwd)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($WslPlainRaw)) {
    throw "wslpath failed for: $PlainGzPath"
  }
  $WslEncRaw = (& wsl wslpath -a $EncFwd)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($WslEncRaw)) {
    throw "wslpath failed for: $EncPath"
  }
  $WslPlain = $WslPlainRaw.Trim()
  $WslEnc = $WslEncRaw.Trim()
  $env:WSLENV = 'BACKUP_PASSPHRASE/u'
  & wsl /usr/bin/openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE -in $WslPlain -out $WslEnc
  if ($LASTEXITCODE -ne 0) {
    throw "openssl encrypt failed with exit code $LASTEXITCODE"
  }

  $Hash = (Get-FileHash -Path $EncPath -Algorithm SHA256).Hash.ToLowerInvariant()
  "$Hash  $BaseName.sql.gz.enc" | Set-Content -Path $ShaPath -Encoding ascii
  Write-Host "[$(Get-Date -Format 's')] SHA-256: $Hash"

  Write-Host "[$(Get-Date -Format 's')] Uploading encrypted archive to $BackupRemote/daily..."
  & rclone copy $EncPath "$BackupRemote/daily"
  if ($LASTEXITCODE -ne 0) { throw "rclone upload (.enc) failed with exit code $LASTEXITCODE" }
  & rclone copy $ShaPath "$BackupRemote/daily"
  if ($LASTEXITCODE -ne 0) { throw "rclone upload (.sha256) failed with exit code $LASTEXITCODE" }

  if ($DayOfMonth -eq '01') {
    Write-Host "[$(Get-Date -Format 's')] Day 01 detected: copying monthly snapshot to $BackupRemote/monthly..."
    & rclone copy $EncPath "$BackupRemote/monthly"
    if ($LASTEXITCODE -ne 0) { throw "rclone monthly upload (.enc) failed with exit code $LASTEXITCODE" }
    & rclone copy $ShaPath "$BackupRemote/monthly"
    if ($LASTEXITCODE -ne 0) { throw "rclone monthly upload (.sha256) failed with exit code $LASTEXITCODE" }
  }

  Write-Host "[$(Get-Date -Format 's')] Rotating backups older than $RetentionDays days..."
  $Cutoff = (Get-Date).AddDays(-$RetentionDays)
  Get-ChildItem -Path $BackupDir -Filter 'huangua-*.sql.gz.enc*' -File |
    Where-Object { $_.LastWriteTime -lt $Cutoff } |
    Remove-Item -Force

  & rclone delete "$BackupRemote/daily" --min-age "${RetentionDays}d"
  if ($LASTEXITCODE -ne 0) {
    Write-Warning "rclone delete rotation returned exit code $LASTEXITCODE"
  }

  Write-Host "[$(Get-Date -Format 's')] Backup complete: $EncPath"
} finally {
  if (Test-Path $PlainGzPath) {
    Remove-Item -Path $PlainGzPath -Force
    Write-Host "[$(Get-Date -Format 's')] Removed temporary unencrypted file: $PlainGzPath"
  }
  Remove-Item Env:SRC_DB_URL -ErrorAction SilentlyContinue
  Remove-Item Env:WSLENV -ErrorAction SilentlyContinue
}
