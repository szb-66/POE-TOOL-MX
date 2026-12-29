[CmdletBinding()]
param(
    [string]$RemoteHost = "aliyun-kmio",
    [switch]$IssueCert,
    [string]$CertEmail = ""
)

$ErrorActionPreference = "Stop"

$websiteDir = Split-Path -Parent $PSScriptRoot
$releaseId = "web-" + (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmss")
$stageDir = Join-Path ([System.IO.Path]::GetTempPath()) "poe-website-$releaseId"
$archivePath = Join-Path ([System.IO.Path]::GetTempPath()) "poe-website-$releaseId.tar.gz"

try {
    New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
    Copy-Item (Join-Path $websiteDir "index.html") $stageDir
    Copy-Item (Join-Path $websiteDir "styles.css") $stageDir
    Copy-Item (Join-Path $websiteDir "season-cn.js") $stageDir
    Copy-Item (Join-Path $websiteDir "season-international.js") $stageDir
    Copy-Item (Join-Path $websiteDir "site-config.js") $stageDir
    Copy-Item (Join-Path $websiteDir "i18n.js") $stageDir
    Copy-Item (Join-Path $websiteDir "app.js") $stageDir
    Copy-Item (Join-Path $websiteDir "assets") (Join-Path $stageDir "assets") -Recurse

    tar -czf $archivePath -C $stageDir .

    $remoteBase = "/srv/poe-website"
    $remoteRelease = "$remoteBase/releases/$releaseId"
    $remoteArchive = "/tmp/poe-website-$releaseId.tar.gz"

    Write-Host "Uploading website archive to ${RemoteHost}..."
    scp $archivePath "${RemoteHost}:${remoteArchive}"
    scp (Join-Path $PSScriptRoot "nginx-poetool-http-bootstrap.conf") "${RemoteHost}:/tmp/poe-website-http.conf"
    scp (Join-Path $PSScriptRoot "nginx-poetool-website.conf") "${RemoteHost}:/tmp/poe-website-https.conf"

    $certFlag = if ($IssueCert) { "1" } else { "0" }
    $remoteCmd = @"
set -euo pipefail
install -d -m 755 $remoteBase $remoteBase/releases $remoteRelease /var/www/certbot
install -d -m 755 -o www-data -g www-data /var/cache/nginx/poe_website_latest
tar -xzf $remoteArchive -C $remoteRelease
chmod -R a+rX $remoteRelease
rm -f $remoteArchive
ln -sfn $remoteRelease $remoteBase/current

if [ -f /etc/letsencrypt/live/poetool.cn/fullchain.pem ] && [ -f /etc/letsencrypt/live/poetool.cn/privkey.pem ]; then
    install -m 644 /tmp/poe-website-https.conf /etc/nginx/sites-available/poe-website
    ln -sfn /etc/nginx/sites-available/poe-website /etc/nginx/sites-enabled/poe-website
    nginx -t && systemctl reload nginx
else
    install -m 644 /tmp/poe-website-http.conf /etc/nginx/sites-available/poe-website
    ln -sfn /etc/nginx/sites-available/poe-website /etc/nginx/sites-enabled/poe-website
    nginx -t && systemctl reload nginx
    if [ "$certFlag" = "1" ]; then
        if [ -n "$CertEmail" ]; then
            certbot certonly --webroot -w /var/www/certbot -d poetool.cn -d www.poetool.cn --non-interactive --agree-tos --email "$CertEmail"
        else
            certbot certonly --webroot -w /var/www/certbot -d poetool.cn -d www.poetool.cn --non-interactive --agree-tos --register-unsafely-without-email
        fi
        install -m 644 /tmp/poe-website-https.conf /etc/nginx/sites-available/poe-website
        nginx -t && systemctl reload nginx
    else
        echo "Deployed over HTTP. Add DNS A records for poetool.cn & www.poetool.cn and re-run with -IssueCert to enable HTTPS."
    fi
fi
rm -f /tmp/poe-website-http.conf /tmp/poe-website-https.conf
echo "Website deployed: $releaseId"
"@

    $remoteCmd = $remoteCmd -replace "`r`n", "`n"
    $remoteCmd | ssh $RemoteHost "bash -s"
    if ($LASTEXITCODE -ne 0) {
        throw "Remote deployment failed with exit code $LASTEXITCODE"
    }
} finally {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $stageDir
    Remove-Item -Force -ErrorAction SilentlyContinue $archivePath
}
