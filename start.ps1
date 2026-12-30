$ErrorActionPreference = 'Stop'
$threshold = 1TB

function Get-ProjectFreeSpace {
    $free = (Get-PSDrive -Name (Get-Location).Drive.Name).Free
    if ($null -eq $free) { throw "无法读取项目所在盘的可用空间：$PSScriptRoot" }
    return $free
}

Push-Location -LiteralPath $PSScriptRoot
try {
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
                throw "请先关闭当前项目的 pi-argonauts（PID $($process.Id)），再重新运行。"
            }
        }
    }

    $free = Get-ProjectFreeSpace
    $clean = $free -lt $threshold
    if ($clean) {
        Write-Host ('项目所在盘可用空间低于 1 TiB，清理 backend\target 和 backend\static。')
        # Never follow a redirected output directory or clean a shared Cargo target.
        $outputs = foreach ($path in 'backend', $target, $static) {
            if (-not (Test-Path -LiteralPath $path)) { continue }
            $dir = Get-Item -LiteralPath $path -Force
            if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "拒绝清理链接目录：$path"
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
                        Write-Warning ('构建完成，项目所在盘仍不足 1 TiB，仅剩 {0:N2} GiB。' -f $freeGiB)
                    }
                }
            }
        }
    }
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
