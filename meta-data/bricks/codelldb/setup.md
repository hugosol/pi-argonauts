# 配置 CodeLLDB

从 [CodeLLDB 发布页](https://github.com/vadimcn/codelldb/releases) 下载 `codelldb-win32-x64.vsix`，按 ZIP 格式完整解压。不要选 `codelldb-bootstrap.vsix`，也不要只复制 EXE。

在 `config.toml` 中将 `features.brick.dap.codelldb` 设为解压根目录，例如 `D:/tools/codelldb`。不要填 `extension` 子目录。确认根目录下有 `extension/adapter/codelldb.exe`。保存后重启服务。
