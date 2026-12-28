# 配置 codebase-tools (OMP)

在 `config.toml` 中将 `core.agent.toolkit` 设为 [hugosol/pi-babel](https://github.com/hugosol/pi-babel) 仓库根目录，例如 `D:/Tools/pi-babel`。在该目录运行 `bun install --frozen-lockfile`，然后重启服务。

Brick 直接加载 `entrypoints/omp-auto/codebase-tools.ts`，无需单独编译。这个外部扩展不随 Pi-Argonauts 交付。
