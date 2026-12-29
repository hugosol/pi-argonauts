# 测试指引

当前 Map 使用 pi-durable 管理者。按[文件变量交接验收](../workflow-runtime.md#文件变量交接验收)核对定义、HTTP、文件和原生调用。不要转换旧记录或重放业务。[旧版验收指引](https://github.com/hugosol/pi-argonauts/blob/177df0330cce6c869f1d8fe1213e4d9cd3076626/docs/agents/testing.md)仅供查阅，不作为发布验收入口。

黑盒验收代码已迁至独立项目 `pi-argonauts-tester`。按所用 shell 设置 `$TESTER` 和 `$BOT`，分别指向验证项目与本次被测产品 worktree 的绝对路径。两个项目不必相邻。

在 PowerShell 中，相对的 `CARGO_TARGET_DIR` 从 `$BOT` 解析。未设置时使用 `$BOT/backend/target`。

```powershell
$TESTER = 'C:/absolute/worktrees/pi-argonauts-tester'
$BOT = 'C:/absolute/worktrees/pi-argonauts'
$env:PI_ARGONAUTS_WORKTREE = $BOT
Set-Location -LiteralPath $BOT
if ($env:CARGO_TARGET_DIR) {
    $env:CARGO_TARGET_DIR = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:CARGO_TARGET_DIR)
} else {
    $env:CARGO_TARGET_DIR = Join-Path $BOT 'backend/target'
}
```

`sh`（包括 Git Bash；行内 `NAME=value command` 示例也用此语法）：

```sh
TESTER='C:/absolute/worktrees/pi-argonauts-tester'
BOT='C:/absolute/worktrees/pi-argonauts'
export PI_ARGONAUTS_WORKTREE="$BOT"
cd "$BOT" || exit 1
```

产品构建与常规回归从 `$BOT` 运行。`run.py` 从 `$TESTER` 启动场景，并按 `--pi-argonauts-worktree "$BOT"` 绑定产品根。直接执行验证项目的 `scripts/` 设施自测时，使用上面设置的 `PI_ARGONAUTS_WORKTREE`。传给验收脚本的文件路径使用绝对路径。要求独占构建目录的场景须在构建前设置本次独立的绝对 `CARGO_TARGET_DIR`，并在验收时使用同一目录。

完整入口见验证项目 `README.md`。本文记录入口选择与安全约束；测试结果和性能记录留在运行日志中。

## Agent 身份与接入资格专项

命名见 [ADR 0032](../adr/0032-rename-chat-to-agent.md)。本节描述 [ADR 0021](../adr/0021-chat-identity-and-connection-authority.md) 的接入资格和 [ADR 0022](../adr/0022-session-identity-and-fork-groups.md) 的会话身份、重连与 fork 分组验收。

[ADR 0021](../adr/0021-chat-identity-and-connection-authority.md) 的验证同时区分持久 Agent 身份、原生会话身份和本次接入资格。旧用例仅以原生 `sessionId` 上报或在关闭 connect-argo 后继续调用 workflow，已不满足新版契约，不能通过兼容分支保留通过结果。

- 在 `backend/` 运行 `cargo test --locked --test session_history session_identity_fork_groups`，使用临时数据库和公开 HTTP 接口核对身份、归属与重启后的历史。不得操作真实数据或生产写入进程。
- 后端定向验证覆盖接入签发、不可变 token、离线业务拒绝、有效心跳恢复、清除后旧请求拒绝、会话切换记录、Resume 占用与显式记录选择。角色授权仍独立验证，token 有效不能替代 claim 或 execution 归属。
- 原生专项须实际驱动主会话回退、编辑后重发，观察原生 ID 改变而 Agent ID 和接入保持；仅手发 `session` HTTP 不证明事件桥接有效。subagent 不得进入主 Agent 记录。
- 页面专项核对每条原生记录的 Resume/Retro 选择、在线与离线保留的阻止反馈、备注和 Run/chief 链接。必须观察实际所选记录，不能只检查标签。
- 发起与 Resume 的默认环境降级仍须加载 connect-argo。启动 argv 只证明装配参数，须另取登记成功和原生恢复证据。token 不进入截图、SSE、日志、模型请求或持久历史。
- 手动 off/on 创建新 Agent；历史 Resume 沿用原 Agent 且获得新凭据。后端重启后旧 token 失效，不承诺恢复旧运行状态。迟到注销不能删除新登记。
- 关机相关验证继续使用安全关机壳，不授权实际关机。正式迁移与部署不由自动验收授权。

## 验收脚本的共享设施

验证项目维护进程隔离、原生观察、模型传输、证据收集和设施自测。其 `README.md` 说明通用入口；本文和专项页保留产品场景的授权、配置和通过条件。网络护栏、Schema、文档检查和构建脚本仍由产品仓维护。

- 只操作本轮拥有的进程、窗口、会话、目录和端口。生产后端用于隔离业务验收；涉及系统关机的自动 dock 使用安全关机壳。安全壳不能替代指定的生产后端，自动验收不授权实际关机。
- 默认使用数值回环。Windows 原生场景显式选择 49152–65535，避免 `port=0` 不落在所需范围。仅启动前证实端口已被占用时可重新选端口；不得据此重放业务或模型请求。
- 真实模型、具体凭据、外网、LAN／mDNS、符号链接和现有用户会话的授权分别成立。不要发现、复制或刷新用户认证。将证据与密钥分开，清理前确认所属进程和相关后代实际退出；退出码、目录可删除或事后 PID 查询都不足以证明退出。

## 真实模型验收的范围

- **原生机制允许逐步驱动。** 按真实回执发出明确的用户指令，观察实际工具调用、必要的原生确认、正确的 execution 和公开读回。验收器不代模型调用工具、伪造确认、补写运行状态或材料。受控 provider 可证明机制，不能证明真实模型自主选择或业务质量。
- **自主交接不指定工具顺序。** 当场景要求模型自行判断何时交接，驱动只给业务目标和获授权的业务输入。普通节点应自行在成果 `report` 前决定 `approve`；进度 `report` 可以更早。不能把逐步教它 `approve` 再 `report` 算作证明。结束节点不承担普通节点的批准职责。
- **诊断可读内部实现，验收使用约定的公开界面。** 预期独立于被测算法。将原生身份、真实工具回执、公开持久事实和实际文件字节互相归因。批准、报告、命名交付和显式 complete／finish 分别取证。通知提交不等于模型已读，界面确认不等于持久化；有限窗口只证明窗口内的观察。
- **验收程序可用不等于产品通过。** 分开记录运行了哪些格、完整覆盖是否满足、证据及来源、必要仓库检查、原始失败和清理失败。过滤、native-only、缺权限或依赖、受控替身和部分通过不能补齐约定的真实矩阵。保留未覆盖项，不降低条件、不用重试改写失败，也不把缺失的 Agent 验收转成用户签收。

## 测试归属

保留后端集成测试、前端交互测试和真实浏览器验收三个运行层级，各层内部按业务所有者归组，而非按测试文件的历史前缀归组。Agent 历史归 `agents`，当前会话登记与观察归 `sessions`；Map／Behavior 静态定义归 `scheduler`，Run 运行事实归 `workflow`；Service、关机与完成后关机监听归 `server`。真正跨入口的契约归 `app`，夹具自身行为归 `infrastructure`。

专用夹具留在所属测试模块，共享设施只收跨业务用途。迁移路径时同时更新导入、产物定位、证据清单、网络例外和命令选择器，保留已有 `--exact` 名称。`@time-contract` 与手动网络授权独立于业务目录。文件拆分不改变断言、故障预算或证据范围。

读取交付配置的测试必须显式绑定 `core.agent_host.active`、受控入口和对应的可执行路径。`runtime_data` 的交付配置场景固定使用受控 TUI，不连接已安装的 App／core；实际双宿主行为由对应专项验证。

## 选择入口

构建和测试使用被测项目根目录 [pi-argonauts.toml](../../pi-argonauts.toml) 中的 `toolchain.node.version` 和 `toolchain.bun.version`，不读取本机覆盖。低于基准时停止，跨到更高主版本时警告并继续。`node scripts/check-toolchain.mjs` 可在独立执行 Cargo 等命令前检查环境。验收安装配置仅提供 Node.js 和 Bun 的可执行文件路径，不在 `versions` 中填写它们的版本。验收脚本从实际程序读取版本并记录。

| 场景 | 入口 |
| --- | --- |
| 完整后端回归、后端共享代码或公共夹具变更、提交前的后端检查 | `node scripts/test-backend.mjs` |
| 前端组件与逻辑检查 | `npm --prefix frontend test` |
| 交付页面、真实 HTTP／SSE 与进程行为的浏览器验收 | `npm --prefix frontend run test:browser:build` |
| 单个后端目标的开发反馈 | 例如 `cargo test --manifest-path backend/Cargo.toml --test dock_commit` |
| 单个前端文件或当前改动的开发反馈 | `npm --prefix frontend test -- tests/docks/git/diff.test.ts` 或 `npm --prefix frontend test -- --changed` |

运行 pi-durable 宿主、读取历史或启动原生编排的测试需要与部署相同的 `pi-durable/dist/cli.mjs`。首次在 worktree 中运行或依赖变更后，先执行 `npm --prefix pi-durable ci --engine-strict`；首次构建和每次修改宿主源码或依赖后执行 `npm --prefix pi-durable run build`。

完整后端回归优先使用并行入口，一次执行即可；原生 Cargo 全量入口保留作对照和回退。定向检查和浏览器分层检查用于开发反馈，交付验收使用对应的完整入口。

### Pi-Babel 原生工作流测试模块

在项目根运行 `npm --prefix extensions ci --engine-strict` 和 `npm --prefix extensions run build`。源码和发布构建从本地 `../pi-babel`（或 `PI_BABEL_REPO` 指定的仓库）导出 `extensions/package.json` 的 `piBabelCommit`，不读取未提交修改。浏览器工作流及 Rust 的 `real_durable_dispatch`、`real_file_variable_handoff` 需要 `lib/extensions/durable-workflow.mjs`。不要在测试期间覆盖构建产物。旧专项中通过相邻仓库、全局状态脚本或 Task 选项指定扩展的步骤不再适用于受管会话。

### Herdr 宿主选择专项（S1／S3）

先构建本 worktree 的 `frontend` 与生产 `pi-argonauts`，并使用独占绝对 `CARGO_TARGET_DIR`。运行 `python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" accept-herdr-host-selection --backend <pi-argonauts.exe> --herdr <herdr.exe> --app <herdr-app.exe> --core <hc.exe> --evidence-dir <新的证据目录>`，所有路径显式且绝对；证据目录使用 `%TEMP%` 下简短的独占名称，避免 App 的 `herdr-app.sock` 路径超过 Windows Unix socket 长度限制。专项用独占 TUI、App 和两个 core；从公开 HTTP 触发放置，以实际容器、Tab、Pane、终端归属及 core-local ID 碰撞核对配置路由和错配拒绝。退出用所属进程和 core／holder 句柄确认。它不证明真实 Task 初始化或业务输入；有关 agent 行为另验。

### 配对 Task 发起、ready 与初始输入（S1／S2／S3）

在 Windows 交互桌面上，从参与的 `pi-argonauts` worktree 根执行。准备 Windows Chrome 或已安装的 Playwright Chromium、Bun、已安装的 OMP／Pi、Herdr TUI／App／core；两套宿主不得连到已有会话。下面两个 worktree、配置、后端和证据路径必须是绝对路径；完整执行的 Cargo 目录必须是新建或空目录，证据目录不能已存在：

```powershell
$Toolkit = 'C:/absolute/toolkit-worktree'
$Config = 'C:/absolute/paired-launch-owned.json'
$Evidence = 'C:/absolute/paired-launch-new-evidence'
$env:CARGO_TARGET_DIR = 'C:/absolute/paired-launch-exclusive-cargo'
$Backend = Join-Path $env:CARGO_TARGET_DIR 'debug/pi-argonauts.exe'
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" accept-paired-task-launch `
  --toolkit-worktree $Toolkit --backend $Backend `
  --isolated-config $Config --combinations all --cases all --evidence-dir $Evidence
```

`$Config` 是本轮的显式安装选择，不是现有用户配置的副本。填入实际版本与路径（示例版本不表示支持范围）：

```json
{
  "authorization": "owned-local-mechanics-only",
  "herdr": "C:/absolute/herdr.exe",
  "app": "C:/absolute/herdr-app.exe",
  "core": "C:/absolute/hc.exe",
  "node": "C:/absolute/node.exe",
  "bun": "C:/absolute/bun.exe",
  "chrome": "C:/absolute/chrome.exe",
  "omp_cli": "C:/absolute/runtime/omp.cmd",
  "pi_cli": "C:/absolute/runtime/pi.cmd",
  "omp_package": "C:/absolute/runtime/node_modules/@oh-my-pi/pi-coding-agent",
  "pi_package": "C:/absolute/runtime/node_modules/@earendil-works/pi-coding-agent",
  "omp_state_extension": "C:/absolute/owned-omp/herdr-omp-agent-state.ts",
  "pi_state_extension": "C:/absolute/owned-pi/herdr-agent-state.ts",
  "toolkit_baseline": "C:/absolute/original-toolkit-checkout",
  "versions": {"herdr":"0.9.5","app":"0.1.16","core":"0.1.21","omp":"19.0.0","pi":"1.5.2"}
}
```

两 `.cmd` 必须解析到声明的同一目录下的实际 npm 安装。按发布版本取两份官方 TUI 状态扩展；可把 HOME／USERPROFILE、APPDATA、LOCALAPPDATA、`HERDR_CONFIG_PATH` 指向自有目录并分别设置独占 `PI_CODING_AGENT_DIR` 或 `OMP_CODING_AGENT_DIR`（OMP 还需建 `agent/extensions`，不要同时选 Pi 目录），再从安装二进制运行 `herdr integration install pi`／`herdr integration install omp`。Runner 不安装宿主、不找用户认证；业务只访问数值回环的自有机械文本 provider，证明原生模型请求、Skill 展开与原生历史，不证明真实模型判断。App 四组合格中的两个 App 格把 TUI 扩展路径明确指向未安装文件，不加载 TUI 扩展。

- 专项保留 frozen 依赖、页面和安全后端构建以及各仓独立原始日志。Toolkit 全量与受影响 lifecycle/connect-argo docks 只接本轮 `safe_shutdown_shell.exe`；`HARNESS_ACCEPTANCE_EVIDENCE_DIR` 将安装版本证据留在本轮目录。生产后端仅接自有实例上的产品 HTTP／页面，不触发系统关机。
- 默认名 `bot-playground`、另一个名字、Dock 名称对应“当前”、旧配置省略 backend、仅切换 backend、core-local 地址碰撞却属于另一个实例分别取证。独立观察真实 Tab／Pane、core ID 与终端标签、实际 agent 进程和 cwd、模型/thinking、Suite 及固定扩展运行、统一发起名称、Skill 展开和原生文件，再与公开状态核对。
- 公开 framework 订阅和真实启动钩子记录 OMP composer 闸门与 Pi 初始化。原生确认在 framework ready 且宿主启动命令返回后打开；只延迟转发生产 ready 上报来确定提交时序，不更换 editor/handler，不改原生状态或强制输入。TUI 的 Pi 确认使用与生产工具相同的等待通报（`herdr:blocked`），由已安装官方扩展处理；确认可见且 `herdr agent get` 在目标 Pane 上报告 `blocked` 后才放行 ready。任意第三方裸 Pi 确认不一定会上报：Herdr 0.9.5 在官方扩展接管状态时会跳过屏幕检测，未识别的确认不受 `agent prompt` 的原生 blocked 防护；该场景不能冒充可识别的发送前拒绝。App 保留不借助 TUI 状态扩展的原生路径。保留实际拒绝进程的完成时间和同一目标下一次调用时间；仅显式 Escape 关闭自有确认。只对确认未写入的临时故障重试，核对 500 毫秒间隔和发起共用的 30 秒时限。分别核对关闭或更换原生目标、原页面刷新、手动重新投递时的外部提交次数与原生记录。必要的断线、部分写入、超时及模糊回执由命名控制边界覆盖；`started:false` 另用真实发送后的受控回执，分别保留原始 core 响应与业务历史，不以没有即时历史推断未提交。
- `--native-only` 使用已经构建的同一 worktree 产物；`--checks-only` 仅跑独立回归；用 `--combinations pi-app --cases app-modal-release` 选择诊断格。所有子集均保留缺格、非零退出，不能替代整票。`summary.json` 区分失败和未验证；每格另有原生记录、HTTP、运行日志、可取得的页面截图和所属进程退出证据。保留独占状态根供复核；确认对应进程实际退出后才可删除，不用目录可删除或旧实验代替退出或当前验证证据。

### 同一历史 Agent 的双端恢复（S1／S3）

从参与的 `pi-argonauts` worktree 根运行。先在 `frontend` 与 toolkit 根各执行 `bun install --frozen-lockfile`，然后在 PowerShell 中构建并启动专项：

```powershell
$env:CARGO_TARGET_DIR = 'C:\absolute\exclusive-ticket-cargo'
$toolkit = 'C:\absolute\toolkit-worktree'
$backend = Join-Path $env:CARGO_TARGET_DIR 'debug\pi-argonauts.exe'
$paths = 'C:\absolute\isolated-history-paths.toml'
$evidence = 'C:\absolute\new-history-evidence'
Set-Location -LiteralPath $BOT
npm --prefix frontend run build
if ($LASTEXITCODE) { exit $LASTEXITCODE }
cargo build --manifest-path backend/Cargo.toml --locked --bins --example safe_shutdown_shell --example recovery_herdr_proxy
if ($LASTEXITCODE) { exit $LASTEXITCODE }
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" accept-paired-history-recovery --toolkit-worktree $toolkit --backend $backend --paths-file $paths --directions tui-to-app,app-to-tui --evidence-dir $evidence
```

`$paths` 是另建的 TOML，只声明安装位置，不复制任何 agent 的常用配置、历史或认证。将下列绝对路径替换为本机实际安装值：

```toml
[core.roots]
herdr = 'C:/absolute/installed-herdr-directory'
herdr_app = 'C:/absolute/installed-herdr-app-directory'
herdr_core = 'C:/absolute/installed-core-directory'
omp_package = 'C:/absolute/installed-omp-package'
pi_package = 'C:/absolute/installed-pi-package'
omp_state_extension = 'C:/absolute/official-herdr-omp-agent-state.ts'
pi_state_extension = 'C:/absolute/official-herdr-agent-state.ts'
node = 'C:/absolute/node.exe'
bun = 'C:/absolute/bun.exe'
omp_cli = 'C:/absolute/omp.cmd'
toolkit_baseline = 'C:/absolute/original-toolkit-checkout'
```

需要 Windows 交互桌面（自有 TUI 客户端与真实 App 窗口）和可运行的 Chrome。`omp.cmd`、`pi.cmd` 必须可从声明的运行时目录解析到同一套已安装包。`toolkit_baseline` 只解析 toolkit 基线记录中的外部路径，运行的源码仍取自 `$toolkit`。专项核对本次后端的 Cargo depfile、版本、源码／锁文件及安装与产物哈希。业务 HTTP 使用生产后端；配对 dock 只使用旁置的 `examples/safe_shutdown_shell.exe`。整个调用仅在交互桌面和配对检查资源允许的窗口运行，不操作已有窗口或已有会话。已预先通过仓库检查时可用 `--native-only` 单独取原生证据；`--controlled-only` 只跑命名的后端 Resume 控制边界。`--harnesses pi`、`--scenarios cross-end` 等过滤与两个诊断模式始终保留缺格，非零退出，不认证整票。Toolkit 的标准入口可能独立刷新 `framework/docs/pi-acceptance.json`／`omp-acceptance.json`（即使专项其他格失败）。仅收集专项证据时，将本轮生成的记录备份到专项证据目录，再在独占 worktree 内恢复已跟踪基线；不把运行记录混入产品提交，也不丢弃已有修改。

原生专项用数值回环的自有机械文本 provider 只为初次发起生成可读历史，不访问真实模型或用户凭据；安装的 OMP／Pi、框架／connect-argo、宿主和后端走真实路径。先读取实际历史、保留文件头与原容器 ID；退出并持句柄核对旧 agent、旧端及 core 后，才配置另一端及第二个默认容器名。Resume 之后从实际新进程的 native `session_start` 取 SessionManager ID/file 和 `process.cwd()`，从安装包再读原 Agent 的正文，检查目标所属 Workspace/Space、Tab/Pane、core 与内部焦点。透明 CLI 记录器原样转发到本次安装，不替换宿主、原生上报或响应。记录参数只用于检查没有重放模型／思考覆盖、没有强加扩展、目录降级未指定 cwd，以及没有重发创建、启动或输入；不能用参数证明恢复、实际 cwd 或聚焦。两端回执都不证明 Windows 置前。更新来源 Task 的 Suite 和固定环境标记，观察最新扩展确实运行，并比较原生输入、历史和模型访问记录；独立的原生默认扩展观察器不向产品上报身份。

同端命中、跨端无匹配、人工同值、Git 主工作树与目录缺失、四种环境降级、原文件头和来源 harness 冲突均保留独立格子。Task 发起的 Agent 已记录原生文件时，再次登记不会覆盖历史 cwd；本次实际 cwd 由恢复回执和当前会话登记分别展示。未记录原生文件的普通接入继续按既有规则补充历史。未启动、未定位或原生恢复选择框仍待处理时，不将选择框、存在的终端或最近的回执计为成功，专项不替用户选择分叉或继续。人工同值／无来源只改变一次本格的自有历史输入，Resume 前后均保留原始字节，并核对公开记录、既有持久格式和原字段；同一 Windows cwd 的尾斜杠不算换目录。安装端若不能构造真实 Git 歧义或缺少实际退出记录，不用控制结果补格。App 没有可据以确认历史 checkout 的归属，默认 cwd 用同一 Space 的独立原生空白 Tab 取证。错误／畸形／空成功等确定性外部响应、被拒绝的启动／定位以及其他原生身份冲突另用 `agent_resume`、`agent_resume_environment`、`agent_resume_omp`、`agent_resume_pi`、`agent_resume_timeout` 的公开 HTTP＋控制 CLI 边界；它们不证明安装宿主通过。新证据目录包含原始错误、HTTP、native 布局／进程／退出、SessionManager 历史及各仓原始日志。每格另保留一个独占、短路径的临时状态根（见该格 `root`），可在证据归档后独立删除；仅根进程结束或目录可以删除不构成退出证明。CLI 边界回归可用 `python "$TESTER/scripts/accept-paired-history-recovery.test.py"`，它不启动宿主。

### Trigger 跨仓验收与原生交接

在明确选定的独立产品、tester Git worktree 中运行，不使用集成仓或其他票的产物。先记录两仓 revision／锁文件及本轮选中的 Bun 路径；`CARGO_TARGET_DIR` 为产品独占的绝对路径。在 Windows 下从 `$BOT` 运行下列命令。每组保留实际命令、原始 stdout／stderr、Cargo 报告的非零执行数和各自退出码；过滤了全部用例、只有 `--list` 或重新运行后丢弃原失败都不算通过。

| 命令（从产品根目录运行） | 自动证据与覆盖归属 |
| --- | --- |
| `cargo check --manifest-path backend/Cargo.toml --all-targets` | 类型检查；不替代业务测试 |
| `cargo test --manifest-path backend/Cargo.toml --test time_rules p` | 字面时刻和输入行为 |
| `cargo test --manifest-path backend/Cargo.toml --test trigger startup::` | 后端启动、重启、非法规则、Task 发起与诊断。`startup::scheduled::` 覆盖单次和周期调度 |
| `cargo test --manifest-path backend/Cargo.toml --test trigger read_api::` | 文件读回、校验、保存、重载和旧格式拒绝 |
| `cargo test --manifest-path backend/Cargo.toml --test trigger script_behavior::` | 脚本输入、启动和执行结果，含真实 Bun 与 Windows 持句柄退出 |
| `cargo test --manifest-path backend/Cargo.toml --test pi_durable trigger` | pi-durable 对话、chief 消息与 Map 调用。先按[选择入口](#选择入口)准备 pi-durable 产物 |
| `cargo test --manifest-path backend/Cargo.toml --test agent_launch ah07_`；同 target 另选 `a_timed_out_submission` 与 `launch_boundary_keeps_started` | 初始指示一次投递、提交不确定和启动事实 |
| `cargo test --manifest-path backend/Cargo.toml --test chief_entry` 和 `cargo test --manifest-path backend/Cargo.toml --test chief_delegation native_durable` | 既有 chief 入口、授权和委派边界 |
| `cargo test --manifest-path backend/Cargo.toml --test runtime_data real_restart_does_not_restore` | 隔离存储和重启 |
| `npm --prefix frontend test -- tests/triggers/` | 条件编辑、动作切换、重置与回填、发起模式、详情和保存失败 |
| `cargo build --manifest-path backend/Cargo.toml --locked --bin pi-argonauts --bin herdr-fixture` | 本轮生产后端与受控宿主，保留 Cargo `.d` 文件 |

Cargo 检查和定向测试全部结束后再构建上述两个产物。业务入口运行期间不得并行使用同一个 Cargo target。使用独立 tester 的 `accept-trigger` 前，先按该仓 README 核对支持的场景，确认生成的规则符合[当前 Trigger 格式](../../meta-data/docs/usage.md#后端启动-trigger)。旧格式场景不能认证当前版本。用本轮生产后端、受控宿主、已选 Bun 和新的证据目录，只运行支持当前格式的格子，保留未运行项和原始退出码。设施自测和子集结果不计完整通过。

核对 Cron 初始化、脚本调用、Task 启动结果及非法规则。用生产后端加载实际定义，将公开读回与独立宿主或脚本效果对应。Cron 格最多等待约一分钟的真实分钟边界。保留配置、日志、逐格结果和独立效果；公开归档不含凭据原文。进程清理由 Windows Job Object 的退出观察确认，脚本格另保留真实 Bun 句柄证据。不启动安装宿主、不访问模型。

### Trigger 页面与快照

在隔离目录中从空规则列表开始，使用[规则编辑说明](../../meta-data/docs/usage.md#新增和编辑规则)和三类快照示例。每次保存后，对比重新打开的页面、公开读回和 `meta-data/triggers.json`。页面显示不能代替实际执行证据。

1. 新建时核对启动条件只允许调用 Behavior。单次触发选择日期和时间；定时触发分别用自然语言设置周期、手填五字段 Cron，核对时区、保存值与详情。不能翻译的合法表达式须保留原文。发送消息仅需正文，服务端也须拒绝启动消息及任何带 `target` 的消息，不能改发给 chief。
2. 在同一表单按类型和分组选择 Behavior。Task 默认 Dock 仅预填，可替换。分别填写常用项和 **高级配置**，用 **保存规则** 一次提交。校验失败时检查草稿和错误提示，原文件不变。直接换 Behavior、切换类型、**重置动作** 后重选原 Behavior，分别核对旧输入和文件绑定不会带到新配置。取消编辑后原规则不变。
3. 用不同标记保存 Task、[Map](../../meta-data/docs/usage.md#trigger-发起-map-run)、[脚本](../../meta-data/docs/usage.md#trigger-调用脚本) 三种规则。改名、改条件、在详情切换启停，核对 `action.snapshot` 不变。检查 Behavior 名称、快照类型、实际目标及 **详细发起配置**。详情不含发起结果。无效规则只标记无效、可删除，不展示原因或 JSON。
4. 改变外部默认值，把 Behavior 改绑到另一目标或改为另一类型。重新打开、保存其他字段再实际触发，按来源 Task、管理者和 Map 调用、脚本标记分别核对仍使用保存的目标、Dock 和输入。另改快照引用的文件或脚本内容，确认执行使用当前资源。资源缺失不能回退到 Behavior 现绑定或默认 Dock。
5. 确认 Behavior 在规则启用和停用时都不能删除。解除所有引用后才可删除。另在隔离副本中移走 Behavior 定义，确认即使快照目标仍存在也不会执行。分别验证缺少快照、缺少类型必填项和旧版扁平动作均被拒绝，文件不被自动转换。

### 启动 Trigger 发起 pi-durable 对话

用独占后端、临时 Dock、隔离存储和数值回环的机械 provider。chief 和 Map 另需匹配的原生 workflow 模块。留存每次启动的定义、后端诊断、公开读回、原生输入和进程退出证据，不保留凭据。参考[启动规则示例](../../meta-data/docs/usage.md#后端启动-trigger)。

1. 分别绑定 `normal` 和 `chief` 类型的 pi-durable Task。通过 Trigger 页面为每个 Behavior 保存同一格式的发起配置。核对 `action.snapshot.task_id`、`dock_id` 和 `launch` 中的模型、思考级别、固定指示和发起模式，不写入角色。只改 Task 默认值后，确认快照仍生效。改用 `manager` 类型时，Task 型 Behavior 不能直接启动管理者。
2. 不打开浏览器，启动后端。通过 `GET /api/agents/console` 和 `GET /api/agents/console/{id}` 核对新 Agent 的用途、来源 Task、Dock、模型和思考级别。普通对话不取得当前 chief 身份。chief 对话用 `GET /api/chief` 核对同一 Agent。已有当前 chief 时再次调用 chief Behavior，原身份不变，不另建对话或投递输入。
3. 分别验证两种发起模式。选择 **启动并发送** 时，用独立标记核对固定指示、输入原文与文件地址合为一条初始消息。切换到 **仅启动**，保存并重新打开，核对 `action.snapshot.launch.sendInitialMessage` 为 `false`。使用非空指示、输入和不存在的材料文件。应能启动会话，历史中没有初始用户消息，手动发送第一条消息后只收到该条。
4. 打开、刷新、保存和重载都不新增启动调用。重启后端，核对每条有效且启用的启动规则只再执行一次，新对话与原历史身份不同。单条失败或结果未知不重试，另一条有效规则仍运行。从后端日志核对规则、条件、目标、结果、原因、启动事实和相关 ID。不得用进程启动代替输入已送达的证据。
5. 在隔离副本中分别加入未知顶层字段和旧版 `fallbacks` 空数组。确认规则无效、没有执行效果、不自动改写文件。重载失败时，原内存规则继续生效。

### 按需执行原生 Trigger 专项

以下项目分别取证，自动回归不能代替原生确认。

| 项目 | 观察依据 |
| --- | --- |
| [独立 Task（H1）](#启动-trigger-发起独立-task-agenth1) | TUI／App × OMP／Pi，原生 Agent、完整输入、文件、实际 cwd |
| [Map 管理者（H2）](#map-trigger-的管理者与调用h2) | pi-durable，实际管理者、材料、位置与独立 Map 调用 |
| [当前 chief（H4）](#trigger-向当前-chief-发送h4) | pi-durable，只有替换后的当前 chief 收到一次原文 |
| [发起后的故障（H6）](#trigger-发起后的故障h6) | TUI／App × OMP／Pi，分别观察 ready、接入、投递和业务故障 |

在独占 Windows 交互桌面上执行 H1 和 H6。tester 的 `accept-trigger-native` 覆盖这两项，H2 和 H4 按下文在 pi-durable 上单独验收。此入口与受控宿主的 `accept-trigger` 分开，不随普通回归启动。不读取真实模型配置或用户认证，也不安装工具。

沿用上方配对 Task 专项的显式 `owned-local-mechanics-only` 安装 JSON。路径、版本、官方 TUI 扩展、App/core、Chrome 和 Toolkit 均须声明。使用本次源码构建的生产后端、`recovery_herdr_proxy` 和已有 `safe_shutdown_shell` 产物，设置独占绝对 `CARGO_TARGET_DIR`。入口不运行全仓构建或回归。recorder 的 `herdrArgs` 只用于将原始参数透明转交本轮观察器，不改写宿主参数或伪造宿主拒绝。

```powershell
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" accept-trigger-native `
  --toolkit-worktree "$TOOLKIT_WT" --backend "$PI_ARGONAUTS_BINARY" `
  --isolated-config "$ISOLATED_INSTALLATIONS" --combinations all --cases h1 `
  --evidence-dir "$NEW_EVIDENCE_DIR"
```

`--combinations` 可选 `omp-tui,omp-app,pi-tui,pi-app`。上例只执行 H1。只选子集时即使 `selectedPassed=true` 仍非零，缺格保留。`--doctor` 仅核对来源、安装版本与产物，报告 `preflightPassed`，不执行原生格，也不返回完整验收通过。

`summary.json` 为每格保留 case、H/P、组合、原始错误、清理结果和证据路径。`fullCoveragePassed` 只表示该入口的原生格自动断言通过，不代表人工确认。清理失败或退出未确认时停止后续格，保留所属状态供复核，不用重试覆盖原失败。

输入验收区分发送正文与原生接收正文。宿主 CLI 参数仍逐字核对原始输入。原生历史与模型请求按已安装编辑器的提交规则核对期望。OMP/Pi 将 CRLF 或 CR 转成 LF，提交时按 JavaScript `trim()` 去除整条消息首尾空白。Pi 另将 Tab 转成四个空格，OMP 保留内部 Tab。固定指示之后的输入属于整条消息内部，不能单独裁掉其前导空白。仅转换预期文本，不转换实际证据。正文内部空格、内容、文件绑定、接收次数和接收目标仍须准确匹配。H1 初始输入、H6 输入回执及本机机械 provider 使用同一规则。

设施自测使用 `python "$TESTER/self_test.py" --pi-argonauts-worktree "$BOT" accept-trigger-native.test.py trigger-native-core.test.py`。设施自测不认证原生安装或人工票。

### 启动 Trigger 发起独立 Task Agent（H1）

支持组合逐格验收：Herdr TUI × OMP、Herdr TUI × Pi、Herdr App/core × OMP、Herdr App/core × Pi。复用上方「配对 Task 发起、ready 与初始输入」的实际安装、版本记录、独占 HOME／agent 配置／历史及宿主实例准备；使用各格自有服务配置、数值回环、本地机械 provider 或具名授权模型。TUI 使用与本格 Harness 匹配的官方状态扩展；App 连接本格的实际 Space 与 core，不借用 TUI 扩展。未准备独占环境或缺原生证据的格保留未验证。

1. 每格新建独占 Dock 目录 `trigger-h1-work` 与默认目录 `trigger-h1-default`，分别登记同名 Dock ID。在工作目录写入含唯一格标记的 `brief.txt`，保留原始字节。用产品正常入口保存普通 Task，名称 `H1 <宿主>-<harness>`，harness 选本格，默认 Dock 选 `trigger-h1-default`，固定 prompt 为 `H1 固定指示`，Skill 留空、模型与思考级别使用本格配置。记录来源 Task ID 与 Suite／固定扩展选择。
2. 在本格 `meta-data/behaviors/h1-worker.json` 写入 `{"id":"h1-worker","name":"H1 worker","when":"","description":"","input_rule":"","output_rule":"","task_id":"<上一步来源 Task ID>"}`。按[启动 Trigger 示例](../../meta-data/docs/usage.md#后端启动-trigger)保存启用规则 `h1-startup`：`action.type` 为 `call_behavior`，`action.behavior_id` 为 `h1-worker`，`snapshot.type` 为 `task`，`task_id` 为上一步来源 Task ID，`launch` 使用本格的 Harness、模型、思考级别、Suite、Skill、固定指示及 **启动并发送** 模式。快照中 `dock_id` 为 `trigger-h1-work`，`input` 使用带格标记的不同文本，保留 CRLF／制表符／首尾空格；`file_inputs` 为 `[{"id":"brief","dock_id":"trigger-h1-work","path":"brief.txt"}]`。留存定义与素材原始字节，确认没有旧同名记录，然后停止配置阶段的自有服务。
3. 先启动本格独占宿主，再启动真实后端；此时不要打开浏览器。保留后端启动／规则日志，并通过数值回环读取公开界面：`GET /api/agents/{launchId}`、`GET /api/agents/history` 及现有会话观察。用 `agentId`、来源 Task、原生 session ID、目标 Tab／Pane 或 App 终端地址与 core 实例把三方记录相互关联。成功接入需观察真实 connect-argo 登记，不代发登记；不保存 token。重复打开页面并再次启动后端时，分别保留未新增／只新增一次独立 Agent 和进程的对照。
4. TUI 用 `herdr pane process-info --pane <Pane>`、`herdr agent get <Pane>` 和 `herdr api snapshot`；App 用 `herdr-app ls` 与 `hc get <终端地址> --json` 关联所属 Space、Pane、core 与实际终端。用本格 agent 的真实 native `session_start` 或进程观察记录 PID、原生 session ID 和 `process.cwd()`。cwd 必须是 `trigger-h1-work`，不能用启动 argv 或 Task 默认目录代替。以真实 agent 原生 JSONL／安装包 SessionManager 的首条 user 消息取原文（含 `brief` 地址），对比固定指示与输入字节；CLI 调用日志只说明装配，不证明终端接收。进程观察与记录采集不得改写原生历史、环境或接入状态。清理仅停止本格所属服务与宿主，确认所属进程实际退出。

自动控制检查：`cargo test --manifest-path backend/Cargo.toml --test trigger startup::`。受控 Herdr＋真实后端的调用、提交和公开 Agent 记录不认证上述四格的原生发起、接入或输入；每格仍须人工确认。

### Trigger 向当前 chief 发送（H4）

使用[pi-durable 专项](#启动-trigger-发起-pi-durable-对话)的隔离环境。保存未来 `once` 规则，[动作](../../meta-data/docs/usage.md#trigger-消息动作)只含 `"type":"send_message"` 和 `input`，正文含唯一标记、换行和首尾空白。先发起 chief A，从 `GET /api/chief` 记录 `claimId`、`agentId` 与 phase。用 `POST /api/chief/release` 和正文 `{"claimId":"<A 的 claim>"}` 释放身份，保留原对话和历史。再发起同名 chief B，记录新 claim 和 Agent ID。

到期后再次读回 `GET /api/chief`。当前 chief 仍为 B，只有 B 的原生 user 消息中出现一次原文，A 未收到。另在没有当前 chief 的独立实例中触发发送，确认失败后没有新建对话，新建 chief 后不补投。不把提交日志或模型回复当作接收证据。

### Trigger 发起后的故障（H6）

`accept-trigger-native` 的故障场景为 `h6-agent-ready`、`h6-agent-registration`、`h6-agent-input` 和 `h6-agent-business`。沿用 [H1](#启动-trigger-发起独立-task-agenth1) 的四种组合和隔离要求。每轮使用独立的 Task、Behavior、Dock 和带标记的输入文件，由真实后端从定义自主发起。先用实际 `session_start`、PID、cwd、会话文件及 Pane 或 Terminal 归属证明 Agent 已启动。App 另核对 `herdr-app ls` 和 `hc get <终端地址> --json` 中的 Space、终端和 core，不能仅凭 `tab.new` 回执。

- ready 与接入故障分两轮。用仅转发本格真实 connect-argo 上报的门闩，分别阻断携带就绪状态的上报和首次完整上报。就绪故障须在收到未就绪的首次登记后触发。让 Agent 正常退出或等待原有超时，不伪造上报、不代写接入。
- 初始输入故障单独一轮。透明转发首次实际提交，保留原响应，只在返回产品前丢失回执。以原生 user 消息证明已提交一次，公开发起状态仍为投递未确认。
- 后续业务故障另起一轮。正常提交初始指示，令本机机械 provider 对本轮真实业务请求返回明确错误。取原生请求、错误和历史。发起成功不代表业务成功。

各轮核对 `GET /api/agents/{launchId}`、后端诊断、前后布局、原生进程、历史和调用次数。每轮只执行一次 Trigger 动作，只创建一个 Tab 并启动一次。保留已启动的事实，不把未确认的投递当作未发送。记录器只代理本次已知入口，不得复制接入 token。清理时确认本格所属进程实际退出。

### Map Trigger 的管理者与调用（H2）

按 [Map Trigger 格式](../../meta-data/docs/usage.md#trigger-发起-map-run)准备 Map 型 Behavior、pi-durable 管理者 Task、管理者 Dock 和独立的材料 Dock。在 `action.snapshot` 中填写 `type: "map"`、`map_file`、`manager_task_id` 和与默认值不同的 `dock_id`，在 `input` 中写入本轮唯一标记。用 `file_inputs` 和 `parameters` 分别提供公开文件与文本输入。保留定义、标记和原始材料字节。保存和重载时不得派发。重启独占后端，不从页面手动发起。

核对 Console 中的管理者 Agent、来源 Task、实际工作目录、模型、思考级别、独立 Map 调用和原生首条输入。按[文件变量交接验收](../workflow-runtime.md#文件变量交接验收)比较实际派发的文件与文本字节。不把管理者启动当作 Map 完成。自动控制检查使用 `cargo test --manifest-path backend/Cargo.toml --test pi_durable trigger`。

### Task 发起与初始输入（S1／S2／S3）

使用独占绝对 `CARGO_TARGET_DIR` 构建打包页面和安全关机壳。运行 `cargo test --manifest-path backend/Cargo.toml --test agent_launch --test agent_launch_detached --test tasks`，核对受控 TUI 与 App 的启动、登记、环境和历史选项。经 `/api/sessions/events` 上报身份和就绪；以接收端实际请求判定内容、目标及次数，不把终端记录或工作状态当作接收回执。

运行 `npm --prefix frontend test -- -t AH07` 和 `npm --prefix frontend run test:browser:build -- --grep AH07 --workers=1`。对照同一 Task 的两种发起模式、结构化 Skill 和普通文本，验证临时拒绝后重试、确定性拒绝后停止、回执丢失后不自动重发。核对当前会话提示、原弹窗手动投递结果和刷新后不重发。受控接收端不认证安装宿主、原生 Skill 执行或模型行为。

### 原生提醒专项（P47／P48）

控制边界：`cargo test --manifest-path backend/Cargo.toml --test agent_launch native_reminders` 和同目标的 `app_launch_uses_task_environment_and_selected_terminal_without_tui_files`。由公开 Agent HTTP 发起 OMP／Pi。TUI 独立核对 Pane 与加载的一份官方状态扩展；App 在 TUI 集成文件缺失时核对原生 agent argv 与所选 Space／Pane／core 终端。两端取完整控制 CLI 记录，确认 connect-argo 的 `working → awaiting-input → awaiting-input` 已在公开会话流可见，却未增加另一条宿主命令。控制记录不证明真实状态或播放。

**真实触发与配置。** 每轮使用独占的 Windows 交互桌面环境、HOME／APPDATA／XDG、agent 配置和会话目录、短路径的 `HERDR_CONFIG_PATH`／`HERDR_APP_HOME`、唯一 `HERDR_SESSION`／`HC_SESSION`。只连本轮宿主与 owned backend；每次只运行所选宿主。TUI 要连接一个可实际取得焦点的 TUI 客户端，不能只启动 headless server；App 要有连接到所选 core 的实际窗口，不能用 `hc` 代替窗口。保留已装 agent、宿主和 core 的版本，TUI 固定扩展按安装的官方入口接入；App 不用 TUI 扩展，OMP `terminal.programStatus` 启用，Pi 保持自动协商。

- **OMP 额外通知渠道：** 在本轮独占的 `config.yml` 中设 `completion.notify: "off"`，关闭 OMP 在状态上报之外另外发送的完成 toast（在 Herdr TUI 中它自身也会触发声音）。保留 `terminal.programStatus: true` 和官方状态扩展；仍由实际 agent 状态触发本专项测量的宿主提醒，不改任何用户设置。
- **TUI：** 写入独占配置的 `[ui.sound]`：`enabled = true`，设置两个可区分的本地 MP3 `done_path`、`request_path`（相对配置文件目录或绝对路径）。确认未设 `HERDR_DISABLE_SOUND`，且没有适用的 `[ui.sound.agents]` 关闭项。默认资源对照移除两个路径和通用 `path`；关闭对照只改 `enabled = false`。
- **App：** 在独占 `settings.json` 合并 `"sounds": {"enabled":true,"done":"done.mp3","blocked":"request.mp3"}`（文件相对 `HERDR_APP_HOME`，也可用绝对路径）。确认未设 `HERDR_APP_NO_SOUND`。默认资源对照移除 `done`／`blocked`；关闭对照只改 `enabled`。
- **完成轮次：** 通过产品的 Dock → Task 发起 Agent，在初始指示或后续原生输入提交带唯一标记的纯文本请求，例如 `仅回复 REMINDER-<本轮标记>`。用本机受控 provider 收到请求后暂缓响应，先核对目标已 `working` 并切到所需焦点，再放行正常响应。每次用新轮次，分别在目标 Tab 可见且宿主窗口有焦点、目标 Tab 不可见时完成。首次初始化和已停驻的旧状态均不算触发。
- **需要处理：** 在隔离 Map 中配置一个 `auto_approved=false` 的普通 node，经 pi-durable 管理者派发到所选宿主。在 node Agent 正常发起一次成果批准（受控 provider 可固定返回该原生工具调用）。确认完整原生选择框仍显示且所选目标确实进入 `blocked`；在目标可见且宿主有焦点时也应走 request／blocked 音效。保持框打开跨越多次采样，同一状态不应重复响；用原生 **No** 解开，单独记下之后可能发生的完成转换。不要直接调用 `pane report-agent`、写入 OSC、模拟批准或暂停状态处理来制造提醒。
- **对照：** 两端后台完成各预期一次 done，正在查看时完成不播；实际需要处理的转换各预期一次 request／blocked，保持原状态不再播；关闭声音后重复这些真实转换，状态仍应到达但不得播音。报告投递及 ready 本身不是提示音；若投递使接收 agent 实际开始一轮，单独归因于该轮的原生状态。不要用设置试听或显式 `notification show` 充当任何格子的状态输入。

**时序与取证。** 每格保留选择的配置与声音文件哈希，记录含 UTC 与单调时间的输入提交、焦点变化、真实 provider 进出、原生状态转换、提醒 UI、播放迹象及进程退出。TUI 以 `herdr pane get <Pane>`／`herdr agent get <Pane>` 和 `herdr api snapshot` 保存 Pane、状态与焦点，可在所选实例公开 socket／命名管道订阅 `pane.agent_status_changed`（Windows 无 `herdr api subscribe` CLI）。App 保存 `herdr-app ls`、`herdr-app status`、必要时 `herdr-app shot`，用布局中的 Terminal 地址关联 `hc get <地址> --json` 和 `hc events --terminal <地址> --json`；核对 core 实例身份、`herdr.space`／`herdr.tab` 标签与所选 Pane，不以短地址或成功回执独立作证。保留一个未触发的其他 Pane／终端作为归属对照。

可用的 Windows 证据：保留本轮宿主日志和播放器错误；若有进程／文件访问跟踪，将已识别的宿主 PID（或其原生音频子进程）与打开所选 MP3 的时间关联，区分一次播放和宿主自己的资源回退。App Windows 音频可在进程内播放，找不到外部播放器不是静音证据。可用 Windows 音频端点的 WASAPI loopback 采集带时间基准的 WAV，记录设备、采样方式、其他音源与起止时间；不要让录制界面抢走被测焦点。缺设备、访问跟踪或录音时分别保留缺项；打开文件、Toast、截图或静音观测均不等同于可听。两端音色与可听性仅在最终听音环节由用户确认，不预先判通过。

### Chief 委派与报告（S1）

当前 Task 型委派使用 Pi-Babel 的 `approve_and_report`。先按本页说明构建原生工作流模块和浏览器产物，再运行 `npm --prefix frontend run test:browser -- nativeChiefTask.spec.ts nativeApprovalForm.spec.ts` 与 `cargo test --manifest-path backend/Cargo.toml --test chief_delegation native_durable`。分别核实普通确认与自动交付、拒绝、回执丢失、重复交付、通知失败和关闭范围。受控 HTTP 不能替代 Pi、OMP 原生工具及实际关闭的取证。

用 `cargo test --manifest-path backend/Cargo.toml --test chief_entry` 核对 chief 入口。管理者派发用 `cargo test --manifest-path backend/Cargo.toml --test pi_durable real_durable_dispatch`。Map 委派按[单次交付](../workflow-contract.md#两种固定组合)核对公开输入、用户修改和批准后的目标。管理者 `finish` 时交齐公开输出，不再要求管理者另发成果报告。

真实宿主用验证项目的 `accept-agent-host-workflow`。按该项目 `README.md` 准备安装声明、原生工作流模块和独占构建目录。在 Windows 交互桌面上，用本轮的绝对路径运行：

```powershell
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" accept-agent-host-workflow `
  --toolkit-worktree $Toolkit --backend $Backend --isolated-config $Config `
  --cases all --evidence-dir $Evidence
```

分开核对 Pi、OMP 的普通派发和自动交付。人工模式先取消再批准。缺少文件不能完成，补交时沿用原批准。自动模式还要确认执行进程退出、目标 Tab 消失，其他会话不受影响。保留原生工具回执、公开读回、实际文件和进程证据。受控 provider 不证明真实模型会自主交接。

### 运行前提

- 工具与依赖安装见 [构建与运行](../../README.cn.md#构建与运行)。后端测试也需要 Node.js，供跨前后端网络护栏使用。
- 浏览器验收需要本机 Chrome。源码更新后使用 `test:browser:build`，由它先构建前后端和安全关机壳再执行验收；仅调试已构建产物时使用 `npm --prefix frontend run test:browser`。
- 不同源码副本使用独立 `CARGO_TARGET_DIR`；测试程序会内嵌源码路径。性能比较顺序运行，避免多轮检查争抢同一资源。
- 原生可见性浏览器清理分别确认根进程和独占 profile 的进程退出。Node `exit` 事件或独立 Windows 句柄可确认根进程退出；随后观察进程须在独立时限内确认携带该 profile 路径的残留 Chrome utility 进程退出，才允许删除 profile。`taskkill` 返回码或输出不能代替退出确认。

## 修订 Behavior 指南的定向检查

用 `check-revise-behavior-guides` 的 `--backend` 和 `--herdr-fixture` 指定本次构建的程序。以 `--cases revision-wiring` 检查[修订夹具](../../fixtures/workflow-presets/revise-behavior-guides.json)的四字段交接。不要把夹具当作随产品发布的 Map。

## 动态 TypeScript 脚本验证

使用独立的 Bun 和隔离定义目录。运行 `cargo test --manifest-path backend/Cargo.toml --test pi_durable native_script_`，核对脚本结果、失败和无效输出。Trigger 调用另用 `cargo test --manifest-path backend/Cargo.toml --test trigger script_behavior::`，核对脚本绑定、快照和进程退出。两者都不证明模型实际理解了交付材料。

## 四字段 Behavior 定义与 backup 隔离

`cargo test --manifest-path backend/Cargo.toml --test runtime_data behavior_and_map_backup_stays_offline_after_real_startup` 在真实进程启动前隔离放置备份定义，启动后交叉核对在线目录、详情、预检、备份字节；既有历史布局的标记隔离另由 `definition_migration_preserves_bytes_and_never_reimports_retained_backups` 验证。`npm --prefix frontend run test:browser:build -- schedulerBehaviorEditing.spec.ts --workers=1` 在真实页面编辑并重新加载，和公开 HTTP、实际配置文件交叉比较；受控传输分别保留明确拒绝与提交结果未知。隔离 backup 不代表部署已移动；不执行任何实际切换。

## 脚本表示验证

先用 `python -m pip install -r scripts/requirements-contracts.txt` 安装 Schema 验证依赖。运行 `python scripts/test-script-contracts.py`，用[独立 JSONL 实例](../../meta-data/docs/contracts/script-behaviors.examples.jsonl)核对[脚本契约](../../meta-data/docs/contracts/script-behaviors.schema.json)。离线检查类型、必填、互斥、相对 TypeScript 路径及失败效果，不启动服务或写入业务配置。Schema 不能证明脚本实际执行或成果已经交接。

## 脚本执行与输出预览

`npm --prefix frontend run test:browser:build -- nativeScripts.spec.ts nativeScriptPreview.spec.ts --workers=1` 核对脚本输出交接、结束节点和 Console 中的输出预览。

## 创建map 发布回归

检查 `plan_workflow.json` 的间接前置依赖。`optimize_map` 应能取得 `outline`，并原地修订 `generate_map` 交付的 `map`。核对同一实际地址和修改后的内容，确认不为这份文件建立第二个绑定。另核对 `handoff` 和 `created_map`，公开身份文件应由 `finish` 按名称交付。

## 创建流程的材料与批准

运行 `npm --prefix frontend run test:browser:build -- scriptMigrationAcceptance.spec.ts --workers=1`，核对[创建 V2](../../meta-data/workflow-maps/create-behavior-v2/materials.md) 的两个必填文本输入 `target_type`、`target_ref`、阶段间交接 `behavior_requirements` 和公开输出 `created_behavior`。页面检查不发起 Run。

独立调用时，分别核对两个节点的用户批准、报告、管理者 `complete` 和 `finish`。用 `created_behavior` 中的 ID 读回保存的定义。

父子调用时，分别用 `create-task-v2.json` 和 `create-task-script-type.json`。核对 `create_behavior_v2` 节点把 `created_task` 或 `created_script` 作为 `target_ref` 传给子 Map。子 Map 交付 `created_behavior` 后，父 Map 应交付同一身份文件及自己的目标身份文件。分别记录子层 `finish` 和父节点 `complete`。

## 后端并行与诊断

`node scripts/test-backend.mjs` 不带参数即可并行。后端集成测试按领域放在 `backend/tests/` 子目录，由 `backend/Cargo.toml` 的 `[[test]]` 显式登记，`autotests = false`。新增独立 target 时登记唯一的 `name` 与 `path`；现有 target 内新增 case 文件时由该 target 的 module 声明纳入。目录移动不改变 target 名称、二进制执行粒度、默认 ignored 状态、example 编译检查或 doctest。

- 资源紧张时用 `--binary-jobs 2` 降低外层并发。
- 排查跨二进制并发问题时用 `--binary-jobs 1`，并与 `cargo test --manifest-path backend/Cargo.toml` 对照；需要内部也串行时再加 `--test-threads 1`。
- 外层并发不限制 Cargo 编译并发；内部线程、环境继承及日志目录选项以 `node scripts/test-backend.mjs --help` 为准。
- 构建失败不启动测试；二进制全部成功才执行 doctest。首个失败或交互终端正常 Ctrl+C 后停止派发，等待在途目标结束，整体返回非零。
- 各目标日志与 `summary.json` 保留在入口打印的目录中。区分失败、取消、未派发和 doctest 未执行；部分完成不是完整通过。强杀进程或关闭终端不保证清理。

Windows 子进程保留普通启动方式；分离进程会改变 Git/MSYS 行为。正常 Ctrl+C 由终端输入处理，保留在途测试的清理机会。OMP／Pi 的临界场景在公开状态进入初始化后使用真实时钟，第 29 秒发布原生 header 和匹配的启动事件，核对事件前没有初始输入。缺失、无效或过期的启动证据阻止输入；写入历史失败仍不会撤销已提交的输入。

### 普通节点成果批准（S1）

用独占目录和 pi-durable 管理者核对[分步交接](../workflow-contract.md#两种固定组合)。分别验证批准、报告、交齐文件和管理者 `complete`。进度报告不需要先批准。拒绝后可以继续工作，批准后补报或更正候选文件不重复询问。新尝试不能沿用旧尝试的批准、报告或交付。验证批准、报告保存和通知失败时，分别核对真实工具回执、文件和 Console 读回。

### 嵌套 Map 与文件交接

用 `cargo test --manifest-path backend/Cargo.toml --test pi_durable real_file_variable_handoff` 核对真实文件传递。用 `npm --prefix frontend run test:browser:build -- nativeHandoff.spec.ts nativeWorkflow.spec.ts --workers=1` 检查嵌套调用恢复及审批。按[文件变量交接验收](../workflow-runtime.md#文件变量交接验收)记录父子 Map 的输入地址和交付文件。子 Map 的 `finish` 不代替父节点的批准或父管理者的 `complete`。

### 脚本节点策略

用 `npm --prefix frontend run test:browser:build -- scriptDefinitions.spec.ts --workers=1` 核对脚本节点的策略校验和冲突处理。另按[脚本执行与输出预览](#脚本执行与输出预览)核对实际交接。

## 前端与浏览器

通过 npm 脚本运行，保留网络护栏；直接调用 Vitest／Playwright 会绕过 npm hook。脚本定义以 [package.json](../../frontend/package.json) 为准。

- Vitest 的环境和并发见 [vitest.config.ts](../../frontend/vitest.config.ts)。组件使用 jsdom，纯逻辑测试可使用 Node；保持测试文件 VM 隔离，调整 worker 数而非关闭隔离。
- 从 Suite 中引用的 Brick 查看状态并进入详情。核对配置说明和资源入口检查只属于该 Brick，不给 Suite 自有资源或整个 Suite 显示检查结论。区分一次性入口检查和宿主原生发现。Pi 可递归，OMP 只查指定目录及直接子目录。检查结果不是技能清单或持续可用状态。
- 浏览器调度见 [playwright.config.ts](../../frontend/playwright.config.ts)。文件内并行场景保持每个用例独占服务、可变存储和 Herdr 副本；浏览器由 Playwright 按 worker 复用。
- 业务用例按主导航的可访问名称进入目标页面。[Playwright](../../frontend/browser-tests/support/ui.ts) 用 `await clickMainTab(page, 'behavior')`，触屏传第三个参数 `true`，键盘激活用 `await pressMainTab(page, 'task')`；[Vitest](../../frontend/tests/support/navigation.ts) 用 `await clickMainTab(user, 'service')`，同步事件用 `clickMainTab(fireEvent, 'service')`，多页面测试可传第三个参数限定查询范围。由辅助函数按需展开入口，不预设 `localStorage`，不经过无关页面，不用相邻位置推断目标。页面内的标签不走主导航辅助函数。
- 菜单顺序、分组、默认可见性和方向键首尾行为由两层的 `app/navigation` 专项独立断言，不从产品代码导入预期顺序。草稿离开、深链和自动跳转仍要验证真实结果；不能用辅助函数补点目标页来掩盖跳转失败。
- 资源受限或诊断并发问题时，给浏览器入口追加 `-- --workers=1`；Vitest 可追加 `-- --maxWorkers=4` 等覆盖参数。
- 用 `elementFromPoint` 核对 SVG 连线等真实绘制时，先将目标滚入视口；`toBeVisible` 不保证元素位于视口内，不能直接作为命中测试的前提。
- 以可访问名称、实际命中和公开 HTTP／SSE 读回验证浏览器行为，不用装饰符或无关序列化细节当判据。保存后核对完整对象，显示失败与空结果不能混用。
- 跨节点报告夹具须用真实来源 Agent 与对应的执行尝试，不能只改 `nodeId`。按[普通节点成果批准](#普通节点成果批准s1)验证批准和交接，不能由共享夹具代为批准。
- 移动 request controller 时同步维护证据的源码哈希。即使采集或写入失败也要清理进程、恢复环境变量，并保留原始错误。
- 完整浏览器入口不加快速过滤。分层开发反馈使用 `test:browser:fast`／`test:browser:time-contract`；修改选择或标签后运行 `npm --prefix frontend run test:browser:partition`，核对完整集合是两分区的不相交并集。
- `@time-contract` 标记真实预算、确认超时、迟到结果及无自主刷新／重试／重放的观察窗口，不按文件名或断言 timeout 分类。新增真实时间承诺时同步审查标签。
- OMP／Pi 历史验收核对缺失启动证据的超时和无效官方身份的明确失败；页面不宣称输入已提交，迟到上报不触发读取、提交或补写历史。已提交后的历史保存失败仍只记录关联的服务端诊断，不改变发起结果。
- Agent 的纯临时输入场景（空固定 prompt、无 Skill、无词典引用）应独立核对完整投递文本与输入逐字相等，不假定末尾空段或无条件追加 agent 指引。

## 修改测试或夹具

- **所有权**：每个用例独占可变临时数据与动态回环端口；同一竞争／重启场景保留必要共享。临时夹具目录须原子创建并跳过已有目录，不能因 Windows 重用 PID 而接管旧运行残留的数据。浏览器夹具探测端口后到子进程绑定前仍存在竞争；仅动态端口的已确认地址占用错误可重新分配（最多 32 次），固定地址及其他启动失败直接报错，不重试业务操作。自动发现目标不等于自动消除资源冲突。
- **路径**：真实子进程使用测试拥有的临时目录。普通相对路径按声明配置文件的父目录解析；固定扩展入口相对元数据文件，Suite 和 Brick 的普通相对资源路径从主配置所在目录解析，外部修改定义后须显式重新加载；cwd 可以与配置目录不同。需要根引用时生成隔离根文件，不读取开发者的 `paths.local.toml`。`core.roots.data` 必须指向测试独占的运行目录。
- **环境**：`HERDR_FIXTURE_DIR`、`PI_ARGONAUTS_FIXTURE_RECORD_DIR` 会覆盖默认夹具位置；继承环境时保证它们不把不同用例导向同一可变目录。
- **进程**：取得真实子进程端口后持续消费 stdout／stderr，直到进程退出。初始化失败与正常结束都执行所属资源清理；同时保留原始错误和清理错误。
- **并发持久化**：保留完整回执及所属后端诊断，区分事件接受与历史保存。文件原子替换前的身份观察可能已过期，不能用它证明最终文件授权。定向重跑不抹去首次失败。
- **Git 超时**：`dock_sync`／`dock_commit` 要验证实际超时步骤。不能用更早的 fetch 失败冒充 push 超时；核对已发生的 pull 不回滚、所属派生进程退出和后续可同步。
- **Windows 身份与可见性**：提前持有实际进程句柄，避免 PID 复用。使用真实窗口最小化／恢复验证页面 `hidden`／`visible`；聚焦不保证可见，不用始终可见模拟代替。
- **文件与元数据**：保留 `input_files` 的顺序、ID 与必填约束，不排斥合法 `description`。修改交付模型或标签时独立审阅预期，不从被测定义重算答案；这不改变固定模型专项的范围。
- **关机与会话**：关机自动验收使用记录型安全壳或替身；真实关机单独人工验收。会话探针使用隔离数据，不操作用户正在运行的对话。

## Suite 配置与 Task API 格式

按 [Suite 包格式](../../meta-data/docs/usage.md#suite-包格式) 和 [ADR 0024](../adr/0024-portable-suite-packages.md) 准备独占夹具。每个包写入 `<directory>/<id>/suite.json`，只属于一个 `harness`。按需在同一目录写原生文件。不要使用 `suites.json`、集中资源 ID 或 Task 的旧 `extensions` 字段。禁止操作真实部署或用户认证。

从 `$BOT` 运行定向检查：

```powershell
cargo test --manifest-path backend/Cargo.toml --test suites --test suite_references --test suite_assembly
npm --prefix frontend run test:browser:build -- suites/ --workers=1
```

- 在页面和 HTTP 分别核对同名包、跨宿主拒绝、坏包隔离、原文修复和删除前的 Task 影响清单。核对取消不写入，确认后只移除包内受管文件，包外引用保持原样。两份草稿改不同文件时保留双方结果。竞争创建、改写或删除同一文件时检查 `409` 和未丢失的草稿。删除包不删用户资料。
- 按 [ADR 0044](../adr/0044-brick-dependency-ownership.md) 在 Suite 根目录旁的 `bricks/<id>/` 放置 `brick.json` 和所需的 `setup.toml`、`setup.md`。用未引用的 Brick、Common 与 Feature 共享的 Brick 和 Builtin Brick 核对 **Config** 的 `bricks` 列表。每个 ID 只出现一次。宿主入口由产品检查，不能因 Pi 缺失判定兼容 Pi 和 OMP 的 Brick 失败。
- 让两个 Brick 独立声明同一功能依赖，核对各来源、共享的本机值和探测结果。移除其中一份入口或配置键声明后，该 Brick 应报告缺失，不能借用另一份声明。损坏一份 TOML 后，核对 Config 与 Brick 详情指出来源，合法资源、其他声明和 Suite 引用仍保留。核对重新加载只更新资源，重启才采用新的依赖和本机值。
- 在 Brick 中准备存在的空目录、目录内的坏技能和缺失入口。通过 `POST /api/bricks/{id}/check` 核对路径警告只针对入口，不包含 Suite 自有资源。浏览、重载和入口检查不写配置、不执行探测命令。另行核对本机主动检测时的第三方命令确认。
- 移走可解析路径下的普通外部资源，不应新增启动前拒绝。另用损坏的定义、未知配置键、无法解析的依赖入口和不能发布必要配置的目录核对装配失败。入口无法解析时要看见资源来源和依赖键。
- Pi 的启动和恢复参数分别检查 `builtin:mcp`、`builtin:tool-search`、适用的 `builtin:codemode` 和固定 `pi-suite`。不要把内建扩展当作文件入口。

以下跨仓专项只适用于支持包格式与文件编辑请求的 tester 版本。若仍写旧清单或依赖旧白名单、集中选项、入口预检，记录为未验证。不要给产品加兼容路径。按[配对发起](#配对-task-发起ready-与初始输入s1s2s3)及[双端恢复](#同一历史-agent-的双端恢复s1s3)的隔离要求，分别记录 TUI 和 App 上 OMP、Pi 的实际原生行为。一次启动的参数不能证明另一端通过。

## 首批 Suite 原生发现与实现命令

`accept-initial-suites` 检查三套首批 Suite 的原生技能来源、实际注册并运行的 `hyper-auto-coding`，以及两仓交付来源。完整命令、独立名称／来源预期及 CLI 回归见 [首批 Suite 原生验收](../initial-suite-native-acceptance.md)。验证失败保留未验证，其他资源或生命周期专项不能补足。

## OMP Suite 四语言 LSP 真实验收

`python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-lsp` 拥有 P37/P38 的 S4 专项；S1 包内 LSP 配置及检查反馈见 `frontend/browser-tests/suites/suiteLsp.spec.ts` 覆盖，S2/S3 生成产物由 `backend/tests/suites/suite_omp_lsp.rs` 补充。后两者不替代真实服务启动。先构建当前 worktree 后端；四种服务、相关语言运行环境及 OMP／Herdr 必须已经安装好，runner 不安装、不提权、不修改 PATH，不用源码 CLI／SDK 或 Pi 替代已交付的 OMP 入口。

```powershell
cargo build --manifest-path "$BOT/backend/Cargo.toml" --bin pi-argonauts
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-lsp `
  --herdr 'C:/installed/herdr/herdr.exe' `
  --omp-package 'D:/node_modules/@oh-my-pi/pi-coding-agent' `
  --backend (Join-Path $env:CARGO_TARGET_DIR 'debug/pi-argonauts.exe') `
  --rust-toolchain 'C:/installed/rustup/toolchains/stable-x86_64-pc-windows-msvc'
```

`--rust-toolchain` 只设置子进程 `RUSTUP_TOOLCHAIN` 为既有工具链目录，同时使用独占 `CARGO_HOME`，避免 HOME 隔离后 Rustup 代理找不到原先安装的组件；不安装组件、不读取用户 Cargo 凭据、不改 PATH。不使用 Rustup 代理的部署可省略。四种原生命令为 `rust-analyzer`、`typescript-language-server --stdio`、`jdtls`、`pyright-langserver --stdio`；TS 还需兼容 TypeScript，Java 需 JDK／JDT LS，不能仅凭 launcher 或版本号判断可工作。

入口在独占 Temp 配置中声明批准的四服务，通过公开 Task／Agent HTTP → 真 Herdr → PATH 上安装版 OMP，为 Rust／TypeScript／Java／Python 分别创建项目标记和源文件。受控数值回环模型只调用真实 `write xd://lsp`，检查 `capabilities` 中实际 initialize 响应及随后 `status` 的 `ready`，并通过 Windows OS 查询独立观察所属新增语言服务进程。它证明原生启动和发现机制，不证明模型自主开发质量。缺可执行程序负例保留 Rust 项目标记，由测试拥有的用户 LSP 配置将命令指向确实不存在的程序：原生能力查询拒绝、status 不包含服务、OS 没有所属 rust-analyzer 进程。正例用项目配置覆盖该用户命令，核对项目 > 用户 > Suite 的原生优先级；不关闭其他默认语言服务。

每次输出独占目录内 `evidence.json`，记录源码 revision／diff／哈希、交付二进制与安装 CLI 哈希、版本、隔离来源、实际请求／响应、Herdr terminal、所属进程及每场景 `verified`。HOME／APPDATA／XDG、agent 数据、后端持久化、命名 Herdr server 和动态回环端口均隔离；固定扩展只记录原生进程身份，不替换 LSP 或内部 monkey patch。持续消费服务日志，正常及失败均停止所属服务、以持有的 Windows 进程句柄确认退出；原始错误与清理错误分别保留。不连接用户 Agent／daemon，不复制认证或操作真实关机。

默认 `--language all` 才是四语言 P37 验收；缺任何程序会记录 `blockers`、保持未验证并非零退出，已有声明、非空日志、零退出的其他场景均不能冲抵。`--language rust-analyzer` 等参数只用于较窄反馈，成功也不是完整 P37 通过。P38 UI 只说明声明／运行的区别，不伪造服务健康状态；运行事实以原生反馈和 OS 观察为准。

## Suite 装配发布与链接安全验收

用 `cargo test --manifest-path backend/Cargo.toml --test suite_assembly` 和独占生成根核对公开发起结果、交给 Herdr 的参数及落盘字节。配置写入前后均保留自有源文件、旧版本和未受管文件作为对照。

- 没选 Suite，或 OMP 只选技能和扩展时，用普通文件阻挡生成目录。发起仍应交付原路径，不产生缓存或链接。Pi 有 Suite 时仍须生成 `pi-suite.json`。
- 同一 ID 和相同输出并发启动，应读到同一个完整版本。更改工具配置后应使用新版本，旧版本字节不变。不同 ID 即使输出相同也不能共用目录。单独核对 OMP MCP 使用原生插件根变量时的私有目录。
- 阻塞第一个 Herdr 外部调用，验证第二个启动仍能取得完整产物。核对 `--extension` 指向含 `.mcp.json` 的包，`--plugin-dir` 指向相应的 LSP 或 DAP 配置。结束时释放阻塞，观察已接受命令的最终状态。失败不得破坏旧产物、源资源和未受管文件。缓存不能绕过持久化对链接和重解析点的限制。

受控启动夹具不证明原生 agent 消费；完整交付仍需下述真实 OMP／Pi 场景，并记录实际已安装宿主及 OS 进程身份。OMP 使用现有全局安装，不部署新宿主构建；原生最终技能列表与真实消费不可由配置文件存在推断。完整后端回归使用 `node scripts/test-backend.mjs`。

## OMP Suite 技能真实消费验收

`python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-skills` 专项覆盖 P5/P6/P7/P8/P10/P15 的 OMP 技能场景，必须先构建当前 worktree 的 Pi-Argonauts 后端。它经公开 Task／Agent HTTP → 真实 Herdr → **现有全局安装的 OMP** 正常交付入口运行，不直接调用源码 CLI、SDK 或替代 MCP manager。依赖均须预先具备，runner 不改全局安装或 PATH、不提权、不修改开发者模式；不修改 OMP 源码、不构建或部署新的宿主。`--omp-package` 只声明已有安装包，不替换实际入口。Windows PTY 会从注册表重建 PATH，单独给父进程添加 PATH 前缀或放置另一份构建产物不能可靠指定宿主。runner 保留 OS 实际进程的 ExecutablePath 与 CommandLine，结合原有安装入口／包身份及实际技能消费核对运行身份；版本或文件哈希本身不能证明 Herdr 实际运行了所声明的安装。

使用安装版 OMP 的 `--no-skills` 和重复 `--skill`。准备目录自身、直接子目录及更深层的不同技能，另选具体 `SKILL.md`。在原生列表和实际读取中核对路径及内容：OMP 发现自身与直接子目录，不递归到更深层。对照 Pi 递归发现及遇到当前目录技能后停止下探的行为。空数组和未选 Suite 分别验收。不能把生成名称白名单或后端扫描当作成功条件。

```powershell
cargo build --manifest-path "$BOT/backend/Cargo.toml" --bin pi-argonauts
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-skills `
  --herdr 'C:/installed/herdr/herdr.exe' `
  --omp-package 'D:/node_modules/@oh-my-pi/pi-coding-agent' `
  --backend (Join-Path $env:CARGO_TARGET_DIR 'debug/pi-argonauts.exe')
```

`--scenario selected` 在两个不同 Agent cwd 中实际用 `read skill://...` 读取技能正文、脚本和资产。使用含空格的包相对路径及本机配置键，另放未选来源哨兵。第二次发起前在集合中新增直接子技能，核对原生发现变化。重名及无效成员由宿主处理，不要求后端报错。另用 `xd://mcp__native_probe` 核对真实调用和服务器 `tools/call` 记录，确认原生项目指令仍在，Pi 模板未进入 OMP。受控回环模型只证明协议和资源消费。

runner 隔离 HOME／APPDATA／XDG、agent 配置与会话、命名 Herdr server、动态回环模型／后端和源／生成目录，不读取用户凭据或已有 Agent；静态页面使用测试拥有的占位文件，因为本入口不承担 S1 页面验收。正常及失败路径持续消费服务日志、停止所属进程，持有真实 MCP 进程句柄确认退出；证据 JSON 分开保留原始错误和清理错误。输出指向独占 Temp 的 `evidence.json`，保留实际请求／响应、公开入口结果、MCP wire、来源 revision／diff／哈希、源路径、配置产物及原始日志，不在仓库生成验收报告。

技能直接引用源路径，不需要链接权限或手动 opt-in。必须在不能创建符号链接的普通 Windows 环境实际消费非空技能及相对资源，参数检查不能代替成功证据。`--scenario empty` 是独立的较窄场景：无需建链接，验证明确空技能 Suite 的技能过滤、原生 MCP 实际调用、模板省略及原生指令保留，**不能**替代 selected 场景或证明非空技能／资产消费。缺任何真实依赖或必要宿主能力，完整专项仍是阻塞／未验证。

`cargo test --manifest-path backend/Cargo.toml --test suite_omp_skills` 用于定向检查。路径可解析但目录缺失时，验证启动仍传原路径。若宿主不能加载，保留真实原生诊断，不把参数交付当作消费成功。

## OMP Suite 原生 MCP 真实消费验收

`python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-mcp` 覆盖 Suite 契约 P17/P19/P20/P21/P22/P46 的 OMP MCP 场景。先构建当前 worktree 后端，使用实际安装的 Herdr 与 PATH 上的打包 OMP；不安装依赖、不修改 PATH、不替换 agentDir、不运行源码 CLI 或 SDK 组装。它复用技能专项的独占 HOME／APPDATA／XDG、配置、会话、命名 Herdr server、动态回环模型／后端和进程清理设施，但不认领所选技能验收。MCP 夹具只充当外部服务器，实际读取独立声明目录的字面文件；原生发现、优先级、完整 manager 与工具执行仍是实际交付宿主。先经公开 HTTP 发起原生管理 Agent（空 Task 固定 prompt、初始输入 `/mcp help`），在成功场景观察外部夹具初始化及原生界面后，用原生 Esc／Ctrl+U 退出帮助或补全并清空管理输入，再通过 Herdr 原生 agent 交互提交一次 MCP 读取指示；不承担初始化文本的终端粘贴传输验收，不重试业务提交、不补发 Enter。此等待和管理交互仅是测试前置条件，不写入产品启动路径；`unreachable` 独立验证产品没有全部就绪门禁。

```powershell
cargo build --manifest-path "$BOT/backend/Cargo.toml" --bin pi-argonauts
foreach ($scenario in @('central', 'precedence', 'empty', 'full', 'unreachable')) {
  python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-mcp `
    --herdr 'C:/installed/herdr/herdr.exe' `
    --omp-package 'D:/node_modules/@oh-my-pi/pi-coding-agent' `
    --backend (Join-Path $env:CARGO_TARGET_DIR 'debug/pi-argonauts.exe') --scenario $scenario
  if ($LASTEXITCODE -ne 0) { throw "Native MCP acceptance failed: $scenario" }
}
```

- `central`：空项目通过包内 `mcp.json` 调用服务器，核对真实文件字节、声明相对 cwd／根引用命令及项目文件未改变。
- `precedence`：用户、项目、Suite 同次实际调用；独立指定项目同名胜者、等价异名只连一次、不同参数分别连接，以及项目禁用和用户 denylist 均不启动；另读原生 `/mcp list` 确认来源。
- `empty`：明确空增量下用户／项目服务器实际调用，原生来源未关闭。
- `full`：实际工具调用、资源列举和读取、服务器 instructions、`/mcp list/resources/prompts/notifications` 原生管理报告、prompt 获取及正文投递分别观察；通知后三个 catalog 真正刷新，资源 URI／prompt 描述改变，新工具实际可调用。不能以工具桥接或旧终端文字充当管理报告。
- `unreachable`：测试独占动态回环端口绑定但不监听，产生真实连接拒绝；Agent 发起仍被接受，其他服务器实际完成初始化，原生终端明确显示该服务器 `Failed: unreachable`／`ECONNREFUSED`。此场景不要求模型 turn 已开始或可用工具已调用，不将发起成功称为 MCP 就绪；可用服务器实际调用分别由其他场景承担。

每次输出独占 Temp 的 `evidence.json`，保留实际模型请求／结果、HTTP、MCP wire／连接次数、原生终端管理报告、源码 revision／diff／文件及产物哈希。MCP 夹具在初始化前等待 runner 持有真实 Windows 进程句柄，独立 watcher 持续观察，包括宿主退出时可能出现的晚到 reconnect；停止所属服务后清理并确认每个所属进程退出；来不及观察就已被宿主终止的晚到 PID，单独记录 Windows `OpenProcess` 的 `ERROR_INVALID_PARAMETER`（87）作为该 PID 已不存在的独立证据，访问拒绝等其他错误仍失败。原始验证失败与清理失败分别记录；缺实际依赖或任一能力不满足均非零，不 skip。回环确定模型只证明宿主协议与执行机制，不证明真实模型的自主业务遵循。此专项不要求技能目录链接权限，不替代非空技能专项、页面验收或 Pi MCP 场景。
## OMP Suite 扩展包真实消费验收

`python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-extensions` 专项负责 P7（OMP 扩展）与 P9（OMP）的 S2/S3/S4 行为证据。先构建当前 worktree 后端，再使用已安装 Herdr 和 PATH 上正常交付的 OMP；依赖不由 runner 安装，不改系统 PATH，不读取用户凭据或启动用户 Agent：

```powershell
cargo build --manifest-path "$BOT/backend/Cargo.toml" --bin pi-argonauts
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-extensions `
  --herdr 'C:/installed/herdr/herdr.exe' `
  --omp-package 'D:/node_modules/@oh-my-pi/pi-coding-agent' `
  --backend (Join-Path $env:CARGO_TARGET_DIR 'debug/pi-argonauts.exe')
```

入口复用技能专项的独占配置、动态回环模型／HTTP 端口、持续消费日志和所属进程清理。一个 Suite 声明相对入口文件与集中根引用的具体非 index 源入口，均包含空格；直接传给原生宿主，不生成扩展链接或入口清单，也不自行展开 package.json。两个不同 Agent cwd 均放置错误相对入口哨兵。真实工厂 import 同包 sibling TS 和 `node_modules` 模块，真实工具读取 `import.meta.url` 相对 JSON 资产并计算，独立字面预期为 `RELATIVE-ASSET-412:64` 与 `ROOT-ASSET-905:80`。受控模型通过 OMP 原生 `write xd://...` 调用工具，不伪造工厂或工具执行；此证据只证明机制，不证明真实模型自主遵循。

验收核对没有生成扩展包链接或 `omp-extensions.json`，来源文件字节不变且固定扩展仍加载。输出的独占 Temp `evidence.json` 保留源入口、公开 HTTP 结果、原生模型请求／工具结果、源码与可执行文件哈希、原始日志和分开的清理错误。此空技能专项不需要符号链接权限；任何真实依赖缺失或工具消费失败均非零退出并记为未验证，配置列表存在或普通套件通过不能替代原生直接加载的 S4 成功证据。

`cargo test --manifest-path backend/Cargo.toml --test suite_omp_extensions` 用于检查入口传递。入口不可用时，分别取证 Brick 资源入口检查和实际启动。Suite 自有扩展不参加 Brick 检查。后端不在启动时打开入口或遍历包内资产，实际模块加载由宿主负责。

## Pi Suite 启动开发烟测

开发烟测经公开 Task／Agent HTTP，由真实 Herdr 启动 PATH 上的安装版 Pi。预先准备依赖；Toolkit 必须提供公开的 `--pi-suite-config`。完整覆盖另见 [Pi 资源与 MCP](../pi-suite-resource-acceptance.md) 和 [Pi 模式与模板](../pi-suite-mode-acceptance.md)：

```powershell
cargo build --manifest-path "$BOT/backend/Cargo.toml" --bin pi-argonauts
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" test-real-herdr-suite-pi `
  --herdr 'C:/installed/herdr/herdr.exe' `
  --pi-package 'D:/node_modules/@earendil-works/pi-coding-agent' `
  --toolkit 'D:/installed/pi-babel' `
  --backend (Join-Path $env:CARGO_TARGET_DIR 'debug/pi-argonauts.exe')
```

Pi Suite 直接引用含空格的技能源目录与具体的非 `index` 扩展源文件，不生成链接，也不通过包清单选择入口。受控模型让 Pi 实际读取技能正文，并调用扩展工具读取相对 JSON 资产。独立预期为 `PI-SKILL-BODY-731` 和 `PI-PACKAGE-ASSET-482:64`（19×3+7）。这只证明原生消费机制，不证明模型自主遵从。

持续消费进程输出，正常及失败均停止所属 Herdr/server/子进程，原始错误与清理错误分别写独占 Temp 的 `evidence.json`；记录源码 revision／diff／哈希、二进制和安装入口哈希、实际 HTTP／模型请求及 terminal。依赖／flag 未交付、实际资源未消费或清理失败均非零，不 skip、不退化为直读源码加载，不把产物／参数检查算作 S4 通过。

## Pi Suite 资源与原生 MCP 跨仓验收

实际资源路径、原生读取、MCP 优先级、禁用及失败矩阵见 [Pi 资源验收](../pi-suite-resource-acceptance.md)。另按目的选择 [Pi 模式与模板](../pi-suite-mode-acceptance.md)、[Suite 会话生命周期](../suite-lifecycle-acceptance.md) 或 [pstack 原生机制与离线包检查](../pstack-suite-native-acceptance.md)。各页保留独立预期和完整命令。这些受控模型专项不认证模型自主判断。

## 共享 Behavior 指南材料的启用检查

按[共同业务材料契约](../../meta-data/docs/business-materials.md)核对命名材料、实际文件、完整目标和 revision。独立脚本和修订夹具不能代替当前创建流程的原生验收。

黑盒验收入口与参数由验证项目的 `README.md` 和对应命令的 `--help` 维护。选择场景前核对当前发布定义；不得为运行退役专项恢复旧 Map 或 Task。

## softlink（符号链接）手动验收

真实文件／目录符号链接检查默认关闭，只有显式设置 `PI_ARGONAUTS_MANUAL_SYMLINKS=1` 才尝试创建。普通浏览器回归明确报告 manual-only 跳过；后端 Dock 浏览／diff 的混合边界测试仍检查路径穿越和 junction，只跳过其中的符号链接部分，不调用 WSL 创建链接。即使当前终端已有管理员权限，未设置开关也不会自动运行符号链接检查。

此开关仅用于测试，不修改产品的链接拒绝规则，不授权真实网卡监听，也不会自动提权或改变开发者模式。Windows 手动验收请使用具备符号链接权限的终端；缺少权限时仍须如实报告未验证，不能将 skip 当成通过。仅运行命令而不设置开关仍属于默认模式。

以下 PowerShell 从仓库根目录执行，浏览器使用已构建的交付产物；源码更新后先按前面的构建入口构建。所有测试继续使用独占临时数据，不操作用户数据：

```powershell
$previous = $env:PI_ARGONAUTS_MANUAL_SYMLINKS
$env:PI_ARGONAUTS_MANUAL_SYMLINKS = '1'
try {
  npm --prefix frontend run test:browser -- schedulerCrossOperation.spec.ts --grep 'file symbolic links' --workers=1
  cargo test --manifest-path backend/Cargo.toml --test dock_browse rejects_real_junctions_and_symlinks_without_reading_outside_content -- --exact --nocapture
  cargo test --manifest-path backend/Cargo.toml --test dock_diff diff_entry_enforces_the_dock_root_boundary -- --exact --nocapture
} finally {
  $env:PI_ARGONAUTS_MANUAL_SYMLINKS = $previous
}
```

## 网络护栏与手动验收

普通测试复用 `TestServer`／`startServer`，仅监听数值回环地址，真实 TCP／SSE、历史持久化与进程重启仍可覆盖。非回环监听和真实 mDNS 仅走显式手动入口；环境授权不放宽普通 helper。

真实 LAN／mDNS 验收时：

1. 为 `pi-argonauts.local` 安排独占使用，先停止占用该名字的服务。浏览器手动入口只执行已构建产物，前置构建要求与普通浏览器验收相同。
2. 使用以下专用入口。Rust 脚本构建并复制到稳定 runner 路径，避免重建换路径引发重复防火墙授权；直接 `cargo test -- --ignored` 不提供这一保证。

   ```powershell
   # 仅构建并打印 runner 路径，不打开监听。
   .\scripts\run-mdns-tests.ps1 -ListOnly
   # Rust 真实 LAN／mDNS 验收。
   .\scripts\run-mdns-tests.ps1
   # 浏览器真实 LAN 验收。
   npm --prefix frontend run test:browser:manual
   ```

3. 仅在用户要求配置防火墙时使用 Rust 脚本的 `-ConfigureFirewall`；它会请求管理员权限并配置入站规则。

手动入口设置 `PI_ARGONAUTS_MANUAL_NETWORK=1`。可运行 `node scripts/check-test-network-policy.mjs` 检查监听 API、网络模块导入、manual helper 位置和 Rust ignored 标记；护栏自身回归为 `node --test scripts/check-test-network-policy.test.mjs`。
新增真实网络能力时，同时审查普通 helper、手动入口、固定 runner 与护栏例外。例外精确到函数／用例，不豁免整个目录；静态护栏只覆盖已知 API，不是任意外联的网络沙箱。
