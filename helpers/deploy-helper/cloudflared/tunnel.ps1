#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('start', 'stop', 'url', 'status', 'logs', 'validate')]
    [string] $Command = 'start',

    [string] $App = 'sample/urivf-testbed-app-2',

    [switch] $SkipPublish,

    [string] $PublishRoot,

    [ValidateRange(15, 600)]
    [int] $TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$appRoot = [IO.Path]::GetFullPath($App, $repositoryRoot)
$composePath = Join-Path $PSScriptRoot 'compose.yaml'
$urlPath = Join-Path $PSScriptRoot 'generated-url.txt'
$webRoot = if ($PublishRoot) {
    [IO.Path]::GetFullPath($PublishRoot, $repositoryRoot)
} else {
    Join-Path $appRoot '.urivf/web'
}

if ($SkipPublish -and $Command -ne 'start') {
    throw '-SkipPublish is supported only by start.'
}
if ($PublishRoot -and $Command -ne 'validate' -and -not $SkipPublish) {
    throw '-PublishRoot requires validate or start -SkipPublish.'
}

function Read-WebBuild {
    $manifestPath = Join-Path $webRoot 'build.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "Missing Urivf web build at $webRoot. Run tunnel.ps1 start to build the selected app."
    }
    $build = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($build.schema -cne 'urivf.frontend-build/v1' -or $build.target -cne 'web' -or
        ($build.mode -and $build.mode -cne 'release') -or $build.buildId -cnotmatch '^[a-f0-9]{64}$' -or
        $build.entry -cnotmatch '^chunks/[\w.-]+\.m?js$' -or
        ($build.rendererWorker -and $build.rendererWorker -cnotmatch '^chunks/urivf-render-worker-[\w-]+\.js$')) {
        throw "Invalid Urivf web Release manifest at $manifestPath."
    }

    $javascript = '(?:application|text)/javascript'
    $assetTypes = [ordered]@{
        'index.html' = 'text/html'
        'runtime/canvaskit.js' = $javascript
        'runtime/canvaskit.wasm' = 'application/wasm'
        'runtime/backend/backend.js' = $javascript
        'runtime/backend/backend_bg.wasm' = 'application/wasm'
    }
    $assetTypes[$build.entry] = $javascript
    if ($build.rendererWorker) { $assetTypes[$build.rendererWorker] = $javascript }
    if ($build.format -eq 'pwa') {
        $assetTypes['sw.js'] = $javascript
        $assetTypes['manifest.webmanifest'] = 'application/manifest\+json'
    }
    $publishedPaths = $build.files.path
    foreach ($assetPath in $assetTypes.Keys) {
        if ($publishedPaths -cnotcontains $assetPath -or
            -not (Test-Path -LiteralPath (Join-Path $webRoot $assetPath) -PathType Leaf)) {
            throw "Missing published asset: $assetPath"
        }
    }

    [pscustomobject]@{
        AppId = $build.appId
        BuildId = $build.buildId
        Directory = $webRoot
        AssetTypes = $assetTypes
    }
}

