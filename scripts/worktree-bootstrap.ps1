# worktree-bootstrap.ps1 - prepare a fresh worktree to run the real harness on Windows
#
# Problems this solves: a fresh worktree has no node_modules, a junction made with
# cmd mklink does not take effect in this shell, and Turbopack cannot resolve modules
# through a junction. This script creates the junction with PowerShell and prints the
# webpack dev-server command every seat should share.
# Keep this file ASCII only: Windows PowerShell 5.1 misreads UTF-8 without BOM.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/worktree-bootstrap.ps1 -WorktreePath <path> [-Port 3100]
# Exit 0 = junction ready, 1 = setup failed
param(
  [Parameter(Mandatory = $true)][string]$WorktreePath,
  [int]$Port = 3100
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path $WorktreePath)) {
  Write-Error "Worktree not found: $WorktreePath"
  exit 1
}

$firstLine = (git worktree list --porcelain | Select-String '^worktree ' | Select-Object -First 1).ToString()
$mainPath = $firstLine.Substring('worktree '.Length)
$mainModules = Join-Path $mainPath 'node_modules'
if (-not (Test-Path $mainModules)) {
  Write-Error "Main worktree node_modules not found: $mainModules"
  exit 1
}

$target = Join-Path $WorktreePath 'node_modules'
if (Test-Path $target) {
  Write-Error "node_modules already exists at $target. Remove it first (junction: cmd rmdir)."
  exit 1
}

New-Item -ItemType Junction -Path $target -Target $mainModules | Out-Null
Write-Host "junction created: $target -> $mainModules"
Write-Host "dev server (run inside the worktree): npx next dev --webpack -p $Port"
exit 0
