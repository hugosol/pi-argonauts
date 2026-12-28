# 配置 Browse

使用 Node.js 22 或更高版本运行 `npx @opencode/browse install --agent none`。按提示为 Chromium 系浏览器安装并配对扩展。[anomalyco/browse](https://github.com/anomalyco/browse) 提供 Windows x64 成品，无需编译 Rust 或另写 MCP 配置。

在 `config.toml` 中将 `features.brick.mcp.browse` 设为直接包含 `browse.exe` 的目录，例如 `D:/tools/browse-windows-x64/bin`。使用 npm 平台包 `@opencode/browse-windows-x64` 时，文件在包内的 `bin` 目录。不要填 `browse.cmd`。保存后重启服务。

MCP 使用 `browse.exe mcp --tools plain`。环境检查只查找入口，不验证浏览器扩展是否已配对。
