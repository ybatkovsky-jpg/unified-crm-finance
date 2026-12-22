# Dot-source from apps/web. Does not seed or start the application.
$ErrorActionPreference = 'Stop'
if (-not $env:DATABASE_URL -or $env:DATABASE_URL -cne $env:OPS03E_DSN) { throw 'DSN mismatch' }
$uri = [Uri]$env:DATABASE_URL
if ($uri.Host -ne '127.0.0.1' -or $uri.AbsolutePath -cne '/unified_crm_03e_verify' -or $uri.Query -or $uri.Fragment) { throw 'Not E4 disposable DB' }
$env:OPS03E_ORIGIN = 'http://127.0.0.1:3173'
$env:PORT = '3173'
$env:SESSION_COOKIE_SECURE = 'false'
if (-not $env:AUTH_SECRET) { throw 'Set separate test AUTH_SECRET first' }
$sha = git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve HEAD' }
$env:OPS03E_SHA = $sha.Trim()
if (-not $env:OPS03E_ENV_FILE) { $env:OPS03E_ENV_FILE = Join-Path ([System.IO.Path]::GetTempPath()) ('opsfix03e-' + [Guid]::NewGuid().ToString() + '.ps1') }
if (Test-Path -LiteralPath $env:OPS03E_ENV_FILE) {
    # Parse only generated assignments; never execute arbitrary script content.
    foreach ($line in Get-Content -LiteralPath $env:OPS03E_ENV_FILE) {
        if ($line -notmatch '^\$env:((?:ADMIN|OPS03E_[A-Z0-9_]+)_(?:EMAIL|PASSWORD|ID)(?:_FOREIGN)?) = '([a-zA-Z0-9@._-]+)'') { throw 'Unexpected fixture environment line' }
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
}
Write-Host 'E4 local environment configured; no application started.'
) { throw 'Unexpected fixture environment line' }
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
}
Write-Host 'E4 local environment configured; no application started.'
