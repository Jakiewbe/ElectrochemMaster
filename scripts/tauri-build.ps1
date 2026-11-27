[CmdletBinding()]
param(
    [ValidateSet('dev', 'build')]
    [string]$Action = 'build',
    [ValidateSet('all', 'nsis', 'msi')]
    [string]$Bundle = 'nsis',
    [switch]$DebugBuild
)

$ErrorActionPreference = 'Stop'
$env:PYTHONDONTWRITEBYTECODE = '1'
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path

$cargoTarget = Join-Path $repoRoot 'target'
if ($env:ECM_BUILD_DIR) {
    $buildRoot = $env:ECM_BUILD_DIR
    $cargoTarget = Join-Path $buildRoot 'cargo-target'
    New-Item -ItemType Directory -Path $cargoTarget, (Join-Path $buildRoot 'temp') -Force | Out-Null
    $env:CARGO_TARGET_DIR = $cargoTarget
    $env:TEMP = Join-Path $buildRoot 'temp'
    $env:TMP  = Join-Path $buildRoot 'temp'
}

$vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
if (Test-Path -LiteralPath $vswhere) {
    $installPath = (& $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath).Trim()
    if ($installPath) {
        $vsDevCmd = Join-Path $installPath 'Common7\Tools\VsDevCmd.bat'
        Push-Location (Split-Path -Parent $vsDevCmd)
        try {
            $envLines = & $env:ComSpec /d /c 'call VsDevCmd.bat -arch=x64 -host_arch=x64 >nul && set'
        } finally {
            Pop-Location
        }
        foreach ($line in $envLines) {
            if ($line -match '^([^=]+)=(.*)$') {
                [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
            }
        }
    }
}

& (Join-Path $PSScriptRoot 'prepare-origin-runtime.ps1')

foreach ($pyDir in @((Join-Path $repoRoot 'origin_bridge'), (Join-Path $repoRoot 'origin_runtime'))) {
    if (Test-Path -LiteralPath $pyDir) {
        Get-ChildItem -Path $pyDir -Directory -Recurse -Filter '__pycache__' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Get-ChildItem -Path $pyDir -File -Recurse -Filter '*.pyc' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
    }
}

if ($Action -eq 'build' -and -not $DebugBuild) {
    $extraFlags = [System.Collections.Generic.List[string]]::new()
    $existingRustFlags = if ($env:RUSTFLAGS) { $env:RUSTFLAGS } else { '' }
    $remapSpecs = @(
        @{ Path = $env:USERPROFILE; Virtual = '/builder' },
        @{ Path = $repoRoot; Virtual = '/workspace' },
        @{ Path = $env:ECM_BUILD_DIR; Virtual = '/build-cache' }
    )
    $seenPrefixes = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($spec in $remapSpecs) {
        if ([string]::IsNullOrWhiteSpace($spec.Path)) { continue }
        foreach ($variant in @($spec.Path, $spec.Path.ToLowerInvariant())) {
            if ($seenPrefixes.Add($variant)) {
                $flag = "--remap-path-prefix=$variant=$($spec.Virtual)"
                if (-not $existingRustFlags.Contains($flag)) {
                    $extraFlags.Add($flag)
                }
            }
        }
    }
    if (-not $existingRustFlags.Contains('/PDBALTPATH:%_PDB%')) {
        $extraFlags.Add('-C link-arg=/PDBALTPATH:%_PDB%')
    }
    if ($extraFlags.Count -gt 0) {
        $env:RUSTFLAGS = (($existingRustFlags, ($extraFlags -join ' ')) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join ' '
    }
}

$tauriCli = Join-Path $repoRoot 'node_modules\.bin\tauri.cmd'
Push-Location $repoRoot
try {
    if ($Action -eq 'build') {
        $argsList = @('build')
        if ($Bundle -ne 'all') {
            $argsList += @('--bundles', $Bundle)
        }
        if ($DebugBuild) {
            $argsList += '--debug'
        }
        & $tauriCli @argsList
        if ($LASTEXITCODE -ne 0) {
            throw "Tauri CLI exited with code $LASTEXITCODE."
        }
    } else {
        & $tauriCli dev
        if ($LASTEXITCODE -ne 0) {
            throw "Tauri CLI exited with code $LASTEXITCODE."
        }
    }
} finally {
    Pop-Location
}

if ($Action -eq 'build') {
    $profile = if ($DebugBuild) { 'debug' } else { 'release' }
    $exePath = Join-Path $cargoTarget "$profile\electrochemmaster.exe"
    if (-not $DebugBuild) {
        & (Join-Path $PSScriptRoot 'verify-windows-gui.ps1') -ExecutablePath $exePath
    }
    $outputsDir = Join-Path $repoRoot 'outputs'
    New-Item -ItemType Directory -Path $outputsDir -Force | Out-Null
    if (Test-Path -LiteralPath $exePath) {
        Copy-Item -LiteralPath $exePath -Destination (Join-Path $outputsDir 'electrochemmaster.exe') -Force
    }
    $bundleRoot = Join-Path $cargoTarget "$profile\bundle"
    if (Test-Path -LiteralPath $bundleRoot) {
        $installers = Get-ChildItem -LiteralPath $bundleRoot -Recurse -File | Where-Object { $_.Extension -in @('.exe', '.msi') }
        foreach ($installer in $installers) {
            Copy-Item -LiteralPath $installer.FullName -Destination $outputsDir -Force
        }
    }
}
