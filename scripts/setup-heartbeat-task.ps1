# Register/repair the 7x24 heartbeat fallback task: start at boot + every-minute PM2 check.
# Run as Administrator: powershell -ExecutionPolicy Bypass -File scripts/setup-heartbeat-task.ps1
$ErrorActionPreference = "Stop"

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principalRole = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principalRole.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Please run this script as Administrator."
}

$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
$script = Join-Path $PSScriptRoot "heartbeat-bootstrap.mjs"
$taskName = "bx-admin-agent-heartbeat"

if (-not (Test-Path $script)) { throw "Bootstrap script not found: $script" }

$action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}"' -f $script) -WorkingDirectory $root
$startup = New-ScheduledTaskTrigger -AtStartup
$repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 1) `
    -RepetitionDuration (New-TimeSpan -Days 3650)

# No ExecutionTimeLimit: a hung pm2 call must not get killed at 5 minutes and block retries.
$settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -Priority 7

# S4U: runs after reboot without requiring an interactive logon.
$principal = New-ScheduledTaskPrincipal `
    -UserId $identity.User.Value `
    -LogonType S4U `
    -RunLevel Highest

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger @($startup, $repeat) `
    -Settings $settings `
    -Principal $principal `
    -Force | Out-Null

Write-Host "Configured task '$taskName': boot trigger + 1-minute fallback, no execution time limit."
