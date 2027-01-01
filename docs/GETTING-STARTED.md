# 在 Windows x64 上安装并初始化 Pi-Argonauts

首次安装用 `pi-argonauts-<版本>-windows-x64.zip`。已有发布版时，只用文件名以 `-update.zip` 结尾的包，按本文末尾的步骤升级。

## 1. 解压并准备 Node.js

1. 新建一个当前账户可写的空目录，例如 `D:\Apps\pi-argonauts`。把安装包完整解压到这里。ZIP 没有外层目录，解压后应直接看到 `pi-argonauts.exe`、`pi-argonauts.toml`、`setup.toml` 和 `setup.md`。首次启动前没有 `config.toml`。不要只复制 EXE。
2. 安装 [Node.js](https://nodejs.org/)，版本不低于 `pi-argonauts.toml` 中的 `toolchain.node.minimum_version`。在新开的 PowerShell 中运行 `node --version`。即使只用网页，服务启动时也要用 Node.js 加载宿主入口。

低于支持下限时，Pi-Argonauts 会警告并继续尝试运行，不保证兼容。若 Node.js 缺少原生 TypeScript 类型擦除等能力，按报错升级。

安装包已含网页 `static/`、宿主 SDK、`lib/pi-durable.mjs` 和 `lib/extensions/`。后者包含产品使用的 Pi-Babel 扩展和 Herdr 状态脚本。无需另行下载 Pi-Babel、安装 Rust 或在安装目录执行 `npm install`。除 Node.js 外，按下文准备需要的工具。

## 2. 首次启动并填写 `config.toml`

1. 双击 `pi-argonauts.exe`。服务在 EXE 旁生成 `config.toml`。首次打开终端打印的 `Sign in` 链接，10 分钟内仅可使用一次。过期后在运行中的服务终端输入 `login` 并回车。之后直接打开 <http://127.0.0.1:18787/>，重启无需重新授权。不填写对话目录也能打开主界面。若只能访问 **Config**，查看「阻止正常启动」中的原因，检查本机文件格式和 Node.js 入口。页面打不开时，在安装目录的 PowerShell 运行 `.\pi-argonauts.exe` 查看端口或静态文件错误。
2. 按 `setup.md` 填写要用的目录。终端对话需要对应的 `core.agent.harnesses.omp` 或 `core.agent.harnesses.pi`。替换原有的 `/*unset*/`，不要重复添加同名表或键。只用 Console 时，在本机 **Login** 登录模型服务，无需填写终端目录。未启用的功能可保留占位符。
3. 保存，关闭服务再启动。**Config** 显示这次启动的配置诊断。展开底部的「配置浏览」，选择主配置或本机配置，可按完整键名的一部分查找原值。坏声明或冲突要修正对应的 `setup.toml`，填写本机值不能消除声明冲突。本机文件损坏时先从备份恢复，不要用安装包覆盖。

**Config** 中的星号标记依赖声明中的「启动必需」。默认标记 Node.js 和 Pi，不标记 OMP。星号不会触发检测，也不决定能否启动。后端仍会单独运行 Node.js 并检查所需能力。

`pi-argonauts.toml` 是升级会替换的系统配置。以下默认值不复制到本机文件。要覆盖某项，在 `config.toml` 添加对应的完整键，例如在文件开头写 `core.server.port = 19000`，保存并重启。

- 服务默认从 `PATH` 查找 `node`。要指定文件，在 `config.toml` 的 `[environment.core.node.executable]` 下分两行填写 `type = 'file'` 和 `entry = 'C:/Program Files/nodejs/node.exe'`。也可改用 `type = 'command'` 和 `command = 'node-dev'`。两种写法只选一种，换成本机实际入口。无效时不会回退。
- `[core.roots]` 的 `project = '.'` 指向安装目录。保留默认的 `meta_data` 和 `data`，定义保存在 `meta-data/`，Dock 登记、对话历史和运行记录保存在 `.data/`。把 `[core.roots]` 下的 `dock_parent` 改为本机已有的项目父目录，例如 `'D:/Projects'`，用于新建 Dock。
- `[core.server]` 的 `port` 默认是 `18787`，只监听 `127.0.0.1`。提示词中的 `${core.values.api_url}` 自动使用实际监听地址和端口。
- `[core.agent_host]` 的 `active` 默认是 `'direct'`。Pi 和 OMP 共用这个入口，各自在独立的 Windows 终端中运行，不需要 Herdr。

**远程访问默认关闭。** 在本机登录后打开 `security`（安全），选择 Tailscale（默认 HTTPS 端口 `8443`）或自定义同机 HTTPS 代理，使用完整的 HTTPS 地址。Tailscale 需要安装客户端并登录、开启 MagicDNS 和 HTTPS Certificates。自定义代理须保留外部 Host 和 Origin，覆盖 `X-Forwarded-Proto` 为 `https`。不要公开到互联网。为手机生成独立的一次性登录二维码；不要转发登录码或在 TOML、提示词中填写密钥。登录闲置 400 天后失效，也可单独撤销。

## 3. 按使用方式准备工具

查看示例定义无需安装全部可选工具。要在 Dock 中查看 Git 变更或操作仓库，安装 [Git for Windows](https://git-scm.com/download/win)，让服务能从 `PATH` 找到 `git`。

### 在终端中使用 Pi 或 OMP

1. 安装 [Bun](https://bun.sh/)，版本不低于 `pi-argonauts.toml` 中的 `toolchain.bun.version`。运行 OMP 和脚本型 Behavior 需要 Bun。服务不会在发起 OMP 或执行脚本时检查 Bun 版本。
2. 在 PowerShell 中按需执行 `npm install -g @earendil-works/pi-coding-agent` 或 `npm install -g @oh-my-pi/pi-coding-agent`。确保 `npm prefix -g` 输出的目录在服务的 `PATH` 中。先单独启动 `pi` 或 `omp`，完成登录并确认模型可用。
3. 在 `config.toml` 的 `[core.agent.harnesses]` 中把 `pi` 和 `omp` 分别指向各自的原生数据目录，例如 `'C:/Users/Alice/.pi/agent'` 或 `'C:/Users/Alice/.omp/agent'`，不要填写命令路径。

在 `[core.agent_host]` 中选择终端宿主。使用 App 或 TUI 时，发起 Agent 前先打开对应宿主。

| `active` | 入口 | 额外准备 |
| --- | --- | --- |
| `'direct'` | `agent-host/direct/index.mts` | 无。自行管理终端，不能从网页定位或自动关闭窗口。 |
| `'app'` | `agent-host/herdr-app/index.mts` | 安装 Herdr App 的 `herdr-app` 和配套的 core CLI `hc`，打开名为 `bot-playground` 的 Space。 |
| `'tui'` | `agent-host/herdr-tui/index.mts` | 安装 Herdr TUI 的 `herdr`，打开名为 `bot-playground` 的 Workspace。受管会话自动加载随包状态脚本，无需另装。 |

如果默认容器名称不同，把对应的 `implementations.app.config` 或 `implementations.tui.config` 中的 `workspace_name` 改为实际名称。可执行文件不在 `PATH` 时，把相应的命令名改为绝对路径。

### 在 Console 中使用 pi-durable

普通网页对话不需要 Herdr、外部 Pi 或 OMP 进程或 Pi-Babel。展开主导航，在本机打开 **Login**。新安装默认自管，搜索模型服务商并保存 API Key，或选择 **登录 Codex** 完成浏览器授权。OpenAI API Key 不能代替 Codex 订阅。

从旧版升级时，默认借用原来的 `auth_file`，在 Pi 中管理凭据。若要独立登录，切换到自管模式并重启服务。切换不会复制已有凭据。自管文件位于 `.data/pi-durable/auth.json`，自定义模型使用同目录的 `models.json`。服务账户需要能更新凭据并在同一目录取得锁。若配置 `[core.server]` 的 `proxy`，pi-durable 需要 HTTP 代理，不支持 SOCKS。

chief 和 Map 直接使用随包的 `lib/extensions/durable-workflow.mjs`。不用另行构建或指定模块路径。含 Pi 或 OMP 节点的流程仍需相应的终端配置。脚本型 Behavior 要能从 `PATH` 找到 `bun.exe`。

## 4. 启动并发起第一次对话

1. 双击 `pi-argonauts.exe`。如需查看报错，在安装目录的 PowerShell 中运行 `.\pi-argonauts.exe`。默认先读取 EXE 旁的 `pi-argonauts.toml`，仅在文件不存在时查找当前工作目录下的同名文件。显式指定 `--config` 时优先读取指定的**系统配置**，例如 `D:\Apps\pi-argonauts\pi-argonauts.exe --config D:\Apps\pi-argonauts\pi-argonauts.toml`。
2. 打开 <http://127.0.0.1:18787/>。在 **config** 中核对两份 TOML。修改配置或宿主代码后重启服务。
3. 在 **dock** 中点 **登记已有目录**，登记一个本机项目目录。在 **task** 中新建普通 Task，选择已配置的 Harness 和可用的模型。第一次先不选 Suite 或初始 Skill。
4. 点击 **发起 Agent**，选中 Dock，输入要求并点 **发起**。在 **agent** 中点 **view**，进入 **viewer** 阅读和回复 Pi 或 OMP 会话。pi-durable 对话在 **Console** 中查看。终端已打开但会话未接入时，先检查终端报错和 `lib/extensions/` 下对应宿主的 `connect-argo` 入口，不要重复发起。

使用自带 Task、Trigger、Behavior、Map 或 Suite 前，先检查 **Task prompt** 中的示例绝对路径、模型、Dock ID、脚本命令和外部依赖。按本机情况修改 `meta-data/` 中的定义与 `config.toml` 中的 `[features.brick.*]` 路径。安装包不提供第三方技能、MCP 服务或语言服务器。使用 **Service** 前，请核实命令和工作目录。

## 管理 Suite 和 Task

用 Task 发起 Pi 或 OMP 时，即使不选 Feature Suite，也会自动应用对应宿主的 System 和 Common。要管理通用工具，在 **Suite** 页开启「显示固定 Suite」。System 只读。Common 可编辑或清空，保存在本机数据库，不随 Feature 分享。新库的 Pi Common 和 OMP Common 各引用本宿主的 `model-cost`。移除引用后重启不会补回。要保留宿主原生发现行为，请自行启动宿主后再接入。

将可信的 Feature Suite 放在 `meta-data/suites/<id>/`。把它引用的 Feature Brick 分别放在 `meta-data/bricks/<Brick ID>/`，保留各自的 `setup.toml` 和 `setup.md`。Builtin Brick 无需另装。`codebase-tools` 等外部资源需要单独准备，有些需要指定 `core.agent.toolkit`。

在 **Suite** 页切换到 **Brick**，无需创建 Suite 就能查看组件的配置说明和检查资源入口。以 `ok-use` 为例，`meta-data/bricks/ok-use/setup.toml` 声明 Python 入口及其配置：

```toml
[features.brick.ok-use.python.executable]
type = 'file'
entry = '${features.brick.repositories.ok_use}/.venv/Scripts/python.exe'
check_params = ['--version']

[features.brick.ok-use.python.config]
features.brick.repositories.ok_use = '/*unset*/'
```

在 `config.toml` 填写 `features.brick.repositories.ok_use`。Brick 的 `mcp.json` 用 `"command": "${environment.features.brick.ok-use.python}"` 引用入口。Pi 和 OMP 的 Suite 引用同一个 `ok-use`，无需重复声明。只使用 OMP 时，缺少 Pi 不影响这个 Brick 的检查结果。实际发起 Pi 会话仍需安装和配置 Pi。

**重新加载定义** 只更新资源定义。增改 `setup.toml` 或修改 `config.toml` 后重启服务。启动时产品和全部 Feature Brick 的声明只补缺，不覆盖本机已填值。某个 Brick 的声明无法读取或解析时，按 Config 和 Brick 详情中的来源修复文件后重启。其他声明和该 Brick 中合法的资源仍会加载。

新建 Task 写入 `meta-data/tasks.json`。包内 `tasks.json` 与根文件统一分组，编辑和删除只改来源文件。运行时选择的 Suite 不决定存放位置。文件不可读、损坏或 ID 重复时，正常模式下的 **Task** 页会在列表上方提示。按提示核对来源，修复后重新打开 Task 页即可，无需重启。

删除 Suite 前核对预览。取消不会改文件。确认会移除包内 Task 和受管定义，保留引用的 Brick、包外引用者、本机配置与历史。包外引用失效后需改选 Suite 或恢复包。

在本机进入 **Config → 检查依赖**，核对第三方程序和参数后再确认执行。产品统一检查 Pi 和 OMP。在「Brick 检查」展开受影响的 Brick，点击已列入依赖清单的依赖名可查看明细。指定非默认程序的方法见安装目录中的 `setup.md`。

Suite 只显示所引用 Brick 的状态和详情链接。浏览和检查资源入口不会运行探测命令。即使所有 Brick 检查都通过，仍须自行核实 Suite 自有资源和宿主实际加载结果。服务不会安装或修复程序。

## 自定义终端宿主

在 `agent-host/` 新建 `my-host.mts`。只需定义 `launch.command`，不必修改 `lib/`。以下示例让 Windows Terminal 在指定目录打开新标签页：

```ts
import { defineAgentHost } from '../lib/agent-host-sdk.mjs';

export default defineAgentHost({
    launch: {
        command: ({ cwd, title, harness }) => ['wt.exe', 'new-tab', '-d', cwd, '--title', title, harness.command],
    },
});
```

命令数组的第一项是可执行文件，后面每项是一个参数。不要拼接 shell 字符串。把 `harness.command` 放在终端接受程序和参数的位置。SDK 在目标终端内启动 Pi 或 OMP，透传参数及环境，并独立取得进程信息。终端须能在本机按指定目录运行该命令。需要独立系统终端时，参考 `agent-host/direct/seams.mts`，返回 `{ argv: harness.executable, options: { terminal: true } }`。后端使用请求中的工作目录和环境，追加本次启动参数，不要重复拼接 `harness.args`。独立终端没有控制命令的输出，不调用 `map` 或 `observe`。

CLI 成功退出后，`launch.map` 可以从 `{ stdout, stderr }` 或按需解析的 `json` 返回 `{ target: { paneId: stdout.trim() } }`。`target` 必须能用 JSON 保存。可选的 `focus.command` 和 `close.command` 接收 `{ target, config }`，可用各自的 `map` 返回布尔值。只有能可靠识别目标并确认操作结果时才声明控制能力。可选的 `validateConfig` 在加载时校验私有配置。

`agent-host/seams.d.mts` 按调用顺序列出可用步骤。每个内置目录中，`index.mts` 是入口，`seams.mts` 用 `satisfies AgentHostSeams` 检查本宿主实现的步骤。先看 `direct/` 的独立终端启动，需要定位和关闭时再看 `herdr-tui/` 和 `herdr-app/`。

第三方仍可只写一个 `.mts`。最少提供 `launch.command`；声明定位或关闭时，也要提供该操作的 `command`。其他步骤均可省略。

| 步骤 | 何时调用 | 内置示例 |
|---|---|---|
| `validateConfig` | 加载宿主时 | 检查私有配置 |
| `launch.prepare` | 发启动命令前 | TUI 创建 Tab，App 选择 Space |
| `launch.command` | 准备完成后 | 构造命令，默认执行本地 CLI；Direct 选择独立系统终端 |
| `launch.observe` | 启动命令发出后，可与命令并行 | TUI 查询前台进程，App 核对终端与 core |
| `launch.map` | 命令成功返回时 | 提取目标或启动结果，供正在等待回执的 `observe` 使用 |
| `focus.verify`、`close.verify` | 发控制命令前 | 核对目标归属和关闭范围 |
| `focus.command`、`close.command` | 核验通过后 | 构造定位或关闭命令 |
| `focus.map`、`close.map` | 命令成功返回时 | 判断宿主是否接受操作 |
| `focus.confirm`、`close.confirm` | 收到成功回执后 | 确认焦点已改变或原进程已退出 |

在 Windows 上，npm 安装的 `pi.cmd`、`omp.cmd` 会转调 Node 或 Bun。SDK 从安装包的 `bin` 字段解析同一个 CLI 入口，直接启动运行时，避免命令解释器改写参数，也便于核验进程归属。

能直接启动 Pi 或 OMP 的 CLI 可以把 `harness.kind` 和 `harness.args` 分别放在命令的不同位置。这种方式须从可信回执映射实际 Harness 进程的 `pid`，不能用终端 CLI 的 PID 或标签页 ID 代替。类型见 `lib/agent-host-sdk.d.mts`。只加载可信代码，宿主与服务账户权限相同。升级会覆盖三个内置目录和接口清单。

在 `config.toml` 已有的 `[core.agent_host]` 表中修改 `active` 并新增入口，然后重启：

```toml
active = 'my-host'
implementations.my-host.entry = '${core.roots.project}/agent-host/my-host.mts'
```

## 升级并保留数据

旧版用户请先移除 `config.toml` 的 `[mdns]` 配置段，把 `core.server.listen_addr` 改为整数 `core.server.port`，例如 `18787`。不再允许外部 IP 直连。用启动链接登录，在「安全」中为原有自动化脚本签发独立 API Token，调用主界面业务接口时发送 `Authorization: Bearer <凭据>`。API Token 不随浏览器退出而失效，停用脚本时请单独撤销。如使用内置登记流程，请从同版完整包单独更新 `meta-data/scripts/register-dock.ts`，保留本机定制，按同包 `meta-data/docs/usage.md` 的说明为该端口配置专用凭据。

**已有安装只使用 `pi-argonauts-<版本>-windows-x64-update.zip`。** 安装包包含初始定义，直接覆盖会替换你的 `meta-data/`。

1. 结束旧编排并处理待审批委派。停止服务和其他写入进程。备份安装目录及另行配置的定义目录和运行数据目录。按[自定义终端宿主](#自定义终端宿主)将对内置宿主的修改另存到独立文件。旧版工作流的会话和执行状态请用备份的旧版本查阅，新版不恢复这些状态。
2. 如果原来的 Suite 包含 `setup.toml` 或 `setup.md`，或要换用新版随附 Brick，先按下文[离线迁移依赖声明](#离线迁移依赖声明)。再将升级包解压到安装目录，覆盖同名产品文件。升级包不含 `config.toml`、`meta-data/` 和 `.data/`。保留本机设置，不要用备份覆盖新版 `pi-argonauts.toml` 或根目录的 `setup.toml`。
3. 核对 `core.roots.data` 和 `tasks.metadata_file` 指向原来的数据库目录和 Task 选项目录文件。服务只打开结构版本 13 的 `pi-argonauts.db`。**找不到原库时不要启动**，否则可能新建空库。
4. 检查 `meta-data/triggers.json` 的启用状态和发起快照，参照同版完整安装包内 `meta-data/docs/usage.md` 的「后端启动 Trigger」。服务启动时会执行启用的启动规则。
5. 启动 `pi-argonauts.exe`，核对 **Config**、Task、Dock 和 Agent 历史。在 **Suite** 中显示固定 Suite，核对两份 Common 中的引用和扩展。按 Brick 核对声明来源、原有赋值和新增的待填项。填好后重启，再在本机检查依赖。重启需要使用新版扩展的 Pi 和 OMP 进程。需要回退时先停服，另存升级后新增的数据，再从备份恢复程序、配置、定义和运行数据。

### 离线迁移依赖声明

**停服并备份后，在更新程序前完成迁移。** 新版不读取 Suite 目录中的 `setup.toml` 或 `setup.md`，启动时也不会搬迁文件。以下路径按默认布局举例。自定义部署请在 `[suites].directory` 和它旁边的 `bricks/` 中操作。

1. 把同版本的完整安装包解压到另一个空目录，仅作对照。按 ID 比较新旧 `meta-data/bricks/` 和 `meta-data/suites/`。缺少的 Feature Brick 可单独复制。遇到同名目录，逐项合并，保留自己的资源、引用和 `tasks.json`。不要用整份示例目录替换现有定义。
2. 对照旧 Suite 的 `suite.json` 和原生 JSON，按资源归属拆分旧声明和说明。把所需的 `features` 入口、检查参数、关联配置和填写方法放入相应的 `bricks/<id>/setup.toml` 和 `setup.md`。例如，`ok-use-pi` 和 `ok-use-omp` 共用 `ok-use`，只在这个 Brick 保留一份 Python 声明。若不同 Brick 用到同一依赖，各自保留完整、一致的声明，包括配置引用所需的键。
3. 在 `pi-autoresearch` 的 `setup.toml` 开头用 `dependencies = ["core.git"]` 引用产品的 Git 声明。不要复制 `core` 定义或按宿主补写 Pi、OMP。随附 Task 用的 `features.cleanup.temp` 和 `features.roots.myhub` 由新版部署根声明，保留 `config.toml` 中的原值和已有的入口覆盖。
4. Suite 自有资源可保留直接路径、命令，或引用目标机已有的配置和依赖入口。若入口只在旧 Suite 中声明，不能保留没有声明来源的 `${environment.features.…}`。可以改填实际路径或命令。若需继续使用依赖入口、分享声明或检查资源，则把资源及声明移入 Feature Brick，在 `suite.json` 的 `bricks` 数组中引用其 ID，移除重复的自有资源。不要把旧 Suite 声明整体复制给每个 Brick。
5. 换用新版随附 Brick 时，同步改名并保留原值。将 `config.toml` 和资源定义中的 `features.suite.*` 改为 `features.brick.*`，包括 `${…}` 内的派生引用。按新版 `setup.toml` 更新依赖键、原生 JSON 的 `command` 和本机入口覆盖。例如，`${environment.features.ok-use.python}` 改为 `${environment.features.brick.ok-use.python}`，覆盖表改为 `[environment.features.brick.ok-use.python.executable]`。若新旧键都存在，先核对并合并赋值，不要重复定义。不要改动产品的两个 Task 键或无关的第三方键。
6. 核对每项依赖键和配置键，确认旧说明中需要的内容已经保留。把旧 Suite 的两个配置文件移到定义目录外的备份中。不要替换或清空 `config.toml`。返回[升级步骤](#升级并保留数据)继续更新产品文件。
