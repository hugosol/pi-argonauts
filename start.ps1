$ErrorActionPreference = 'Stop'
$threshold = 100GB

function Get-ProjectFreeSpace {
    $free = (Get-PSDrive -Name (Get-Location).Drive.Name).Free
    if ($null -eq $free) { throw "Cannot read free space on the drive containing $PSScriptRoot" }
    return $free
}

$previousEncoding = [Console]::OutputEncoding
Push-Location -LiteralPath $PSScriptRoot
try {
    # PowerShell decodes piped Cargo JSON and server output using the console encoding.
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $target = Join-Path $PSScriptRoot 'backend\target'
    $static = Join-Path $PSScriptRoot 'backend\static'
    $running = Get-Process -Name pi-argonauts -ErrorAction SilentlyContinue
    if ($running) {
        $metadata = cargo metadata --format-version 1 --no-deps --manifest-path backend/Cargo.toml
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
        $activeTarget = ($metadata | ConvertFrom-Json).target_directory
        foreach ($process in $running) {
            if ($process.Path -and ($process.Path.StartsWith("$target\", 'OrdinalIgnoreCase') -or
                                    $process.Path.StartsWith("$activeTarget\", 'OrdinalIgnoreCase'))) {
                throw "Stop pi-argonauts for this project (PID $($process.Id)) before starting it again."
            }
        }
    }

    $free = Get-ProjectFreeSpace
    $clean = $free -lt $threshold
    if ($clean) {
        Write-Host ('Less than {0} GiB free. Cleaning backend\target and backend\static.' -f ($threshold / 1GB))
        # Never follow a redirected output directory or clean a shared Cargo target.
        $outputs = foreach ($path in 'backend', $target, $static) {
            if (-not (Test-Path -LiteralPath $path)) { continue }
            $dir = Get-Item -LiteralPath $path -Force
            if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Refusing to clean a linked directory: $path"
            }
            if ($path -ne 'backend') { $path }
        }
        foreach ($path in $outputs) {
            [IO.Directory]::Delete($path, $true)
        }
    }

    bun install --cwd=frontend --frozen-lockfile
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm --prefix frontend run build
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm --prefix extensions run build
    if ($LASTEXITCODE) { exit $LASTEXITCODE }

    $run = 'run', '--release', '--manifest-path', 'backend/Cargo.toml', '--bin', 'pi-argonauts'
    if (-not $clean) {
        cargo @run
    } else {
        # cargo run stays alive with the server. Check space at Cargo's build-finished event.
        $building = $true
        cargo @run --message-format=json-render-diagnostics | ForEach-Object {
            if (-not $building) {
                $_
            } elseif ($_ -match '"reason"\s*:\s*"build-finished"') {
                $building = $false
                if (($_ | ConvertFrom-Json).success) {
                    $free = Get-ProjectFreeSpace
                    if ($free -lt $threshold) {
                        $freeGiB = [Math]::Floor($free * 100 / 1GB) / 100
                        Write-Warning ('Build complete. The project drive still has less than {0} GiB free ({1:N2} GiB available).' -f ($threshold / 1GB), $freeGiB)
                    }
                }
            }
        }
    }
    exit $LASTEXITCODE
} finally {
    [Console]::OutputEncoding = $previousEncoding
    Pop-Location
}
