# 配置 codebase-memory-mcp

从 [codebase-memory-mcp 发布页](https://github.com/DeusData/codebase-memory-mcp/releases) 下载并解压 Windows x64 的 `codebase-memory-mcp-ui-windows-amd64.zip`。`mcp.json` 传入 `--ui=true --port=9749`，要选带 UI 的版本。

在 `config.toml` 中将 `features.brick.mcp.codebase_memory_mcp` 设为包含 `codebase-memory-mcp.exe` 的目录，例如 `D:/tools/codebase-memory-mcp`。保存后重启服务。

环境检查只查找入口，不启动 MCP 服务或检查 UI 端口。
