$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot -Parent
$localDir = Join-Path $workspace '.local'
$dataDir = Join-Path $localDir 'postgres'
$pgBin = 'C:\Program Files\PostgreSQL\18\bin'
if (Test-Path -LiteralPath $dataDir) { throw 'Local cluster already exists. Use pg_ctl status/start; this script never replaces data.' }
if (Test-Path -LiteralPath (Join-Path $workspace '.env')) { throw '.env already exists; preserve existing settings.' }
New-Item -ItemType Directory -Force -Path $localDir | Out-Null
$ownerPassword = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$appPassword = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$passwordFile = Join-Path $localDir 'initdb-password'
[IO.File]::WriteAllText($passwordFile, $ownerPassword)
& "$pgBin\initdb.exe" -D $dataDir -U findfix_owner --pwfile=$passwordFile --auth=scram-sha-256 --encoding=UTF8 --locale=C
if ($LASTEXITCODE -ne 0) { throw 'initdb failed' }
Remove-Item -LiteralPath $passwordFile
Add-Content -LiteralPath (Join-Path $dataDir 'postgresql.conf') -Value "`nlisten_addresses = '127.0.0.1'`nport = 55432"
$pgStart = Start-Process -FilePath "$pgBin\pg_ctl.exe" -ArgumentList @('-D', $dataDir, '-l', (Join-Path $localDir 'postgres.log'), '-w', 'start') -WindowStyle Hidden -PassThru
$pgStart.WaitForExit()
if ($pgStart.ExitCode -ne 0) { throw 'pg_ctl start failed' }
$env:PGPASSWORD = $ownerPassword
try {
 & "$pgBin\createdb.exe" -h 127.0.0.1 -p 55432 -U findfix_owner findfix_local
 if ($LASTEXITCODE -ne 0) { throw 'createdb failed' }
} finally { Remove-Item Env:PGPASSWORD }
$content = "NODE_ENV=development`nHOST=127.0.0.1`nPORT=3210`nAPP_ORIGIN=http://127.0.0.1:3210`nDATABASE_URL=postgresql://findfix_app:$appPassword@127.0.0.1:55432/findfix_local`nMIGRATION_DATABASE_URL=postgresql://findfix_owner:$ownerPassword@127.0.0.1:55432/findfix_local`n"
[IO.File]::WriteAllText((Join-Path $workspace '.env'), $content)
$signingKey = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
[IO.File]::AppendAllText((Join-Path $workspace '.env'), "CONTEXT_SIGNING_KEY=$signingKey`n")
Write-Output 'Local synthetic-data PostgreSQL ready on 127.0.0.1:55432; credentials saved in ignored .env.'
