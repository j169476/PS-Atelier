# Offline developer install. Nothing is copied to an Adobe system directory.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Install','Check','Remove')][string] $Action,
  [Parameter(Mandatory)][ValidatePattern('^bridge-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$')][string] $Pair
)
$ErrorActionPreference='Stop'
$root=[System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../runtime'))
$base=Join-Path $root $Pair
$package=Join-Path $base 'dist/local.psatelier.reader_PS.ccx'
$panel=Join-Path $base 'panel'
$slot=Join-Path $base 'installed'
function Assert-PhysicalEntry([string] $Path) {
  $entry=Get-Item -LiteralPath $Path -Force
  if($entry.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked entry refused'}
}
foreach($entry in @($root,$base,$panel,(Join-Path $base 'dist'),$package)){Assert-PhysicalEntry $entry}
$names=@('manifest.json','compass23.png','compass48.png','index.html','main.js')
$payload=@{}
$archive=[IO.Compression.ZipFile]::OpenRead($package)
try{
  foreach($entry in $archive.Entries){
    $name=$entry.FullName
    if($name -cnotin $names -or $payload.ContainsKey($name) -or $entry.Length -gt 4194304){throw 'Unexpected package member'}
    $file=Join-Path $panel $name
    Assert-PhysicalEntry $file
    $stream=$entry.Open()
    try{
      $bytes=[byte[]]::new($entry.Length)
      $stream.ReadExactly($bytes,0,$bytes.Length)
      if($stream.ReadByte() -ne -1){throw 'Overlong member'}
    }finally{$stream.Dispose()}
    $expected=[IO.File]::ReadAllBytes($file)
    if($name -ceq 'manifest.json'){
      $spec=[Text.Encoding]::UTF8.GetString($expected) | ConvertFrom-Json
      if($spec.id -cne 'local.psatelier.reader' -or $spec.name -cnotin @('PS Atelier Reader','PS Atelier Workspace') -or $spec.host.Count -ne 1 -or $spec.host[0].app -cne 'PS'){throw 'Reader or workspace builds only'}
      $spec.host=$spec.host[0]
      $actual=[Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
      if(($actual|ConvertTo-Json -Depth 15 -Compress) -cne ($spec|ConvertTo-Json -Depth 15 -Compress)){throw 'Manifest mismatch'}
    }elseif([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) -cne (Get-FileHash -LiteralPath $file).Hash){throw 'Changed payload'}
    $payload[$name]=$bytes
  }
  if($payload.Count -ne $names.Count){throw 'Incomplete package'}
}finally{$archive.Dispose()}
if($Action -eq 'Install'){
  if(Test-Path -LiteralPath $slot){
    Assert-PhysicalEntry $slot
    if(@(Get-ChildItem -LiteralPath $slot -Force | Where-Object {$_.Name -cne '.uxprc'}).Count){throw 'Occupied slot'}
    if(Test-Path -LiteralPath (Join-Path $slot '.uxprc')){Assert-PhysicalEntry (Join-Path $slot '.uxprc')}
  }else{New-Item -ItemType Directory -Path $slot -ErrorAction Stop | Out-Null}
  foreach($name in $names){
    $stream=[IO.File]::Open((Join-Path $slot $name),[IO.FileMode]::CreateNew)
    try{$stream.Write($payload[$name],0,$payload[$name].Length)}finally{$stream.Dispose()}
  }
}
Assert-PhysicalEntry $slot
foreach($name in $names){
  $file=Join-Path $slot $name
  Assert-PhysicalEntry $file
  if([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($payload[$name])) -cne (Get-FileHash -LiteralPath $file).Hash){throw 'Installed file mismatch'}
}
if($Action -eq 'Remove'){
  if([IO.Path]::GetFullPath($slot) -cne (Join-Path $base 'installed')){throw 'Slot mismatch'}
  foreach($name in $names){Remove-Item -LiteralPath (Join-Path $slot $name)}
  if(@(Get-ChildItem -LiteralPath $slot -Force).Count -eq 0){Remove-Item -LiteralPath $slot}
}
Write-Output "$Action $slot"
