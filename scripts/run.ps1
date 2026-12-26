#Requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('inspect','calibrate','a0')]
    [string] $Mode = 'inspect',
    [string] $PhotoshopPath
)
$ErrorActionPreference = 'Stop'
$running = @(Get-Process -Name Photoshop -ErrorAction SilentlyContinue)
if ($running.Count -gt 1) { throw 'Multiple Photoshop instances are running.' }
if (-not $PhotoshopPath) {
    if ($running.Count -eq 1) { $PhotoshopPath = $running[0].Path }
    else {
        $key = Get-Item -LiteralPath 'Registry::HKEY_CLASSES_ROOT\Photoshop.PSJSFileType.180\shell\open\command'
        $PhotoshopPath = $key.GetValue('').Split('"')[1]
    }
}
$executable = Get-Item -LiteralPath $PhotoshopPath
if ($executable.Name -ne 'Photoshop.exe' -or ($running.Count -eq 1 -and $running[0].Path -ne $executable.FullName)) {
    throw 'Photoshop executable does not match the active instance.'
}
$v = $executable.VersionInfo
$version = "$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart)"
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $supported = node --input-type=module -e "import { photoshopVersions } from './core/drawing/photoshop-host.mjs'; for (const v of photoshopVersions) console.log(v)"
    if ($LASTEXITCODE -ne 0 -or $version -notin $supported) { throw "Unsupported Photoshop version $version." }
    $dir = node scripts/build.mjs $Mode
    if ($LASTEXITCODE -ne 0) { throw 'Probe build failed.' }
    $script = Get-Item -LiteralPath (Join-Path $dir 'probe.psjs')
    $name = if ($Mode -eq 'inspect') { 'inspect.json' } else { 'report.json' }
    $file = Join-Path $dir $name
    Write-Output $dir
    Start-Process -FilePath $executable.FullName -ArgumentList ('"' + $script.FullName + '"') -WindowStyle Hidden
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        Start-Sleep -Milliseconds 250
        if (Test-Path -LiteralPath $file) {
            try { $state = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json -AsHashtable }
            catch { continue }
            if ($state.id -ne $script.Directory.Name) { throw 'Unexpected run ID.' }
            if ($state.status -eq 'failed') { throw $state.error }
            if ($state.status -eq 'completed') {
                $actual = if ($Mode -eq 'inspect') { $state.version } else { $state.host.version }
                if ($actual -ne $version) { throw 'Photoshop changed during the probe.' }
                if ($Mode -eq 'a0') {
                    node scripts/analyze.mjs $state.id
                    if ($LASTEXITCODE -ne 0) { throw 'A0 verification failed.' }
                }
                Write-Output $file
                return
            }
        }
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Result unknown. Inspect Photoshop and the run directory. Do not resubmit.'
}
finally { Pop-Location }
