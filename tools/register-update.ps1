$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'PaseoSetup\Paseo-X\kit\tools'
$check = Join-Path $base 'manage.py'
$python = Join-Path (Split-Path (Get-Command python.exe).Source) 'pythonw.exe'
if (!(Test-Path -LiteralPath $check) -or !(Test-Path -LiteralPath $python)) { throw 'Kit or pythonw missing' }
$task = 'Paseo-X-UpdateCheck'
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {throw 'Task exists'}
$who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $python -Argument ('-B -X utf8 "' + $check + '" updates') -WorkingDirectory $base
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At '11:00'
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Principal $principal | Select-Object TaskName,State