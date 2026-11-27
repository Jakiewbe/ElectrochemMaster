[CmdletBinding()]
param(
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$env:PYTHONDONTWRITEBYTECODE = '1'
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$runtimeDir = Join-Path $repoRoot 'origin_runtime'
$bridgeDir = Join-Path $repoRoot 'origin_bridge'
$pyExe = Join-Path $runtimeDir 'python.exe'
$siteDir = Join-Path $runtimeDir 'site-packages'

function Clear-PythonBytecodeCaches {
    foreach ($dir in @($runtimeDir, $bridgeDir)) {
        if (Test-Path -LiteralPath $dir) {
            Get-ChildItem -Path $dir -Directory -Recurse -Filter '__pycache__' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
            Get-ChildItem -Path $dir -File -Recurse -Filter '*.pyc' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
        }
    }
}

if ((-not $Force) -and (Test-Path -LiteralPath $pyExe) -and (Test-Path -LiteralPath (Join-Path $siteDir 'originpro\__init__.py')) -and (Test-Path -LiteralPath (Join-Path $siteDir 'OriginExt\_OriginExt.pyd'))) {
    Clear-PythonBytecodeCaches
    Write-Host "[origin_runtime] Already provisioned at $runtimeDir"
    exit 0
}

$pyVer = '3.11.9'
$zipName = "python-$pyVer-embed-amd64.zip"
$cacheDir = if ($env:ECM_BUILD_DIR) { Join-Path $env:ECM_BUILD_DIR 'cache' } else { Join-Path $env:LOCALAPPDATA 'ElectrochemMaster\build-cache' }
New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
$zipPath = Join-Path $cacheDir $zipName

if (-not (Test-Path -LiteralPath $zipPath)) {
    $urls = @(
        "https://registry.npmmirror.com/-/binary/python/$pyVer/$zipName",
        "https://mirrors.huaweicloud.com/python/$pyVer/$zipName",
        "https://www.python.org/ftp/python/$pyVer/$zipName"
    )
    $downloaded = $false
    foreach ($u in $urls) {
        try {
            Write-Host "[origin_runtime] Downloading $u ..."
            Invoke-WebRequest -Uri $u -OutFile $zipPath -UseBasicParsing -TimeoutSec 60
            if ((Test-Path -LiteralPath $zipPath) -and ((Get-Item -LiteralPath $zipPath).Length -gt 5000000)) {
                $downloaded = $true
                break
            }
        } catch {
            Write-Warning "[origin_runtime] Mirror failed ($u): $($_.Exception.Message)"
            Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
        }
    }
    if (-not $downloaded) {
        throw "Failed to download $zipName from all configured mirrors."
    }
}

if (Test-Path -LiteralPath $runtimeDir) {
    Remove-Item -LiteralPath $runtimeDir -Recurse -Force
}
New-Item -ItemType Directory -Path $runtimeDir, $siteDir -Force | Out-Null

Expand-Archive -LiteralPath $zipPath -DestinationPath $runtimeDir -Force

# Bundle msvcp140.dll alongside vcruntime140.dll so _OriginExt.pyd loads even on clean Windows without VC++ redist
foreach ($dllName in @('msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')) {
    $dstDll = Join-Path $runtimeDir $dllName
    if (-not (Test-Path -LiteralPath $dstDll)) {
        $sysDll = Join-Path $env:SystemRoot "System32\$dllName"
        if (Test-Path -LiteralPath $sysDll) {
            Copy-Item -LiteralPath $sysDll -Destination $dstDll -Force
        }
    }
}

# Locate local originpro & OriginExt packages, or fetch wheels from Tsinghua PyPI mirror on clean build hosts
$condaSite = Join-Path $env:USERPROFILE '.conda\envs\py311\Lib\site-packages'
if ((Test-Path -LiteralPath (Join-Path $condaSite 'originpro')) -and (Test-Path -LiteralPath (Join-Path $condaSite 'OriginExt'))) {
    Copy-Item -Path (Join-Path $condaSite 'originpro') -Destination (Join-Path $siteDir 'originpro') -Recurse -Force
    Copy-Item -Path (Join-Path $condaSite 'OriginExt') -Destination (Join-Path $siteDir 'OriginExt') -Recurse -Force
    Get-ChildItem -Path $condaSite -Directory -Filter 'originpro*.dist-info' | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $siteDir $_.Name) -Recurse -Force
    }
    Get-ChildItem -Path $condaSite -Directory -Filter 'OriginExt*.dist-info' | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $siteDir $_.Name) -Recurse -Force
    }
} else {
    foreach ($pkgSpec in @(
        @{ Name = 'originpro'; Pattern = 'py3-none-any\.whl$' },
        @{ Name = 'OriginExt'; Pattern = 'cp311-.*win_amd64\.whl$' }
    )) {
        $pkg = $pkgSpec.Name
        $meta = $null
        foreach ($idxBase in @('https://pypi.tuna.tsinghua.edu.cn/pypi', 'https://pypi.org/pypi')) {
            try {
                $meta = Invoke-RestMethod -Uri "$idxBase/$pkg/json" -TimeoutSec 30
                if ($meta -and $meta.urls) { break }
            } catch {}
        }
        if (-not $meta -or -not $meta.urls) {
            throw "Unable to query PyPI metadata for $pkg."
        }
        $wheelObj = $meta.urls | Where-Object { $_.filename -match $pkgSpec.Pattern } | Select-Object -First 1
        if (-not $wheelObj) {
            throw "No compatible cp311/win_amd64 wheel found for $pkg."
        }
        $whlZip = Join-Path $cacheDir "$($wheelObj.filename).zip"
        if (-not (Test-Path -LiteralPath $whlZip)) {
            $whlUrl = $wheelObj.url -replace '^https://files\.pythonhosted\.org/', 'https://pypi.tuna.tsinghua.edu.cn/'
            try {
                Invoke-WebRequest -Uri $whlUrl -OutFile $whlZip -UseBasicParsing -TimeoutSec 60
            } catch {
                Invoke-WebRequest -Uri $wheelObj.url -OutFile $whlZip -UseBasicParsing -TimeoutSec 60
            }
        }
        Expand-Archive -LiteralPath $whlZip -DestinationPath $siteDir -Force
    }
}

