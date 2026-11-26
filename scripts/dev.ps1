$ErrorActionPreference='Stop'
$workspace=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $workspace
$localNode=Join-Path $workspace '.local\runtime\node_modules\node\bin\node.exe'
if (-not (Test-Path -LiteralPath $localNode)) { throw 'Install the local Node 22 runtime as described in README.md.' }
& $localNode --env-file=.env server/main.js
