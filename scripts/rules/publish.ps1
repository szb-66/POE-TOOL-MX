param(
  [string]$ReleaseId = "",
  [string]$RuleSeq = "",
  [string]$MinAppVersion = "",
  [string]$GameVersion = "",
  [string]$Notes = "Analysis rules update",
  [string]$PrivateKey = "",
  [string]$SshHost = "aliyun-kmio",
  [string]$RemoteIncomingDir = "/srv/poe-feedback/incoming",
  [string]$RemoteMaintenanceScript = "/srv/poe-feedback/current/server/analysis-rules-maintenance.js",
  [switch]$DryRun,
  [switch]$NoPublish,
  [switch]$SkipAudit
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..\..")
Push-Location $repoRoot

try {
  if (-not $SkipAudit) {
    Write-Host "[rules:publish] 正在运行往返覆盖闸门（全量简繁词缀与传奇身份）..."
    & node scripts/rules/auditGate.js
    if ($LASTEXITCODE -ne 0) {
      throw "往返覆盖闸门未通过，已中止发布（如确需跳过请显式传入 -SkipAudit）。"
    }
  }

  $packArgs = @("scripts/rules/packAndSign.js", "--json", "--notes", $Notes)
  if ($ReleaseId) { $packArgs += @("--release-id", $ReleaseId) }
  if ($RuleSeq) { $packArgs += @("--rule-seq", $RuleSeq) }
  if ($MinAppVersion) { $packArgs += @("--min-app-version", $MinAppVersion) }
  if ($GameVersion) { $packArgs += @("--game-version", $GameVersion) }
  if ($PrivateKey) { $packArgs += @("--private-key", $PrivateKey) }
  if ($DryRun -and -not $PrivateKey -and -not (Test-Path (Join-Path $env:USERPROFILE ".poe-helper-keys\analysis-rules-private.pem"))) {
    $packArgs += "--dry-run-key"
  }

  Write-Host "[rules:publish] 正在打包、沙箱自检并离线签名..."
  $rawJson = & node @packArgs
  if ($LASTEXITCODE -ne 0) {
    throw "规则包打包或自检失败，已中止发布。"
  }

  $summary = $rawJson | ConvertFrom-Json
  if (-not ($summary.releaseId -match '^[a-zA-Z0-9._-]{1,80}$')) {
    throw "非法的 releaseId：$($summary.releaseId)"
  }
  if ($RemoteIncomingDir -match "['`"`r`n]" -or $RemoteMaintenanceScript -match "['`"`r`n]") {
    throw "远端路径包含非法字符。"
  }

  Write-Host ""
  Write-Host "================ 规则发布摘要 ================"
  Write-Host "  Release ID       : $($summary.releaseId)"
  Write-Host "  Rule Seq         : $($summary.ruleSeq)"
  Write-Host "  Game Version     : $($summary.gameVersion)"
  Write-Host "  Min App Version  : $($summary.minAppVersion)"
  Write-Host "  Key ID           : $($summary.keyId)"
  Write-Host "  Gzip Size        : $($summary.gzipBytes) bytes"
  Write-Host "  Bundle SHA-256   : $($summary.bundleSha256)"
  Write-Host "  Notes            : $($summary.notes)"
  Write-Host "  Artifact         : $($summary.outPath)"
  Write-Host "  Action           : $(if ($NoPublish) { '仅导入(不发布)' } else { '导入并立即发布' })"
  Write-Host "=============================================="
  Write-Host ""

  if ($summary.usingEphemeralKey -and -not $DryRun) {
    throw "拒绝使用临时测试密钥发布到生产服务器。"
  }

  $trimmedIncoming = $RemoteIncomingDir.TrimEnd('/')
  $remoteFile = "$trimmedIncoming/analysis-rules-$($summary.releaseId).json"
  $publishFlag = if ($NoPublish) { "" } else { " --publish" }
  $remoteCmd = "rc=0; NODE_BIN=`$(command -v node || echo /usr/local/bin/node); `$NODE_BIN '$RemoteMaintenanceScript' import --file '$remoteFile'$publishFlag || rc=`$?; rm -f -- '$remoteFile'; exit `$rc"

  if ($DryRun) {
    Write-Host "[DryRun] 将执行以下命令（未实际连接服务器）："
    Write-Host "  scp `"$($summary.outPath)`" `"${SshHost}:${remoteFile}`""
    Write-Host "  ssh $SshHost `"$remoteCmd`""
    exit 0
  }

  Write-Host "[rules:publish] 正在上传已签名规则包到 $SshHost ($remoteFile) ..."
  & scp "$($summary.outPath)" "${SshHost}:${remoteFile}"
  if ($LASTEXITCODE -ne 0) {
    throw "scp 上传规则包失败。"
  }

  Write-Host "[rules:publish] 正在调用远端维护命令导入规则..."
  & ssh $SshHost $remoteCmd
  if ($LASTEXITCODE -ne 0) {
    throw "远端规则导入/发布失败（exit=$LASTEXITCODE）。"
  }

  Write-Host "[rules:publish] 发布完成！"
} finally {
  Pop-Location
}