function Invoke-Compose {
    $previousWebRoot = $env:URIVF_PREVIEW_WEBROOT
    try {
        $env:URIVF_PREVIEW_WEBROOT = $webRoot.Replace('\', '/')
        & docker compose --project-name urivf-web-tunnel --project-directory $PSScriptRoot -f $composePath @args
        if ($LASTEXITCODE -ne 0) {
            throw "Docker Compose failed (exit $LASTEXITCODE): $args"
        }
    }
    finally {
        $env:URIVF_PREVIEW_WEBROOT = $previousWebRoot
    }
}

function Get-TunnelUrl {
    if (-not (Invoke-Compose ps --status running -q cloudflared)) { return }
    $log = (Invoke-Compose logs --no-color cloudflared) -join ' '
    $urls = [regex]::Matches($log, 'https://[a-zA-Z0-9-]+\.trycloudflare\.com')
    if ($urls.Count -gt 0) { $urls[$urls.Count - 1].Value }
}

function Save-TunnelUrl([string] $Url) {
    Set-Content -LiteralPath $urlPath -Value $Url -Encoding utf8NoBOM
    $Url
}

function Confirm-TunnelResponse([string] $Url, $Build) {
    $remote = Invoke-RestMethod -Uri "$Url/build.json" -TimeoutSec 10
    if ($remote.buildId -cne $Build.BuildId) {
        throw 'The tunnel is serving a different web build.'
    }
    foreach ($asset in $Build.AssetTypes.GetEnumerator()) {
        $assetPath = if ($asset.Key -eq 'index.html') { '' } else { $asset.Key }
        $response = Invoke-WebRequest -Method Head -Uri "$Url/$assetPath" -TimeoutSec 10
        $mime = $response.Headers['Content-Type'] -join ','
        if ($mime -notmatch "^$($asset.Value)(?:;|$)" -or
            $response.Headers['Cross-Origin-Opener-Policy'] -notcontains 'same-origin' -or
            $response.Headers['Cross-Origin-Embedder-Policy'] -notcontains 'require-corp') {
            throw "Unexpected content type or isolation headers for $($asset.Key)."
        }
    }
}

function Start-Tunnel {
    if ($SkipPublish) {
        $build = Read-WebBuild
    } elseif (-not (Test-Path -LiteralPath (Join-Path $appRoot 'package.json') -PathType Leaf)) {
        throw "Missing Urivf app: $appRoot"
    }
    $containerOs = & docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0 -or $containerOs -ne 'linux') {
        throw 'Start Docker with Linux containers first.'
    }

    # The CLI replaces the published directory during a build.
    Invoke-Compose down
    Remove-Item -LiteralPath $urlPath -ErrorAction SilentlyContinue
    if (-not $SkipPublish) {
        Push-Location $repositoryRoot
        try {
            & npm run build '--' --app $appRoot --target web --mode release
            if ($LASTEXITCODE -ne 0) { throw 'Urivf web Release build failed.' }
        }
        finally { Pop-Location }
        $build = Read-WebBuild
    }

    $ready = $false
    try {
        Invoke-Compose up --detach --wait --wait-timeout $TimeoutSeconds
        $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
        $lastFailure = 'Waiting for the Quick Tunnel URL.'
        do {
            $url = Get-TunnelUrl
            if ($url) {
                try { Confirm-TunnelResponse $url $build }
                catch {
                    $lastFailure = $_.Exception.Message
                    $url = $null
                }
            }
            if ($url) {
                Save-TunnelUrl $url
                $ready = $true
                return
            }
            Start-Sleep -Seconds 2
        } while ([DateTime]::UtcNow -lt $deadline)
        Invoke-Compose logs --no-color --tail 20 cloudflared
        throw "Quick Tunnel did not become ready within $TimeoutSeconds seconds. $lastFailure"
    }
    finally {
        if (-not $ready) {
            try { Invoke-Compose down }
            catch { Write-Warning "Could not remove the preview containers. $($_.Exception.Message)" }
            Remove-Item -LiteralPath $urlPath -ErrorAction SilentlyContinue
        }
    }
}

$lock = $null
$ownsLock = $false
try {
    if ($Command -in 'start', 'stop', 'url') {
        $lock = [Threading.Mutex]::new($false, 'urivf-web-tunnel')
        try { $ownsLock = $lock.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $ownsLock = $true }
        if (-not $ownsLock) { throw 'Another Urivf tunnel command is in progress.' }
    }
    switch ($Command) {
        'start' { Start-Tunnel }
        'stop' {
            Invoke-Compose down
            Remove-Item -LiteralPath $urlPath -ErrorAction SilentlyContinue
        }
        'status' { Invoke-Compose ps }
        'logs' { Invoke-Compose logs --follow --tail 100 }
        'url' {
            $url = Get-TunnelUrl
            if (-not $url) {
                Remove-Item -LiteralPath $urlPath -ErrorAction SilentlyContinue
                throw 'No running Quick Tunnel URL found. Run tunnel.ps1 start first.'
            }
            Save-TunnelUrl $url
        }
        'validate' { Read-WebBuild | Select-Object AppId, BuildId, Directory | ConvertTo-Json }
    }
}
finally {
    if ($ownsLock) { $lock.ReleaseMutex() }
    if ($lock) { $lock.Dispose() }
}
