# 首次启动与本机设置

源码版和发布版首次启动时，都在 `pi-argonauts.toml` 旁生成 `config.toml`。自定义部署以主配置中的 `local_file` 为准。首次打开终端打印的一次性登录链接（10 分钟内有效）。在运行中的终端输入 `login` 可重新生成，后续直接打开 `http://127.0.0.1:18787`。

可选的 `core.tailscale` 用于在本机「安全」中启用远程 HTTPS 访问。先安装并登录 Tailscale，开启 MagicDNS 和 HTTPS Certificates。「检查依赖」只验证 `tailscale version`，不创建转发。找不到程序时可在 `config.toml` 的 `[environment.core.tailscale.executable]` 下设置 `type = 'file'` 和 `entry = 'C:/Program Files/Tailscale/tailscale.exe'`，保存后重启。不使用 Tailscale 时不必安装。

已有安装请先停服，备份 `config.toml`、定义和运行数据。发布版的更新步骤见 `GETTING-STARTED.md` 的“升级并保留数据”。

## 准备对话目录

不填对话目录也可以打开主界面。**Config** 中的星号表示「启动必需」。默认标记 Node.js 和 Pi。Pi 的程序入口和数据目录共用一个标记，检查结果分开显示。星号不会触发检查。实际原因见「阻止正常启动」。

按需将本机文件中已有的 `/*unset*/` 替换为相应宿主的原生数据目录，不要重复添加表或键。

```toml
[core.agent.harnesses]
omp = 'D:/Agents/omp/agent'
pi = 'D:/Agents/pi/agent'
```

受管接入和 Herdr TUI 状态扩展随产品交付，不需要单独安装 Pi-Babel 或指定状态脚本。Console 的 chief 和 Map 使用主配置目录下的 `lib/extensions/durable-workflow.mjs`，不加载 Pi 或 OMP 的 Suite。缺少该文件时请恢复对应版本的产品文件。

使用 Console 时，在本机打开 **Login**。新安装默认自管，在这里添加 API Key 或通过浏览器登录 Codex 订阅。凭据保存在 `${core.roots.data}/pi-durable/auth.json`。升级保留已有 `core.agent.pi-durable.auth_file`，默认借用原文件。切换模式后重启服务。不要把密钥或令牌写入 TOML。

保存后重启，再看 **Config**。启动只补缺，不覆盖已填值。相对路径以填写它的配置文件所在目录为基准。要改端口、宿主或数据目录，在本机文件覆盖 `pi-argonauts.toml` 中对应的键。提示词使用的 `core.values.api_url` 随实际监听地址变化，无需填写。

## 检查环境

`core` 表示内置能力的依赖，不表示启动时必须安装。正常启动需要 Node.js。`hc` 只用于 Herdr App 托管，使用 Direct 或 Herdr TUI 时无需安装它。

在本机打开 **Config**。「依赖清单」按图例区分「用命令验证」和「仅检查入口」。找到入口不能证明程序能运行。查看清单不会执行命令，点击「检查依赖」才开始检查。请核对第三方程序和参数再确认。安装工具后可复检；修改声明、配置或服务的 PATH 后请重启。探测结果只保留在本次服务运行期间。

### 手动指定程序

默认从服务的 `PATH` 查找 `node`。要改用其他程序，在 `config.toml` 中手动添加以下两种写法之一。已有该表时直接修改，不要重复添加。

指定文件：

```toml
[environment.core.node.executable]
type = 'file'
entry = 'D:/Tools/nodejs/node-lts.exe'
```

或按命令名查找：

```toml
[environment.core.node.executable]
type = 'command'
command = 'node-dev'
```

其他带程序入口的依赖也可在 `[environment.<依赖键>.executable]` 中覆盖。只写 `type` 和对应的 `entry` 或 `command`。切换时整对替换，不保留另一种字段。文件名和命令名不用与依赖键相同。检查参数仍由 `setup.toml` 声明。服务不会自动写入入口覆盖，指定无效时也不会回退到默认程序。要恢复默认值，删除该覆盖表及其内容并重启。

正常启动时后端会单独运行 Node.js。找不到程序、无法启动或缺少原生 TypeScript 支持时，若页面可用，只能访问 **Config**。这项检查与手动「检查依赖」无关。

## 按需启用功能

不用的功能保留 `/*unset*/`。空字符串不等于未设置。修改后重启。

| 配置键 | 填写内容 |
| --- | --- |
| `core.roots.dock_parent` | 新建 Dock 的父目录，必须已经存在。浏览和登记已有 Dock 不需要它。 |
| `core.agent.toolkit` | 仅使用依赖外部 Pi-Babel 资源的 Feature Brick 时填写，例如 `codebase-tools-pi`、`codebase-tools-omp`、`pstack` 或 `rust-skill`。填入 Pi-Babel 根目录，如 `D:/Tools/pi-babel`。 |
| `core.server.proxy` | 不用代理就保留占位符。使用时填写带端口的代理地址，例如 `http://127.0.0.1:10808`，不含凭据、路径或查询参数。「GitHub Trending 推荐」也使用这个地址。pi-durable 和勾选「使用代理」的 Service 只支持 HTTP 代理。 |
| `features.cleanup.temp` | 「C盘清理大师」要检查的用户临时目录，例如 `C:/Users/your-user/AppData/Local/Temp`。不要填整个磁盘。填写目录不会触发清理。 |
| `features.roots.myhub` | 「GitHub Trending 推荐」用来比对已下载项目的本地仓库父目录，例如 `D:/projects/github`。 |

Pi 的 codemode 由随产品交付的 `pi-suite` 扩展提供，无需配置 `core.agent.toolkit` 或手写 `pi-suite.json`。

在 Brick 详情查看对应的配置说明。Feature Brick 的 `setup.md` 说明如何安装工具和填写本机路径。多个 Brick 共用的键只需填写一次。修改 `setup.toml` 或 `config.toml` 后须重启服务，仅重新加载定义不会更新依赖配置。启动不会安装工具，也不会批量执行声明中的探测命令。
