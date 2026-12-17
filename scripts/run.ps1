#Requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('inspect','calibrate','a0')]
    [string] $Mode = 'inspect',
    [string] $PhotoshopPath = (Get-Item -LiteralPath 'Registry::HKEY_CLASSES_ROOT\Photoshop.PSJSFileType.180\shell\open\command').GetValue('').Split('"')[1]
)
$ErrorActionPreference = 'Stop'
$executable = Get-Item -LiteralPath $PhotoshopPath
if ($executable.Name -ne 'Photoshop.exe' -or $executable.VersionInfo.ProductVersion -ne '25.9') {
    throw 'Only Photoshop 25.9 has been calibrated.'
}
Push-Location (Join-Path $PSScriptRoot '..')
try {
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
