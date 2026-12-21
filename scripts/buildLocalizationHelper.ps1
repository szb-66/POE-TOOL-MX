param([string]$Dotnet = '', [switch]$SkipPublish)
$ErrorActionPreference = 'Stop'
function Get-HelperFileSha256([string]$File) {
    $hasher = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($File)
    try { [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
    finally { $stream.Dispose(); $hasher.Dispose() }
}
function Invoke-VerifiedDownload([string]$Uri, [string]$OutFile, [string]$ExpectedSha256, [string]$Label) {
    if ((Test-Path -LiteralPath $OutFile) -and (Get-HelperFileSha256 $OutFile) -eq $ExpectedSha256) { return }
    $tmpFile = "$OutFile.download"
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            if (Test-Path -LiteralPath $tmpFile) { Remove-Item -LiteralPath $tmpFile -Force }
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 -Uri $Uri -OutFile $tmpFile
            $actual = Get-HelperFileSha256 $tmpFile
            if ($actual -ne $ExpectedSha256) {
                Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
                throw "$Label SHA-256 mismatch: expected $ExpectedSha256, got $actual"
            }
            Move-Item -LiteralPath $tmpFile -Destination $OutFile -Force
            return
        } catch {
            Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
            if ($attempt -eq 3) { throw }
            Start-Sleep -Seconds 3
        }
    }
}
$projectRoot = Split-Path $PSScriptRoot -Parent
$cacheRoot = Join-Path $projectRoot '.cache\localization-build'
$helperRoot = Join-Path $projectRoot 'electron\native\localization-helper'
$runtimeRoot = Join-Path $projectRoot '.runtime\localization-helper'
New-Item -ItemType Directory -Path $cacheRoot,$runtimeRoot -Force | Out-Null
$bundleVersion = '2.7.5'
$bundleCommit = '50c2d279b3806366f79e831acc1c03bc35bb6442'
$systemExtensionsVersion = '1.8.0'
$codecCommit = '05038060aa68f9187ae9923b2388ca8db40e58d1'
$bundleRoot = Join-Path $cacheRoot 'LibGGPK3'
if (!(Test-Path -LiteralPath (Join-Path $bundleRoot '.git'))) {
    & git clone --depth 1 --branch "v$bundleVersion" 'https://github.com/aianlinb/LibGGPK3.git' $bundleRoot
    if ($LASTEXITCODE -ne 0) { throw 'LibGGPK3 download failed' }
}
if ((& git -C $bundleRoot rev-parse HEAD).Trim() -ne $bundleCommit) { throw 'LibGGPK3 source revision mismatch' }
$unmodifiedCheck = (& git -C $bundleRoot status --porcelain -- LibGGPK3 LibBundledGGPK3 | Out-String).Trim()
if ($unmodifiedCheck) { throw "LibGGPK3/LibBundledGGPK3 must remain unmodified upstream sources: $unmodifiedCheck" }
$indexSourcePath = Join-Path $bundleRoot 'LibBundle3\Index.cs'
$indexSource = [IO.File]::ReadAllText($indexSourcePath)
$oldPrefix = 'private const string CUSTOM_BUNDLE_BASE_PATH = "LibGGPK3/";'
$newPrefix = 'public static string CUSTOM_BUNDLE_BASE_PATH = "PoEHelper/";'
if (!$indexSource.Contains($oldPrefix) -and !$indexSource.Contains($newPrefix)) { throw 'LibBundle3 customization boundary changed' }
[IO.File]::WriteAllText($indexSourcePath,$indexSource.Replace($oldPrefix,$newPrefix))
$codecRoot = Join-Path $cacheRoot 'ooz-sources'
New-Item -ItemType Directory -Path $codecRoot -Force | Out-Null
$oozChecksums = [ordered]@{
    'kraken.cpp'  = '20c48a30db54efa7681f8c9c674f2a16f081373872d033885a6fdf244b9cff01'
    'stdafx.h'    = '92b798615ee1ac90ed53a2685fc62dfbe7133d5ba69e567733d8081d420cf701'
    'targetver.h' = '7f988ed4cd4fe1acdede1f014931a08c508cc82f9407bc2b869ec2195c10c9c9'
    'bitknit.cpp' = '6e448d52fe485032e8b7aaf3efff2f0efd6394c776d0c6b14f91d2e1d286ed73'
    'lzna.cpp'    = '8fc3fa71d814918f4a286d076c38a155ae8d93375281d796e2feba8ab866c712'
}
foreach ($sourceName in $oozChecksums.Keys) {
    $sourcePath = Join-Path $codecRoot $sourceName
    Invoke-VerifiedDownload -Uri "https://raw.githubusercontent.com/powzix/ooz/$codecCommit/$sourceName" -OutFile $sourcePath -ExpectedSha256 $oozChecksums[$sourceName] -Label "ooz/$sourceName"
}
$gplLicensePath = Join-Path $codecRoot 'gpl-3.0.txt'
$gplLicenseSha256 = '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986'
Invoke-VerifiedDownload -Uri 'https://www.gnu.org/licenses/gpl-3.0.txt' -OutFile $gplLicensePath -ExpectedSha256 $gplLicenseSha256 -Label 'GNU GPL-3.0 license'
$decoderSource = [IO.File]::ReadAllText((Join-Path $codecRoot 'kraken.cpp'))
$oozNoticeMatch = [regex]::Match($decoderSource, '(?s)^/\*.*?GNU General Public License.*?\*/')
if (!$oozNoticeMatch.Success -or !$oozNoticeMatch.Value.Contains('Powzix')) { throw 'ooz upstream license header verification failed' }
$decoderEnd = $decoderSource.IndexOf('// The decompressor will write outside')
if ($decoderEnd -lt 0) { throw 'ooz library source boundary changed' }
[IO.File]::WriteAllText((Join-Path $codecRoot 'decoder.cpp'),$decoderSource.Substring(0,$decoderEnd))
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (!(Test-Path -LiteralPath $vswhere)) { throw 'Visual Studio C++ Build Tools are required for the codec build' }
$visualStudioRaw = & $vswhere -latest -prerelease -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1
if ([string]::IsNullOrWhiteSpace($visualStudioRaw)) { throw 'Visual Studio C++ x64 Build Tools not found' }
$visualStudio = $visualStudioRaw.Trim()
$vcvars = Join-Path $visualStudio 'VC\Auxiliary\Build\vcvars64.bat'
if (!(Test-Path -LiteralPath $vcvars)) { throw 'C++ x64 build tools not found' }
$bridge = Join-Path $helperRoot 'CodecBridge.cpp'
$decoder = Join-Path $codecRoot 'decoder.cpp'
$bitknit = Join-Path $codecRoot 'bitknit.cpp'
$lzna = Join-Path $codecRoot 'lzna.cpp'
$codecDll = Join-Path $cacheRoot 'oo2core.dll'
Push-Location $cacheRoot
try {
    # All paths are locally resolved; no user-provided command text is interpolated.
    $buildCommand = '"' + $vcvars + '" && cl /nologo /std:c++17 /EHsc /O2 /MT /LD /I"' + $codecRoot + '" "' + $bridge + '" "' + $decoder + '" "' + $bitknit + '" "' + $lzna + '" /link /OUT:"' + $codecDll + '"'
    & cmd.exe /d /s /c $buildCommand
    if ($LASTEXITCODE -ne 0) { throw 'Open source codec build failed' }
} finally { Pop-Location }
if (!$Dotnet) {
    $localSdk = Join-Path $cacheRoot 'dotnet\dotnet.exe'
    $Dotnet = if (Test-Path -LiteralPath $localSdk) { $localSdk } else { (Get-Command dotnet -ErrorAction Stop).Source }
}
if ($SkipPublish) {
    & $Dotnet build (Join-Path $helperRoot 'LocalizationHelper.csproj') -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw 'Helper build failed' }
    Copy-Item -LiteralPath $codecDll -Destination (Join-Path $helperRoot 'bin\Release\net8.0\oo2core.dll')
} else {
    & $Dotnet publish (Join-Path $helperRoot 'LocalizationHelper.csproj') -c Release -r win-x64 --self-contained true -o $runtimeRoot --nologo
    if ($LASTEXITCODE -ne 0) { throw 'Helper publish failed' }
    Copy-Item -LiteralPath $codecDll -Destination (Join-Path $runtimeRoot 'oo2core.dll')
    Copy-Item -LiteralPath (Join-Path $bundleRoot 'LICENSE') -Destination (Join-Path $runtimeRoot 'LibBundle3-LICENSE.txt')
    Copy-Item -LiteralPath (Join-Path $bundleRoot 'LICENSE') -Destination (Join-Path $runtimeRoot 'LibGGPK3-LICENSE.txt')
    $oozLicenseText = @(
        "Upstream project: https://github.com/powzix/ooz"
        "Pinned commit: $codecCommit"
        "License header extracted from kraken.cpp:"
        ""
        $oozNoticeMatch.Value.Trim()
        ""
        "================================================================================"
        ""
        [IO.File]::ReadAllText($gplLicensePath)
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $runtimeRoot 'ooz-LICENSE.txt'), $oozLicenseText, [Text.UTF8Encoding]::new($false))
    $schemaHasher = [Security.Cryptography.SHA256]::Create()
    try {
        $schemaHash = [BitConverter]::ToString($schemaHasher.ComputeHash([IO.File]::ReadAllBytes((Join-Path $helperRoot 'schema.json')))).Replace('-','').ToLowerInvariant()
        $sourceSchemaHash = [BitConverter]::ToString($schemaHasher.ComputeHash([IO.File]::ReadAllBytes((Join-Path $helperRoot 'source-schema-cn.json')))).Replace('-','').ToLowerInvariant()
    }
    finally { $schemaHasher.Dispose() }
    $metadata = [ordered]@{
        protocolVersion = 1
        engineVersion = 1
        libGgpkVersion = $bundleVersion
        libGgpkCommit = $bundleCommit
        libBundleCommit = $bundleCommit
        systemExtensionsVersion = $systemExtensionsVersion
        ggpkEngine = 'LibGGPK3/LibBundledGGPK3 v2.7.5'
        codecCommit = $codecCommit
        schemaSha256 = $schemaHash
        sourceSchemaSha256 = $sourceSchemaHash
        codec = 'open-source-ooz-with-raw-frame-writer'
    }
    [IO.File]::WriteAllText((Join-Path $runtimeRoot 'dependencies.json'),($metadata | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
    Write-Output 'Localization helper ready; run its self-test before applying to a game.'
    & (Join-Path $PSScriptRoot 'buildMarketLocalization.ps1')
}
