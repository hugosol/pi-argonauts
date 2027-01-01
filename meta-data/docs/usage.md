# 使用说明

> **角色入口现状**：pi/omp 的 chief 与 manager Task 及其启动入口已退役；chief 与 Map 管理者只由 pi-durable 提供，节点仍由 pi/omp 执行。本页涉及旧 pi/omp chief/manager、`manager-chat`、`/api/workflow/manager/*` 或 `/api/workflow/runs*` 的段落属于历史参考，不再作为当前执行入口。

本文描述当前实现。connect-argo 的 session 身份、fork 分组和输入就绪新契约见 [ADR 0022](../../docs/adr/0022-session-identity-and-fork-groups.md)，已接受但尚未实现；不能将下文的旧重连、切换规则当作新方案。pi-durable 行为不变。

## 自动化调用主界面接口

本机回环也要认证。登录后在 **安全** 页面为每个自动化程序单独签发具名的主界面 API Token。完整值只显示一次，不自动过期；不再使用或可能泄露时在该页撤销。退出浏览器不会撤销它。它能调用普通业务接口，不能管理安全设置、创建登录链接或代替 Agent 本次接入凭据。

独立脚本由秘密管理工具仅向本次进程注入 `PI_ARGONAUTS_API_TOKEN`，读取值后在 HTTP 客户端中设置 `Authorization: Bearer <token>`。只发给核对过的本实例地址，本机使用 `http://127.0.0.1:<端口>`，禁用代理和重定向。不要把凭据放进 URL、命令行、日志、仓库、任务提示词或交接材料，也不要在系统、启动后端或 Agent 的父进程中设置该环境变量。收到 HTTP 401 时检查实例和凭据，不自动重投写入。

本文中的“公开接口”指对外约定的接口，不代表免认证。Agent 调查或保存配置只能使用本次已授权且不向模型暴露凭据的工具。没有该工具时，说明需要核实的内容，请用户通过已登录页面或独立自动化程序完成操作并提供必要结果，不索取凭据、不自行查找令牌文件。

## 本机根目录与解析规则

- 各根可指向不同磁盘上的绝对目录，也可引用其他根，例如 `data = '${core.roots.project}/.data'`。`${core.roots.name}` 只允许作为路径开头，后接可选的 `/相对位置`；不展开环境变量或提示词。根未定义、循环引用、空路径、非法表达式或指定根文件缺失，都会明确失败。
- 普通相对路径以声明它的配置文件目录为基准。根相对根文件，服务配置路径相对服务 TOML，Task 扩展 `entrypoint` 相对选项目录 TOML。扩展路径交给 agent 前转为绝对路径，不受启动 cwd 或 Agent Dock 影响。
- 服务启动时解析根快照。改根或服务路径后重启。Task 选项目录按使用时重新读取，但仍使用本次启动的根快照。
- 裸程序名（如 `herdr`）从 `PATH` 查找；显式程序路径按声明文件解析。Git、Windows 工具和语言服务由本机环境提供。`codebase-memory-mcp` Brick 用 `${environment.features.brick.codebase-memory-mcp}` 选用程序，默认指向 `${features.brick.mcp.codebase_memory_mcp}/codebase-memory-mcp.exe`。若项目另有原生 `.omp/mcp.json`，它可按 OMP 原生优先级覆盖同名定义，不经过 Pi-Argonauts 的根解析。

## 提示词配置引用

提示词词典已合并为提示词配置引用，不再使用独立文件。服务启动时合并 `pi-argonauts.toml` 与 `local_file` 指定的本机 TOML，程序和提示词共用这份已加载配置。项目路径直接引用 `${core.roots.project}`，仅供提示词使用的参考文字可写在本机文件的 `[core.values]`。`${core.values.api_url}` 由服务按实际监听地址和端口提供，不要手填。提示词引用不设置 Dock 执行目录，也不修改 Toolkit 扩展的连接配置。不要写入不应暴露给 agent 的密钥。

