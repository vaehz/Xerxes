param([switch]$ResetAdmin)

Set-Location $PSScriptRoot
$env:RESET_ADMIN_PASSWORD = if ($ResetAdmin) { '1' } else { '0' }
$env:PORT = '3000'
$env:HOST = '127.0.0.1'
$env:DATA_DIR = 'data'
$node = 'C:\Users\Administrator\AppData\Roaming\Antigravity\bin\agy-node.cmd'

# Kill port 3000 if busy
$lines = netstat -ano 2>$null | Select-String ':3000 '
foreach ($line in $lines) {
    $parts = ($line -split '\s+') | Where-Object { $_ -ne '' }
    $p = $parts[-1]
    if ($p -match '^\d+$') {
        try { Stop-Process -Id ([int]$p) -Force -ErrorAction SilentlyContinue } catch {}
    }
}
Start-Sleep -Milliseconds 800

Write-Host ''
Write-Host ' ======================================='
Write-Host '  XERXES AUTH SERVER'
Write-Host '  URL : http://localhost:3000'
Write-Host '  Stop: Ctrl+C'
Write-Host ' ======================================='

# Show the admin name only. Passwords are never read from or written to this script.
try {
    $db = Get-Content (Join-Path $PSScriptRoot 'data\xerxes.db') -Raw | ConvertFrom-Json
    Write-Host ''
    Write-Host ' ADMIN ACCOUNT:'
    Write-Host "   Username : $($db.admin.user)"
    Write-Host '   Password : shown once in the server console only when created or reset'
    Write-Host ''
} catch {
    Write-Host ''
    Write-Host ' (DB not found - will create on first run)'
    Write-Host ''
}

# Open browser after 2s
Start-Process 'cmd' '/c timeout /t 2 /nobreak >nul && start http://localhost:3000' -WindowStyle Hidden

# Start server
& $node (Join-Path $PSScriptRoot 'server.js')
