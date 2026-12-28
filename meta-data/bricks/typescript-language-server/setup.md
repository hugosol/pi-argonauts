# 配置 typescript-language-server

在示例目录 `D:/tools/lsp` 中执行 `npm install typescript-language-server typescript@6`，安装 [TypeScript Language Server](https://github.com/typescript-language-server/typescript-language-server) 和 [TypeScript](https://github.com/microsoft/TypeScript)。

在 `config.toml` 中将 `features.brick.lsp.typescript_language_server` 设为 `D:/tools/lsp/node_modules/.bin/typescript-language-server.cmd`。换成本机实际路径，保存后重启服务。`lsp.json` 已传入 `--stdio`。

在 **Config** 确认检查后，服务执行 `typescript-language-server --version`。