# Remove __pycache__ and *.pyc across runtime & bridge to keep installer lean and path-free
Clear-PythonBytecodeCaches

# Write hardware-isolated python311._pth (blocks host PYTHONPATH / PYTHONHOME / user-site pollution)
$pthPath = Join-Path $runtimeDir 'python311._pth'
@(
    'python311.zip',
    '.',
    'site-packages',
    '../origin_bridge'
) | Set-Content -LiteralPath $pthPath -Encoding ASCII

# Self-test under hostile PYTHONPATH & PYTHONHOME
$oldPyHome = $env:PYTHONHOME
$oldPyPath = $env:PYTHONPATH
try {
    $env:PYTHONHOME = 'C:\NonExistentBrokenPythonHome'
    $env:PYTHONPATH = 'C:\Program Files\PerkinElmerInformatics\ChemOffice2020\ChemScript\Lib'
    $verifyOut = & $pyExe -B -c "import sys, json, originpro, OriginExt; print(json.dumps({'ver': sys.version.split()[0], 'isolated_ok': 'ChemOffice' not in ';'.join(sys.path), 'originpro': originpro.__file__}))"
    if ($LASTEXITCODE -ne 0) {
        throw "Self-test of bundled origin_runtime failed with exit code $LASTEXITCODE"
    }
    Clear-PythonBytecodeCaches
    Write-Host "[origin_runtime] Provisioned & verified: $verifyOut"
} finally {
    $env:PYTHONHOME = $oldPyHome
    $env:PYTHONPATH = $oldPyPath
}
