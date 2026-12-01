param(
    [switch]$RepoOnly
)

$ErrorActionPreference = 'Stop'

$repoDir = $PSScriptRoot
$toolsDir = Split-Path -Parent $repoDir
$launcherCmd = Join-Path $repoDir 'airi.cmd'

$candidates = @(
    (Join-Path $toolsDir 'AIRI\AIRI.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\AIRI\AIRI.exe'),
    (Join-Path $env:ProgramFiles 'AIRI\AIRI.exe')
)

$airAppDir = Join-Path $toolsDir 'AIRI'
if (Test-Path -LiteralPath $airAppDir) {
    $discovered = Get-ChildItem -LiteralPath $airAppDir -Filter '*AIRI*.exe' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch 'unins|setup' } |
        Select-Object -First 1
    if ($discovered) {
        $candidates = @($discovered.FullName) + $candidates
    }
}

$targetExe = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1

if ($targetExe) {
    $targetPath = $targetExe
    $workingDir = Split-Path -Parent $targetExe
    $iconLocation = "$targetExe,0"
} else {
    $targetPath = $launcherCmd
    $workingDir = $repoDir
    $iconLocation = "$env:SystemRoot\System32\SHELL32.dll,137"
}

$shell = New-Object -ComObject WScript.Shell
$destinations = @((Join-Path $repoDir 'AIRI.lnk'))
if (-not $RepoOnly) {
    $desktop = [Environment]::GetFolderPath('Desktop')
    if ($desktop) {
        $destinations += (Join-Path $desktop 'AIRI.lnk')
    }
}

foreach ($shortcutPath in $destinations) {
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $targetPath
    $shortcut.WorkingDirectory = $workingDir
    $shortcut.IconLocation = $iconLocation
    $shortcut.WindowStyle = 1
    $shortcut.Description = 'Launch AIRI Stage'
    $shortcut.Save()
    Write-Host "Created shortcut: $shortcutPath -> $targetPath"
}
