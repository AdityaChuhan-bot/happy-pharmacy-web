#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Stops and removes the Happy Pharmacy Khata Windows service and firewall rule.
  Does NOT delete C:\ProgramData\HappyPharmacyKhata (your SQLite DB and backups remain intact).
#>

$WinSwExe = Join-Path $PSScriptRoot "HappyPharmacyKhataServer.exe"

if (Test-Path $WinSwExe) {
  Write-Host "Stopping and uninstalling HappyPharmacyKhataServer..."
  & $WinSwExe stop 2>$null
  & $WinSwExe uninstall 2>$null
}

Write-Host "Removing Windows Firewall rule..."
Remove-NetFirewallRule -DisplayName "Happy Pharmacy Khata Local LAN HTTPS" -ErrorAction SilentlyContinue

Write-Host "Service removed. Your pharmacy database and backups in C:\ProgramData\HappyPharmacyKhata were preserved." -ForegroundColor Green
