# 配置 pi-web-access

将 [pi-web-access](https://github.com/nicobailon/pi-web-access) 仓库放在 Pi 扩展目录下，保留目录名 `pi-web-access`。在仓库根目录使用 Node.js 22.19 或更高版本执行 `npm ci`。按上游说明配置搜索服务。

在 `config.toml` 中将 `features.brick.extensions.pi_extensions` 设为仓库的父目录，例如 `D:/tools/pi-extensions`。保存后重启服务。Brick 直接加载 `pi-web-access/index.ts`，无需构建 `dist`。只用 `pi install` 全局安装不会填好这个路径。
