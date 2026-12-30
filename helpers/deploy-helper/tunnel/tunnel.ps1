#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('start', 'run', 'stop', 'url', 'status', 'logs', 'validate')]
    [string] $Command = 'start',

    # The tunnel that start and run open. The other commands find the one that is running.
    [ValidateSet('cloudflared', 'ngrok')]
    [string] $Provider = 'cloudflared',

    [string] $App = 'sample/urivf-testbed-app-3',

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
# Each tunnel is a Compose service of the same name. LogUrl finds the public URL in its log.
# ngrok answers a browser's first visit with a warning page unless the request carries the header.
$tunnels = [ordered]@{
    cloudflared = @{
        Name = 'Cloudflare Quick Tunnel'
        LogUrl = 'https://[a-zA-Z0-9-]+\.trycloudflare\.com'
        Headers = @{}
    }
    ngrok = @{
        Name = 'ngrok tunnel'
        LogUrl = '(?<=msg="started tunnel"[^\n]*\burl=)https://[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+'
        Headers = @{ 'ngrok-skip-browser-warning' = '1' }
    }
}
$tunnel = $tunnels[$Provider]
$webRoot = if ($PublishRoot) {
    [IO.Path]::GetFullPath($PublishRoot, $repositoryRoot)
} else {
    Join-Path $appRoot '.urivf/web'
}

if ($SkipPublish -and $Command -notin 'start', 'run') {
    throw '-SkipPublish requires start or run.'
}
if ($PublishRoot -and $Command -ne 'validate' -and -not $SkipPublish) {
    throw '-PublishRoot requires validate or -SkipPublish.'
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
        # Every tunnel's profile is on, so that ps, logs and down see whichever one runs.
        $profiles = @($tunnels.Keys | ForEach-Object { '--profile'; $_ })
        '' | & docker compose --project-name urivf-web-tunnel --project-directory $PSScriptRoot -f $composePath @profiles @args
        if ($LASTEXITCODE -ne 0) {
            throw "Docker Compose failed (exit $LASTEXITCODE): $args"
        }
    }
    finally {
        $env:URIVF_PREVIEW_WEBROOT = $previousWebRoot
    }
}

# Compose gives the ngrok container the token of the shell or, failing that, of .env beside compose.yaml.
function Test-NgrokToken {
    if (-not [string]::IsNullOrWhiteSpace($env:NGROK_AUTHTOKEN)) { return $true }
    $settings = Join-Path $PSScriptRoot '.env'
    return (Test-Path -LiteralPath $settings -PathType Leaf) -and
        [bool](Select-String -LiteralPath $settings -Pattern '^\s*NGROK_AUTHTOKEN\s*=\s*["'']?[^\s"''#]' -Quiet)
}

function Get-TunnelUrl {
    foreach ($service in $tunnels.Keys) {
        if (-not (Invoke-Compose ps --status running -q $service)) { continue }
        $log = (Invoke-Compose logs --no-color $service) -join "`n"
        $urls = [regex]::Matches($log, $tunnels[$service].LogUrl)
        if ($urls.Count -gt 0) { return $urls[$urls.Count - 1].Value }
    }
}

function Save-TunnelUrl([string] $Url) {
    Set-Content -LiteralPath $urlPath -Value $Url -Encoding utf8NoBOM
    $Url
}

function Confirm-TunnelResponse([string] $Url, $Build, [Threading.Tasks.Task] $StopRequest) {
    $remote = Invoke-RestMethod -Uri "$Url/build.json" -Headers $tunnel.Headers -TimeoutSec 10
    if ($remote.buildId -cne $Build.BuildId) {
        throw 'The tunnel is serving a different web build.'
    }
    foreach ($asset in $Build.AssetTypes.GetEnumerator()) {
        if ($StopRequest -and $StopRequest.IsCompleted) { return }
        $assetPath = if ($asset.Key -eq 'index.html') { '' } else { $asset.Key }
        $response = Invoke-WebRequest -Method Head -Uri "$Url/$assetPath" -Headers $tunnel.Headers -TimeoutSec 10
        $mime = $response.Headers['Content-Type'] -join ','
        if ($mime -notmatch "^$($asset.Value)(?:;|$)" -or
            $response.Headers['Cross-Origin-Opener-Policy'] -notcontains 'same-origin' -or
            $response.Headers['Cross-Origin-Embedder-Policy'] -notcontains 'require-corp') {
            throw "Unexpected content type or isolation headers for $($asset.Key)."
        }
    }
}

function Stop-Tunnel {
    Invoke-Compose down
    Remove-Item -LiteralPath $urlPath -ErrorAction SilentlyContinue
}

