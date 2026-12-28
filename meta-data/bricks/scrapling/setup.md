# 配置 Scrapling

使用 [uv](https://github.com/astral-sh/uv) 安装 [D4Vinci/Scrapling](https://github.com/D4Vinci/Scrapling) 的 AI 扩展和浏览器依赖。不要另外安装同名的第三方 `scrapling-mcp` 包。

```powershell
uv tool install "scrapling[ai]"
scrapling install
Get-Command scrapling-mcp
```

如果找不到命令，将 `uv tool dir --bin` 输出的目录加入服务进程的 `PATH`。重启服务使新环境生效。

环境检测默认在 `PATH` 中查找 `scrapling-mcp`，不启动 MCP 服务或浏览器。
