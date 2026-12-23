param(
    [ValidateSet('enable','disable','sync-on','sync-off','status')][string]$Mode,
    [string]$Pythonw,
    [string]$Cli
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$prefix = 'Paseo-X-' + $identity.User.Value
$root = Join-Path $env:USERPROFILE '.paseo\paseo-x'
if ($Mode -eq 'status') {
    Get-ScheduledTask -TaskName "$prefix-*","Paseo-SessionSync" -ErrorAction SilentlyContinue |
        Select-Object TaskName,State
    return
}
$kind = if ($Mode -like 'sync-*') { 'sync' } else { 'daemon' }
$name = "$prefix-$kind"
$entry = Join-Path $root "background-$kind.py"
$task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($task -and !$task.Actions.Arguments.Contains($entry)) {
    throw 'Existing task has a different action'
}
if ($Mode -in 'disable','sync-off') {
    if ($task) {
        Disable-ScheduledTask -TaskName $name | Out-Null
        if ($kind -eq 'sync') { Stop-ScheduledTask -TaskName $name }
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
    return
}
if ($kind -eq 'sync' -and ((Test-Path "$env:LOCALAPPDATA\PaseoSetup\sync\sync.py") -or
    (Test-Path "$env:LOCALAPPDATA\PaseoSetup\sync\state.json") -or
    (Get-ScheduledTask -TaskName 'Paseo-SessionSync' -ErrorAction SilentlyContinue))) {
    throw 'Keep the existing native sync task. Do not start a second writer.'
}
if ($task -and $task.State -eq 'Running') {
    throw 'Task is already running'
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'background.py') -Destination $entry -Force
$arguments = '-B -X utf8 "' + $entry + '" ' + $kind + ' "' + $Cli + '"'
$action = New-ScheduledTaskAction -Execute $Pythonw -Argument $arguments -WorkingDirectory $root
$user = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$triggers = @(
    New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
    New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(3) -RepetitionInterval (New-TimeSpan -Minutes 3)
)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Action $action -Principal $user -Trigger $triggers -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
