$hubDir  = Join-Path $env:USERPROFILE '.gemini\antigravity\daemon'
$csvPath = Join-Path $env:USERPROFILE '.gemini\antigravity\quota-history.csv'


if (-not (Test-Path $csvPath)) {
  'time,host,status,gemini_weekly_pct,weekly_reset,gemini_5h_pct,gemini_5h_reset,third_party_pct,third_party_reset,ls_version' |
    Set-Content -LiteralPath $csvPath -Encoding UTF8
}

function Invoke-Ls {
  param($Port, $Token)
  $url = "https://127.0.0.1:$Port/exa.language_server_pb.LanguageServerService/GetAvailableModels"
  $headers = @{
    'Content-Type'             = 'application/json'
    'Connect-Protocol-Version' = '1'
    'x-codeium-csrf-token'     = $Token
  }
  if ($PSVersionTable.PSVersion.Major -ge 6) {
    Invoke-RestMethod -Uri $url -Method Post -Headers $headers -Body '{}' -SkipCertificateCheck -TimeoutSec 12
  } else {
    $old = [System.Net.ServicePointManager]::ServerCertificateValidationCallback
    [System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
    try { Invoke-RestMethod -Uri $url -Method Post -Headers $headers -Body '{}' -TimeoutSec 12 }
    finally { [System.Net.ServicePointManager]::ServerCertificateValidationCallback = $old }
  }
}

$now = Get-Date
$result = $null
$lsVer = ''

$hubs = @(Get-ChildItem -LiteralPath $hubDir -Filter 'hub_*.json' -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending )

foreach ($h in $hubs) {
  try {
    $meta = Get-Content -LiteralPath $h.FullName -Raw -ErrorAction Stop | ConvertFrom-Json
    if (-not $meta.httpsPort -or -not $meta.csrfToken -or -not $meta.pid) { continue }
    $owner=Get-Process -Id $meta.pid -ErrorAction SilentlyContinue
    if ($owner.ProcessName -notmatch "^(agy|language_server|Antigravity)([.].*)?$") { continue }
    if (-not (Get-NetTCPConnection -State Listen -LocalPort $meta.httpsPort -OwningProcess $meta.pid -ErrorAction SilentlyContinue)) { continue }
    $resp = Invoke-Ls -Port ([int]$meta.httpsPort) -Token $meta.csrfToken
    if ($resp.response.models) { $result = $resp; $lsVer = [string]$meta.lsVersion; break }
  } catch { continue }
}


$readings = @()
if ($result.response.models) {
  foreach ($m in $result.response.models.PSObject.Properties) {
    $q = $m.Value.quotaInfo
    if ($null -eq $q.remainingFraction) { continue }
    if ($m.Name -match '^gemini') { $family='gemini' }
    elseif ($m.Name -match '^(claude|gpt)') { $family='3p' }
    else { continue }
    $readings += @{family=$family; pct=([double]$q.remainingFraction*100); reset=[string]$q.resetTime}
  }
}
$cfg = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $PSScriptRoot 'sampler-config.json') | ConvertFrom-Json
$env:ELECTRON_RUN_AS_NODE='1'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$payload = @{time=$now.ToString('yyyy-MM-dd HH:mm:ss'); version=$lsVer; readings=$readings} | ConvertTo-Json -Depth 4 -Compress
$payload | & $cfg.runtime (Join-Path $PSScriptRoot 'sample.cjs') @args
exit $LASTEXITCODE