- Task 固定 prompt、Behavior 的 `when`、`description`、`input_rule`、`output_rule`、Map 的 `description` 和 node 的 `input_message` 保存 `${key}` 原文。引用已加载配置中的标量键，仅替换一次，不递归解释替换值。`$${key}` 输出字面量 `${key}`；临时输入、Run 本次要求、报告和 agent 产物不替换。修改配置后须重启。
- agent 直接读定义仍会看到标签。只有替换前的 Task 固定 prompt 含未转义、完整闭合的 `${key}` 时，系统发起的 Agent（含流程派发）才收到配置读取说明，通过[已授权的调用方](#自动化调用主界面接口)用 `GET /api/config` 查询已加载值，不重新读取磁盘文件来猜测生效值。其他消息段、替换值、转义或未闭合标签不触发说明。系统不会改写原定义或自动注入 Behavior 能力摘要。
- 引用暂缺键时允许保存定义。发送时遇到未知标签、不可引用的表或数组会报告字段和标签并停止发送，不猜值。首次启动缺少本机文件时，服务按声明补缺。未填写的对话目录不影响无关功能。

## 定义数据与运行数据

Task、Behavior、Map、[Suite 包](#suite-管理与权威定义)和 [Feature Brick](#brick-定义) 是可复用的定义。页面与手工编辑都写入这些定义，可按需纳入 Git；系统不自动提交。本机路径、固定指令和业务内容未必适合公开。以下为默认值，路径以服务配置文件目录为基准；交付配置用命名根表达同一布局，修改配置后重启。

```toml
[tasks]
storage_file = 'meta-data/tasks.json'
metadata_file = 'meta-data/task-options.toml'

[scheduler]
map_directory = 'meta-data/workflow-maps'
behavior_directory = 'meta-data/behaviors'
```

Run、Agent 历史和 Dock 登记是本机运行数据，默认在 `.data`。Map 保存[稳定 Dock ID 与默认文件路径](#跨-server-使用-dock-与定义)，由执行 server 的本机登记解析。程序路径与提示词引用共用配置，Dock 绑定独立保存；共享定义不意味着同步文件或迁移历史。

## Agent 显示编号与身份

用 Task 发起 Pi 或 OMP 会话时，填写快捷标题则名称为 `[快捷标题] Dock ID 末段`，留空则为 `[Task 名称] Dock ID 末段 · 显示编号`。例如，在 `myhub/pi-argonauts` 用「审查」发起 Agent，填写「登录模块」时显示 `[登录模块] pi-argonauts`，留空时显示 `[审查] pi-argonauts · a7f3c2`。新建的 Herdr Tab 和 Agent 历史分组都使用发起名称。

Console 新对话按用途命名。普通对话为 `Agent · a7f3c2`，chief 为 `Chief · 1ec9ca`，独立发起的 Map 管理者使用 Map 名称，例如 `创建Behavior-V2 · 8b2d41`。会话树中的节点和子 Map 沿用原名。

在 Console 手动发起普通对话、chief 或直接发起 Map 时，快捷标题只替换末尾的编号。例如 `创建Behavior-V2 · 登录模块`。在 **Console** 历史中可按快捷标题搜索。恢复会话或修改 Map 名称不会改变已有的发起名称。chief 委派 Map 和自动发起不设快捷标题。六位小写十六进制显示编号不保证递增或全局唯一，不用于查询、关联或消息投递。

通过 `POST /api/agents` 发起时，将预览返回的 `agentNo` 原样提交，确保显示名称与预览一致。`POST /api/agents` 和 `GET /api/agents/{launchId}` 的响应都用 `launchId` 标识本次发起。用它查询进度，不要把它当作 `agentId`。`agentId` 标识持久的 Agent，供历史、chief 和 Run 关联使用。Resume 和消息投递仍针对具体 Session。

已有的发起名称、历史身份和原生会话记录不重写。

## 本机 AgentHost 选择

首次启动后，两版都修改 `pi-argonauts.toml` 旁的 `config.toml`。发布版预选 Direct，源码版预选 App。未配置终端宿主时默认使用 Direct。`agent-host` 目录位于 `core.roots.project` 下，未设置该路径根时放在主配置文件旁。Direct 为 Pi 和 OMP 打开独立的 Windows 交互终端，无需 Herdr。退出面板不会关闭这些终端。Direct 不提供窗口定位或自动关闭。

Direct 使用公共的 `core.node` 依赖，默认从服务的 `PATH` 查找 `node`。通过 npm 全局安装所用的 `@earendil-works/pi-coding-agent` 或 `@oh-my-pi/pi-coding-agent`，将安装前缀加入 PATH；也支持公共 Node 所在目录下的 `node_modules`。OMP 还需要 PATH 中的 `bun.exe` 或 npm 全局安装的 Bun。服务启动时使用的环境需能找到这些程序。仅使用可信的绝对 PATH 目录。

要同时指定公共 Node 和宿主，在 `config.toml` 中按下例填写。入口覆盖只写 `type` 和对应字段。要改用 `PATH` 中的命令，将下例的 `type` 和 `entry` 两行替换成 `type = 'command'` 和 `command = 'node-dev'`，不要保留 `entry`。

```toml
[environment.core.node.executable]
type = 'file'
entry = 'D:/Tools/nodejs/node.exe'

[core.agent_host]
active = 'local'

[core.agent_host.implementations.local]
entry = './hosts/local.mts'
config = { profile = 'work' }
```

使用支持原生 TypeScript 类型擦除的 Node.js。运行时不锁定补丁版本。低于 `toolchain.node.minimum_version` 时服务会警告并继续尝试运行，缺少所需能力时按报错升级。每个实现独立声明 `entry` 与可选的私有 `config` 表。入口默认导出带 `launch(request, config)` 的对象，可提供 `validateConfig(config)` 在启动时检查配置，拒绝时抛出异常或返回 `false`。`request` 包含 `harness`、`args`、`env`、`cwd` 和 `title`；返回的 `effect` 区分 `started`、`not_started` 与 `unknown`。启动回执不等于会话已接入。

服务监听前只加载 `active` 指定的实现，后续发起复用同一个 Worker；修改配置后需重启。选中项无效时服务拒绝启动，不自动改用其他实现。**仅加载可信本机代码**：Worker 以服务账户运行，不是安全沙箱。使用 AgentHost 不需要 pi-durable 的认证文件或数据目录。

### 编写仅启动的 AgentHost

发布版在 `agent-host/` 中另建 `local.mts`，将上述 `entry` 改为 `./agent-host/local.mts`。不要修改会被升级包覆盖的 `herdr-app/`、`herdr-tui/`、`direct/` 和 `seams.d.mts`。SDK 和类型声明分别是 `lib/agent-host-sdk.mjs` 和 `lib/agent-host-sdk.d.mts`。下面的示例只接受 Pi，请换成实际安装的 CLI 入口绝对路径。修改后重启服务，无需重建后端。

```ts
import { defineAgentHost, launchInTerminal } from '../lib/agent-host-sdk.mjs';

export default defineAgentHost({
    launch(request) {
        if (request.harness !== 'pi') return { effect: 'not_started' };
        return launchInTerminal(request, process.execPath, ['D:/tools/pi/dist/bundle/cli.js']);
    },
});
```

新发起和恢复都调用 `launch`，不要自行追加恢复参数。将收到的 `request` 原样交给 `launchInTerminal` 并直接返回它的结果。后端在独立 Windows 控制台运行绝对路径程序，在前置参数后逐项追加 `args`，继承环境并覆盖 `env`，使用 `cwd` 和 `title`。不要拼 shell 字符串或使用 `.cmd` 包装；启动的程序本身应当是运行 agent 的进程。无需提供 Target、定位、关闭、消息投递或接入核验。启动成功与原生会话已接入是两件事。

源码版保留 `agent-host/` 下的 [SDK](../../agent-host/sdk.mjs)、[类型声明](../../agent-host/sdk.d.mts) 和 `examples/`。例如选用 [terminal.mts](../../agent-host/examples/terminal.mts) 时，设置 `entry = './agent-host/examples/terminal.mts'`，沿用示例中的 `../sdk.mjs` 导入。该示例假设 Pi 安装在公共 Node 的全局 `node_modules`。以下示例链接指向源码仓库，发布版不包含 `examples/`。

- 建议用 `.mts`。也可像 [discover.ts](../../agent-host/examples/discover.ts) 一样放在声明 `"type": "module"` 的目录中。类型只用 `import type` 引入，不使用需要生成代码的 TS 语法。Node 擦除类型并不检查类型，服务启动时会检查真实默认导出和操作；私有配置可用 `validateConfig` 校验。
- `runCommand(程序, 参数数组, 选项)` 返回标准输出原文；`runJson` 另行解析 JSON。均不经过 shell，非零退出或超时会拒绝，选项包括 `cwd`、`env` 和毫秒 `timeout`。发现示例用本机 npm 查询 Pi 的安装入口。
- [client.js](../../agent-host/examples/client.js) 示范使用自有客户端。将 `config.port` 设为受信任的本机启动服务端口。该服务接收 `POST /launch` 的五项请求，按 `harness` 选择程序，透传参数、环境、目录及标题，创建独立进程并返回 `{"pid":数字}`。只将本次启动服务实际创建的 Harness 进程 PID 交给 `startedProcess`，不能用会话自报值、旧 PID 或外层启动器 PID 代替。后端独立持有和核对进程句柄，再确认原生身份与接入。请求和环境不得记录或转发到不受信任的地址。
- 确定没有启动时可返回 `{ effect: 'not_started' }`；回执丢失时返回 `{ effect: 'unknown' }`，不要自动重试。仅返回 `started` 不提供进程证明，不能完成受管接入。

### Worker 中断与可选控制

Worker 意外退出、通信中断或请求超时后，当前操作不会自动重放。下次明确发起启动、定位或关闭时，后端使用本次选中的入口和配置按需重建。**每次后端运行最多重建 3 次**，初始化失败也消耗一次，成功不会归零。耗尽后会提示「AgentHost Worker 重建预算已耗尽」，检查入口和配置后再重启后端。不要因为回执丢失就再次启动或关闭；先核对原进程。已有接入的状态上报和直接 HTTP 投递不经过 Worker。

宿主可在启动结果中附加私有 `target`（非空 JSON 数据）。需要分步启动时，使用 `launch(request, config, bind)` 的第三个参数：先 `bind({target})`，取得可信的本次新进程后再 `bind({pid})`，也可一次绑定两项。首次绑定固定；仅有目标、不确定的回执或会话自报的 PID 不能证明进程归属。只有明确知道前台启动器承载实际 agent 时才可随 `pid` 声明 `allowDescendants: true`，后端还会核验进程关系。

实现可以选择提供 `focus(target, config, {pid})` 或 `close(target, config, {pid})`。`pid` 是启动时已核验的前台进程。不要依赖上一次调用的内存对象；每次都应重新读取宿主状态，核对实例、目标、进程归属及操作范围。目标已替换、归属不明或关闭会影响相邻工作时，返回 `false`，不执行操作。只有确认成功才返回 `true`；结果未知时抛出异常。关闭回执本身不证明进程退出。

私有目标仅在本次服务中保留，不进入历史。原生身份切换须重新登记并确认新凭据。后端重启后不接管旧目标，不恢复登记、输入端口、凭据或当前业务授权；历史仍可读取，明确 Resume 会另行启动。

## pi-durable 的本机认证

裸连 Agent 使用公共 Node.js 入口和 `[core.agent.pi-durable]` 的 `auth_file`，原生对话保存在 `core.roots.data` 下的 `pi-durable-native/`。Console 历史目录与普通 Agent 共用 `pi-argonauts.db`。模型服务登录不要求安装 Pi CLI。要指定 Node.js，在 `config.toml` 中按[上例](#本机-agenthost-选择)覆盖入口。路径遵循上文的本机 TOML 覆盖、相对路径和 `${core.roots.*}` 引用规则。发布版已含 `lib/pi-durable.mjs`，无需为它安装 npm 依赖。源码版按[构建与运行](../../README.cn.md#构建与运行)生成 `pi-durable/dist/cli.mjs`。构建和测试以 `pi-argonauts.toml` 的 `toolchain.node.version` 为基准，两种布局的运行时均遵循[公共 Node.js 版本策略](#本机-agenthost-选择)。

在本机展开主导航，打开 **Login**。远程浏览器只能查看脱敏状态。**Security** 管理浏览器访问，不管理模型凭据。

- 新安装默认自管（`auth_mode = "managed"`）。选择服务商，输入 API Key 原文或登录 Codex 订阅。不同服务商可以同时登录，同一服务商重新登录会替换原凭据。保存 API Key 不验证可用性，主动测试连接会向所选模型发起可能计费的请求。
- 升级默认借用（`auth_mode = "borrowed"`），保留已有 `auth_file`。请在 Pi 中登录或退出。没有配置 Pi 目录时，可以切换为自管。
- 切换模式需重启服务，不搬移凭据。切回借用时恢复原路径。自管路径固定为 `${core.roots.data}/pi-durable/auth.json`。自定义 `models.json` 与当前凭据文件放在同一目录。不要将密钥写入 TOML 或分享凭据文件。

如果 Codex 已完成浏览器授权但 Login 仍在等待，请复制地址栏中以 `http://localhost:1455/auth/callback` 开头的完整网址，包含问号后的内容。即使浏览器显示无法访问，也可以复制。返回本次授权窗口粘贴提交，不要分享该网址。

普通 Agent、chief 和 Map 管理者都可自动刷新订阅，服务需能更新该文件并在同一目录取得锁。登录、更换和移除凭据从下一次模型请求生效，不中断已发出的请求。遇到凭据错误可点 **前往 Login**，修复后自行重试。

缺少所选 provider 的凭据时不会启动 Agent；已初始化的 Agent 也可能在某次请求中遇到 provider 拒绝凭据或 OAuth 刷新失败。已接收用户输入不表示模型已回答。失败不会切换到其他 provider、用模拟回答替代，或把凭据写进页面错误。受控检查验证了 OpenAI-compatible Completions、Radius OAuth 刷新及实际 token 轮换；这不确认真实账号或其模型可用。

## Trigger 页面

在主界面第二组打开 **Trigger**。每条规则只有一个触发条件和一个动作。服务启动时只能调用 Behavior；定时或单次触发时也可以[向当前 chief 发送消息](#trigger-消息动作)。新安装没有预设规则。

列表按服务启动、定时触发、单次触发、配置无效分组，包括停用项。未命名的规则显示规则 ID。点击规则查看条件和动作，复制规则 ID，或直接切换启停状态。开关立即保存，失败时保留原状态。单次触发的「已过期」只表示指定时刻已过，不代表执行过。

详情优先用自然语言说明周期并显示时区，无法翻译时显示 Cron 原文。调用 Behavior 时，先核对 **Behavior 名称、类型和实际执行目标**，再展开 **详细发起配置** 查看参数和文件绑定。长文本可以展开、复制。详情不显示执行结果，执行情况见[后端日志和会话](#查看执行结果)。无效规则只标记「配置无效」，不展示原因或原始 JSON，可删除后重建。

### 新增和编辑规则

1. 点击 **新增 Trigger** 或打开已有规则并点击 **编辑规则**。按需填写名称，例如“启动 Chief”。新规则自动生成 ID，默认停用；改名不改变 ID。
2. 选择触发条件。启动时无需填写时间。定时触发可用自然语言选项设置周期，如每天 09:00，也可以手动输入[五字段 Cron 表达式](#trigger-定时规则)。新建时预填浏览器时区，请核对。单次触发用日期和时间选择器指定时刻。
3. 选择动作。发消息只填正文。调用 Behavior 时先选类型，再从分组列表选择 Behavior，在同一表单填写下列配置。
4. 核对启停状态，点击 **保存规则**。后端一次校验并保存整条规则，更新调度但不立即执行。无需单独确认发起配置。校验失败时保留草稿并提示错误。若其他页面或外部程序已修改文件，需刷新后重新编辑。取消编辑会丢弃草稿。

| Behavior 类型 | 常用配置 | 高级配置 |
| --- | --- | --- |
| [Task](#启动时发起普通对话) | 核对目标和 Harness，选择 Dock、**启动并发送** 或 **仅启动**，填写初始输入 | Harness、模型、思考级别、固定指示；Pi 和 OMP 还可选 Suite 和初始 Skill |
| [Map](#trigger-发起-map-run) | 本次要求、公开文件和文本输入 | 管理者 Task、管理者 Dock |
| [脚本](#trigger-调用脚本) | 核对脚本路径，选择 Dock，填写输入和文件绑定 | 无 |

填写文件相对路径后，还要选择该文件的 Dock。它可以和执行位置不同。保存时若缺少工作位置或文件 Dock，焦点会回到待补的字段，已填路径和输入保留。Map 中未填路径的文件项不写入快照。

**更换 Behavior 不必先重置。** 直接换选 Behavior 会按新目标重新预填，切换类型会清空原选择和配置。要为同一个 Behavior 重新取默认值，点击 **重置动作**，再选择该 Behavior。原有输入和文件绑定也会被清除，保存前请重新核对。

### 规则保存的内容

调用 Behavior 的规则保留 Behavior ID，并把实际执行目标和发起参数（包括输入）一起保存为发起配置快照。再次编辑时回填保存值。改名、修改触发时间或切换启停不会更新快照。关联的 Behavior 必须存在，[仍被引用的 Behavior 不能删除](scheduler.md#安全删除与并发)，停用规则也不解除引用。

例如，规则原来用 Behavior 调用 Task A。即使后来把该 Behavior 改绑到 Task B 或改为脚本，规则仍调用 A，使用原先保存的 Dock、模型和输入。仅在 [Cutover](#cutover-全局模型切换) 开启时，本次执行的模型与思考级别由 Cutover 指定，编辑规则时仍显示快照值。要改用新目标，重置动作、重选 Behavior 并保存。快照只固定引用和发起参数，不复制 Task、Map、Suite、脚本、Dock 目录或文件的内容。执行时仍要读取对应资源；资源缺失时不会改用 Behavior 的新目标或默认 Dock。

要删除规则，打开详情，点击**删除规则**。核对名称和 ID 后确认。删除成功后，后端不再调度该规则，已经发起的执行会继续。若其余规则未通过校验，后端不会删除规则。

直接修改文件后，点击**重新加载规则**。后端不监听文件变化。任一规则校验失败，后端继续使用重载前的规则。打开页面、刷新或查看详情不执行或重载规则。保存和重载都不重放启动动作，不补跑错过的时刻，也不终止已发起的执行。

## 后端启动 Trigger

后端每次正常初始化时，对每条已启用的 `startup` 规则调用一次 Behavior，不需要浏览器。重启后重新发起，不恢复旧 Agent。若不希望下次启动时执行，先停用规则。所有触发条件都只尝试一次；失败或结果未知时不重试、不改用其他动作，也不阻止其他规则或下一次触发。

在服务 TOML 所在目录的 `meta-data/triggers.json` 中保存 JSON 数组。文件不存在时没有规则。每条规则必须包含 `id`、`enabled`、`condition` 和 `action`。可选字段 `name` 是显示名称，类型为字符串。不接受其他字段。`id` 必须唯一，只用 ASCII 字母、数字、`.`、`_` 或 `-`。非法规则不执行，后端在标准错误中报告原因。旧规则的处理见[升级并保留数据](../../docs/GETTING-STARTED.md#升级并保留数据)。

`call_behavior` 动作只含 `type`、`behavior_id` 和 `snapshot`。`behavior_id` 填 Behavior ID，不填 Task ID。每份 `snapshot` 必须包含类型 `type`、已登记的工作位置 `dock_id`、字符串 `input`、文件列表 `file_inputs`，以及该类型的专有字段。无输入时分别写 `""` 和 `[]`。每个文件使用唯一的 `id`（字符规则与规则 ID 相同）、`dock_id` 和相对路径 `path`。不能省略快照让后端按当前 Behavior 或 Task 补全。

### 启动时发起普通对话

先准备一个 Task 型 Behavior。例如，下面的 `meta-data/behaviors/review-worker.json` 引用自带的普通 Task `pi-durable-test`：

```json
{
	"id": "review-worker",
	"name": "启动检查",
	"when": "",
	"description": "",
	"input_rule": "",
	"output_rule": "",
	"task_id": "pi-durable-test"
}
```

以下规则在已登记的 `review-worktree` Dock 中启动一个普通 pi-durable 对话。将模型和思考级别换成本机可用的选项，按[本机认证](#pi-durable-的本机认证)配置凭据。启动后在 **Console** 查看对话。

```json
[
	{
		"id": "startup-review",
		"name": "启动检查对话",
		"enabled": true,
		"condition": { "type": "startup" },
		"action": {
			"type": "call_behavior",
			"behavior_id": "review-worker",
			"snapshot": {
				"type": "task",
				"task_id": "pi-durable-test",
				"dock_id": "review-worktree",
				"input": "根据 brief 完成启动检查。",
				"file_inputs": [{ "id": "brief", "dock_id": "review-worktree", "path": "docs/brief.md" }],
				"launch": {
					"harness": "pi-durable",
					"model": "gpt-6-luna",
					"thinking": "high",
					"prompt": "只读检查，不修改文件。",
					"sendInitialMessage": false
				}
			}
		}
	}
]
```

- **仅启动**。示例中的 `sendInitialMessage: false` 让会话加载环境、登记历史并等待输入。不提交固定指示、本次输入或初始 Skill，不读取消息材料，也不发送空消息。保存的指示和文件绑定仍可在编辑时使用。
- **启动并发送**。省略 `sendInitialMessage` 时默认发送。有初始指示时，后端将固定指示、本次输入原文与文件地址合并为一次提交。Pi 和 OMP 还可使用初始 Skill。没有初始指示时会话等待输入。恢复时不重放。

发送时按各文件的 Dock 和相对路径校验文件，只附地址，不把文件内容拼入正文。

### 启动时发起 chief 对话

将 Behavior 的 `task_id` 设为 pi-durable chief Task 的 ID，例如 `durable-chief-bot`，再在 Trigger 中选择该 Behavior。手写时也要把上例的 `snapshot.task_id` 设为这个 ID，并填写对应的 `launch`。服务还需要[原生 workflow 模块](../../docs/usage.md#console-中的-chief-与-map-编排)。仅启动的 chief 也占用[当前 chief](#当前-chief-的后端权威)身份。已有当前 chief，或 chief 正在发起或恢复时，后端拒绝本次发起，不替换现有 chief，也不向它转发本次输入。

### Task 类型与发起配置快照

`task` 快照必填 `task_id` 和 `launch`。后端按快照指向的 Task 的 `taskType` 判断用途。pi-durable 支持普通（`normal`）和需求分流者（`chief`）两种 Task。Pi 和 OMP 只支持普通 Task。流程管理者（`manager`）只通过 [Map 型 Behavior](#trigger-发起-map-run)发起。

`launch` 包含 `harness`、`model`、`thinking`、`prompt` 和可选布尔值 `sendInitialMessage`。Pi 和 OMP 另填 `suite` 和 `skill`，不选时填 `null`。pi-durable 不填这两项。角色和 Herdr 展示位置不写入 `launch`。这些选项不改写来源 Task。

### 查看执行结果

后端日志按规则 ID、条件和目标记录执行结果、原因及相关 ID。发起动作的 `launch_effect` 为 `Started` 只表示宿主已启动，不代表初始指示已送达或业务已完成。`Unknown` 不表示未启动。结果不明时，先核对原会话和历史，再决定是否另行发起。

Pi 和 OMP 的 `launch` 是发起 ID，用 `GET /api/agents/{launchId}` 查看进度。pi-durable 对话在 **Console** 中查看，也可按 Agent ID 读取 `GET /api/agents/console/{id}`。

## Trigger 发起 Map Run

`map` 快照必须用 `map_file` 指定 Map 文件名、`manager_task_id` 指定 pi-durable 管理者 Task、`dock_id` 指定管理者工作位置。假设 `review-flow` 绑定的 `review.json` 使用 [scheduler 示例](scheduler.md#定义职责与唯一格式)中的公开输入，动作如下：

```json
{
  "type": "call_behavior",
  "behavior_id": "review-flow",
  "snapshot": {
    "type": "map",
    "map_file": "review.json",
    "manager_task_id": "review-manager",
    "dock_id": "default/review",
    "input": "只检查第二章。",
    "file_inputs": [{"id":"brief", "dock_id":"review-materials", "path":"brief.md"}],
    "parameters": {"priorities":"核对表格中的金额"}
  }
}
```

`input` 是本次要求，不是节点的 `input_message`。按 Map 公开输入名填写各项。`file_inputs` 在每项指定的 Dock 下解析相对文件路径。`parameters` 的每个值是一段原文，不接受嵌套对象。未提供和填写空文本不同。无文件时使用 `[]`，没有文本输入时省略 `parameters`。编辑和保存只更新规则。触发时重新检查实际定义，正式接受后才生成文本文件。需要补交材料时见[管理者输入准备](workflow-runtime.md#管理者输入准备)。

服务须配置可加载的 pi-durable 原生 workflow 模块，不回退到 Pi 或 OMP。发起沿用管理者的固定指示，模型与思考级别优先使用已开启的 [Cutover](#cutover-全局模型切换)，否则沿用管理者 Task。发起不改变 Map 或 Task 定义。

旧 `/api/workflow/runs*` 管理者详情已退役；当前 Map 由 pi-durable 原生流程执行，发起结果从 `/api/agents/console/{id}` 读取。日志中的发起成功不代表业务已经完成；启动或投递结果未知时不能当作未发生。

## Trigger 调用脚本

`script` 快照的 `script` 必填，使用相对于脚本目录的 `.ts` 路径，不写绝对路径。例如，准备好只检查工作目录、无需输入的 `meta-data/scripts/check-worktree.ts` 和对应 Behavior 后，使用以下动作：

```json
{
  "type": "call_behavior",
  "behavior_id": "check-worktree",
  "snapshot": {
    "type": "script",
    "script": "check-worktree.ts",
    "dock_id": "review-worktree",
    "input": "",
    "file_inputs": []
  }
}
```

触发时用 Bun 运行该路径下的当前脚本。只使用可信代码，详见[动态 TypeScript 脚本](#动态-typescript-脚本)。

## Trigger 定时规则

把 `condition` 换成以下任一形式。动作可以是上述任一种 Behavior 调用，也可以是[消息动作](#trigger-消息动作)：

```json
{ "type": "once", "at": "2030-06-03T09:30:00+08:00" }
```

```json
{ "type": "cron", "expression": "0 9 * * *", "time_zone": "Asia/Shanghai" }
```

一次性规则的 `at` 使用带 UTC `Z` 或数字偏移的 RFC 3339 时间，只安排未来的绝对时刻；启动时已经过期的规则不会执行。定时规则由后端运行，不需要连接浏览器。cron 使用 [Croner](https://github.com/Hexagon/croner-rust) 的五字段语法，字段按「分钟 小时 日 月 星期」排列，分钟精度，不接受秒字段、年字段或 `@daily` 等简写。可使用 `*`、逗号列表、连字符范围和 `/` 步长；月份与星期接受英文三字母缩写。星期日可写成 `0` 或 `7`；同时限制日期与星期时，默认任一匹配即可（Croner 的其他五字段扩展见其文档）。

时区必须显式填写 IANA 名称，例如 `Asia/Shanghai` 或 `UTC`；不使用系统默认时区，也不接受 `+08:00` 这类固定偏移代替时区名。例如 `0 9 * * *` 配合 `Asia/Shanghai` 表示当地每天 09:00，即当天 01:00 UTC。错过的时刻不补跑，同一规则不会因重复观察或时钟回拨再次发出同一绝对时刻的信号。前一轮 Behavior 尚未结束时，下一个独立到期点仍会调用 Behavior；Behavior 自身仍可拒绝重叠，Trigger 不自动重试。定时动作诊断的 `scheduled_for` 是计划的 UTC 时刻。普通定时器唤醒可能有延迟；不保证零延迟，也不提供自定义迟到窗口或夏令时专项保证。

## Trigger 消息动作

只有定时和单次触发能发送消息。动作只含 `type` 和 `input`，不填 `target`。例如，每个工作日早上提醒当前 chief：

```json
{
  "id": "weekday-reminder",
  "enabled": true,
  "condition": { "type": "cron", "expression": "0 9 * * MON-FRI", "time_zone": "Asia/Shanghai" },
  "action": { "type": "send_message", "input": "请列出今天需要我确认的事项。" }
}
```

接收者是**触发时的当前 chief**，不是保存规则时的会话。后端通过 pi-durable 提交 `input` 原文，保留首尾空白与换行，不拼接 Task 指示。确认接纳不代表已读或业务完成，结果不确定也不表示未投递。

后端重启会清空当前 chief 身份。若触发时还没有当前 chief，发送失败，不创建或恢复会话，不转发给其他 Agent，也不在 chief 就绪后补发。若要在启动时新建对话，使用[调用 Behavior](#启动时发起-chief-对话)。

## 动态 TypeScript 脚本

脚本型 Behavior 使用 `core.bun` 指定的 Bun，默认从服务的 PATH 查找。服务不下载、不安装、不捆绑运行时。脚本放在配置 Behavior 目录的同级 scripts 目录，默认是 meta-data/scripts。用户手工编辑文件和 Behavior 的 script 字段，不新增脚本管理 UI。

例如，把下面的脚本保存为 `meta-data/scripts/export-result.ts`。它按节点本地名打开输入文件，把检查结果写到本次执行的材料目录，不覆盖原稿：

```ts
export default async function (context) {
  const source = context.inputs.find(file => file.id === "draft");
  if (!source) return { status: "failure" };
  const text = await context.host("read_text", { path: source.path });
  const result = await context.host("material", {
    id: "result",
    document: { empty: text.length === 0 }
  });
  return { status: "success", outputs: [result] };
}
```

Behavior 绑定 `"script":"export-result.ts"`。Map 声明 `document` 和 `inspection` 两个变量。公开文件输入为 `document` 提供原稿。节点设置 `"inputs":{"draft":"document"}` 和 `"outputs":{"result":"inspection"}`。脚本只接触本地形参名，不需要变量名或来源节点。

默认导出函数可同步或异步返回。最小结果为 `{status:"success"}` 或 `{status:"failure"}`。有成果时返回 `outputs:[{id,path}]`，地址为本机绝对路径。宿主检查脚本正常退出、结果格式、名称无重复且均已声明、文件可读。成功必须交齐所有约定文件，缺交按 `missing-output` 处理，不追问或自动重跑。失败记录不代表撤销了业务写入。合法成功成果也只是候选，要等管理者 `complete` 后才可供下游使用。

context 提供 runId、executionId、Dock（节点工作目录）、input（节点的 `input_message`）、inputs（已按本地名解析的文件地址，文本输入也是文件）、outputRule（本地成果名组成的 `{id}` 数组）、outputDirectory（本次 Run/execution 的材料目录）和 serviceUrl（当前 Pi-Argonauts 的 HTTP origin，无末尾斜杠）。serviceUrl 固定使用 `http://127.0.0.1:<实际监听端口>`。它不是新增配置项，不读取提示词词典或请求 Host，也不从执行 Dock 寻找配置。`register-dock.ts` 使用此地址登记和读回 Dock，并在结果材料中记录同一 service_url。输入绑定冻结不等于文件内容冻结。每次派发新建 Bun 进程，入口源码按接受时读取的内容执行；相对 import 仍从脚本原目录解析，依赖文件不作历史快照。修改用于之后的派发，不提供恢复旧脚本进程。

在 Map 中使用 `register-dock.ts` 前，请按[自动化调用主界面接口](#自动化调用主界面接口)单独签发一个 Token。用运行后端的 Windows 账户在 `%LOCALAPPDATA%\pi-argonauts\register-dock\` 下创建 `<实际监听端口>.token`，例如 `18787.token`。以 UTF-8 保存一行完整 Token，不加 `Bearer ` 前缀。目录和文件只允许该账户访问，不使用链接，不放进 Dock、项目或 Agent 工作目录。同一系统账户下运行的程序仍可能读取文件，只运行可信脚本与扩展。更换端口或实例时移除旧文件，核对新实例后重新配置。脚本每次派发读取当前端口对应文件，不继承环境变量中的凭据；文件缺失、不可读或凭据无效时登记失败。仅在独立调用该脚本（不带 `executionId`）时才使用 `PI_ARGONAUTS_API_TOKEN`。

[Trigger 调用脚本](#trigger-调用脚本)时，快照的 `dock_id` 决定 Bun 的工作目录和 `context.dock`；`context.input` 保留动作原文，`context.inputs` 是本动作命名文件的绝对地址。没有 Agent、Run 或 node：`runId` 为 `null`，`executionId` 标识本次脚本调用，`outputRule` 为空，`outputDirectory` 为工作目录下的 `.trigger/<executionId>`（使用 `host('material', ...)` 时才创建）。脚本可以直接写入实际成果，但无需返回 node 的 `outputs`。后端分别记录启动和后续结果。失败不回滚已产生的效果。Windows 后端退出时，本次脚本及其所属进程不会继续运行；没有终态记录表示结果未知，不表示未执行。

`context.proxy` 是本机配置 `core.server.proxy` 的 URL 字符串，未配置或保留 `/*unset*/` 时为 `null`。显式配置无效时，脚本和 pi-durable 都会报告代理配置错误，不会改为直连。例如在 `[core.server]` 中设置 `proxy = "http://127.0.0.1:10808"`，重启后生效。启用 pi-durable 时只用 HTTP 代理。脚本支持 HTTP CONNECT（`http://`）和 SOCKS5（`socks5://`、`socks5h://`），地址须带 DNS 主机名或 IPv4 地址及端口，不接受 IPv6、认证信息、查询、片段或非根路径。克隆脚本对两种 SOCKS5 URL 都使用代理端 DNS 解析，不采用本地解析。该配置供后端和脚本显式使用，不设置全局代理环境变量，也不自动代理 `serviceUrl` 请求。

当前仅 `github-clone.ts` 将 `context.proxy` 用于 `git clone` 的 SSH 连接。它使用 PATH 或 Git for Windows 安装目录中的 `connect.exe` 建立代理隧道，先读取 SSH 的有效 HostName，保留 `github.com` 或 `ssh.github.com` 及 SSH 配置的端口，兼容 `ssh.github.com:443`。为避免连接工具的本地子网直连规则，其他 HostName（包括数值 IP）在创建目标目录前拒绝。保留现有 SSH 认证和主机信任检查，不修改用户 Git 或 SSH 配置。配置代理后，工具缺失、地址不受支持或连接失败均报告失败，不回退直连；省略配置则保留原有 SSH 行为。克隆后的本地 Git 核验不使用这个代理。 独立调用时也要提供两个命名文件，详见 [GitHub 仓库探索启动输入](workflow-runtime.md#github-仓库探索启动输入)。

脚本是可信代码，不是沙箱：可以使用 Bun 的文件、网络和进程能力，拥有后端账户权限；外部程序和 npm 依赖需预先准备，执行时禁止 Bun 自动安装包。console 日志与结果协议分离。修改 Pi-Argonauts 系统定义应通过 context.host，而不是直接覆盖内部 JSON。

脚本可以调用 `context.host(operation, args)` 访问宿主。调用失败会抛出带 `code` 和 `message` 的错误。

- `read_json({path})` 和 `parse_json({text})` 拒绝重复 JSON 键。`read_text({path})` 严格读取 UTF-8。
- `target` 按唯一的 Task 或 Map 定位读取完整目标。默认生成的 Behavior ID 分别以 `behavior-` 和 `behavior-map-` 开头。
- `behavior_read({id})` 返回 `behavior` 和 `revision`。`behavior_save({id,content,revision})` 检查唯一绑定、活动定义保护和版本。`content` 不含顶层 `id`。创建时 `revision` 为 `null`，修改时使用真实读回值。
- `material({id,document})` 新建 JSON 材料并完整读回。

脚本节点只允许 `auto_approved:true`，`auto_close` 只能为 false，不能指定管理者 Task。宿主在成功校验后记录批准并报告，不创建 Task、Agent、Session 或人工确认。失败不批准，不继承旧尝试的候选文件或批准。

批准与报告不自动完成节点、派发下游或结束 Run，仍需 manager 显式 complete。报告保存或通知失败不撤销真实业务效果及已保存的执行事实，也不自动重投。不要在脚本返回后继续后台写入，返回值应代表本次业务已结束。

## 创建 Behavior

使用[创建 Behavior V2](../workflow-maps/create-behavior-v2/materials.md) 为已有 Task、Map 或 TypeScript 脚本创建 Behavior。提供 `target_type` 和 `target_ref`，从 `created_behavior` 身份文件读取 `behavior_id`。

## Chief 报告保存与通知

chief 直接委派的 Task 使用 **approve_and_report** 一次性交付，普通节点仍用 **approve** 和 **report** 分步交接。升级包同时替换 Pi、OMP 扩展和原生工作流模块。固定扩展入口仍为 `omp-chief-report` 和 `pi-chief-report`。后端按实际委派关系装配，Resume 沿用同一次执行的策略和批准事实。

执行者在工作成功、约定文件齐备时才交付。普通模式通过宿主原生界面批准成果，没有倒计时，不再为发送同一报告另行确认。「派发并自动完成」在交付时自动批准，不在启动时批准。用户拒绝、取消、切换会话或接入失效不会产生批准。工作失败或受阻时，执行者留在原会话等待用户介入，不提交报告。

以下 POST 仅供同机工具调用，均须携带当前接入的 `x-argo-agent-id` 和 `Authorization: Bearer <token>`。请求体中的 `agentId` 必须与当前身份一致。宿主从本次上下文取得执行身份和批准方式，模型不指定这些字段或收件人。

| 路径 | 请求体与结果 |
| --- | --- |
| `/api/chief/delivery/context` | 提交 `agentId`。返回 `executionId`、`autoApproved`、`autoClose`、`approved`、`approvalSource`、`completed`，完成后还返回 `reportId`。 |
| `/api/chief/delivery/approve` | 提交 `agentId`、`executionId` 和与冻结模式一致的 `source`（`manual` 或 `auto`）。批准只对本次执行有效。 |
| `/api/chief/delivery/report` | 提交 `agentId`、`executionId` 和 `body`。已批准且成功报告已保存即完成。相同请求只返回既有交付，不重复通知或关闭；成功后不能改交另一份报告。 |

`body` 包含非空的 `background`、`execution`、`summary`，字符串数组 `deliverables`、`pendingDecisions` 和扩展填写的 `result: "success"`。文件通过 `outputs: [{id, path}]` 提交，必须覆盖本次确认的全部成果名，不接受重名、未声明成果或不可读的本机绝对文件路径。无文件时可省略。批准后报告保存失败，修正后沿用原批准。回执丢失先核实上下文；关闭失败不撤销已保存的交付。

Map 管理者显式 `finish` 时交齐已绑定的公开文件，由原生工作流自动批准并向 chief 返回一次结果，不调用 Task 报告入口。子 Map 交接仍由父管理者验收。

### 独立 Task 的通知与查询

后端先将报告保存至运行目录下的 `session-history.chief-reports.jsonl`，再尝试一次通知当前获授权的 chief。pi-durable chief 使用原生报告接收通道；需要 connect-argo 投递时只允许当前在线的业务接入，不转给同组普通会话，不使用终端输入。没有 chief、接入不可用或通知失败都不撤销报告。响应分别包含 `saved`、`report`、`notification.status`／`reason` 和诊断写入状态；通知状态为 `submitted`（已提交）、`failed`（明确拒绝）、`uncertain`（外部效果不可确认）或 `not-attempted`（未发起通知）。`submitted` 不等于可靠接收、已呈现、用户已读或业务验收。保存失败返回非成功状态、`saved:false` 和 `not-attempted`，不发送通知；HTTP 回执丢失时先查询持久事实，不应再次提交而制造另一份报告。

当前 chief 明确查看原报告时，`notification` 单独显示最近一次记录的通知结果。没有记录时为 `null`；记录损坏时提示结果不确定，仍可查看原报告。提交或人工重发返回的 `diagnostic.recorded=false` 表示本次通知结果未能保存，不影响报告及接收确认。

`GET /api/chief/reports` 返回已存报告，可用 `?agentId=<发送方 Agent 身份>` 过滤。`GET /api/chief/reports/{id}` 读取原报告。发送者可用 `GET /api/tools/chief/reports/{id}` 核实自己的结果。当前单次交付不允许通过旧的 `POST /api/chief/reports` 提交或通过 `/resend` 重发。旧报告和接收记录仍可查询，原有的发送确认不视为成果批准。

### 持久接收、人工重发与查看

以下 POST 只接受同机工具来源，JSON **仅**为 `{ "agentId": "当前调用者的 Agent 身份" }`；未知字段（包括 `body`、`from`、指定收件人）拒绝。原生扩展仍负责绑定真实 Session、向用户取得明确的本次请求／重发内容批准，不能把这些接口当作自然语言同意的替代。

| 操作 | 资格与公开结果 |
| --- | --- |
| `GET /api/chief/reports/{id}/receipt` | 读取 `{received: boolean, receipt: null或记录}`。不存在的报告返回 404；通知 `submitted` 本身不会创建接收记录。 |
| `POST /api/chief/reports/{id}/receive` | 仅当前 `registered` chief 可可靠接收；返回 `{received:true, process:boolean, receipt, report, guidance}`。只有首次持久提交返回 `process:true`；重复／并发调用、更换 chief、回执丢失或后端重启后均返回 `process:false`，不得据此再次触发模型处理／呈现。 |
| `POST /api/chief/reports/{id}/resend` | 仅历史委派的原发送者可在用户明确要求并再次确认后发送。返回 `{saved:true, report, received, receipt, notification, diagnostic, guidance}`；不新建报告或接受替换内容。已经可靠接收则 `received:true`、`notification.status:"not-attempted"`，不再次通知。否则只尝试通知当前 chief；无 chief／失败／不确定仍保留原报告，不补投。 |
| `POST /api/chief/reports/{id}/view` | 当前 chief 在用户明确要求查看时读取原报告；返回 `{report, notification, received, receipt, process:false, guidance}`，不会创建／修改接收记录、自动通知或重新派发业务。未接收的报告也可明确查看，但查看本身不是接收授权。 |

接收记录为 `{reportId, agentId, claimId, at}`，其中 `at` 为 Unix 毫秒；保存在原报告 journal 旁的 `*.chief-reports.receipts.jsonl`，原报告内容不变。认领及去重持久提交与 chief 授权／撤销串行化；旧 chief 失权后不能取得新接收授权。提交前再次核实当前 claim 与接收事实；已经授权并进入外部提交的输入不会被 chief 更换物理撤回，返回值保留真实 `submitted`／`failed`／`uncertain`。

接替者无需记得原委派或等待原 chief 在线。需要理解文件成果时，按报告的 `body.outputs` 中的实际地址读取文件；ID 不一定包含业务含义。报告保存路径而非文件副本，不保证文件之后仍可读。

可靠接收不是模型已呈现、用户已读或业务验收。接收后、呈现前崩溃仍保留接收事实，不自动重播；重复 `receive` 的 `process:false` 不是新呈现授权，人工恢复须由用户在当前 chief 明确要求 `view`。存储不可确认返回非成功状态，不能把失败解释为已获处理授权或安全地重新提交业务报告。

恢复不新增委派、Run 或重放初始输入，同 Task 的其他 Agent 不获得原委派的资格。已成功交付后可以继续原对话，但不能重新交付。

## 页面导航

### 跨 server 使用 Dock 与定义

在每台 server 准备本地目录，再登记相同的稳定 ID。推荐使用 `namespace/name`，无仓库来源时可用 `default/bot-playground`。登记使用 `{ "id": "team/repository", "path": "D:/work/repository" }`。系统不按 Git remote 猜名称或克隆目录。同一 server 上每个 ID 只绑定一个目录，登记和改绑都不能占用其他 Dock 的目录。重复登记时可以定位已有 Dock。父目录和子目录可以分别登记。改绑时按 ID 取消登记再重新登记；不删除目录，只影响新 Run。Map 可在绑定未齐时保存，启动前要补齐，Run 历史不保证可跨 server 恢复。

默认文件使用 Dock 内相对路径。省略 `dock_id` 时使用本次调用的管理者 Dock，不是节点 Dock。文件不自动同步。按 [Map 公开接口](scheduler.md#map-公开输入与输出规则)声明输入、默认值和成果，再按[文件交接约定](workflow-runtime.md#统一文件交接约定)核实实际可读性。另按服务器配置[本机提示词词典](#提示词配置引用)，不要用词典代替 Dock 登记。

### chief 委派独立 Task Agent

在 Console 中，chief 提供本次要求、命名材料和预期文件成果。用户在 **发起 Agent** 中核对并修改本次发起选项。chief 提供的材料须位于其指定的 Dock 内，用户可改用服务端的其他绝对路径。确认后以最终清单校验成功报告。默认操作在交付时由用户批准，选择「派发并自动完成」则自动批准并在交付成功后关闭该 Agent 全部在线、可核验的受管实例。详见 [Console 中的 chief 与 Map 编排](../../docs/usage.md#console-中的-chief-与-map-编排)。

独立的 Task 委派 HTTP 调用约定如下：

1. 当前有效 chief 调用 `POST /api/chief/delegations/preview`，明确提供 `agentId`、`behaviorId`、`dockId`、本次业务 `input`，以及 `materials: [{id, dockId, path}]`；可提供本次文件要求 `outputRule: [{id}]`（工具参数为 `output_rule`）。输出 ID 必须非空且唯一，空规则省略，不是 Behavior 的文字 `output_rule` 或 Task 的静态接口。材料的 `path` 为对应已登记 Dock 内的相对文件路径；即使与执行 Dock 相同，也要显式指定。空业务输入、重复材料 ID、不可读／越界材料、冲突 Behavior、没有 Task 目标或目标非普通 Task 均拒绝。
2. 返回 `previewId`、`expiresAt: null` 与完整 `facts`。等待批准没有时间限制。另以 `facts.businessInputs` 提供本次业务输入。原生确认框显示 Behavior 名称、Task 型、Dock 与实际目录，以及 `businessInputs` 中的 `userInput` 原文、普通材料的原始位置和本次输出要求。业务字段使用英文字段名，嵌套对象缩进、数组逐项、多行文本保留原文。不展示完整定义、固定指示、拼装后的 prompt、内部身份或 HTTP JSON。HTTP 预览不是批准，也不会创建 Herdr Tab。取消或拒绝时不提交启动。
3. 只在批准后调用 `POST /api/chief/delegations`，请求仅含 `{agentId, previewId}`。预览单次消费，不能附带替换业务输入或 `outputRule`。批准的 `outputRule` 随原请求持久保存在委派的 `facts.request`，并给到实际执行 Agent。提交时重新核对 chief 权威及 Behavior／Task、Dock／材料绑定、提示词词典产生的完整文本和模型／扩展选择；批准期间含义发生变化则拒绝并要求重新预览确认，不会执行旧目标或替代工作。预览仅在本次后端进程内有效，重启后须重新确认。
4. `202` 回执和普通发起一样返回 `launchId`，通过 `GET /api/agents/{launchId}` 观察启动。只有 Herdr 就绪、真实原生身份及来源历史／委派关联保存、批准文本投递已确认后才是 `succeeded`；它只表示发起成功，**不表示业务完成**，不等待模型完成业务。失败保留现有阶段、类别、Tab／Pane／agent 与投递结果不确定说明，不自动清理或重试。

`GET /api/chief/delegations/{id}` 读取独立于 chief 上下文保存的委派事实、实际 `agentId` 和`launch` 中最后观察到的发起状态；`GET /api/chief/delegations?agentId=<Agent 身份>` 精确查询发送方关联。委派记录保存在运行目录下的 `session-history.delegations.json` 文件，经过统一文件持久化边界。业务完成情况不由启动回执判断；后端意外中断时最后记录的 `starting` 也不是确定未启动，须核查外部现场，不要重新派发冒充恢复。来源 chief、Behavior、Task、cwd、业务输入、材料及执行 Agent 不依靠 Task 名称推断，不产生父 Run／node／execution。材料只绑定地址，不复制或冻结文件内容；之后更改内容由实际执行者观察。

委派按所选宿主装配 Task 环境；App 不要求 TUI 专用状态扩展。业务输入不预填到启动参数，须等所选终端就绪、实际原生身份与批准目录核对、历史与委派关联保存后才提交。`Resume` 原 Agent 继续使用原关联与既有来源 Task 环境恢复规则，不重放初始业务输入。其他使用相同 Task 发起的 Agent 不获得该关联。当前 chief 已更替时，旧进程即使还在线或握有旧预览，也不能再委派；已经提交外部的输入则不能声称被物理撤回。

### chief 按 Behavior 委派 Map Run

使用 pi-durable 原生 chief 委派，不再通过旧的 HTTP Map 委派接口发起。让 chief 先核实向它开放的 Behavior、目标 Map 的公开输入和交付要求。给出本次要求和管理者 Dock。按公开名分别提供已有文件或文本，不能把多个字段合成一个对象。例如[仓库探索](workflow-runtime.md#github-仓库探索启动输入)分别提供 `github_url` 和 `parent_directory`。

在 **发起 Map** 中核对委派的 Behavior、目标 Map 和交付要求。可修改管理者 Task、管理者 Dock、本次要求和公开输入。点击 **确认发起** 时检查本次采用的定义和输入，批准后保留原始委派和实际配置。结果不明时先核实原请求。管理者可按公开名为缺少的输入补交文件，不能改绑已提供的值。

在 Console 的会话树中打开管理者，查看各节点的输入、报告、批准和交接。`finish` 才交付 Map 已绑定的公开输出。启动成功、管理者空闲或收到报告都不表示已完成。参见[原生编排](../../docs/usage.md#console-中的-chief-与-map-编排)。

### 随包 Task

除 `tasks.storage_file` 指定的根文件外，每个 Suite 包可以带一份 `tasks.json`。两处都使用 `{"tasks": [...]}`。先读取根文件，再按 Suite ID 顺序读取各包，保留每份文件内的数组顺序。同名组跨文件合并，组内仍按这个顺序显示。

新建 Task 写入根文件。编辑、改组和删除只改原文件。Task 选择的 Suite 只决定运行环境，不决定保存位置。要分享已有 Task，把完整定义移到目标包，保留 ID，并从原文件移除。不要复制后保留两份。

正常模式下，**Task** 页只在最近一次读取发现 **Task 定义问题** 时，在列表上方的通知区显示提示。`GET /api/tasks` 返回可用的 Task 和选项，`issues` 列出损坏或不可读的文件，以及重复 ID 的每个来源、名称和数组下标。损坏文件整份跳过，不能用新建操作覆盖损坏的根文件。重复 ID 的所有定义都不可用，按 ID 操作会收到 `task-id-conflict`。修复文件后重新读取即可，无需重启。

### Task、Behavior 与 Map 分组

三类定义各自使用可选 `group` 字符串归类，没有独立 Group 文件或 ID。同类型对象的分组名称相同即属于同组；名称区分大小写，不允许空字符串或首尾空白。省略 `group` 或使用 `null` 表示未分组。新建对象默认未分组；分组不改变用途、引用、执行或权限，也不会随 Map 引用自动更新。

Task 和 Map 管理列表按组名排列为可折叠区块，“未分组”最后，组内保留原有顺序。Task、Behavior、Map 选择控件对符合原有筛选条件的候选项按组排列。要修改 Behavior 或 Map 的归组，先打开对象明细，再点 **group**；列表中的分组控件只筛选。Task 可用自身的 **group** 操作。选择同类型已有组、输入新组名或移回“未分组”，保存后更新展示；选择对象的控件不编辑归属。没有成员的组自然消失，不提供独立分组管理界面。归属专用接口为 `PATCH /api/tasks/{id}/group`、`PATCH /api/scheduler/behaviors/{id}/group`、`PATCH /api/scheduler/maps/{filename}/group`，请求必须包含 `{ "group": "组名" }` 或 `{ "group": null }`，只修改最新定义的归属。Task 接口返回最新 Task 列表，Behavior／Map 接口返回定义字段及最新 revision。普通 Task 更新和 Behavior 保存省略 `group` 时保留原归属，显式 `null` 才清除；node／Map 文件输入编辑保留 Map 归属。直接编辑定义文件或让 Agent 修改 `group` 也可归类；改名须同步修改相关成员，拼写不同会形成不同组。

自举组 `meta-map`、`meta-behavior`、`meta-task` 从创建 Task、Behavior 和 Map 的图出发，递归纳入节点使用的 Behavior、这些 Behavior 的 Map 或 Task 目标，以及节点显式引用的 manager Task。共享定义只归类一次，不纳入反向调用者。这些标签不表示初始化包，不包含 Suite、技能、Dock 或本机依赖。

Behavior 详情页的 **visible** 方块显示当前开放状态，蓝色为 `true`，灰色为 `false`；点击即保存切换，不必进入 edit。它控制 chief 是否能发现并直接委派该 Behavior，默认开启。保存失败时保留原显示并提示错误。编辑页也使用 **visible** 标签。关闭后，取消列表的 **visible** 筛选即可找到该 Behavior，继续编辑或重新开放。发起 Agent 的 Task 下拉列表只显示没有关联 Behavior、或至少一个关联 Behavior 的 `visible` 为 `true` 的 Task；关联按 Behavior 的 `task_id` 判断，省略 `visible` 默认开启。关联 Behavior 全部关闭时，该 Task 不出现在候选列表中。Task 页使用相同可见性规则：每次进入时默认按下 **visible**，只显示可见 Task；取消按下则显示全部，仍叠加搜索和 Harness 筛选。不可见 Task 不显示“发起 Agent”按钮，但仍可编辑、分组和删除。“清除筛选”清空搜索并取消所有筛选；从 Behavior 跳转到 Task 时也取消筛选并展开目标详情。这不限制规划者选用、Map 内部执行、Trigger 或历史 Agent 恢复，也不增加后端调用权限限制。可以只开放上层 Map 的 Behavior，关闭内部步骤 Behavior。chief 在预览后、提交前遇到开放状态关闭时拒绝本次委派，不撤销已经接受的执行。字段规则见[Behavior 定义](scheduler.md#定义职责与唯一格式)。

Behavior 列表默认勾选 **visible**，只显示向 chief 开放的 Behavior，按执行目标依次列出 **Task**、**Map**、**Script** 和 **未绑定**。各区只列名称，标题显示匹配数量，点击可折叠或展开；没有匹配项的分区不显示。搜索匹配名称、ID 或组名。分组筛选可多选（含“未分组”），**仅显示** 保留所选组的成员，**排除** 隐藏所选组的成员；不勾选时不限制分组。搜索、分组和 **visible** 同时生效。切换页面保留筛选和折叠状态；点 **清除筛选** 可展开全部分区并显示所有 Behavior，刷新浏览器则恢复默认的 **visible** 筛选。

点击名称打开右侧详情，可直接选择其他 Behavior。左列显示 when、input_rule 和 output_rule，右列显示 description；点 **查看 JSON** 可切换到原始定义。新增、编辑共用详情区域，未保存时切换或关闭需确认。窄屏以全屏单列显示，点击关闭按钮返回列表。

在 scheduler 切换 Map 时仅加载所选 Map，保留目录、筛选与已读取的共享 Behavior 目录；加载提示只出现在 Map 内容区。外部修改共享定义后，点击“刷新全部”重新读取 Map 与 Behavior 目录。

### 删除 Map

在 scheduler 打开 Map，点击“删除 Map”并核对文件名后确认。只删除静态定义；关联 Run 及其冻结图仍可在 workflow 查看。不停止 Agent、不删除对话或工作文件。Behavior 仍引用该 Map 或无法可靠核实引用时拒绝，不自动解绑。详见[删除 Map 与历史 Run](scheduler.md#删除-map-与历史-run)。

### 预启动后修改本次 Map

正式启动前要检查本次实际采用的定义。若发起入口已经准备了副本，修改副本后要重新校验副本及其输入，不能沿用来源 Map 的检查结果。已开始的调用沿用冻结定义，不随原图变化。

旧 workflow 页的预启动、待启动编辑和 `/api/workflow/runs*` 操作已退役。现在从 [scheduler](scheduler.md#从选中-map-校验启动配置) 预览并发起，在 Console 查看运行详情。

### 成果批准配置与运行事实

在 scheduler 选中 Map 的普通 node，修改“成果批准 · auto_approved”：省略时默认自动，显式自动为 `true`，人工为 `false`。保存后可重开核对；设置与内容 JSON 分开，保存冲突或无效 JSON 保留草稿，不静默覆盖。图中自动模式为圆角矩形、人工为切角矩形；形状表达模式，不表示已经批准。脚本只能自动批准，冲突草稿须显式修正；结束节点显示批准不适用，保留原配置以便取消结束节点后恢复。

在 Console 中区分冻结的批准模式和本次尝试的批准事实。节点可以先报告进度，分次补交或更正候选文件。更正不重置已有批准，批准不签署文件版本。管理者显式完成时才绑定成果。见[批准与报告](workflow-runtime.md#节点报告与独立通知)。

### 结束节点：交给用户继续

在 scheduler 的 node 设置中标记 `end_node`，可将一个普通 Task 型末端节点设为结束节点。每张 Map 至多一个，不能是脚本型或 Map 型节点，也不能有后继。其余节点全部完成后才可发起；发起成功后，由 manager 显式结束 Run，不等待该 Agent 工作结束。

结束节点不声明输出，不能承担变量初始化。用户可打开或恢复该 Agent 继续任务；启动与恢复均不加载 node-agent，无需向 manager 报告，也不会因 Run 完成而自动关闭。节点业务输入和实际文件材料仍会传入。Run 的完成不是最终业务交付完成的证明。

该 Map 作为子 Run 时仍遵守原有嵌套上报和父节点验收规则，不自动完成父节点。未标记结束节点的 Map 保持全部节点交接完成后才能 finish 的原规则。

### workflow 中的脚本执行

在 Console 执行详情分别查看脚本结果、报告和节点状态。脚本报告成功仍需管理者显式完成节点。失败可能已有部分效果，先核实再处理。脚本没有可恢复或关闭的 Agent。查看和刷新不执行脚本。参见[脚本交接](workflow-runtime.md#无-agent-的执行与报告表示契约)。

### 完成后的 Tab 清理与诊断

以下 Tab 清理和暂停说明只解释旧 workflow 的运行记录，不是当前原生管理者的操作入口。

“完成后自动关闭”在派发时冻结，只有管理者合法完成节点后才尝试关闭关联的 Herdr Tab。关闭会终止 Tab 内的终端及相关进程，不删除 Agent 历史。

workflow 在当前执行事实中显示已保存的自动关闭失败；节点仍为 `completed`，后续合法工作可继续。没有可靠 Tab 关联时跳过，不选择替代目标。Tab 仍存在不代表业务未完成，关闭回执也不证明相关进程都已退出。遇到失败或额外确认时，在 Herdr 中检查准确的 Tab，必要时人工处理。不要重复 complete；系统不自动重试或强制确认。

### 暂停或恢复 Map Run

旧 workflow 的暂停和恢复派发与 Console 会话的 **Resume** 不同。已经开始执行的 Run 在 workflow 中只读观察，没有暂停或恢复运行的按钮。要暂停新派发，请进入当前 Run 已关联的管理者 Agent 表达意图，由管理者的 pause 工具落实；暂停不退出已有节点 Agent，它们仍可报告及完成交接。处理后由管理者显式 resume 恢复派发资格，再单独选择 dispatch；resume 本身不启动工作。满足完成条件（普通工作节点全部 completed，结束节点如有则已成功发起）时，paused Run 也可直接 finish。普通 Agent 的 **Resume** 仅定位/恢复原生对话，不等于恢复 Run 派发或接管重启前的 Run。

pi-durable manager 使用原生模块；pi/omp 只保留 node-agent。没有实际角色入口时不要手填身份或编辑运行记录冒充执行。拒绝、重复调用与部分生效的解释见[暂停新执行与恢复派发资格](workflow-runtime.md#暂停新执行与恢复派发资格)。

## Suite 管理与权威定义

在 Suite 页面开启 **显示固定 Suite**。Pi 和 OMP 各有一份只读的 System 和一份可清空的 Common。两者自动应用，不能改名、改宿主或删除。只有 Feature 保存在可分享的文件包中。组合顺序和错误处理见[用 Brick 组合 Suite](../../docs/usage.md#用-brick-组合-suite)。

System 引用产品内置的 Brick。受管会话使用随包的 `connect-argo`，收到有效登记回执才算接入。只有 Herdr TUI 加载对应宿主的状态扩展。节点与 chief 直接委派使用各自的交付扩展，额外引用不能改变条件或授权。原生回退、fork、`/new` 或切换历史会话保持 Agent 身份和本次接入，追加主会话记录，不收录 subagent。可用 `/connect-argo off` 退出管理；随后手动接入新建 Agent，不继承旧 chief 或 Run 权限。历史 Resume 沿用选中 Agent，获取新接入凭据。失败不会自动重试，不要同时加载 manual 和 auto 两个入口。

在 **Suite** 创建或打开一个 Feature。ID 和宿主保存后不能更改。显示名称可以修改，也可以重名，页面单独标出宿主。重命名只改 `name`，不要移动原目录。分享前见[复制一个 Suite 到另一台机器](../../docs/usage.md#复制一个-suite-到另一台机器)。

### Brick 定义

在 Suite 根目录旁的 `bricks/<id>/` 维护 Feature Brick，默认位置为 `meta-data/bricks/<id>/`。目录名是稳定 ID，遵守 Suite ID 的命名规则。参见 [ok-use 的组件声明](../bricks/ok-use/brick.json)和 [MCP 声明](../bricks/ok-use/mcp.json)。

- `brick.json` 中填写显示名称 `name` 和适用宿主数组 `harnesses`，至少选择 `pi`、`omp` 之一。可用 `description` 说明用途。Brick 不可嵌套。
- 可选数组 `sources` 按展示顺序列出来源。每项填写 `role` 和 HTTP 或 HTTPS 地址 `url`。`upstream` 表示原始仓库，`adaptation` 表示二次开发。只编译或安装原仓库时只填原始仓库。参见 [pstack 的两条来源](../bricks/pstack/brick.json)。来源不参与安装或路径解析。
- 可选 `skills` 沿用 Suite 的路径数组。跨宿主使用时，建议填写单技能目录，或把技能放在集合目录的直接子目录中。Pi 和 OMP 的[目录发现规则](#按宿主选择技能源路径)不同。
- 可选 `mcp.json` 沿用 `mcpServers` 映射。高级字段不会自动转换，例如 `timeout` 在 Pi 中为秒，在 OMP 中为毫秒。请参考 [MCP 字段对照表](../../docs/research/brick-mcp.md#创建-brick-时的-mcp-字段对照表)验证目标宿主。
- `extensions` 是可选的扩展入口路径数组。双宿主 Brick 只能包含两边通用的声明。若同一扩展在两个宿主的入口不同，请拆成两个单宿主 Brick。Pi 专属 Brick 可在 `brick.json` 中添加 `prompts` 路径数组；`codemode` 留在 Pi Suite。
- OMP 专属 Brick 可提供 `lsp.json` 的 `servers` 和 `dap.json` 的 `adapters`，格式见下表。Brick 的三个原生文件各自只允许对应的顶层映射，映射内保留原生配置。其他顶层选项由 Suite 提供。
- 同一个路径数组内不能重复填写完全相同的路径。路径按[统一规则](#路径与启动)解析。
- `setup.toml` 按需[声明依赖和关联配置](../../docs/usage.md#随包配置声明)。每个 Brick 都要完整声明自己用到的 `features` 入口和配置键，包括路径和配置值中引用的键。即使别的 Brick 已声明同一依赖，也不能省略。可以直接引用产品声明的 `core`，额外需要 Git 时像 `pi-autoresearch` 一样在文件开头写 `dependencies = ["core.git"]`。`harnesses` 不增加宿主检查项。
- `setup.md` 可选，说明工具安装和本机填写方法，不参与配置编译或执行。分享 Feature Brick 时一并复制已有的声明和说明。Builtin Brick 随产品更新，没有外部配置说明文件。

例如，[ok-use 的声明](../bricks/ok-use/setup.toml)在 `[features.brick.ok-use.python.executable]` 下定义程序，在 `[features.brick.ok-use.python.config]` 下声明 `features.brick.repositories.ok_use`。`mcp.json` 中写 `"command": "${environment.features.brick.ok-use.python}"`，不追加 `.executable`。检查和实际调用使用同一个本机入口。

在 `suite.json` 中加入 `"bricks": ["ok-use"]` 即可整体引用该组件。省略等同空数组。保留原有自有资源，按[组合顺序](../../docs/usage.md#用-brick-组合-suite)合并。

#### Brick 图标

在 Feature Brick 的 `brick.json` 顶层手动添加一个可选字符串，例如 [ok-use](../bricks/ok-use/brick.json) 的 `"icon": "winged-boots"`。保存后在 Brick 或 Suite 页面点 **重新加载定义**。图标只用于展示，不改变 Brick ID、检查结果或 Suite 组合。页面不提供图标编辑器，也不会按这个值加载图片、路径或网址。

可选图标：`staff`（法杖）、`grimoire`（魔法书）、`winged-boots`（飞翼靴）、`orb`（水晶球）、`shield`（盾）、`sword`（剑）、`armor`（铠甲）、`scroll`（卷轴）、`eye`（眼睛）、`sword-shield`（剑盾）。

省略 `icon` 时，只有一类资源的 Brick 按类型自动选图标：`skills` → `grimoire`、`extensions` → `armor`、`prompts` → `scroll`、MCP → `sword`、LSP → `eye`、DAP → `orb`。没有资源或包含多类资源时显示 `sword-shield`。显式填写当前版本不认识的字符串时也显示 `sword-shield`，原值保留，Brick 仍可使用。

**与旧版共享时**：不支持 `icon` 的旧版会严格拒绝含该字段的定义。向旧版分享前请从副本中删除 `icon` 字段。

### Suite 包格式

`pi-argonauts.toml` 的 `[suites]` 用 `directory` 指定 Suite 根目录。普通相对路径以服务 TOML 所在目录为基准。默认值如下：

```toml
[suites]
directory = 'meta-data/suites'
```

`directory` 的每个直接子目录以目录名作为 Suite ID。ID 非空且唯一，只允许 ASCII 字母、数字、`-`、`_`。不要求宿主后缀。没有 `suite.json` 的目录不是 Suite。包只管理下列 UTF-8 文件：

| 文件 | 适用宿主 | 内容 |
| --- | --- | --- |
| `suite.json` | 两者，必需 | 非空 `name`、`harness`，可选[描述和角色](#suite-描述和角色)（`description`、`icon`）、`bricks` 引用数组及 `skills`、`extensions` 路径数组。仅 Pi 可设 `prompts`，且 Pi 必须指定 `codemode` 为 `on` 或 `only`。路径数组省略时为 `[]`。不写 `id`。 |
| `tasks.json` | 两者，可选 | [随包 Task](#随包-task)，可以选择其他 Suite 或不选择 Suite。 |
| `mcp.json` | 两者，可选 | `{"mcpServers":{"search":{"command":"search-server","args":["--stdio"]}}}` |
| `lsp.json` | 仅 OMP，可选 | `{"servers":{"rust-analyzer":{"command":"rust-analyzer"}}}` |
| `dap.json` | 仅 OMP，可选 | `{"adapters":{"codelldb":{"command":"codelldb","args":[],"connectMode":"stdio"}}}` |

Suite 不提供依赖声明或配置说明。Common 与 Feature 均可引用已经声明依赖的 Brick。Suite 自有资源可直接填写外部路径或命令，也可引用任何已有配置或依赖入口。这些引用不新增声明来源，不参与 Brick 检查。复制 Suite 包不会带走 Brick 或本机配置。

例如，`meta-data/suites/review/suite.json` 定义 ID 为 `review` 的 OMP Suite：

```json
{
	"name": "代码审查",
	"harness": "omp",
	"description": "合并前审查代码改动，排查回归风险。",
	"icon": "archer",
	"skills": ["${features.brick.skills.wayfinder_skills}/code-review", "./skills"],
	"extensions": ["./review.ts"]
}
```

Pi Suite 示例：

```json
{
	"name": "代码审查",
	"harness": "pi",
	"skills": ["./skills"],
	"prompts": ["./review.md"],
	"codemode": "on"
}
```

基本信息和路径用表单编辑，每行一个路径。三个可选文件分别按原生 JSON 原文编辑。表中的顶层映射以服务或适配器 ID 为键，值必须是对象。其他原生字段保留，不套 `{name,description,config}`，不再从共享目录选择 ID。留空不创建文件，清空已有内容并保存会删除该文件。改动一个包不会改动其他包里的同名配置。

#### Suite 描述和角色

Pi 和 OMP 的 Feature Suite 都可以在编辑时填写描述、点击当前角色选择职业，也可以直接修改 `suite.json` 的两个可选顶层字符串。手动改文件后，在 Suite 页面点 **重新加载定义**。

- `description` 用一两句话说明适合做什么。Suite 列表展示这段描述，也可以按描述搜索。例如，搜索“编译错误”可找到 [Rust-skill](../suites/rust-omp/suite.json)。描述不会作为初始指示发给 Agent。
- `icon` 填下表中的职业 ID，只改变角色外观，不影响宿主、资源组合或可用性。省略或填写未知 ID 时显示骑士，不根据资源推断职业。编辑其他字段时保留未知 ID。

| 职业 | ID | 职业 | ID |
| --- | --- | --- | --- |
| 骑士 | `knight` | 法师 | `mage` |
| 重甲骑士 | `heavy-knight` | 暗法师 | `dark-mage` |
| 天马骑士 | `pegasus-knight` | 神官 | `cleric` |
| 龙骑士 | `wyvern-rider` | 召唤师 | `summoner` |
| 武士 | `samurai` | 弓箭手 | `archer` |
| 忍者 | `ninja` | 海盗 | `pirate` |
| 巫女 | `shrine-maiden` | 狂战士 | `berserker` |
| 阴阳师 | `onmyoji` | 盗贼 | `thief` |

固定 Suite 不参与职业选择：System 固定显示皇家近卫，Common 固定显示军需官。向不支持这两个字段的旧版分享时，请从包的副本中删除 `description` 和 `icon`。

### 保存、修复和检查

- 文件损坏时，列表单独标出该包的错误。其他包仍可选择。打开出错的包可修复 JSON 原文，包括损坏的 `suite.json`。若文件不是 UTF-8，先在外部恢复编码。
- 保存只写改动过的文件。如果同一文件已被外部改动、删除或创建，页面保留草稿并提示冲突。先另存自己的改动，再重新加载并合并。另一文件的外部修改不会被旧草稿覆盖。
- Brick 详情的 **提供的能力** 默认显示原始值。点 **显示解析值**，按服务已加载的本机配置和依赖入口查看这个 Brick 的路径和命令。点 **显示原始值** 或切换 Brick 即可回到原文。预览不检查文件，也不执行命令。
- 无法解析的值保留原文，原因显示在路径旁或 JSON 下方。`${cwd}` 技能路径标为「发起时确定」。预览不改写 `args`、`env` 等宿主原生参数。
- Suite 展示引用的 Brick 的检查状态和详情链接，不单独检查。进入 Brick 详情可查看声明和说明，检查该 Brick 的资源入口和声明问题。检查包括路径入口、适用的 `cwd` 和命令，也会从 `PATH` 查找裸程序名。声明目录时只查该目录，不递归、不读成员的 `SKILL.md`，也不检查同名技能。检查不运行命令、不连接服务、不修复文件。即使全部 Brick 都通过，也不代表 Suite 自有资源可用。

### 路径与启动

优先用本机配置键，例如 `${core.agent.toolkit}`。Suite 和 Brick 声明的技能、扩展和提示模板支持绝对路径。普通相对路径统一以主配置文件 `pi-argonauts.toml` 所在目录为基准，不相对包目录、Agent 的 cwd 或缓存。MCP、LSP 的 `cwd` 和路径式 `command`、DAP 的路径式 `command` 也遵守此规则。裸命令交给 `PATH`。不要把 `args`、`env`、URL、调试器启动参数或原生 `${port}` 当作会自动转换的路径。

Direct、Herdr TUI 和 App 在发起或新进程 Resume 时使用已加载的固定 Suite 和本次选择的 Feature。外部修改资源后，在 Suite 或 Brick 页点 **重新加载定义** 或重启服务。依赖声明和本机配置变动须重启才生效。依赖未配置或检查失败不使资源定义失效，也不移除引用。若装配时无法解析必要入口，服务会拒绝本次装配并报告资源来源和依赖键。定义损坏或宿主不匹配按[组合规则](../../docs/usage.md#用-brick-组合-suite)处理。必要文件发布失败会阻止装配。本次必需的 System 入口不可读时拒绝启动。普通工具入口不预先探测。启动不执行 Brick 检查，只对下述 `${cwd}` 技能来源判断入口是否存在。宿主报告实际加载和运行结果。保存定义不热更新已有进程。

扩展通过 `--extension` 直接使用源路径。Pi 填具体入口文件，OMP 可填宿主支持的文件或目录。依赖、脚本和相对资产留在原位置。Pi-Argonauts 不安装依赖，不展开扩展包清单，也不创建源码副本或链接。System 扩展也遵循相同的入口判重规则。

### 按宿主选择技能源路径

两种宿主的 `skills` 都是路径字符串数组，可混用集合目录、单技能目录和 `SKILL.md` 文件。通过 Task 发起时传 `--no-skills`，再按顺序为每项传 `--skill <路径>`。空数组不添加显式技能。不选 Feature 也不会恢复默认发现。如需原生发现，请自行启动宿主后手动接入。

仅 `skills` 可用 `${cwd}` 表示本次发起或新进程 Resume 选定的工作目录。例如 `${cwd}/.omp/rust-skills` 只指向当前目录下的集合，不向上查找项目根。可显式用 `${cwd}/../shared` 指向上级目录。保存时保留原文，Brick 入口检查不展开这些来源。启动时静默跳过不存在的入口，不创建目录。其他错误仍会阻止装配。即使全部跳过，也不恢复默认技能发现。

- Pi 可递归发现。遇到自身含 `SKILL.md` 的目录时，加载该技能后停止向下查找。
- OMP 只检查指定目录自身和直接子目录。即使自身含 `SKILL.md`，也会检查直接子目录。

例如只声明 `./skills`，其中 `review/SKILL.md` 两者都能发现，`engineering/tdd/SKILL.md` 只有 Pi 会递归找到。若要让 OMP 加载后者，显式加上其路径。发现、去重和名称冲突由宿主处理，后端不生成技能白名单。路径选择不是文件访问沙箱，也不是 Task 的初始 Skill 调用。

### Pi 原生启动资源

受管 Pi 会话传 `--no-prompt-templates`，`prompts` 中的模板通过 `--prompt-template` 逐项传入，初始化不展开。`codemode: "on"` 不是关闭模式，`"only"` 表示只开放 codemode。Pi 不接受 `lsp.json` 或 `dap.json`。pi-durable 不使用 Pi Suite。

`pi-suite` 是固定扩展，不要在包中重复声明。`--no-extensions` 关闭自动发现时，启动参数显式保留 `builtin:mcp` 与 `builtin:tool-search`。只有 Pi Feature 可以声明模式，未选时采用 `on`。由随包的 `pi-suite` 读取模式和 `mcpServers`，通过 `--pi-suite-config <绝对路径>` 接收生成的 `pi-suite.json`。原生 MCP 仍参与合并。

### OMP 原生增量 MCP

OMP 通过 `--extension` 加载生成的 `mcp/.mcp.json`。用户和项目配置继续生效。同名覆盖、等价连接去重、禁用、工具、资源、服务器 prompts 和 `/mcp` 管理由 OMP 处理。Agent 发起成功不表示服务器已连接。

### OMP 语言服务与调试器

OMP 通过 `--plugin-dir` 发现生成的 `lsp.json` 和 `dap.json`，两者可独立使用。Suite 不改写用户或项目配置，不替换原生默认值或覆盖规则。未提供某项配置不代表禁用相应原生工具。

交付的语言服务 Brick 在本机配置的 `[features.brick.lsp]` 中按需引用 `jdtls`、`pyright` 和 `typescript_language_server`。填写可执行文件的完整路径。Pyright 使用 `pyright-langserver`，TypeScript 需要 `typescript-language-server` 和兼容的 `typescript`，Java 需要 JDT LS 和兼容的 JDK。Rust 仍用 `PATH` 中的 `rust-analyzer`。更新本机配置后重启后端。

OMP 按服务名合并配置。项目 `.omp/lsp.json` 中的同名字段优先于用户配置和 Suite。例如项目声明了 `command` 就会替换 Suite 的命令；只声明 `rootMarkers` 则保留原命令。Brick 入口检查不读取这些覆盖项。

语言服务按项目标记、可执行程序和原生优先级启动。核对[Java](../bricks/jdtls/lsp.json)、[Python](../bricks/pyright/lsp.json)、[Rust](../bricks/rust-analyzer/lsp.json) 和 [TypeScript](../bricks/typescript-language-server/lsp.json) 的 LSP 配置，准备语言环境和工具链。在 Agent 中用 `xd://lsp` 的 `capabilities` 和 `status` 观察初始化及 `ready`。`configured, not started` 只表示可发现。见[四语言验收](../../docs/agents/testing.md#omp-suite-四语言-lsp-真实验收)。

### OMP Suite 调试器（DAP）

`code-implementation-omp` 引用 [CodeLLDB Brick](../bricks/codelldb/dap.json)，使用 stdio 和 `launchDefaults.terminal: "console"`。使用前配置 `features.brick.dap.codelldb`。适配器声明不能证明依赖、调试符号或协议可用，也不决定是否开放 `debug`。见 [Windows Rust 调试步骤](../../docs/usage.md#omp-suite-调试器dap)。

### 运行配置与认证

仅当宿主需要生成配置时才使用运行目录下的 `suites/`。同一 Suite 的相同生成内容复用 `<id>/<内容摘要>/`，不同 ID 分开保存。仅改显示名称不会产生新版本。没有选 Suite，或 OMP 只声明技能和扩展时，不需要访问或创建缓存。Pi Suite 即使没有 MCP，也需要模式配置。

例外是 OMP 的 `mcp.json` 含 `${OMP_PLUGIN_ROOT}` 或 `${CLAUDE_PLUGIN_ROOT}`。这些原生变量可能让服务在插件目录内写入状态，因此保留变量，由本次启动独占整套产物。

不要编辑生成文件。发布新内容或删除 Suite 都不会自动清理旧版本。手工清理前，先停止相关服务和所有仍使用这些文件的进程。只移除确认属于该服务的生成目录，不动包或资源源码。

Suite 不复制、重定向或刷新 `auth.json`，也不迁移模型、设置或会话历史。使用同一原生 agent 目录的 Pi 会话共用该目录的认证，由 Pi 负责协调写入和 OAuth 刷新。不同用户或不同 agent 目录不一定共享认证。原生配置中的 `headers`、`env` 和 URL 仍可能携带密钥，不要写入待分享的包。

### Cutover 全局模型切换

在 **Task** 页点 **Cutover**，选择 Pi、OMP 和 pi-durable 都支持的模型和思考级别，点 **开启 Cutover**。两项都要明确选择，不能用 `default`。同一后端的所有设备共享这项设置，重启后仍然生效。再次点 **Cutover** 可以修改或关闭。关闭后保留上次选择。

- **可改选的发起窗口**用 Cutover 预填模型与思考级别，包括 Console、chief 的 Task 委派审核和 Rerun。你可以只为本次改选。切换 Task 会重新预填。其他设备修改 Cutover 不会改动已打开的草稿。
- **不能改选模型的发起操作**强制使用当时的 Cutover，包括 Trigger、Map 管理者、子 Map 和节点。即使 Map 已开始，后续派发或重新执行的节点也使用派发时的设置。已运行的 Agent 和 Resume 不受影响。

Cutover 不改写 Task、Trigger 快照或历史。卡片和编辑器仍显示原配置。模型 ID 按当前[选项目录](../task-options.toml)解析。如果模型被移除，或任一宿主不再支持所选级别，自动发起会报错，不会改用其他模型。手动发起时可另选有效组合，也可回到 **Task** 页修改或关闭 Cutover。

### Task 卡片和列表

进入 **Task** 默认按组显示卡片。分组像章节一样排列，旗帜上的幕次按完整分组顺序显示，筛选不改变编号，也不表示解锁顺序。未分组的 Task 排在最后。桌面上，鼠标悬停、键盘聚焦背面操作或在触屏上点翻转按钮，可查看模型和思考级别，调整分组、编辑或删除 Task。

手机上，点顶栏切换卡片或列表，点搜索框旁的 **筛选** 选择 Harness、调整可见性或清除筛选。卡片通常每行三张，极窄屏每行两张。点右下角的 **更多操作** 查看背面、完整名称、预设配置和管理操作。点标有“不可发起”的卡片也会打开这个面板，说明原因。列表中点 **查看配置与提示词** 可展开关联 Behavior 和完整配置。

点击可用卡片打开 **发起 Agent**，确认后才启动。发起窗口沿用当前 Task 的内置景观，选择有效的 Feature Suite 时显示该 Suite 的兵种图标。更换 Task 或 Suite 会更新对应图案；背景和图标不影响发起配置。

点 **列表视图** 可查看完整配置、提示词和关联 Behavior，点 **卡片视图** 返回。切换视图保留筛选和分组展开状态。切换页签后保留手动选择，刷新页面后恢复卡片视图。从 Behavior 跳转查看 Task 详情时临时使用列表。

新增、编辑、删除、重命名或调整分组成功后，页面底部会显示 2 秒的提示。删除失败或找不到目标 Task 时，提示保留 5 秒。鼠标悬停可暂停计时，也可点 **关闭提示**。新提示替换上一条，切换页签后清除。保存、重命名或分组失败时，在对应表单或名称旁查看原因。

在列表中点普通 Task 的 **无关联 Behavior**，打开 `create-behavior-v2.json` 的 **发起 Map**。`target_type` 预填 `task`，`target_ref` 预填当前 Task ID。两项都可修改。核对配置后点 **确认发起**，在 **Console** 查看管理者会话。点击入口时若无法读取创建流程，页面会显示错误。卡片仍用于发起 Agent。

在新增或编辑窗口中点 **选择卡面样式**，切换 **正面** 和 **背面**，选图后可立即预览。两面独立选择，也可以用同一种样式。**完成** 只返回编辑器；**保存** 才写入 Task。默认正面按 Task ID 分配景观，改名或移组不改变景观；默认背面为静态档案。开启“减少动态效果”时卡面保持静止。

例如，`"cardStyle": { "front": "fortress", "back": "lights" }` 表示正面要塞、背面浮光。`default` 表示默认。内置景观依次为要塞 `fortress`、森林 `forest`、港湾 `harbor`、山谷 `valley`、平原 `plains`、都城 `city`、雪境 `snow`、荒漠 `desert`。缺失或无效的背景回退到该面的默认外观，编辑其他字段不会清除原标识；重新安装并刷新即可恢复。随包 Task 只引用标识，不从 Suite 包加载 CSS。

### Task 自定义背景

在服务器上，与 `tasks.metadata_file` 同目录的 `task-backgrounds/` 下，每个直接子目录提供一种背景。默认位置是 `meta-data/task-backgrounds/`。电脑和手机共享同一背景库。完整安装提供星空 `starfield` 和浮光 `lights` 两个可改写、复制或移除的示例，升级包不覆盖也不补回。打开选择器或点 **刷新背景库** 重新读取，无需上传、重启或重新编译。目录缺失视为没有自定义背景，单个背景出错时查看选择器中的提示。

例如新建 `mist/`，用两个 UTF-8 文件定义背景：

`background.json`：

```json
{ "name": "晨雾", "foreground": "dark" }
```

`style.css`：

```css
.background { background: linear-gradient(145deg, #f4f0df, #b3c3b4); }
.layer:nth-child(1) {
  background: radial-gradient(ellipse at 30% 80%, #ffffffab, transparent 60%);
  animation: mist 18s ease-in-out infinite alternate;
}
@keyframes mist { to { transform: translateX(14%); } }
```

- 目录名即标识，以小写英文字母开头，只含小写英文字母、数字、下划线或连字符，最长 48 个字符，不能使用 `default` 或内置景观标识。最多检查 128 个目录条目，按标识排序提供至多 32 份背景。不要使用文件链接。
- 清单不超过 4 KiB，名称为 1–48 个字符；`foreground` 选 `light`（浅色文字）或 `dark`（深色文字）。`style.css` 不超过 32 KiB。
- 只提供纯 CSS。容器 `.background` 内有三个 `.layer`，可用 `:nth-child(1)` 至 `:nth-child(3)`、`::before`、`::after` 和 `@keyframes`。支持渐变、定位、边框、阴影、变换、滤镜等绘制规则；伪元素内容只能为空。动画由页面统一暂停和恢复。
- 不接受图片或其他资源（包括内嵌图片和 `url()`）、导入、HTML、脚本、页面选择器、CSS 变量或 `!important`。背景不会接管卡片操作，也不会显示在发起窗口中。

### Task 默认 Dock

Task 编辑器的 **默认 Dock** 可选择当前已登记的 Dock，也可清空为“未配置”。配置保存为可选的 `defaultDock`，值是 `hugosol/pi-argonauts` 这样的 Dock ID，不是目录路径；省略或 `null` 表示未配置。

从 task 入口的卡片或列表发起 Agent，或在 [Trigger](#新增和编辑规则) 中选择 Task 型 Behavior 时，会预填已登记的默认 Dock。未配置或 ID 不在当前登记列表中时，静默保持未选择，不清除 Task 中的配置。编辑 Task 的其他字段也会保留失效 ID，只有用户显式更换或清空才修改它。

在手动发起弹窗中，默认值只应用一次。打开后可更换或清空 Dock，切换 Task 不再次覆盖选择。Trigger 执行时只用规则保存的 Dock，不读取 Task 默认 Dock。dock 入口、chief、Retro、会话恢复与 workflow 不使用该默认值，后端不会据此补全发起请求的 Dock。

### Task 单 Suite 选择与删除影响

Task 编辑器提供 **Suite（至多一个）** 单选，只提供当前 Harness 兼容的 Feature 和“不选 Suite”。多个 Task 可以引用同一个 Suite；引用保存为 Task 的可选 `suite` 字符串（稳定 Suite ID），不复制 Suite 内容。`null` 或省略表示明确不选，数组、多选、不存在的 ID、空字符串或不兼容的选择会被直接 HTTP 拒绝。

- Task 列表与编辑器使用已加载的 Suite 目录；失效引用仍显示原 ID 及原因。切换 Harness 不会偷偷清空或改选 Suite，不兼容的原选择保留为不可用项，必须显式修正。
- 保存 Task 和发起 Agent 时检查所选包及宿主是否匹配，不以本机依赖是否齐备为条件。新进程 Resume 优先使用 Agent 发起选项里的 ID 选择已加载的 Suite，不跟随 Task 改选。只有未记录发起选项的旧 Agent 才按[历史恢复规则](#历史-agent-resume)查找来源 Task。
- Suite 不替换 Task 的初始 Skill、固定 prompt、模型或思考级别。修改定义不会主动重配已运行的 Agent。
- 删除前核对清单。包内所有 Task 都随包移除，包括未选择该 Suite 的定义。包外选择该 Suite 的 Task 保持原样，使用时会报告缺失。清单保留每处重号定义，并标出无法读取的来源。取消不写入。
- 确认后即使有 Task 或 Behavior 引用也会删除 `suite.json`、`mcp.json`、`lsp.json`、`dap.json` 和 `tasks.json`。目录为空才移除。引用的 Brick、其他文件、本机配置、工具、缓存和历史记录不变。需要时恢复原包或手动修正引用。
- 确认时重新检查包文件和关联清单。若已变化，返回 `409 suite-conflict`，须重新预览。多个文件不保证事务或失败回滚。

`GET /api/tasks` 的 `options.suites` 只列有效包。每项包含 `id`、`suiteType: "feature"` 和本层组合结果，适用的路径数组始终存在。没有 `options.mcp`。Task 的 `suite` 字段仍是单个 ID。引用无效时保存返回 `400 task-suite-invalid`。读取已有 Task 仍保留失效引用，便于修正。

### Suite HTTP 接口

| 请求 | 内容 |
| --- | --- |
| `GET /api/bricks` | 返回 `{bricks,errors}`。每项包含组件定义（`icon` 按原值返回，未声明时省略）、`brickType`（`builtin` 或 `feature`）、`id`、按声明顺序排列的 `sources`（未填写时为 `[]`）、`mcpServers`、`lspServers`、`dapAdapters` 和引用它的 Suite ID 数组 `suites`。错误项也列出引用它的 `suites`。 |
| `GET /api/bricks/{id}/setup` | 只读，返回 `{files}`。`files` 只含该 Brick 已有的 `setup.toml` 和 `setup.md`，值为 UTF-8 原文字符串。空文件保留为 `""`，缺失的文件省略。Builtin Brick 返回 `{"files":{}}`。 |
| `POST /api/bricks/{id}/check` | 不带查询参数或请求体。返回 `{warnings: string[]}`，只报告该 Brick 的声明和资源入口问题。不运行探测命令、不写文件。 |
| `GET /api/config/environment` | 读取环境依赖和最近的检查结果。`bricks` 按 ID 排序，每个 Brick 一项 `{id,name,dependencies,issues,state}`，包括 Builtin Brick 和未被引用的 Brick。没有 Suite 检查结果。 |
| `POST /api/config/environment/check` | 在本机主动检查产品和 Brick 的依赖，结果同样按 `bricks` 列出。执行第三方命令前须确认。详见 [Config](../../docs/usage.md#config-只读页面)。 |
| `GET /api/suite-definitions/issues` | 返回 `{suites,bricks}` 两组定义错误，含 `id` 和 `message`。Brick 错误另含受影响的 `suites`。 |
| `POST /api/suite-definitions/reload` | 请求体 `{}`。重新加载全部 Suite 与 Brick 的资源定义，逐项报告错误，不回退到旧定义。返回 Suite 列表。不重新编译依赖配置。 |
| `GET /api/suites` | 返回 `{suites,errors}`，另有可选的 `nativeNames`。`suiteType` 为 `system`、`common` 或 `feature`。`errors` 逐项提供 `{id,message}`，包括 Common 跳过的引用。 |
| `GET /api/suites/{id}` | 返回 `id`、`suiteType` 和 `files`。`files` 以文件名为键，含 UTF-8 原文 `text` 和摘要 `hash`。`composition` 是本层声明，Feature 的 `effectiveComposition` 包含固定层。每项含 `suiteId`，按需给出 `brickId` 和 `condition`。`brickError` 说明组合问题。 |
| `POST /api/suites`、`PUT /api/suites/{id}` | 创建或更新。请求体为 `{id,files}`。Feature 只传改动的文件。Common 仅允许 PUT，每次提交完整文件集，`hash` 可为 `null`。System 不接受写入。创建须含 `suite.json`，更新的 ID 必须与路径一致。浏览器请求的 `Origin` 必须与服务主机和端口匹配。 |
| `GET /api/suites/{id}/removal` | 预览删除影响。`removed` 为包内定义，`retained` 为包外引用，每项含 `name`、`id`、`path` 和从 0 开始的 `index`。`unreadable` 列出无法读取的来源。`revision` 用于确认。 |
| `DELETE /api/suites/{id}` | 提交预览返回的 `{revision}`，删除指定包的受管文件。 |

创建、更新和删除成功均返回最新列表。错误返回 `{code,message}`。Feature 每个改动文件都要同时提交 `text` 和读取时的 `hash`。新文件必须传 `hash: null`，表示预期文件不存在。删除可选文件时传空字符串和原摘要。未提交的文件不重写。例如向已有 OMP 包新增 `mcp.json`：

```json
{
	"id": "review",
	"files": {
		"mcp.json": {"text": "{\"mcpServers\":{\"search\":{\"command\":\"search-server\"}}}", "hash": null}
	}
}
```

如果文件已被改动，保存返回 `409 suite-conflict`。不要直接用新摘要重送旧内容。保留草稿副本，重新加载定义，合并后再提交。摘要检查不锁定外部编辑器，多文件写入中途失败时须重新读取实际结果。

### 随附的 Suite

以 [meta-data/suites/](../suites) 中的各包为准。常用 Suite 包括：

| Suite ID | harness | 资源职责 |
| --- | --- | --- |
| `codebase-exploration-omp` | OMP | Wayfinder、Matt Pocock 技能、翻译、Zephinel、代码图谱和四语言 LSP |
| `codebase-exploration-pi` | Pi | Wayfinder、Matt Pocock 技能、翻译、代码图谱和网页访问，codemode 为 on |
| `code-implementation-omp` | OMP | Wayfinder、Matt Pocock 技能、hyper-auto-coding、代码图谱、四语言 LSP 和 CodeLLDB |
| [`auto-research`](../suites/auto-research/suite.json) | Pi | 网页搜索、自主优化实验、Browse 浏览器操作、ok-use 桌面操作和需求访谈，codemode 为 on |
| `web-access-pi` | Pi | 独立网页访问扩展，codemode 为 on |
| `scrapling-pi` | Pi | 官方 Scrapling MCP，codemode 为 on |
| `browse-pi` | Pi | 通过 Browse MCP 操作真实 Chrome，codemode 为 only，Browse 提供 plain 工具 |
| [`daily-work-omp`](../suites/daily-work-omp/suite.json) | OMP | 日常工作：双语对照翻译、PDF 书籍翻译和 `grill-me` 访谈，不附带 Task |
| `pstack-grilling-suite-omp` | OMP | pstack 生成技能集合、持续模式入口及 persona 生成目录 |
| [`rust-omp`](#rust-omp) | OMP | Rust mode、固定技能、项目技能、原生子代理、codebase-tools、代码图谱与 Actionbook MCP、Rust LSP 和 CodeLLDB 调试 |
| `pi-codemode-pi` | Pi | codemode only |

两个探索包都引用 `codebase-memory-mcp` Brick，共用该 Brick 声明的程序入口。只有 OMP 包引用语言服务 Brick。`auto-research` 引用的 [pi-autoresearch Brick](../bricks/pi-autoresearch/setup.toml) 额外需要 `core.git`。宿主实际发现和消费结果须另行核实。

`pstack-grilling-suite-omp` 是 OMP 专用 Suite，不叠加探索／实现 Suite 或其他场景技能集合，也不替代 Task 固定扩展、模型、初始指示或项目指令。将 `[core.agent].toolkit` 指向包含 `pstack-suite` 交付资源的 Toolkit，再用选中此 Suite 的 Task 发起 Agent。Pi-Argonauts 加载已生成的技能、持续模式入口和 OMP persona 目录，不生成资源，不写全局角色模型，不热更新已有进程。维护、角色绑定和待迁移专题见 Toolkit 的 `pstack-suite/README.md`。

新 pstack 会话默认启用持续模式，`/poteto-mode` 切换并保存会话状态；`/skill:poteto-mode` 只调用一次技能。并行委派使用 OMP 原生子代理，不创建 herdr Map。Suite 和模式开关不授予宿主、外部工具、合并或部署权限。工作树隔离不是权限沙箱，也不代表有云执行、外部事件唤醒或会话退出后的持久调度。

`web-access-pi`、`codebase-exploration-pi`、`auto-research` 和 `scrapling-pi` 都引用 `pi-web-access` Brick。它声明 `${features.brick.extensions.pi_extensions}/pi-web-access/index.ts`，能力不是某个 Suite 专属的开关，不从包 manifest 推导入口。依赖须事先准备，启动不执行 npm 安装或更新。网页访问 Suite 不声明技能、模板或 MCP 服务，仍保留 Task 固定扩展与原生 MCP 合并行为，不改变 Task 模型、思考级别或初始提示词。工具指引和模型提示由 `pi-web-access` 扩展提供；注册不证明工具、搜索服务或凭据可用。源码入口与发布包 `./dist` 不可直接互换。

### rust-omp

在 Pi-Babel 根目录执行 `bun run rust:build`。在 `config.toml` 的 `[core.agent]` 下将 `toolkit` 指向该目录。修改配置后重启后端。给 OMP Task 选择 `rust-omp`，无需安装 pstack 或 Claude Code。Pi Task 不能选择该包。

`codebase-tools` 随会话自动启用。代码图谱和 Rust 调试复用与 `pstack-grilling-suite-omp` 相同的本机路径配置：`[features.brick.mcp]` 的 `codebase_memory_mcp` 指向包含 `codebase-memory-mcp.exe` 的目录，`[features.brick.dap]` 的 `codelldb` 指向包含 `extension/adapter/codelldb.exe` 的解压目录。CodeLLDB 以 `Cargo.toml` 定位项目，支持启动和附加，启动时默认停在入口。

`Rust-skill` 通过 `grill-me` Brick 提供 `grill-me`、`grill-with-docs`、`improve-codebase-architecture` 及其依赖 `grilling`、`domain-modeling`、`codebase-design`。这些来源使用 `[features.brick.skills]` 的 `matt_pocock_skills` 路径，供手动调用，不改变 Task 的初始 Skill 设置。

**仅启动** 加载环境，不发送初始指示。新会话默认开启 Rust mode。用 `/rust-mode` 切换，恢复会话时沿用该会话的开关值。关闭后仍可手动调用技能和命令。

需要项目技能时，执行 `/sync-crate-skills`。技能保存在 Cargo 项目或 workspace 根目录的 `.omp/rust-skills/`，当前会话可按需读取。下次从根目录发起 Agent 或恢复到新进程时，OMP 会发现这些技能。若从成员目录发起，`${cwd}` 只指向该成员目录，Rust Router 可按需查阅 workspace 根目录。启动和恢复不检查依赖，也不生成技能。

按需自行安装和维护外部工具，确保 OMP 能通过 `PATH` 找到对应命令。代码导航使用 `rust-analyzer`。[rust-skill Brick](../bricks/rust-skill/brick.json) 已包含 [Actionbook MCP](../bricks/rust-skill/mcp.json)，并在[自身的声明](../bricks/rust-skill/setup.toml)中提供 `features.brick.actionbook-mcp`。网页研究需要 `@actionbookdev/mcp` 提供的 `actionbook-mcp` 和 `agent-browser`。缺少这些工具会限制相应功能，不影响固定技能。Suite 不自动安装或更新工具。

### 用 browse-pi 操作 Chrome

1. 在 Windows 上运行 `npm install -g @opencode/browse`。在 `config.toml` 的 `[features.brick.mcp]` 下将 `browse` 设为包含 `browse.exe` 的目录，重启后端。
2. 运行 `browse install --agent none`，在需要复用登录状态的 Chrome 个人资料中确认安装扩展。若未自动配对，运行 `browse pair`，在扩展选项中输入一次性配对码。
3. 用 `browse status` 确认 Chrome 已连接。用 `browse-pi` Task 发起 Agent，在 Pi 中用 `/mcp` 查看 Browse 连接。只有用户在已有标签页点击扩展按钮后，Browse 才能接管该页。

`--agent none` 不写入 Pi 全局 MCP 配置。若已在用户或项目配置中注册 Browse，不选 Suite 时 Pi 也可能加载它。

## Task 模型与删除

Task 的列表视图以紧凑清单展示名称、用途、Harness、模型／思考级别与 Suite。搜索支持名称、Harness、类型、模型、Skill 和 Suite 名称／ID，可与 Harness 筛选组合；计数显示当前匹配数与总数，清除筛选不会修改任何 Task。展开“查看配置与提示词”可读取Task 设置与完整 prompt；固定扩展统一在 Suite 页面查看，失效 Suite 的错误不必展开即可看到。

在一个窗口内填写基本信息、分组、卡面样式、发起配置和固定 prompt。可以选已有分组、新建分组或取消分组。只有点 **保存** 并收到后端成功响应后，共享定义才会更新。卡片背面和列表中的快捷分组仍单独立即保存。编辑器自动聚焦显示名、限制键盘焦点在弹窗内，按 Escape 不关闭弹窗，点击“取消”放弃修改，关闭后焦点回到原入口；保存期间不能取消。底部操作保持可达。Task、Suite 与其他入口共用[主界面导航](../../docs/usage.md#页面导航)。Task 和 Suite 均在第一组。

模型和可用思考级别以当前 [Task 选项目录](../task-options.toml)为准。`task-options.toml` 不在 Config 页面展示。`default` 沿用 Harness 默认值，不显式指定思考级别。修改选项目录后，下次打开编辑、保存或发起 Agent 时重新读取，无需重启。
删除 Task 时先询问是否删除，取消不发出删除请求；删除不影响已经发起的 Agent。

## 从 Task 发起 Console Agent

将普通 Task 的 `harness` 设为 `pi-durable`，或使用交付的 `pi-durable-test`。从 Task、Dock 或顶层 `Console` 入口点击「发起 Agent」，选择已登记的 Dock 和明确的模型；可调整本次的标题、补充说明、模型和思考级别，固定指示只读，不改写 Task。确认初始化后才新增并自动选中该 Agent 的 tab；初始输入投递未确认时会提示，不会自动重发。

Console 中的普通裸连 Agent 当前使用 pi-durable，不使用 Herdr，不兼容 Pi Suite、可选扩展或初始 Skill；普通裸连 Agent 不承担 chief 或 Map 管理职责。也可通过 [Trigger 调用 Task 型 Behavior](#启动时发起普通对话)发起。已有的不兼容选择需显式移除。`Console` 位于第二组。`agent` 列表不展示 Console Agent。chief 与 Map 的发起方式见[chief 入口](#chief-入口)及 [scheduler 使用与参考](scheduler.md#从选中-map-校验启动配置)。

对话标题下显示该 Agent 的模型（provider/model）和思考强度；切换、刷新或 Resume 后仍对应所选 Agent，不跟随 Task 后续修改。

普通刷新或重新打开首页时，若 `viewer` 列表非空，页面会打开第一条会话，否则进入 `Task`。选择 `Console` 即可看到活动 Agent；不用点 Resume 或重新发起。页面读取持久正文来补齐观察中断期间的消息和工具结果。若输入回执未确认，页面显示「未确认输入是否提交」，不会自动补发；可点击「按同一请求重传」，不会重复追加已经接纳的输入。待确认的原文和请求标识暂存在当前浏览器，以便关页再打开后仍能重传；未提交的草稿不跨刷新保存。

Agent 中每次 `read`、`write`、`edit` 或 `bash` 调用只显示一行，保留路径或单行命令及适用的范围／超时；长命令会省略，工具正文和输出不会显示。状态使用原生值，`done` 仅表示结束，错误和未确认的结果会单独标记。工具以服务用户权限执行；Dock 只决定工作目录，不是沙箱。

## HTML 阅读位置恢复

在 Dock 中点选 HTML 文件即可预览。点“全屏”进入整页阅读，点退出按钮或按 Esc 返回文件浏览视图。普通预览不读取或更新阅读进度。整页阅读按 Dock ID 和相对路径在当前浏览器本地记住最近 500 份文档的位置，不跨设备同步。

阅读时链接会记录 Dock、文件及滚动位置，刷新或直接打开链接可恢复对应的位置。点同一 Dock 内的 HTML 链接可继续阅读，浏览器后退可回到上一份文档；单纯滚动不增加历史记录。退出后清除链接中的阅读参数，保留 `layout` 等其他参数和本地进度。折叠内容按文档默认状态展示，文档或布局变化后，滚动位置不保证对应原来的文字。

文件读取失败、Dock 已取消登记或服务暂时不可用时，页面保留恢复目标并显示错误。可点击“重试”，或“返回 Dock”放弃恢复；Dock 已不存在时返回 Dock 列表。阅读模式仍只展示静态 HTML，不开放脚本权限。

## Dock 排序与 Git 工作树

在 dock 入口[调整分组和排序](../../docs/usage.md#dock-目录浏览与管理)。电脑与手机共享组间和组内顺序，「发起 Agent」中的 Dock 也按此顺序分组显示，顶部「最近使用」仍然单独列出。普通新增、登记或通过 **group** 移入的 Dock 排在目标组末尾。新组追加到已有自建分组之后。「未分组」默认最后，也可移到开头或中间。空组在 Dock 页面保留，不出现在选取工作位置的列表里。

在绑定到 Git 工作树根目录的 Dock 上选择「创建 Worktree」，输入新分支名称并核对预览。新分支从该工作树当前的 HEAD 创建，不带入未提交的修改。服务端在配置的 Dock 创建父目录 `core.roots.dock_parent` 下创建工作树。未配置父目录时不能创建。

例如，从 `team/app` 创建 `feature/login` 分支，新 Dock ID 是 `team/app-feature-login`，目录名是 `app-feature-login`。分支名中的 `/` 只在生成 ID 和目录名时替换为 `-`。分支、Dock ID 或目标目录已存在时不会复用或覆盖。如果工作树已创建但登记失败，分支和工作树会保留，错误提示会列出路径。

新工作树 Dock 沿用来源 Dock 当时的分组，紧跟来源 Dock，列表会定位并短暂高亮它。连续创建时最新的排在最前。此后两者独立归组，改选来源不会改变分组。也可以从关联工作树继续创建新的工作树。

### 在 Dock 列表查看合入状态

带 **WT** 标记的行是关联工作树 Dock。它显示当前分支、来源 Dock 和合入状态，取代列表里的未推送数。待提交文件数仍单独显示，进入 Dock 后的远程检查和同步操作不变。

从 A 创建 B，再从 B 创建 C，C 只和 B 当前检出的本地分支比较。任一方提交或切换分支时，列表按原有刷新间隔合并更新。比较只看本地提交历史，不访问远端。

| 状态 | 含义 |
| --- | --- |
| 已同步 | 双方 HEAD 指向同一个提交。 |
| 已合入 | 来源分支已包含这个工作树的全部提交，工作树仍落后于来源分支。 |
| 未合入 N | 工作树有 N 个提交不在来源分支的历史中。压缩合并或挑选提交后，原提交仍可能计入。 |
| 无目标分支 | 来源 Dock 当前没有检出本地分支。 |
| 来源不可用 | 无法比较，例如来源已取消登记。使用同一 Dock ID 重新登记同一仓库的工作树后可恢复关联。 |

对以前创建或手动登记的关联工作树，点 **设置来源 Dock**。已有来源时点来源信息即可改选或清除。只能选择同一仓库的其他工作树，不能形成循环。修改来源不切换分支，不执行合并，也不改变列表顺序。

### 删除 Worktree

**删除前请备份要保留的文件。** 对于 Git 关联工作树，选择「删除 Worktree」并核对完整路径。确认删除会移除整个工作树目录，包括 Git 忽略的 `.env` 等文件，再取消 Dock 登记。Git 分支保留。选择「仅取消登记」则保留目录和工作树。普通目录和 Git 主工作树只能取消登记。

如果有未提交修改、未跟踪文件、工作树锁、正在使用该目录的 Agent，或工作树内还有其他 Dock，服务会拒绝删除。先处理相应问题，再重新操作。

## 从 Dock 或 Task 发起 Agent

Dock 行与 Task 行的“发起 Agent”打开同一个弹窗，Dock 与 Task 均可重新选择。从 Dock 打开时预选该 Dock；从 Task 打开时预选该 Task 和已登记的默认 Dock；没有可用默认值时需手动选择。

点选 Dock 或 Task 可浏览列表，Task 按分组展示。方向键移动，Enter 确认，Esc 取消；手机上使用独立选择面板。顶部“最近使用”按当前浏览器分别保留最多 3 个成功发起的 Dock 和 Task，仅显示当前可用项，不改变默认选择或原分组。

**发起选项** 默认收起，摘要分两行显示 Harness、模型、思考级别和 Suite、初始 Skill。点开即可修改；选择不兼容时自动展开。“仅启动”不展示初始 Skill。

发起弹窗用亮紫色边框标出入口带入的 Dock、Task 和 Suite。弹窗自动选择的首个 Task 及其默认值不标色。修改选项后，对应边框恢复普通样式，改回原值也不再标色。切换 Task 会同时取消 Task 和 Suite 的标色，即使两个 Task 使用相同的 Suite；未变的 Dock 保留标色。关闭后重新打开弹窗，按本次入口重新标色。

默认选择 **启动并发送**。改选并点击 **仅启动**，会话照常加载所选环境并登记历史，不发送固定指示、初始 Skill 或本次输入，Retro 也不生成复盘上下文。在同一窗口切回“启动并发送”可继续编辑原来的输入。Pi 和 OMP 在所选宿主的终端中等待输入，pi-durable（包括 chief）在 Console 中等待输入。此选择不修改 Task。

历史 Agent 的 **Rerun** 打开同一个发起弹窗，沿用上次是否发送初始指示的选择，按已记录的来源 Task、harness、Suite、model、thinking、初始 Skill、固定 prompt、Dock、补充说明和快捷标题预填。没有已记录的快捷标题时使用新的显示编号，不从旧名称猜测标题。缺失信息沿用发起弹窗默认值，可手动补充；不读取当前 node.input 补造历史输入。历史选择不可用时仍打开窗口并提示，修正后才能发起。确认后发起独立 Agent，不加载历史聊天正文，也不继承旧 workflow 执行身份；Suite 资源内容仍使用当前定义。

发起弹窗的 Dock 选项只显示稳定 ID，不显示本机绝对路径。选择 Task 后可展开默认收起的 **Task prompt** 区域，只读查看本次固定指示；Rerun 有历史 prompt 时显示该历史值，可填写 **补充说明**，不修改固定指示或 Task。选择初始 Skill 后可展开 **Skill 参数** 单独填写。

首次选择和每次切换 Task 都将 Harness、Suite、model、thinking 和初始 Skill 刷新为该 Task 的设置，之后仍可手动修改。发起弹窗与 Task 编辑器共用选项联动和兼容性校验：切换 Harness 将 model、thinking 重置为“沿用 Harness 默认值”，保留 Suite 和 Skill；不兼容的选择须显式修正。切换模型保留兼容的思考级别，不兼容则重置并提示。

弹窗顶部实时预览发起名称。提交前可在底部操作栏填写 **快捷标题**，窄屏时输入框位于按钮上方。按 Enter 只结束编辑，不会发起 Agent。标题为单行纯文本，忽略首尾空白，允许重名，清空后恢复显示编号。切换 Task 和 Dock 不清空快捷标题。补充说明随内容伸缩，达到可视区域高度的一半（手机为 40%）后可在框内滚动，不截断输入。手机上编辑补充说明时，软键盘挤占可视区域后会暂时隐藏其他字段和底部操作栏；点击 **完成** 或收起键盘即可回到表单，不会发起 Agent。长文也可手动开启 **专注编辑**，收起键盘后仍保持专注，点击退出或按 Escape 回到表单。只切换 Dock 不重置 harness、Suite、model、thinking、Skill 或补充说明。重复选择当前 Task 或 Dock 不会清除已有名称预览。后端先合并 Task 默认值与本次覆盖值，再校验实际选项；覆盖后有效的选择无需先修改 Task。所有修改仅用于本次 Agent，不回写 Task；关闭后重新打开不保留临时修改。点击发起或仅启动后，Pi 和 OMP 的发起弹窗保留表单，并在下方显示只读进度。终端启动后，**初始化 Harness** 会显示正在等待 Pi 或 OMP 初始化。后端确认原生会话身份时，这一项显示已完成。Agent 接入和输入就绪分别显示，确认顺序不限。关闭弹窗不取消发起。

名称预览与发起请求均接受可选 `harness` 和 `suite`。省略时沿用 Task，`suite: null` 表示本次不选 Suite。发起请求还接受本次固定指示 `prompt`，省略时沿用 Task，空字符串表示本次不提交固定指示；不修改保存的 Task。手动发起可提交可选的 `quickTitle`，`expectedName` 应为替换后的完整预览名称。自动发起的 node、manager 和 chief 委派仍使用其 Task 配置，不继承其他手动 Agent 的覆盖值。

手动发起、Rerun、Trigger 与委派只指定 Dock，不选择 Herdr 的展示位置。App 和 TUI 按工作目录末级名称匹配唯一容器；无法取名或确认同名容器不存在时使用 所选实现的 `config.workspace_name` 配置的唯一默认容器。目标歧义、畸形清单或查询失败不会触发兜底。实际位置请在所选宿主中查看。Pi 和 OMP 发起时均须确认原生身份、接入和输入就绪，包括“仅启动”和没有初始指示的情况。需要发送时，后端向本次会话的 connect-argo 投递初始指示，不操作终端。显式选择的初始 Skill 交由宿主按用户输入解析，即使它未列在模型的技能清单中。普通文本即使以斜杠开头也不作为命令执行。投递结果不代表 Skill 执行结果。`inputSubmitted: true` 只表示已发起原生调用，不表示模型已读或完成；初始化也不改变会话的在线状态或关机监听。

Pi 和 OMP 从准备环境到投递初始指示共用 30 秒。遇到临时上报故障、输入连接未建立或接收端明确表示尚未提交且可以重试时，系统等待 500 毫秒再试。重试不重启进程，也不延长时限。发起窗口显示当前阶段的重试次数和最近原因。超过时限后，本次结果不再改变。

手动发起 Pi 或 OMP 成功后，页面会[打开本次原生会话](../../docs/usage.md#阅读和回复原生会话)。发起成功或可重新投递时，发起结果中的 `session.harness` 和 `session.sessionId` 标识本次会话，不能用同组其他会话替代。

初始指示投递失败时，可在本次发起窗口向原会话手动重新投递。若投递结果未知，请先检查原生终端，避免重复执行。手动投递不改变原发起结果。关闭窗口或刷新页面不会补发，历史记录也不提供补发入口。

排查发起耗时可在后端标准错误中按 `launchId` 查找 `event` 为 `agent_launch` 的 JSON 行。`ms` 中的各项是从本次发起开始算起的毫秒数，不能相加。`prepare`、`hostLaunch`、`nativeIdentity`、`registration`、`admission` 和 `inputReady` 分别记录准备完成、宿主返回、原生身份确认、登记、接入确认和输入就绪。`submissionStart` 到 `submission` 是提交耗时，`total` 是本次发起总耗时，不含模型作答。未观察到或跳过的事件为 `null`。`failedAt` 指出失败的步骤，`inputOutcome` 区分未提交、被拒绝和结果未知。`reportRetries` 和 `inputRetries` 分别记录上报和投递的重试次数。`lastReportError` 和 `lastInputError` 只记录已知错误类别。上报从未到达时，后端无法取得扩展侧的错误原因。

发起结果中的 `harnessStartOutcome` 只表示 Harness 进程的启动结果。Agent 接入和初始指示投递分别显示。Trigger 的发起情况见[查看执行结果](#查看执行结果)。Resume 在所选历史记录旁显示启动和接入情况，不重发初始指示。

丢失启动回执时，若已独立确认受管接入，仍可照常投递，不会重新启动。原本支持的定位或关闭因此不可用时，当前会话会提示受影响的操作；宿主本身不提供这些操作不算故障。

启动未确认时先核实终端，避免重复启动。已启动但接入超时时，请检查终端和 connect-argo 扩展；没有登记就不会出现当前会话名册。已接入后，未提交、接收端明确拒绝和投递结果未知会分别显示在发起结果和当前会话处。回执丢失或无法确认时，初始指示可能已发送。即使没有观察到工作状态或刷新页面，也不会自动重发。会话和历史保留，可在原生终端检查并继续。在线仅上报的会话不接收输入；定位失败或原终端控制失效不等于会话已结束。

App 的已保留启动归属用于核实当前定位目标；它不再作为 Resume 的进程存活门禁。Agent 的 connect-argo 登记尚未清除时拒绝 Resume，清除后允许恢复，不推断旧进程一定退出。原目标核验失败仍不能伪称定位成功，不删除 Agent 历史。

## chief 入口

Console 中的 `chief` 按钮每次点击都读取后端当前 chief，不使用浏览器本地选择。有当前 chief 时，通过 `POST /api/chief/locate` 只定位当前登记的原生目标，不自动恢复；需要恢复时进入该 Agent 历史并选择具体记录。仍在启动、结果不确定或查询失败时显示反馈，不另建 Agent。

后端没有当前 chief 时，打开既有 Agent 发起窗口，只列出 `harness=pi-durable` 的 chief Task。初始选择为 `durable-chief-bot`、`default/bot-playground`，预览名称为 `Chief · 显示编号`，填写快捷标题后为 `Chief · 快捷标题`。可以改选其他 pi-durable chief Task、已登记 Dock、模型、思考级别及本次名称，修改仅用于本次启动，不保存 Task。pi/omp chief Task 不再可选。

默认 Dock 未登记时，显示“请选择已登记 Dock”，“发起”按钮保持禁用；必须手动选择有效登记，不自动选用唯一项，也不创建目录或绑定。初始 input 与成功／失败反馈继续使用同一窗口。启动与其他浏览器竞争时以服务端接受／拒绝为准，不自动重试。

`omp-chief-chat`／`pi-chief-chat` 固定入口已退役；pi-durable chief 由原生模块装配，不经过 Task 固定扩展目录。原生只读 `chief_definitions` 查询及角色指引是否实际消费，由跨仓入口专项分别验证，不由扩展清单或启动成功推断。

chief 先呈现已核实的复用方案。用户拒绝复用时，由用户决定是否另行创建能力或停止；同意创建不等于授权执行原业务。启动委派后，chief 不阻塞等待业务完成，也不把启动回执当作交付；收到报告后呈现结果，不自动发起下一项工作。

仅启动 chief 时仍取得当前 chief 身份，不自动发起首轮对话。选择「启动并发送」但合成内容为空时，同样等待用户输入。

## 当前 chief 的后端权威

pi-durable chief Task 经 `POST /api/agents/console`（`purpose=chief`）发起，通过 `POST /api/chief/locate` 定位，并经 Console 历史显式选择记录恢复；所有入口共享同一占位，不按浏览器、Dock 或 Task 分区。pi/omp 的 generic `/api/agents` chief 入口已退役。手动发起和 Trigger 调用 Behavior 都须先取得本次服务的占位，再启动 pi-durable；chief 启动须在提交初始输入前确认真实原生身份并保存来源。普通会话的名称、客户端声明角色或同名 Task 不授予 chief 资格。

- `GET /api/chief` 返回 `{current: null}` 或 `{current: {claimId, launchId?, agentId?, phase}}`。`claimId` 是本次授权身份，不是密码；`launchId` 标识本次发起，`agentId` 仅在原生身份已确认或用户明确恢复该历史 Agent 时出现。
- `phase` 为 `starting`（新发起）、`resuming`（恢复占位）、`awaiting-registration`（身份已确认，等待登记）、`registered`（Agent 的角色已确认，不代表在线）或 `uncertain`（已尝试的外部效果未确认）。不能把无 `agentId` 的占位或 `uncertain` 当作“没有 chief”再次发起。
- `POST /api/chief/qualify` 接受 `{agentId}`，要求本次有效的在线接入凭据，且该 Agent 持有已确认的当前 chief 角色，才返回 `{current: {...}}`。委派与报告接收在实际授权点重新判断，不缓存先前的成功回执，不以工具存在或 Task 类型代替当前资格。
- 同一原生 session 最多有一条有效登记，同一 Agent 最多有一条业务登记。离线保留期间仍占用，但不能执行业务；有效心跳可恢复在线。同一次服务运行中，注销或保留期结束只解除接入占用，不释放当前 chief 身份。服务重启后，即使原进程仍存活或重新接入，也不能自动恢复该身份；必须新建 chief 或从历史明确 Resume。旧凭据不能复活。
- `POST /api/chief/release` 接受当前 `{claimId}`，明确注销该授权，返回 `{current:null, released:{...}}`；陈旧 claim 返回 `409 chief-not-current`。这也用于用户检查不确定的外部现场后明确解除尚未绑定的占位。不会终止进程、删除原生 Agent 或把不确定效果改称未发生；已解除的事实仍保存在权威记录中。

冲突的发起／恢复／登记返回 `409 chief-occupied`，不排队或自动重试。明确的外部启动拒绝释放未绑定占位；超时、不可理解响应或无法观察外部命令结束保留占位与不确定事实。权威存储失败返回 `chief-storage-failed`，不当作空状态继续启动。

当前 chief 身份及发起／恢复占位只在本次服务运行中有效，后端重启后 `GET /api/chief` 返回 `{current:null}`。旧 chief 的进程存活、自动重连或心跳都不能重新取得身份；用户可以新建 chief，或从历史明确 Resume，成功后取得新的授权身份。不确定占位也随重启清空，但这不证明先前外部启动未发生，不会自动重试旧请求或终止旧进程。

历史 chief 归属与已释放记录仍位于运行目录下的 `session-history.chief.json`，使用既有原子持久化。旧文件中的当前身份不再恢复。重启不清除 Agent 历史、委派、执行关联、报告或接收确认；没有当前 chief 时，合法报告仍保存，但不通知或自动补投。这些规则同时适用于原生 chief 和 pi-durable chief，不承诺唯一存活进程，也不迁移对话上下文。

## Task 类型与固定角色扩展

在 task 入口新增或编辑 Task 时，pi/omp 只允许普通（`normal`）Task；流程管理者（`manager`）和需求分流者（`chief`）只允许 `pi-durable`。普通 Task 可从 Dock 或 task 入口独立发起 Agent。Pi 和 OMP 普通 Task 也可用于节点执行。pi-durable manager 只通过 Map 发起。pi-durable chief 可从 `chief` 入口发起。[Trigger 调用 Task 型 Behavior](#task-类型与发起配置快照)可发起普通 Agent 或 pi-durable chief。

随仓 `meta-data/tasks.json` 提供默认预设：稳定 ID 为 `durable-chief-bot`，初始名称为 `chief-bot`，`taskType: "chief"`、`harness: "pi-durable"`，默认 GPT-6.1-Sol / medium，不选择 Suite 或初始 Skill，固定 prompt 为空。通过既有 `GET /api/tasks`、`GET /api/tasks/{id}`、`POST /api/tasks` 和 `PUT /api/tasks/{id}` 管理，沿用当前模型、思考级别、Suite 与持久化校验。编辑名称不改变其 ID 或用途。该预设是可编辑的定义数据，不是在发起 Agent 时生成的新 Task；自定义或空的存储文件也不会被运行时隐式补入默认预设。定义保存成功不表示 chief 原生扩展、唯一会话权威或模型职责已验收。

角色扩展的适用规则由代码固定：pi/omp 只保留 node-agent 与 chief-report；pi-durable chief/manager 由原生模块装配。workflow 派发普通工作节点时强制加载对应宿主的 node-agent；显式结束节点例外，启动和恢复均使用普通 Agent 环境，不加载 node-agent。角色扩展不能勾选、取消或混装；Task 编辑器不展示节点角色固定项。其余固定项由 System 和 Common 提供。Task 不再接受、保存或运行旧 `extensions` 选择，空数组同样被拒绝。

产品扩展位于 `lib/extensions/`；代码按稳定 ID `omp-node-agent`、`pi-node-agent`、`omp-chief-report`、`pi-chief-report` 识别固定角色；`manager-chat`、`chief-chat` 已退役。实际工具、Prompt 和原生扩展运行能力须由 Pi-Babel 及宿主环境提供；配置保存或页面展示成功不代表原生加载已验证。缺失或不可用入口在发起时明确报错；有 Task 环境依据的新进程 Resume 同样拒绝缺少必需入口的配置。

需要新进程的 Resume 使用 Agent 已记录的发起选项；缺少记录的旧 Agent 才读取来源 Task 的最新环境。执行归属沿用原 Agent 的持久 Run 和节点关联，包括 retry 前保留的旧执行。报告能力单独按保存的 chief 委派关联装配。子 Run 管理者保留管理者与父节点双角色；结束节点保留执行关联，但与独立普通 Agent 一样不加载节点角色。只有没有 Task 环境依据的原生会话才保留默认发现。Resume 不新建 Run、执行或委派，不重放初始消息、Skill 或 input，也不接管或跨宿主迁移 Run。有发起选项记录时重新应用已保存的 model、thinking；不冻结 Suite 资源内容，也不热更新现有进程。

### 数据格式要求

Task 必须显式包含 `taskType: "normal"`、`"manager"` 或 `"chief"`；不接受旧 `node` 类型，也不在运行时自动转换或补类型，缺少类型的 Task 文件会报 `tasks-corrupt`。

`tasks.metadata_file` 不接受旧的 `[[extensions]]` 声明。节点执行身份与既有 Agent 的恢复语义不因 Task 分类而改变。

## Task 配置与原生存储

Task 预设和选项目录的位置见[定义数据与运行数据](#定义数据与运行数据)。

Task 配置分为两组：

- **task launch config（发起配置）**：初始消息、初始 Skill 调用、model 与 thinking。初始动作仅在发起时执行；有发起选项记录的 Agent 恢复时重新应用 model 与 thinking。
- **env config（会话环境配置）**：Suite 引用及固定扩展；发起 Agent 时加载，Resume 需要新进程时也加载。

手动发起 Agent 时，初始 Skill 默认使用所选 Task 的配置，可替换为另一个 Skill 或选择“无”；选项范围与 Task 编辑器相同。每次打开弹窗重新读取 Task 和选项，切换 Task 时重置为新 Task 的默认 Skill，不保留上次覆盖。本次选择不回写 Task，不改变固定 prompt 或本次 input；Retro 使用相同规则。Map 与 pi-durable chief 自动调用仍使用 Task 配置，Resume 不重放初始 Skill。发起 Agent 的请求中的 `skill` 字段省略时沿用 Task，字符串表示本次选择，`null` 表示取消。选中初始 Skill 后，可为本次发起填写 **Skill 参数**（可选字符串 `skillArgs`）。参数按原文传递，与技能名及随附指示分开；更换 Skill 清空参数。历史发起选项保存本次参数，Rerun 预填，Resume 不执行。

初始 Skill 调用是随初始消息提交的动作，不是加载型 Skill；Task 固定 prompt 与本次 input 都属于用户输入，不是系统提示词注入。Task 自身不单独选择加载型 Skill 或系统提示词；加载型资源由所选 Suite 声明提供。

原生会话文件和附属记录由 Harness 管理，Pi-Argonauts 不搬动文件或修改 Harness 的原生配置。发起 Agent 不保证新建原生对话；Harness 自身的自动续接设置不属于 Pi-Argonauts 的功能。

### Task 公开创建接口

通过[已授权的调用方](#自动化调用主界面接口)操作。创建 normal Task 前，用 `GET /api/tasks` 读取已有 `tasks` 与当前 `options`，按本次需求选择合法执行配置。

`POST /api/tasks` 接收 `name`、`harness`、`taskType`、`model`、`thinking`、`skill`、`prompt`、`suite`，可选 `group`、`defaultDock`、[卡面样式 `cardStyle`](#task-卡片和列表)；创建普通 Task 时 `taskType` 为 `normal`，无初始 Skill 或 Suite 时对应值为 null。ID 由服务分配，不提交 `id` 或已退役的 `extensions`。字段校验以当前 `backend/src/tasks/mod.rs` 的 `TaskInput` 为准。

创建成功返回保存后的 `tasks/options`，不是单个 Task。核实新增对象的真实 ID，再以 `GET /api/tasks/{URL编码ID}` 从响应 `task` 完整读回；配置由服务持久化，不绕过接口写底层配置文件。此接口只创建定义，不启动 Agent 或执行目标业务。

### 仅修改 Task.prompt

仅修改既有 Task.prompt 时，使用调用方明确提供的配置服务，结合本文“Task 类型与固定角色扩展”“Task 单 Suite 选择与删除影响”核实：

1. `GET /api/tasks/{URL编码ID}` 取得完整 `task`，与本次修改前的完整配置比较。查询 Behavior 目录核实全部绑定及共享影响；目录问题妨碍判断则阻塞，新增共享影响须确认。目标身份不得从名称或 cwd 推断。
2. 按 `meta-data/docs/workflow-runtime.md` 的“公开接口与持久字段参考”检查真实执行关联及运行使用：目标不是执行者或本流程执行者的 Task，不受 running/paused Run 的配置不变约束。覆盖管理者 Task、保存的执行 taskId 和关联 Map/Behavior 的 Task 引用；记录或定义不可读则阻塞。暂停、未接管、节点完成或 Agent 空闲不解除禁写，不操作运行状态绕过。
3. 核实本次仅改 prompt 的保存授权，保存前重读完整配置、绑定与运行使用，变化则停止。Task 接口不提供 Behavior 式 revision；使用原配置比较，不自造版本号或宣称跨进程锁。
4. `PUT /api/tasks/{URL编码ID}` 完整提交 name、harness、taskType、model、thinking、skill、prompt、suite，仅替换 prompt。ID 只用于 URL，suite 原样保留稳定 ID 或 null；不发送已退役 extensions。请求／响应以当前契约为准，不明时核实 `backend/src/tasks/mod.rs` 的 TaskInput 和 `backend/src/lib.rs` 路由；字段不能无损保留则停止。PUT 返回 tasks/options 列表。
5. 再次 GET，核对 prompt 与已确认的目标文本逐字一致、全部非目标字段及绑定不变。失败或效果不明时先查询实际效果，保留错误和部分生效事实，不盲重试或回滚。按本次交付要求提供完整读回配置与核对结论。

适用于独立 Agent 与 workflow 中获准的 Task.prompt 修改；只读核实与保存读回不能证明实际模型或业务效果。

## Agent 身份与接入生命周期

`agentId` 是持久分组身份。原生会话以 Harness 类型和原生 session ID 区分，最多归属一个 Agent；没有可靠分组证据时保留为未分组。来源 Task 和实际发起选项属于具体记录，备注、Run 和 chief 角色属于 Agent。切换原生会话不能沿用旧接入，也不能仅凭曾在同一个终端运行就继承分组。

原生会话与 Agent 都只允许一个有效登记。本次接入使用独立 token；离线保留期暂停业务操作并阻止 Resume，匹配 token 的心跳可以恢复在线。注销成功、超期清除和后端重启撤销旧资格。已知原生会话重新接入或恢复时仍沿用原分组。消息投递和定位只核验唯一的当前在线登记和对应宿主目标；原登记失效、会话已切换或目标无法核实，都不会按名称、目录或历史顺序改选。

不增加存活进程账本，不保证后端重启后恢复旧运行状态。登记清除后旧进程可能仍存活，但旧 token 不能刷新、注销或操作新的登记。普通 Agent 历史存入运行目录下的 `pi-argonauts.db`。

## Agent 会话名称

当前会话名册和历史中的原生记录都优先显示 Pi 或 OMP 的原生名称，其次是本次发起名称，两者都没有时显示原生会话 ID。历史章节使用 Agent 发起时确认的标题，只有一条同名会话时只写一次。OMP 自动生成标题、手动改名、fork 或 Resume 都不会改变 Agent 名称。没有保存标题或发起名称的手动接入 Agent，才使用组内首次收录时间最晚的会话名称，时间相同时取最后收录的一条。

connect-argo 在登记时读取原生名称，之后每 10 秒随心跳检查变化。清空原生名称会恢复显示发起名称或原生会话 ID；读取失败保留上次已知名称。Pi-Argonauts 不改写原生名称。Herdr Tab 只在创建时命名：新发起用发起名称，Resume 用所选会话上次同步的显示名称，打开后不跟随改名。

## 历史 Agent Retro

历史 Agent 下每条原生会话记录的 `Retro` 打开既有发起 Agent 弹窗，明确选择该记录，不恢复原会话，也不自动提交。Task 默认选择 ID 为 `task-retro` 的预设；缺失时留空提示，允许改选，不自动创建。Dock 仅在历史 cwd 与当前登记目录唯一匹配时默认选择；缺失或多个 Dock 共用该目录时由用户选择。

请求携带 `retro: {agentId, sessionId, harness}`。后端核对 Agent 归属、Harness 类型和所选文件的原生会话头，复盘输入只引用核验通过的这一份文件；编辑复盘方向不改变目标。文件未记录、缺失、损坏或与身份不符时不发起复盘，不按名称、目录或记录顺序查找替代会话。本次选择和输入都不修改 Task 预设或历史。

## Console 历史 Retro

在 **Console → 历史** 中，点击普通对话、chief 或 Map 管理者旁的 **Retro**。运行中的对话也可复盘。弹窗预选 `task-retro-pi-durable` 和原 Dock。确认复盘对象，按需补充复盘方向，再点击 **启动并发送**。这会另行发起 Agent，不恢复或打断原对话。

随仓预设使用 OMP 和 `/retro`。它从所选记录的根 conversation 开始，只读查看消息、工具调用，再按需追查子 conversation、委派和节点执行 Agent 的原生会话。独立 Map 的复盘起点是管理者对话。复盘 Agent 只分析并提出建议。

复盘方向和记录位置只用于本次发起，不改写 Task。历史目录保留但部分对话文件已丢失时，仍可发起复盘。选择 **仅启动** 则不发送复盘指示。

## 历史 Agent Resume

在 `agent` 历史中展开具体 Agent，从其原生会话记录选择 `Resume`。会话标题、Harness 类型、工作目录和收录时间直接显示；来源 Task、Suite、模型、思考级别、初始 Skill、原生会话 ID及文件路径放在默认折叠的“会话详情”中。请求为 `{agentId, sessionId, harness}`，后端校验记录归属及原生身份，不自动选择“最新分支”。所选 session 或其所属 Agent 仍有登记时，在线和离线保留期都阻止恢复；登记清除后允许新进程恢复，不核实旧进程是否已经退出。恢复沿用 Agent 身份、获得新 token，不自动继续中断任务，也不重放初始消息、Skill 调用或 input。

新启动的 omp / pi 会话可能尚未写入原生文件；pi 在首次用户或助手消息出现后才创建文件。Pi-Argonauts 可按[受限原生路径规则](../../docs/adr/0014-unpersisted-omp-startup-identity.md)保存身份及预期路径，但这不代表文件已落盘或当前可从磁盘恢复。历史库中的内部 `startupIdentityPath` 仅由可信发起流程写入，普通 register 上报不能设置或覆盖；历史列表不公开该字段。所选记录已保存文件地址时，缺失、损坏或文件头身份不符都拒绝恢复，不改用其他文件或退回到按 ID 启动。只有未保存文件地址的记录可按精确原生 ID 加载。未核实实际原生会话和有效接入不报告完整成功；不新增后台落盘检查。

后端在调用宿主前按以下顺序选定本次工作目录：所选记录的原始目录、经原生身份核验的会话文件头目录、可唯一确认归属的 Git 主工作树、发起时所选 Dock ID 的当前本机绑定、全局缺省恢复目录。主工作树只认已登记仓库中 Git 仍保留的精确 checkout 关联，不按目录名或宿主位置推断。

可在本机配置的 `[sessions]` 下设置 `default_resume_directory`，相对路径以声明它的配置文件所在目录为准。显式设置的目录失效时，恢复失败，不再换用其他目录。

未设置该项时，Herdr App 和 TUI 使用当前实现的 `config.workspace_name` 查找已登记的 Dock。例如，配置为 `bot-playground` 时先查同名 ID，未登记才查 `default/bot-playground`。配置名含 `/` 时只查完整 ID。后端使用该 Dock 在恢复时绑定的本机目录，不读取 Space 或 Workspace 的目录。找不到绑定或绑定目录不可用时，不启动 agent。

恢复时重新按本次工作目录选择展示位置，不找回历史 Workspace、Space、Tab 或 Pane。

恢复成功前须核实实际工作目录与选定目录一致，并核实原生身份。Pi 必须精确匹配；OMP 还可打开同目录下通过 `continuationOf` 无歧义追溯至所选记录的续接副本（含两端最多 64 个身份，不允许循环）。普通 fork 不适用。续接时按实际身份和文件登记，获得新凭据，保留原 Agent 及所选记录，不合并其他分组。Resume 成功后，页面将实际恢复的会话加入 [viewer](../../docs/usage.md#阅读和回复原生会话)，不自动跳转。OMP 打开续接副本时，加入的是副本而非原记录。页面显示目录降级原因和实际目录。Resume 不执行代码 checkout，不用临时目录改写原始工作目录或 Dock 归属，也不直接改写原生聊天文件。

所有新发起的 Task Agent 均保存本次实际发起选项，包括手动发起、chief 委派和 Map 的 manager／node。记录保存选项值，不保存 Suite 资源内容。手动发起另保存输入框原文，保留空字符串与旧数据缺失的区别，不保存拼接后的最终提示词。

有发起选项记录时，新进程使用记录中的 harness、Suite、model、thinking 及适用角色配置，不因来源 Task 修改或删除而改选。Suite 按已记录的 ID 加载当前定义；选项记录不冻结扩展、技能或工具文件。即使原生对话中切换过模型，恢复仍重新应用发起时的 model、thinking；`default` 不生成显式覆盖参数。记录中的初始消息、Skill 和输入框原文不会重放。所选 Suite 不可用时明确失败，不改用 Task 的 Suite 或静默回退。

没有发起选项记录的旧 Agent 沿用原恢复逻辑，读取来源 Task 的最新环境；无 Task 环境依据时仍必须加载 connect-argo，其余资源可使用 Harness 原生默认发现。不会用当前 Task 补造历史发起选项。无法加载必需集成时启动前报错；已启动但接入未确认则显示部分结果，不自动再次启动。修改 Task 不会重新配置已经运行的 Agent。

历史记录支持多行纯文本备注，电脑与手机共享；备注不会发送给 agent 或修改原生聊天记录。

App 的运行目标关联仅保存在本次 Pi-Argonauts 服务器内存中。发起 Agent（包括 Run／chief 发起）与 Resume 共用启动及身份核验流程；取得可靠原生身份后保留目标关联，不以初始输入提交成功为前提。这些关联用于当前目标定位，不替代 connect-argo 登记占用。Resume 由登记是否清除决定能否启动，不保证唯一存活进程；登记清除或后端重启后旧进程可能仍存在，但旧接入凭据已失效。

Resume 提示只显示恢复结果、降级影响及必要操作，不显示终端内部 ID 或启动名称。若页面显示“恢复结果未确认”，先在 Herdr 中检查会话，避免重复启动；服务不会自动清理或重试。未取得原生身份的启动不保留待确认记录；来源 Task 缺失不能绕过必需接入要求。这些情况下再次手动 Resume 可能另建 Tab／进程加载同一 Agent，并不意味着创建了不同的原生 Agent。此机制不保证发现服务器运行前或外部启动的所有 Agent，也不能仅凭终端存活证明同进程切换原生会话后的当前身份。
