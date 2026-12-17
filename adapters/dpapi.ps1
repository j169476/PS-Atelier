# Only a 32-byte local pairing key passes through the child process pipes.
param([Parameter(Mandatory)][ValidateSet('protect','unprotect')][string]$Mode)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
$purpose = [Text.Encoding]::UTF8.GetBytes('PS Atelier bridge v1')
$inputBytes = [Convert]::FromBase64String([Console]::In.ReadLine())
if ($Mode -eq 'protect') {
    if ($inputBytes.Length -ne 32) { throw 'Invalid key length.' }
    $outputBytes = [Security.Cryptography.ProtectedData]::Protect($inputBytes, $purpose, $scope)
} else {
    $outputBytes = [Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $purpose, $scope)
    if ($outputBytes.Length -ne 32) { throw 'Invalid key length.' }
}
[Console]::Out.Write([Convert]::ToBase64String($outputBytes))
