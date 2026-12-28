# 配置 pi-autoresearch

安装 Git。在 [pi-autoresearch](https://github.com/davebcn87/pi-autoresearch) 仓库根目录执行 `pnpm install --frozen-lockfile`。保留目录名 `pi-autoresearch` 及其中的 `skills` 和 `extensions`。

在 `config.toml` 中将 `features.brick.extensions.pi_extensions` 设为仓库的父目录，例如 `D:/tools/pi-extensions`。同时使用 pi-web-access 时，把两个仓库放在同一父目录下。保存后重启服务。

`/autoresearch` 显示帮助。运行实验前，请切换到干净的独立 Git 工作树。`/autoresearch <优化目标>` 会启动或继续实验，可能自动提交改进或回退未保留的修改。用 `/autoresearch pause` 暂停。
