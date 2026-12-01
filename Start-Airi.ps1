[CmdletBinding()]
param(
    [switch]$Install,
    [string[]]$PassThruArgs = @()
)

$ErrorActionPreference = 'Stop'

$repoDir = $PSScriptRoot
$toolsDir = Split-Path -Parent $repoDir
$airAppDir = Join-Path $toolsDir 'AIRI'
$airSrcDir = Join-Path $toolsDir 'airi'
$fallbackHost = '127.0.0.1'
$fallbackPort = 7890
$fallbackProxy = 'http://' + $fallbackHost + ':' + $fallbackPort

function Test-TcpEndpoint {
    param([string]$HostName, [int]$Port, [int]$TimeoutMs = 300)
    if ([string]::IsNullOrWhiteSpace($HostName) -or $Port -lt 1 -or $Port -gt 65535) {
        return $false
    }
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync($HostName, $Port)
        return $task.Wait($TimeoutMs) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Normalize-ProxyUri {
    param([string]$RawValue, [string]$DefaultScheme = 'http')
    if ([string]::IsNullOrWhiteSpace($RawValue)) { return $null }
    $text = $RawValue.Trim()
    if ($text -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
        $text = "${DefaultScheme}://${text}"
    }
    try {
        $uri = [Uri]$text
        if (-not $uri.Host -or $uri.Port -lt 1) { return $null }
        return $uri
    } catch {
        return $null
    }
}

function Get-WindowsSystemProxyUri {
    $regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    try {
        $props = Get-ItemProperty -LiteralPath $regPath -ErrorAction Stop
        if ($props.ProxyEnable -ne 1 -or [string]::IsNullOrWhiteSpace($props.ProxyServer)) {
            return $null
        }
        $server = [string]$props.ProxyServer
        if ($server -match '=') {
            $map = @{}
            foreach ($entry in ($server -split ';')) {
                $pair = $entry.Trim()
                if ($pair -match '^([a-zA-Z0-9]+)=(.+)$') {
                    $map[$Matches[1].ToLowerInvariant()] = $Matches[2].Trim()
                }
            }
            if ($map.ContainsKey('https')) { return Normalize-ProxyUri $map['https'] 'http' }
            if ($map.ContainsKey('http')) { return Normalize-ProxyUri $map['http'] 'http' }
            if ($map.ContainsKey('socks')) { return Normalize-ProxyUri $map['socks'] 'socks5' }
            return $null
        }
        return Normalize-ProxyUri $server 'http'
    } catch {
        return $null
    }
}

function Resolve-AiriProxy {
    foreach ($name in @('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy')) {
        $existing = [Environment]::GetEnvironmentVariable($name)
        $uri = Normalize-ProxyUri $existing 'http'
        if ($uri -and (Test-TcpEndpoint -HostName $uri.Host -Port $uri.Port)) {
            return @{ Url = $uri.GetLeftPart([System.UriPartial]::Authority); Source = "env:$name" }
        }
    }

    $sysUri = Get-WindowsSystemProxyUri
    if ($sysUri -and (Test-TcpEndpoint -HostName $sysUri.Host -Port $sysUri.Port)) {
        return @{ Url = $sysUri.GetLeftPart([System.UriPartial]::Authority); Source = 'Windows system proxy' }
    }

    $fbUri = Normalize-ProxyUri $fallbackProxy 'http'
    return @{ Url = $fbUri.GetLeftPart([System.UriPartial]::Authority); Source = "fallback ${fallbackHost}:${fallbackPort}" }
}

function Configure-NodeProxyEnvironment {
    param([string]$ProxyUrl)
    $noProxy = 'localhost,127.0.0.1,::1'
    foreach ($key in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy')) {
        [Environment]::SetEnvironmentVariable($key, $ProxyUrl, 'Process')
    }
    [Environment]::SetEnvironmentVariable('NO_PROXY', $noProxy, 'Process')
    [Environment]::SetEnvironmentVariable('no_proxy', $noProxy, 'Process')

    # Enable native proxy support in Node.js fetch/undici (Node 22.17+ / 24+) and @electron/get.
    [Environment]::SetEnvironmentVariable('NODE_USE_ENV_PROXY', '1', 'Process')
    [Environment]::SetEnvironmentVariable('ELECTRON_GET_USE_PROXY', '1', 'Process')
    [Environment]::SetEnvironmentVariable('GLOBAL_AGENT_HTTP_PROXY', $ProxyUrl, 'Process')
    [Environment]::SetEnvironmentVariable('GLOBAL_AGENT_HTTPS_PROXY', $ProxyUrl, 'Process')
    [Environment]::SetEnvironmentVariable('GLOBAL_AGENT_NO_PROXY', $noProxy, 'Process')

    $runtimeDir = Join-Path $repoDir '.runtime'
    New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    $preloadFile = Join-Path $runtimeDir 'airi-fetch-proxy.cjs'
    $preloadCode = @'
try {
  const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (proxyUrl) {
    const undici = require('undici');
    if (undici && typeof undici.ProxyAgent === 'function' && typeof undici.setGlobalDispatcher === 'function') {
      undici.setGlobalDispatcher(new undici.ProxyAgent(proxyUrl));
    }
  }
} catch {}
'@
    [IO.File]::WriteAllText($preloadFile, $preloadCode, (New-Object Text.UTF8Encoding($false)))

    # Use forward slashes in NODE_OPTIONS so Node's shell-like parser does not strip backslashes.
    $preloadPosix = $preloadFile -replace '\\', '/'
    $requireFlag = "--require `"$preloadPosix`""
    $currentNodeOpts = [Environment]::GetEnvironmentVariable('NODE_OPTIONS', 'Process')
    if ([string]::IsNullOrWhiteSpace($currentNodeOpts)) {
        [Environment]::SetEnvironmentVariable('NODE_OPTIONS', $requireFlag, 'Process')
    } elseif ($currentNodeOpts -notlike "*$preloadPosix*") {
        [Environment]::SetEnvironmentVariable('NODE_OPTIONS', "$currentNodeOpts $requireFlag", 'Process')
    }
}

function Find-AiriExecutable {
    $candidates = @()
    if ($env:AIRI_EXE) { $candidates += $env:AIRI_EXE }
    $candidates += @(
        (Join-Path $airAppDir 'AIRI.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\AIRI\AIRI.exe'),
        (Join-Path $env:ProgramFiles 'AIRI\AIRI.exe')
    )
    if (Test-Path -LiteralPath $airAppDir) {
        $discovered = Get-ChildItem -LiteralPath $airAppDir -Filter '*AIRI*.exe' -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -notmatch 'unins|setup' } |
            Select-Object -First 1
        if ($discovered) {
            $candidates = @($discovered.FullName) + $candidates
        }
    }
    return $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
}

try {
    if (-not $Install) {
        $targetExe = Find-AiriExecutable
        if ($targetExe) {
            if ($PassThruArgs.Count -gt 0) {
                Start-Process -FilePath $targetExe -ArgumentList $PassThruArgs -WorkingDirectory (Split-Path -Parent $targetExe)
            } else {
                Start-Process -FilePath $targetExe -WorkingDirectory (Split-Path -Parent $targetExe)
            }
            exit 0
        }

        if (Test-Path -LiteralPath (Join-Path $airSrcDir 'package.json') -PathType Leaf) {
            $proxy = Resolve-AiriProxy
            Configure-NodeProxyEnvironment -ProxyUrl $proxy.Url
            Write-Host "Proxy configured: $($proxy.Url) ($($proxy.Source))"

            $pnpm = Get-Command pnpm -ErrorAction SilentlyContinue
            if ($pnpm) {
                $cmd = $pnpm.Source
                $prefixArgs = @()
            } else {
                $corepack = Get-Command corepack -ErrorAction Stop
                $cmd = $corepack.Source
                $prefixArgs = @('pnpm')
            }
            $scriptName = if (Test-Path -LiteralPath (Join-Path $airSrcDir 'apps\stage-tamagotchi\package.json') -PathType Leaf) {
                'dev:tamagotchi'
            } else {
                'dev'
            }
            $Host.UI.RawUI.WindowTitle = "AIRI ($scriptName)"
            Push-Location $airSrcDir
            try {
                & $cmd @($prefixArgs + @($scriptName) + $PassThruArgs)
                exit $LASTEXITCODE
            } finally {
                Pop-Location
            }
        }
    }

    Write-Host 'AIRI was not found in the default locations:'
    Write-Host "  1. Desktop install : $airAppDir\AIRI.exe"
    Write-Host "  2. Source checkout : $airSrcDir\package.json"
    Write-Host ''
    Write-Host 'Choose an action:'
    Write-Host "  [1] Install AIRI via winget to $airAppDir"
    Write-Host '  [2] Open GitHub Releases in browser'
    Write-Host '  [Enter] Exit'
    $choice = Read-Host 'Selection'
    if ($choice -eq '1') {
        $winget = Get-Command winget -ErrorAction Stop
        & $winget.Source install MoeruAI.AIRI --location $airAppDir
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        $installedExe = Find-AiriExecutable
        if ($installedExe) {
            Start-Process -FilePath $installedExe -WorkingDirectory (Split-Path -Parent $installedExe)
        }
        exit 0
    }
    if ($choice -eq '2') {
        Start-Process 'https://github.com/moeru-ai/airi/releases'
        exit 0
    }
    exit 1
} catch {
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