function Wait-Tunnel([Threading.Tasks.Task] $StopRequest) {
    while (-not $StopRequest.Wait(5000)) {
        if (@(Invoke-Compose ps --status running -q web $Provider).Count -ne 2) {
            throw "A container of the $($tunnel.Name) stopped."
        }
    }
}

function Start-Tunnel([Threading.Tasks.Task] $StopRequest) {
    if ($SkipPublish) {
        $build = Read-WebBuild
    } elseif (-not (Test-Path -LiteralPath (Join-Path $appRoot 'package.json') -PathType Leaf)) {
        throw "Missing Urivf app: $appRoot"
    }
    # Check the token and Docker before spending time on the build.
    if ($Provider -eq 'ngrok' -and -not (Test-NgrokToken)) {
        throw "The ngrok tunnel needs NGROK_AUTHTOKEN. Copy $(Join-Path $PSScriptRoot '.env.example') to .env beside it and put the authtoken from https://dashboard.ngrok.com/get-started/your-authtoken there."
    }
    $containerOs = '' | & docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0 -or $containerOs -ne 'linux') {
        throw 'Start Docker with Linux containers first.'
    }
    if ($StopRequest -and $StopRequest.IsCompleted) { return }

    # The CLI replaces the published directory during a build.
    Stop-Tunnel
    if (-not $SkipPublish) {
        Push-Location $repositoryRoot
        try {
            # The session's stdin is reserved for shutdown. Publish with a separate input pipe.
            '' | & npm run build '--' --app $appRoot --target web --mode release
            if ($LASTEXITCODE -ne 0) { throw 'Urivf web Release build failed.' }
        }
        finally { Pop-Location }
        $build = Read-WebBuild
    }
    if ($StopRequest -and $StopRequest.IsCompleted) { return }

    $ready = $false
    try {
        Invoke-Compose up --detach --wait --wait-timeout $TimeoutSeconds web $Provider
        $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
        $lastFailure = "Waiting for the URL of the $($tunnel.Name)."
        do {
            if ($StopRequest -and $StopRequest.IsCompleted) { return }
            $url = Get-TunnelUrl
            if ($url) {
                try { Confirm-TunnelResponse $url $build $StopRequest }
                catch {
                    $lastFailure = $_.Exception.Message
                    $url = $null
                }
            }
            if ($url) {
                if ($StopRequest -and $StopRequest.IsCompleted) { return }
                Save-TunnelUrl $url
                if ($Provider -eq 'ngrok') {
                    Write-Host 'A free ngrok account shows its warning page on the first visit from a browser; choose Visit Site.'
                }
                $ready = $true
                if ($StopRequest) { Wait-Tunnel $StopRequest }
                return
            }
            Start-Sleep -Seconds 2
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "The $($tunnel.Name) did not become ready within $TimeoutSeconds seconds. $lastFailure"
    }
    catch {
        # The tunnel's log names the cause, such as an authtoken that ngrok rejects.
        try { Invoke-Compose logs --no-color --tail 20 $Provider }
        catch { Write-Warning $_.Exception.Message }
        throw
    }
    finally {
        if ($StopRequest -or -not $ready) {
            try { Stop-Tunnel }
            catch {
                if ($StopRequest) { throw }
                Write-Warning "Could not remove the preview containers. $($_.Exception.Message)"
                Remove-Item -LiteralPath $urlPath -ErrorAction SilentlyContinue
            }
        }
    }
}

$lock = $null
$ownsLock = $false
try {
    if ($Command -in 'start', 'run', 'stop', 'url') {
        $lock = [Threading.Mutex]::new($false, 'urivf-web-tunnel')
        try { $ownsLock = $lock.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $ownsLock = $true }
        if (-not $ownsLock) {
            if ($Command -eq 'url' -and (Test-Path -LiteralPath $urlPath -PathType Leaf)) {
                Get-Content -LiteralPath $urlPath
                return
            }
            throw 'Another Urivf tunnel command is in progress. Press Ctrl+C in the deploy terminal to stop its preview.'
        }
    }
    switch ($Command) {
        'start' { Start-Tunnel }
        'run' {
            $stopRequest = [Console]::OpenStandardInput().ReadAsync([byte[]]::new(1), 0, 1)
            Start-Tunnel $stopRequest
        }
        'stop' { Stop-Tunnel }
        'status' { Invoke-Compose ps }
        'logs' { Invoke-Compose logs --follow --tail 100 }
        'url' {
            $url = Get-TunnelUrl
            if (-not $url) {
                Remove-Item -LiteralPath $urlPath -ErrorAction SilentlyContinue
                throw 'No running tunnel URL found. Run tunnel.ps1 start first.'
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
