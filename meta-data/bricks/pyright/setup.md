# 配置 Pyright

在示例目录 `D:/tools/lsp` 中执行 `npm install pyright` 安装 [Pyright](https://github.com/microsoft/pyright)。在 `config.toml` 中将 `features.brick.lsp.pyright` 设为 `D:/tools/lsp/node_modules/.bin/pyright-langserver.cmd`。换成本机实际路径，保存后重启服务。不要填 `pyright.cmd`。`lsp.json` 已传入 `--stdio`。

如需覆盖 Pyright 入口，在 `config.toml` 的 `[environment.features.brick.pyright-langserver.executable]` 下分两行填写 `type = "file"` 和 `entry = "D:/tools/lsp/node_modules/.bin/pyright-langserver.cmd"`。换成本机实际路径，保存后重启。
