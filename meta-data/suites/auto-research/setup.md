# 配置 auto-research（Pi）

在 `config.toml` 中填写以下路径，已配置的共享路径可以沿用。重启后端后，在 Pi Task 中选择 `auto-research`。

| 配置键 | 填写目标 |
| --- | --- |
| `features.suite.extensions.pi_extensions` | 同时包含 `pi-web-access` 和 `pi-autoresearch` 的父目录 |
| `features.suite.skills.matt_pocock` | [mattpocock/skills](https://github.com/mattpocock/skills) 仓库根目录，保留 `matt_pocock_skills` 的派生值 |
| `features.suite.mcp.browse` | 直接包含 `browse.exe` 的目录 |
| `features.suite.repositories.ok_use` | 包含 `.venv/Scripts/python.exe` 和 `.build/skills/ok-use` 的 ok-use 仓库根目录 |

## 准备工具

1. 安装 Git 和 Node.js 22.19 或更高版本。在 [pi-web-access](https://github.com/nicobailon/pi-web-access) 根目录运行 `npm ci`，按上游说明配置搜索服务。
2. 在 [pi-autoresearch](https://github.com/davebcn87/pi-autoresearch) 根目录运行 `pnpm install --frozen-lockfile`。Suite 直接加载源码和随附技能。
3. 按 [Browse 配对说明](../browse-pi/setup.md)连接浏览器。按 [ok-use 配置说明](../ok-use-pi/setup.md)准备 Python 环境和本机技能。无需另写全局 MCP 配置。

## 使用

用 `/skill:grill-me` 讨论方案。需要同时维护术语表和架构决策时，改用 `/skill:grill-with-docs`。两者共用 `grilling`，后者还会调用 `domain-modeling`。

`/autoresearch` 显示帮助。运行实验前，请切换到干净的独立 Git 工作树。`/autoresearch <优化目标>` 会启动或继续实验，可能自动提交改进或回退未保留的修改。用 `/autoresearch pause` 暂停。
