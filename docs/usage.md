# 使用与部署说明

本页说明部署、页面操作与开发验收；执行所需的共享约定见 [Task、Suite 与 Agent 参考](../meta-data/docs/usage.md)。

发布版见[安装、初始化与升级](GETTING-STARTED.md)。从源码构建或生成两个 ZIP 见 [README](../README.cn.md#构建与运行)。显式指定的 `--config` 优先。否则服务先查找 EXE 旁的 `pi-argonauts.toml`，仅在文件不存在时查找当前工作目录。从仓库根目录执行 `cargo run --release --manifest-path backend/Cargo.toml --bin pi-argonauts` 即可使用这一回退。

源码版与发布版默认只监听 `127.0.0.1:18787`。允许局域网访问后，其他设备可使用服务启动日志中的 `http://pi-argonauts.local:<端口>/`。名称无法解析时，使用服务主机的局域网 IPv4 地址。手机上的 `127.0.0.1` 指向手机自身。服务没有身份验证，只在可信局域网使用。

## 升级前检查

停止服务和其他写入进程，备份 `config.toml`、定义目录和运行数据目录。发布版按[升级并保留数据](GETTING-STARTED.md#升级并保留数据)更新，源码版按[从源码运行](../README.cn.md#从源码运行)重新构建。启动前核对 `core.roots.meta_data` 和 `core.roots.data`，避免从空目录加载定义或新建空库。

将 `brick.json` 中旧的 `source` 改成 `sources` 数组。例如，ok-use 的来源写为 `"sources": [{"role": "upstream", "url": "https://github.com/ok-oldking/ok-use"}]`。没有链接时可省略 `sources`。旧字段会导致该 Brick 和引用它的 Suite 不可用。源码版和发布版都须在升级前[离线迁移依赖声明](GETTING-STARTED.md#离线迁移依赖声明)。只合并需要的 Feature Brick 和 Suite 改动，保留本机定义和已有赋值。新版不读取或改写 Suite 目录中的旧声明和说明。

Suite 和 Brick 中的普通相对路径现在从主配置文件所在目录解析，不再从各自的包目录解析。升级前核对路径，优先改用本机配置键或绝对路径。Brick 原生配置只能包含对应的资源映射，其他顶层选项应放在 Suite 中。见[Brick 定义](../meta-data/docs/usage.md#brick-定义)。

服务只支持结构版本 9 的 `pi-argonauts.db`。仅新建数据库时初始化 Pi Common 和 OMP Common，分别引用本宿主的 `model-cost`。已有库损坏或版本不兼容时，服务拒绝启动，不覆盖原库。

## Console 平台支持与工具权限

在 **Console** 入口通过 **对话** 和 **历史** 子 tab 切换。该入口目前由 pi-durable harness 承载；页面功能与 harness 类型是不同概念。**历史** 是发起日志，按浏览器本地日期分组，显示首次收录的时分、用途、发起名称、Dock、模型和思考级别。绿点表示已打开，过渡或异常状态显示文字，已释放不标记。这些状态不表示任务结果。要查看执行记录，点击 **Resume** 回到对话；历史页不加载对话正文。普通 pi 和 OMP 的历史仍在 **agent** 入口。

**Console** 历史可用 **Chief**（需求分流）、**Map**（Map 管理者）、**Chat**（普通对话）筛选用途，也可以同时搜索发起名称或已保存的备注。搜索不匹配 Dock ID 或 Agent ID。先在完整目录中筛选，再按首次收录时间倒序展示，每页 50 条。切换用途或更改关键词回到第一页。恢复对话或编辑备注不改变排序。

在 **Console** 或 **agent** 历史中，点击 **新增备注** 或 **编辑备注**，输入多行文字后点击 **保存**。清空内容再保存即可清除备注。搜索时保存会立即更新匹配结果。保存失败会保留草稿，切换搜索、用途、页码或离开历史页会丢弃草稿。同一服务的各设备共享已保存的备注，最后一次保存生效。备注不会发给 Agent。

**agent** 历史在所有分组和未分组会话中搜索 Agent 名称、原生会话名称、发起名称及已保存的备注，不搜索 ID。按字面包含匹配，忽略首尾空白与 ASCII 字母大小写。任一成员匹配就显示完整分组，按首次收录时间倒序，每页 50 条。改变搜索条件返回第一页，翻页保留关键词。多页列表在顶部和末尾都可翻页，翻页后回到列表开头。

桌面端左侧列出已打开的 Agent，选中项下方展开**会话树**。普通对话不显示编排信息。根行固定显示 **conversation**，chief 直接委派的独立 Task 只读。Map 名称优先使用本次审批记录中的标题，没有时按文件名从 Map 目录读取标题；目录不可用或没有标题时显示去掉 .json 的文件名。嵌套 Map 在树中优先显示父流程中的节点标题。同名分支会附上节点或调用标识。点击会话名称切换中间的正文和输入目标，右侧随之显示该管理会话的 **执行详情**。只有根管理会话时直接显示详情，不另列树。

对话标题下的模型、思考强度和**上下文**跟随当前对话。用量是有效上下文的估算值，不是累计消耗。进度条的两条刻度分别表示后台压缩和阻塞压缩阈值。超过第一条时进度条变黄，超过第二条时变红。超过阈值不表示已经开始压缩，实际压缩时会显示状态。禁用的阈值不显示刻度。

悬停、聚焦或点击上下文可查看详细用量、阈值和保留策略。手机上点按查看。要在不恢复会话的情况下查看历史记录的上下文，在**历史**中点击该条记录的**上下文**。占比和阈值按当前模型配置估算，可能与当时不同。

只想查看进度时，点击树中 Map 旁的眼睛图标。深色行标记当前对话；独立查看其他 Map 时，左侧对应分支和右侧详情都显示为蓝色，**消息仍发送给中间的当前对话**。独立查看时，子 Map 箭头和 **返回父 Manager** 也只浏览详情；通常跟随当前对话时，这两个操作会一起切换管理会话。再次点击树中的会话名称恢复跟随。

标题栏的左右侧栏图标可分别收起或打开会话列表和执行详情。拖动分隔线或聚焦后按左右方向键调整宽度，浏览器记住宽度和开合偏好。收起侧栏不会停止执行。手机端通过会话和详情图标分别打开抽屉，选中会话后关闭抽屉。**返回会话树** 不改变当前对话。点击顶部把手在半屏和全屏之间切换，也可上滑把手放大、下滑关闭。再次进入只记住高度档位。

切回之前看过的 conversation 时按 conversation id 重新读取最新正文，不预取其他分支。在同一页面内，向上阅读的位置、节点展开状态和详情滚动位置会保留；原本跟随最新消息的会话仍跟随最新消息。Agent 不是 ready 或已释放时不能切换，沿用现有不可用提示。**中止**和**释放会话**仍按整个 run 工作，不因选中子边而改变目标。

页面刷新或 SSE 重连时，运行实例仍存活则恢复当前 focused conversation 的选中和正文；后端重启或 Resume 后从 Agent 自己的 conversation 开始，不保留旧 focus。重复选择同一 conversation 不会重新建立 watch 或重置正文；切换确认前输入区禁用，切换失败保留原正文和选中并显示错误，旧 conversation 的迟到帧不会进入新正文。

输入区跟随选中的 conversation：草稿、待重传内容和接纳回执按 conversation 保存，向子 Map manager 发送不会改变根 conversation 的正文或输入目标。Agent 不是 ready 或已释放时输入区不可用，沿用现有不可用提示。

会话树优先显示生成中、工具中、等待中、运行后、空闲或失败。空闲不表示 Map 调用结束。调用结束或取消后显示终态。生成中和工具中使用流动动画；等待中、运行后、空闲和失败保持静态。系统启用 reduced motion 时全部使用静态文字，不播放流动动画。Map 内的 Task、脚本和结束节点只在执行详情中显示。

标题栏的 **失败** 数量统计当前编排运行中仍失败的节点，包括嵌套 Map。分支数字包含其子分支，不重复计入总数。点击数量可定位首个失败节点并查看详情，不切换正文或输入目标。后台失败不会切换对话或打开已收起的区域。每次执行尝试首次失败时，节点详情自动展开一次。手动收起后，重复更新不会再打开它。重试后按新尝试计数。

用户原文以右侧气泡显示。左侧的助手回复在生成时显示纯文本，完成后按 Markdown 排版，恢复的历史回复也一样。宽表格可左右滚动，网页链接在新标签页打开。

将鼠标移到表格、列表或引用上，点击 **复制 Markdown** 可复制这一块的原文。**复制代码** 只复制代码，不含围栏和语言标记。嵌套内容只在最外层提供复制按钮。用 Tab 键聚焦时也会显示按钮，移动端始终显示。

输入区保持在正文下方，Enter 换行，Ctrl／⌘ + Enter 发送；切换 Agent 保留各自草稿。向上阅读时不自动跟随新回复，点击 **回到最新** 恢复跟随。用户和助手消息按浏览器本地时间显示，非当天加日期，跨年加年份。助手时间是请求开始时间，缺少时间的旧消息不补写时间。对话默认隐藏工具调用，点击标题栏的扳手图标（**显示工具详情**）可按原顺序查看所有工具的单行摘要（包括未知工具），展开摘要查看参数、结果或错误。点击 **隐藏工具详情** 返回纯对话，切换会话后恢复默认隐藏。审批和运行异常不受此开关影响。参数和结果各最多显示 8,000 字符，错误最多显示 2,000 字符，截断处有提示。详情最高 320px，内部滚动；原始持久记录不截断。工具结束不等于业务完成。

显示工具详情时，脚本型 Bot 的工具调用下方显示**脚本输出预览**。展开 Map 执行详情中的脚本节点，也能看到当前执行尝试的预览。重新执行后，旧工具记录仍保留原尝试的输出。预览合并标准输出与标准错误的最近五行，尚未换行的内容也会更新。每次执行独立保留预览，成功、失败或取消后仍可查看；刷新、重连及 Resume 后会恢复已保存的内容。预览只供用户观察，不进入模型上下文、collect 或成果报告，也不改变成功判定。预览以纯文本展示并过滤终端控制序列，每行最多保留 512 字节，超出显示省略号；不提供完整日志。后端中断后只能恢复已保存的内容，预览不能证明脚本仍在运行。未采集过输出的历史调用显示“无已保存的输出预览”。

**中止**停止当前轮次，**释放会话**结束运行并等待退出确认；释放不删除持久历史。输入已接纳不等于模型已回答；提交结果未知时不自动重发，只能点击 **按同一请求重传**，沿用原请求标识与原文。

pi-durable 裸连 Agent 目前仅支持 Windows；Linux 尚未适配或验收。未来适配建议使用 systemd/cgroup 管理进程树。整个服务位于同一个 cgroup 并不等于能按 Agent 单独隔离和释放：结束整个组也会影响其他 Agent。应为每个 Agent 建立独立的 cgroup 边界，并确认所属后代已退出后再解除占用。Linux 的 `PR_SET_PDEATHSIG` 只向设置过它的直接子进程通知父进程退出，不会自动传递给全部后代，不能替代完整的进程树清理。

工具以服务账户的权限在主机上执行，没有权限沙箱；选择 Dock 只是选择工作目录，不限制可访问的文件、命令或网络。强制结束进程不是副作用回滚：已发生的写入、命令或外部请求不会被撤销，尚未持久化的对话片段可能丢失。不要依赖释放来撤销操作或保证零数据丢失。

裸连不使用 Pi Suite、扩展或 connect-argo，也不获得 chief 或 workflow 的 agent 权限。Direct、App 和 TUI 发起的 Pi 或 OMP 会话都须通过 connect-argo 确认接入。启动了 agent 或找到了原生会话，不代表发起或 Resume 已成功。接入未确认时应先检查所选宿主的终端，系统不会自动重复启动。

### Console 中的 chief 与 Map 编排

普通裸连 Agent 不加载业务角色。chief 和 Map 使用随包的 `lib/extensions/durable-workflow.mjs`，无需从 Pi-Babel 单独编译或配置模块路径。pi-durable 与服务共用 Node.js。要更换程序，按[手动指定程序](../setup.md#手动指定程序)设置 `environment.core.node.executable`。Map 使用已有的 `scheduler.map_directory`。

- **chief bot**：创建 `harness=pi-durable`、类型为 chief 的 Task，选择模型与思考级别，不选择 Suite 或初始 Skill。在弹窗中选中该 Task，在请求中指定 Map 的 JSON 文件名，例如 `deliver.json`。已有当前 chief 时，按钮直接打开对应会话。重启后端后，可新建 chief 或从 Console 历史明确 Resume 原 chief。
- **scheduler**：选择 `harness=pi-durable`、类型为 manager 的 Task。点击 **确认发起** 后创建独立根 Map，不经过 chief。manager Task 不从普通 Agent 发起窗口直接启动。
- **Trigger**：用[启动规则](../meta-data/docs/usage.md#后端启动-trigger)调用 Bot，按规则保存的 pi-durable 普通 Task 或 chief Task 发起新对话，不恢复上次的 Agent。要启动管理者，改用 [Map 型 Bot](../meta-data/docs/usage.md#trigger-发起-map-run)。要[向当前 chief 发送消息](../meta-data/docs/usage.md#trigger-消息动作)，请选择定时或单次触发。

后端、页面、pi-durable、Pi-Babel 原生模块和节点报告扩展必须使用同一份交接协议。

[一致性检查](../meta-data/docs/scheduler.md#保存与校验边界)递归读取子 Map，但只冻结本次实际调用的定义。根 Map 以批准的内容发起。派发子 Map 时重新读取并检查子定义。恢复已有调用时沿用其冻结定义和执行事实，不用当前目录重算历史。

发起时按公开名称选择文件或逐项填写文本。每项文本在管理者 Dock 中只生成一份 UTF-8 文件。节点和子 Map 按各自形参名接收文件地址。Pi 和 OMP 节点仍用原有 Task、Suite 和角色工具。报告中的地址先作为候选，管理者确认节点完成时才绑定整组成果。管理者结束 Map 时按公开输出交付，无需再填路径。详见[文件交接](../meta-data/docs/workflow-runtime.md#统一文件交接约定)。原生入口仍使用一个派发名额，不要依赖多名额或 `auto_close`。

原生管理者的模型和基础扩展选择仍受存储配置约束。旧格式的工作流历史不能查看或 Resume，不会自动迁移。文件工具及外部执行沿用各自宿主权限，不提供额外沙箱。

chief 委派时，按 Bot 的目标打开 **发起 Agent** 或 **发起 Map**。Bot 和目标不能更换。展开 **查看原始委派** 可对照本次修改。确认委派后，chief 会获知实际采用的配置，页面仍停留在 chief 对话。批准委派不等于执行成功。

- **Task 型 Bot** 使用普通 Task，固定为 **启动并发送**。可调整 Dock、快捷标题、Pi 或 OMP、模型、思考级别、Suite、初始 Skill 和参数。Task 固定指示只读。**本次要求** 不能为空。可增删、修改命名材料和预期交付的文件名标识。Agent 收到的初始指示和报告成功时要交齐的文件都按最终确认的内容确定。直接发起 Agent 不显示委派材料和交付要求。
- **Map 型 Bot** 使用与 [scheduler 手动发起](scheduler.md#从选中-map-校验启动配置) 相同的表单。可调整管理者 Task、Dock、本次要求和公开输入。管理者在当前 chief 的会话树中工作，不另开独立编排运行。

**关闭** 或 Esc 只收起委派，点击 **查看待审核操作** 继续编辑。切换页面保留草稿，刷新浏览器不保留未提交的修改。要拒绝，请点 **拒绝委派**，可填写拒绝原因，再点 **确认拒绝**。点 **返回** 继续编辑，不提交决定。未收到回执时，点击 **核实委派结果** 查询同一次决定，不重新发起。节点成果批准仍是独立操作。

原生模块只读认证文件，不写入或刷新 OAuth token。凭据失效时先在提供凭据的客户端完成登录。使用服务原有的可信网络边界，不增加审批人权限模块。

**Task 型 Bot 的两种发起方式**

- **确认发起** 是默认操作。执行 Agent 交付时请你批准成果，成功后保留对话。
- **派发并自动完成** 只对本次委派有效。执行 Agent 交付时自动批准成果，成功后关闭该 Agent 的全部在线、可核验的受管实例，包括其他关联 Tab。关闭会终止其中的进程，历史保留。

失败或受阻时，到执行 Agent 的原会话处理。此时不向 chief 报告，也不自动关闭。成功交付只发生一次，即使 chief 离线也不重投。可按[报告记录](../meta-data/docs/usage.md#chief-报告保存与通知)核实结果。Map 不显示新按钮，内部节点各自的设置不变。

**执行详情** 按本次 Map 调用自身的节点计算交接进度，子 Map 只占父调用的一个节点。状态条表示各状态的节点数量占比，不是剩余时间。执行成功仍待交接，全部节点交接也不代表 Map 已结束。**交付成果** 列出 Map 最终输出。节点按调用时的定义顺序排列，展开可核对节点要求、实际文件输入、执行者、最新报告、候选成果、批准和收集情况；技术标识可再展开查看。只有 `complete` 成功后，候选文件才成为后续节点可用的绑定。顶层 Map 完成后，原生运行把结果提交给 chief，由 chief 呈现；不会因此自动委派下一项工作。内部子 Map 完成仍须向父节点独立交接。原生入口不支持失败重试、完整取消矩阵或历史迁移。

## 本机根目录与解析规则

源码版和发布版首次启动时都在 `pi-argonauts.toml` 旁生成 `config.toml`。打开 **Config**，按[本机填写说明](../setup.md)设置要用的目录后重启。三个目录未填写时仍可正常启动，使用相应能力时再提示缺失的配置键。系统配置 `pi-argonauts.toml` 通过顶层 `local_file` 指定本机文件，位置相对服务配置目录。启动时读取部署根和全部 Feature Brick 的 `setup.toml`，即使没有 Suite 引用该 Brick。服务只补缺，不覆盖已填值。隔离部署可以省略 `local_file`，将全部设置放在自己的服务 TOML 中，服务不会将声明写入主文件。

两份文件在启动时合并。同名表逐项合并，本机标量和数组覆盖共享值；缺省项使用服务默认值。提示词直接引用同一份已加载配置，例如 `${core.roots.project}`，仅供提示词使用的文字可放在 `[core.values]`。修改这两份文件后均须重启，页面和提示词不会提前使用尚未生效的内容。不要在普通参考值中保存凭据。

- `core.roots.project` 定位项目；`core.roots.meta_data = '${core.roots.project}/meta-data'` 定位定义与共享文档；`core.roots.data = '${core.roots.project}/.data'` 定位运行数据。各根也可独立改为绝对目录，不需要新增配置文件。
- 交付配置中的 Task、Bot、Map、Suite 包、Feature Brick 及运行说明引用 `core.roots.meta_data`；历史、Dock 登记和 Run 引用 `core.roots.data`。运行数据路径由此根目录统一推导。静态页面仍通过 `core.roots.project` 定位。已有部署先做[升级前检查](#升级前检查)。
- Dock 本机绑定、Agent 历史及 Run 中的实际路径仍属于运行数据，不随配置迁移或改写。

`core` 表示 Pi-Argonauts 的内置能力，`features` 表示用户无需修改 Pi-Argonauts 源码就能通过 Suite 添加的扩展能力。Suite 能引用内置能力，不代表它能提供这项能力。不要按 `core` 前缀判断启动必需项。例如 `core.node` 和 `core.hc` 都是核心环境依赖，正常启动需要 Node.js，只有 Herdr App 托管用到 `hc`。

`core.roots` 保存基础目录，`core.server` 保存监听地址，`core.agent_host` 保存宿主设置，`core.agent` 保存固定接入工具与 Harness 数据目录。随附 Feature Brick 的配置键和环境依赖键统一以 `features.brick.` 开头。资源路径按 `skills`、`mcp`、`lsp`、`dap`、`extensions`、`repositories` 分组，例如 `features.brick.mcp.browse`。第三方 Brick 可自行命名 `features` 下的键。声明来源取决于谁提供 `setup.toml`，不取决于键名前缀。

新建 Dock 和代理分别使用 `core.roots.dock_parent` 和 `core.server.proxy`。按[本机填写说明](../setup.md)设置。Suite 直接引用共享代理，不在包内重复声明。

### 随包配置声明

部署根的 `setup.toml` 和 `setup.md` 由产品维护。只有产品能声明 `core` 和标记启动必需项。随附 Task 用的 `features.cleanup.temp` 和 `features.roots.myhub` 也由产品声明，仍归 `features`。

Feature Brick 作者按需在 `meta-data/bricks/<id>/` 手建 `setup.toml`，在同目录的 `setup.md` 写安装步骤和填写示例。说明只供阅读，不参与配置编译或执行。Suite 不提供这两个文件。声明按完整依赖键组织，没有顶层 `config` 或 `environment`。下面以一个同时需要 Git、Rust Analyzer 和 CodeLLDB 的自定义 Brick 为例：

```toml
dependencies = ["core.git"]

[features.brick.rust-analyzer.executable]
type = "command"
command = "rust-analyzer"
check_params = ["--version"]
expect_pattern = '^rust-analyzer'

[features.brick.codelldb.executable]
type = "file"
entry = "${features.brick.dap.codelldb}/extension/adapter/codelldb.exe"

[features.brick.codelldb.config]
features.brick.dap.codelldb = "/*unset*/"
```

`config` 下用 TOML 点号键或子表写完整配置键，直接赋值。上例只向本机文件补入 `features.brick.dap.codelldb`，填写 VSIX 解压目录即可。引用可以是整个值或带相对后缀的前缀，可以逐级传递，不能循环。`core` 不得依赖 `features`。路径相对提供值的文件解析。只有完整字符串 `"/*unset*/"` 表示未填，空字符串、`false`、`0` 和空数组都是已赋值。

多个 Brick 可独立声明同一依赖，按完整依赖键合并并保留每个来源。每个配置键只能归属一项依赖，其他依赖可引用它。即使值相同，也不要把同一键声明在不同依赖下。同一依赖的配置按键合并，只补缺键和未填值。值或结构冲突时跳过冲突分支并列出来源，已有本机值不能消除冲突。移除 Brick 或 Suite 都不会清理本机配置。

如果某个 Brick 的 `setup.toml` 不可读或 TOML 语法错误，服务忽略该文件，继续处理其他声明并加载该 Brick 中合法的资源。Config 和 Brick 详情会标出来源和问题，缺失的检查项不会算作通过。修复声明后重启。

### 环境依赖

每项依赖可只声明配置，也可声明一个 `executable`。`type = "command"` 必须配 `command`，按命令名查找服务的 `PATH`。`type = "file"` 必须配 `entry`，指定文件。两种字段互斥，命令名和文件名不必等于依赖键末段。不同命令分开声明。多个 Brick 共用同一依赖时，入口和验证方式必须一致。它们共用本机设置和检查结果。

在 DAP 的 JSON 中写 `"command": "${environment.features.brick.codelldb}"`，检测和调用都使用[本机选定的入口](../setup.md#手动指定程序)。引用中不追加 `.executable`。普通配置引用只替换值，不采用入口覆盖，也不建立运行依赖。不要在普通配置中引用环境依赖。

每个 Brick 都要在自己的 `setup.toml` 中完整声明所用的 `features` 依赖，包括资源路径、入口和配置值所引用的功能配置键。即便另一个 Brick 提供了同一声明，也不能省略。引用产品的 `core` 不需要重定义。例如直接引用 `${environment.core.git}` 时不必再列 Git。额外需要 Git 时，像 `pi-autoresearch` 一样在文件开头写 `dependencies = ["core.git"]`。产品在具体依赖下声明运行关系，例如 `[core.pi]` 下的 `dependencies = ["core.node"]`。不能循环依赖。

产品统一检查 `core.pi`、`core.omp` 的入口和关联配置。Brick 的 `harnesses` 只说明兼容范围，不增加宿主检查项。例如只安装 OMP 不会因缺少 Pi 导致 `ok-use` 检查失败。实际运行 Pi 会话仍需要 Pi。

省略 `check_params` 时只查入口，空数组表示无参数执行。有参数时逐项填写，不要拼接 Shell 命令。探测要求退出码为零。若声明 `expect_pattern`，还须有一个输出流去掉首尾空白后匹配正则。无论是否匹配，都会显示两个输出流。超过 5 秒或合计超过 64 KiB 时终止并说明原因。接口中的探测参数字段由 `probe` 改为 `checkParams`。

本机在 Config 点击「检查依赖」才会全量检测。核对第三方程序和参数后确认执行。所有本机页面共享最近一次结果；重启后清空。检查无权替代真实业务验收，也不阻止发起操作。

共享文件中的 `[sessions]`、`[scheduler]`、`[tasks]` 等业务段保持原名，只更新其中的引用，例如 `${core.roots.meta_data}/tasks.json`。Config 页面按原始 TOML 层级显示这些分组。

只读查看根解析结果：`cargo run --quiet --manifest-path backend/Cargo.toml --bin pi-argonauts-paths -- --config pi-argonauts.toml`。它输出 JSON，不启动服务或创建业务目录。`--paths` 仍用于隔离验收的独立依赖根清单，不是服务的第二套配置源。隔离验收如何指定依赖位置见[测试指引](agents/testing.md)。

### Config 只读页面

在第三组打开 `config`。宽屏下「环境依赖」和「配置诊断」按 5:7 分列，下方依次是通栏的「Brick 检查」和「配置浏览」。同一页面会话内切到其他入口再回来，会恢复折叠状态、所选文件和滚动位置，不恢复筛选或搜索。

**定位异常。**「环境依赖」「配置诊断」「Brick 检查」各有独立的「仅看异常」。开启后隐藏正常项和空分组，展开含异常的分支；关闭后恢复原来的展开状态。未检测不代表失败，本机覆盖、本次新增和本次填充也不算异常。错误用暗红色、警告用赭黄色标出，提示色逐层传到上级分组，收起时仍可定位问题，不另计异常数量。

「依赖清单」只列有 `executable` 的依赖，按 `core` 和 `features` 分组。组内先列「用命令验证」，再列「仅检查入口」，同类按名称升序。名称旁的图标对应底部图例。展开单项可查看入口、参数和探测输出。`features` 额外列出声明来源，产品来源标为 `builtin`，Brick 来源用 Brick ID。接口中的 `thirdParty` 决定是否属于第三方，不能只凭来源字符串判断。

「依赖清单」和配置「声明来源」中的星号表示「启动必需」。只有根声明的 `core` 依赖可以设置 `required`，省略时为 `false`。例如 `[core.pi]` 下的 `required = true` 同时标记 Pi 入口和它的全部关联配置，不传递给 Node.js。默认标记 Pi 和 Node.js。OMP 与外部工具目录 toolkit 不标记。

星号不会随检测结果变化，不会触发命令或阻止启动。实际阻止正常启动的原因单独列出。「依赖清单」和「声明来源」可以分别「展开全部」或「收起全部」明细，收起明细后仍能浏览各项结果。点击分组名可单独收起整个分支。

「配置诊断 → 声明来源」按配置树列出本次启动的生效值。展开配置项，可对照完整键名、每份 `setup.toml` 的声明值和本机配置文件中的原值。用 `${…}` 引用其他键时，本机一栏保留表达式，生效一栏显示解析结果。多个来源声明同一键时只列一次本机值和生效值。本机覆盖、待填、引用失败和声明冲突会分别标注。声明有冲突时，已有的本机值仍可能生效。仅配置模式下不显示业务生效值。敏感值及其解析结果会隐藏。

**Brick 检查。** 首次检测前默认收起，可以手动展开。每个 Brick 只列一次，包括 Builtin Brick 和没有 Suite 引用的 Brick。展开条目可查看依赖、资源入口及具体问题。开启「仅看异常」后，仍能查看异常 Brick 的全部依赖。点击已列入「依赖清单」的依赖名可定位并展开明细。没有对应条目时只显示原因。只有本机用户点击「检查依赖」才进行环境检测。浏览、展开、筛选和跳转都不执行探测命令。检查结果不代表宿主实际加载成功。

**配置浏览。** 默认收起，只列出主配置和已指定的本机配置（默认分别是 `pi-argonauts.toml` 和 `config.toml`）。一次查看一个文件的启动快照，不合并文件、不补默认值，也不展开 `${core.roots.project}/meta-data` 等引用。即使本机文件覆盖某个值，切回主配置仍显示原值。修改文件后须重启才会显示新值。读取失败时显示错误，不显示为空配置。

文件树按 TOML 层级展示，根级普通值排在分组前，对象缩进，数组成员分别分组并保留顺序。带点号等特殊字符的字面键保留引号，不误拆为嵌套字段。非空集合默认展开，可逐项或批量展开、收起。搜索只匹配当前文件的完整键名，不搜索值。输入部分键名即可，不区分大小写，例如 `agent.harnesses` 可匹配 `core.agent.harnesses.pi`。搜索时显示匹配数，高亮匹配项并保留父级路径。清空搜索恢复原树，切换文件清空搜索。

**读取范围。** 页面不提供编辑、保存或配置重载。浏览器通过 `GET /api/config/mode` 判断运行模式。正常模式和仅配置模式下，`GET /api/config/source` 都只返回主配置与本机配置的启动原值和诊断，不附加 Task 选项目录。正常模式下，供 Agent 参考的 `GET /api/config` 返回合并并解析后的有效配置，仍包含 Task 选项目录。两种查询都不扫描 Task 定义。`${core.values.api_url}` 取自实际绑定的 HTTP 地址和端口。通配地址分别使用 `127.0.0.1` 或 `[::1]`。无需填写该键，旧手填值不会作为后备地址。接口不接受任意文件路径。不要在普通配置值中保存凭据，即使页面会隐藏凭据字段。

正常模式下，只有最近一次读取发现[Task 定义问题](../meta-data/docs/usage.md#随包-task)时，**Task** 页才会在列表上方提示。文件不可读或损坏时按路径修复；ID 重复时核对各来源的名称、文件和位置，保留正确的定义。`task-options.toml` 仍供 Task 编辑、保存和发起 Agent 使用，只是不在 Config 页面展示。

本机配置文件不可读、TOML 语法损坏、找不到 Node.js 或 Node.js 不具备所需运行能力时，只要页面和监听端口可用，服务就只在本机回环地址开放 Config。此时不读取 Task 选项，不启动业务数据库、AgentHost 或调度，其他操作接口不可用。按页面提示修改文件并重启。主配置无法读取、页面无法定位或端口被占用时，请查看启动错误。

## 定义数据与运行数据

`meta-data/` 存放可共享的 Task、Bot、Map、Feature Suite 和 Feature Brick 定义。`.data/` 保存本机 Dock 登记、Agent 历史和 Run 记录。复制定义不会复制本机绑定或历史。目录可在[本机根目录](#本机根目录与解析规则)中分别指定。

## 脚本空白 Bot 创建

真实 Task／Map 的成功与拒绝实例、在途 HTTP 返回和实际文件消费者证据可用[后端隔离回归](agents/testing.md#typescript-空白创建公开-http文件回归)重现。记录型外部宿主只证明协议；不等于真实 manager 会话或页面验收。

## 界面外观

状态不能只靠颜色辨认。节点使用形状区分批准模式，Git 变更提供状态说明，diff 保留 `+` 和 `−` 标记。屏幕阅读器可读取完整标题、操作对象和当前分组。正文与代码使用本机字体，不请求外部字体。系统的“减少动态效果”设置关闭非必要过渡，不延迟操作或状态反馈。

## 页面导航

主界面根据浏览器可用宽度自动选择布局，不区分设备型号。旧链接中的 `layout` 参数不再影响布局。

两种布局使用相同的三组入口：

1. **Task / Dock / Agent / Suite**：选择预设和工作位置、查看会话、管理场景工具集。
2. **Scheduler / Console / Bot / Trigger**：设计流程、对话与委派、管理可复用能力和自动触发。`chief bot` 位于 Console 内。
3. **Service / Config**：管理后台服务、查看配置与检查依赖。

**桌面布局（大于 900px）**：首次只显示第一组。点击 Suite 下方的双箭头或用键盘激活「展开更多入口」，三组在侧栏平铺。回到第一组时可用同一开关收起后两组。浏览器记住主动选择。通过关联操作进入后两组会自动展开；在这些页面不能收起，回到第一组则恢复原先的偏好。

**手机布局（不超过 900px）**：顶部横向导航显示当前组，下方三点标识组的位置。在导航条内左滑进入下一组，右滑进入上一组，首尾不循环；内容区滑动不切组。点击左上角菜单按钮可展开全部入口，选择入口、点击遮罩或按 Esc 收起。

调整窗口宽度或旋转屏幕不重新加载页面，保留当前入口、编辑内容和筛选状态。同一页面期间切换分组会记住每组上次访问的入口。系统启用“减少动态效果”时，标题栏和导航不播放装饰动画。

首次打开和普通刷新默认进入 **Task**。第一组的 **Agent** 默认显示当前会话。主动切换「当前」或「历史」后，浏览器记住选择。打开 `#agent/history/<编码后的 Agent ID>` 深链直接查看对应的 Agent 历史（`agent-history`），不覆盖偏好；带 HTML 阅读位置的链接仍恢复文件和阅读位置。scheduler 发起、角色 Task 前提与文件交接见[Map Run 运行说明](../meta-data/docs/workflow-runtime.md)。

发起 Agent、新增或编辑 Task 时，按 Escape 不会关闭弹窗或丢弃输入。要退出，请点击“关闭”或“取消”。[Trigger](../meta-data/docs/usage.md#新增和编辑规则) 在同一页面编辑触发条件与动作，点击 **保存规则** 一起提交。

`bot` 是共享 Bot 管理功能的独立入口。Task 列表右侧与 Scheduler 的 Map 明细标题下方显示关联 Bot：唯一关联时点击即切换到 Bot 入口并打开明细；无关联时显示不可点击的“无关联 Bot”，多个关联时显示不可点击的“关联冲突”，不任意选择，也不新增保存限制。Map 此处只查找执行目标为该 Map 的封装 Bot，不列出其节点使用的 Bot。

关联按钮显示目标类型与名称。在 Bot 明细点击目标按钮可打开已保存的 Task 或 Map；未绑定、目标不存在或读取失败时不能跳转。关联跳转会直接丢弃受影响的草稿，不自动保存或弹出离开确认。先保存需要保留的改动。普通离开确认不变，切换导航布局不会离开编辑页。

Task 列表名称、Bot 明细名称和 Scheduler 的 Map 明细标题旁均提供铅笔按钮，可直接修改对应 Task 名称、Bot 名称或 Map 的 `title`。点击后在原位输入，只有按 Enter 才保存去除首尾空白后的名称；输入法选词时的 Enter 不保存。失焦、Escape、切换页面／明细或打开其他编辑／操作弹窗均取消未提交的修改；空名称或与原名相同不发送请求。保存失败会显示错误并退出输入，保留原名称；只有后端成功后才更新显示。Task 原有“编辑”三步流程和 Bot 原有完整编辑入口保留，Scheduler 原“修改显示名称／保存名称”入口移除，统一使用标题旁铅笔。

改名允许重名，不改变稳定 ID、文件名、引用关系或既有 Agent／Run 名称；修改 Map 标题也不修改 Bot 自身名称，Bot 的目标名称从 Map 读取，不另存副本。保存后以服务端返回值更新列表与明细。Map 并发修改造成版本冲突时需重新加载后编辑，不覆盖他人的修改。Bot 与 Scheduler 保留各自的刷新操作。

键盘可用 Tab／Shift+Tab 聚焦可见入口，Enter／Space 激活，方向键及 Home／End 在可见入口之间导航。紧凑导航切组使用横向滑动及回弹过渡，布局展开／收起保留淡入效果；减少动态效果的系统设置会关闭自动过渡，但保留手指直接拖动反馈。

### Dock 目录浏览与管理

Dock 列表和文件浏览标题使用 Dock ID 的最后一个非空段作为显示名。例如，`team/alpha` 即使绑定到 `D:/work/checkout`，仍显示为 `alpha`。列表同时显示完整 ID 和服务器路径，可按名称、ID 或路径搜索。

Dock 按登记顺序分批显示。加载时，标题旁显示已加载数和登记总数。已显示的 Dock 可以搜索、打开或用来发起 Agent。加载完成后，数量改为当前匹配数和登记总数，清空搜索框即可排序。

某个 Dock 内的文件变化时，列表只在后台更新该 Dock 的状态。已有条目留在原位，“新建 Dock”和“取消登记”等按钮仍可使用。

单个 Dock 显示「状态不可用」时，其他条目仍会加载。如果整批读取失败，页面保留已显示的条目并停止加载。刷新页面可重新读取。

点击目录行进入只读文件浏览，点击“发起 Agent”仍以该行稳定 ID 打开发起窗口。Git 待提交数量使用蓝色纯数字角标，与领先 upstream 的数量分别显示；冲突保留警示色，悬停或辅助技术可读取完整状态，不把未知状态当作零。目录行不再另显示“浏览 →”文字，点击入口保持不变。

“登记已有目录”绑定服务器现有路径；“新建 Dock”仍受服务器创建父目录配置限制。取消登记需要二次确认，弹窗标明目标 ID 与路径；取消或按 Escape 不发送移除请求，确认后仅移除登记，不删除文件。登记与新建弹窗不响应 Escape。点击“取消”关闭后，焦点回到原入口；请求进行中不能关闭。

在文件浏览视图中，拖动分隔线调整 Project 目录树宽度，也可收起目录树。手机点目录树按钮展开抽屉，选中文件后自动收起。目录树工具栏支持按文件名模糊查找、定位当前文件和折叠全部。蓝色圆点表示目录内有待提交变更，含已删除或移往别处的文件。服务所在电脑可点“打开本地目录”，在 Windows 文件资源管理器中打开当前 Dock 根目录。其他设备不提供此操作。

单击文件会替换临时标签（斜体），双击文件或点固定按钮转为常驻标签；打开已有标签不会重复创建。当前浏览器最多记住最近 30 个 Dock 的常驻标签、选中状态、展开目录及分栏偏好，不保存文件正文。代码只读显示行号；不支持的语言和过大的文件跳过着色。手动刷新可重新读取目录树和当前文件。

选择 HTML 文件直接显示静态预览，点“全屏”进入 [HTML 阅读模式](../meta-data/docs/usage.md#html-阅读位置恢复)。`.htm` 和 `.html` 的预览上限默认 20 MiB，可在 `[docks]` 下设置 `html_preview_limit_bytes`；不改变普通文件或变更视图的预览上限。

返回 Dock 列表时恢复原滚动位置和搜索条件。Commit 和 Sync 会在变更页上方弹出确认框，背景变暗但仍可见。点击“取消”或按 Esc 可返回审查，不会提交或同步，已填写的提交信息会保留。

进入 Git Dock 的“变更”后，默认比较 HEAD 和当前工作树，包含已暂存、未暂存以及未被忽略的未跟踪文件。只有默认比较显示提交信息、Commit、检查远端和 Sync。选择固定提交不会切换分支或改动文件，即使该提交恰好是 HEAD，比较也保持只读。点击“恢复默认”可继续审查待提交变更，已填的提交信息仍在。

先选“目标”查看一次提交相对第一父提交的变化。首次提交与空树比较。再选“源”可直接比较任意两次提交，即使跨分支也不换成共同祖先。重新选择同一目标也会重置源。当前工作树只能作为目标，选择它会恢复默认比较；再选固定提交为源，可只读查看工作树相对该提交的最终差异。

在版本选择器中可按本地分支浏览提交、搜索提交信息或加载更多。输入完整提交 ID 或至少 4 位的唯一短 ID，可跨本地分支查找。比较两次提交时，选择 HEAD 会固定为点击时读到的提交 ID，之后的新提交不会改变比较。目标为当前工作树时，选 HEAD 为源会恢复默认比较。若固定提交已不在任何本地分支的历史中，请重新选择。

“提交记录”显示目标提交的完整说明。比较多次提交时，沿目标的第一父提交链回溯到源，按从旧到新的顺序列出源之后的提交，先显示最近 20 条，可向上加载更早的记录。展开正文可读完整说明，展开合并提交可逐层查看合入提交。没有可列出的比较主线时显示“无法展示提交说明”，仍可查看文件差异。即使文件变化相互抵消，提交记录也会保留。

点击记录主体可连续预览每次提交的文件差异，不改变顶部版本和提交列表。“返回整体比较”恢复原来选中的文件和阅读位置。折叠记录不会退出预览，切换版本会退出预览并保留整体折叠偏好。手机端从文件差异先返回文件列表，再返回整体比较。

“变更（N）”表示当前查看的差异文件数，没有差异时显示 0。更换比较对象会清空所选文件，浏览分支或取消选择不会。切到“文件浏览”再返回会保留比较，文件浏览的内容、着色和 Dock 列表的待提交角标不受影响。重新进入 Dock 或整页刷新后恢复默认比较。

变更视图的文件区默认按树形显示，只包含当前比较的差异文件及其父目录。点击“树形”或“列表”切换显示，不改变变更范围、当前选中文件、diff 或提交行为。目录默认全部展开，目录优先，同层按名称排序；点击目录仅展开或折叠。树形按新路径放置接口已识别的重命名项，并标注旧路径，不自行合并新增与删除。

变更文件栏支持搜索、定位当前项、全部展开或折叠。桌面可拖动分隔线调整宽度，也可收起文件栏。单击打开临时差异标签，双击或点击图钉固定；切换标签会重新读取该文件的差异并恢复阅读位置。刷新后已不属于当前比较的标签会关闭，不自动选中其他文件。变更视图的标签、布局和阅读状态只在当前页面保留，不随整页刷新或重新进入 Dock 恢复。

桌面默认并排显示旧版和新版，手机默认统一显示。可切换显示方式、自动换行，或展开隐藏的上下文。上一处、下一处只在当前文件内移动。桌面底部的提交记录可调整高度或收起。手机从列表进入差异，点返回回到原列表位置。

从文件浏览点“查看变更”会恢复 HEAD 到当前工作树的默认比较，并打开对应差异。从差异点“打开文件”或“打开工作树文件”则查看当前工作树的文件，不切换比较范围。已删除或当前目录快照中不存在的文件没有此入口。

桌面在文件栏下方填写多行提交信息，底部可检查远端。手机在列表或差异页点“提交与同步”打开操作面板。“提交全部变更”提交当前审查版本的所有待提交变更，不限于已打开的标签。工作树干净时隐藏输入区，改为显示同步操作。

### 选择 Herdr 宿主

在本机配置的 `[core.agent_host]` 中用 `active` 选择 `app`、`tui` 或 `direct`。发布版的 `agent-host/` 中，`direct/`、`herdr-app/` 和 `herdr-tui/` 分别包含入口 `index.mts` 和实现 `seams.mts`。共用接口见 `agent-host/seams.d.mts`，运行时引用 `lib/agent-host-sdk.mjs`。保留这两个目录的相对位置。源码版沿用仓库的 `agent-host/` 及其 SDK。两种布局都以 `core.roots.project` 为准，未设时以主配置目录为准。

三种方式都需要支持原生 TypeScript 的 Node.js。运行时低于 `toolchain.node.minimum_version` 会警告并尝试执行，不锁定补丁版本。发布版预选 Direct，未配置托管方式时也默认 Direct。显式选择无效、入口缺失或配置错误都会阻止服务启动。修改选择后重启，新发起和恢复使用新的宿主，不迁移运行中的进程。

App 模式下，`HERDR_APP_HOME` 指向所选窗口。新 Tab 中的启动包装器通过 core 已有的 `HC_TERMINAL_ID`、`HC_TERMINAL_SOCKET` 发布本次终端来源；后端核对创建回执、启动凭据、core 身份及进程归属后，后续 `hc` 调用显式使用该端点，不按后端默认 `HC_SESSION` 猜测实例，也不依赖旧终端的 `herdr.space`、`herdr.tab` 标签。`core_executable` 只选择配套 CLI，不选择目标 core。仅关闭 App 窗口不会退出 core。短终端地址相同、App Tab 回执或启动来源上报都不能单独证明原生会话身份及输入就绪。来源缺失、core 或进程改变时停止操作，不切换到默认 core、不重放创建。App 的聚焦和关闭仍通过现有公开接口执行；外部校验不等于 App 内原子绑定操作，并发重启或移动下无法确认的结果保留为未确认。无需修改或替换 herdr-app、herdr-core。

`workspace_name` 是默认容器名称的唯一来源：TUI 匹配 Workspace label，App 匹配 Space name。发起和恢复时先按工作目录末级名称精确匹配；无法取名或确认没有匹配时才查找唯一默认容器。查询失败、名称歧义或默认容器不可用时不启动。它不是 Dock 路径，也不是原生 Agent 身份。

新建或恢复 Agent 时，如果提示找不到指定名称的 Space 或 Workspace，请在所选宿主中创建这个本机容器，或将 `workspace_name` 改为已有的本机容器名称并重启后端。若提示无法查询列表，先确认宿主正在运行。查询失败不代表容器不存在。

以下示例选用 App。TUI 的 `executable` 为 `herdr` 命令。完整的三种注册见 `pi-argonauts.toml`：

```toml
[core.agent_host]
active = 'app'
implementations.app.entry = 'agent-host/herdr-app/index.mts'
implementations.app.config = { workspace_name = 'bot-playground', app_executable = 'herdr-app', core_executable = 'hc' }
```

把 `workspace_name` 改为本机已有的默认 Space 名称。两个可执行文件可省略以使用上面的 PATH 命令，也可填写绝对路径。使用安装了 Pi／OMP 的 npm 全局目录并确保它在服务的 PATH 中；OMP 还需要 Bun。新建与恢复都不会因为 App 创建 Tab 的回执丢失而再次启动。能确认启动不代表已取得会话接入资格。

### 原生 agent 提醒

TUI 的 Task 固定扩展向对应 Pane 报告 agent 状态；App 的 OMP／Pi 将原生 OSC 7501 写入所选 App Tab 的 core 终端，不加载 TUI 状态扩展。App 需要支持 OSC 7501 的 agent 与 core；OMP 保持 `terminal.programStatus` 启用（默认），Pi 默认与终端协商（不要设置 `PI_PROGRAM_STATUS=0`）。

声音只由当前宿主决定。TUI 使用自己的 `[ui.sound]`，App 使用自己的 `settings.json` 中的 `sounds`；两端各自处理自定义声音和焦点抑制。Pi-Argonauts 不播放声音；初始化 ready、connect-argo 会话状态和报告投递不是播音指令。复现和取证步骤见[原生提醒专项](agents/testing.md#原生提醒专项p47p48)。

### Service 后台服务

**能访问主界面的设备都能配置并执行本机 CMD 命令，也能请求登录链接。** 只在可信网络开放访问，不在命令或固定地址里保存密码和临时凭据。

在 **Service** 中点 **新增服务**，填写名称、启动命令和可选的停止命令。命令按 Windows CMD 语法执行，不支持交互输入。工作目录留空时使用主配置所在目录。服务不会随 Pi-Argonauts 自动启动。

**使用代理** 默认关闭，命令继承 Pi-Argonauts 启动时的环境，不强制直连。勾选后，启动、停止和获取链接命令使用 `core.server.proxy` 的 HTTP 代理地址覆盖 `HTTP_PROXY` 和 `HTTPS_PROXY`，设置 `NODE_USE_ENV_PROXY=1`，保留 `NO_PROXY` 并补充 `localhost`、IPv4 和 IPv6 回环地址。设置只影响该命令及继承其环境的子进程。程序若自行配置网络客户端，仍可能不使用这些变量。

代理未配置、格式无效或不是 HTTP 代理时，勾选了「使用代理」的服务不能启动或执行获取链接命令。停止命令仍可按原环境执行，固定地址和已提取的链接仍可打开。修改 `core.server.proxy` 后需重启 Pi-Argonauts。若 `pi-roam` 等命令复用了外部已运行的服务，新设置不会改变原进程的环境。

**托管中** 表示该服务还有本次启动的进程或子进程，不能重复启动和删除，只能修改名称与说明。**未托管** 不代表服务已停止。页面不探测外部进程、端口或网页健康状态。手机、电脑和刷新后的页面共享托管状态。

未托管时，在列表中切换 **使用代理** 即可保存，无需打开编辑窗口。托管中只显示「已开启」或「已关闭」，表示已保存的配置，不代表已检测到实际网络流量。需要修改时请先停止服务。列表中的 **启动**、**停止** 和网页入口位置固定，不可用的按钮会置灰。

**停止** 先执行已配置的停止命令，再终止仍在托管的进程。未托管时，只有配置了停止命令才能在确认后执行它。请核对脚本的作用范围，按端口停止的脚本可能误停其他程序。关闭页面不停止服务。后端退出或按 Ctrl+C 时只清理自己启动的进程树，不执行停止命令，也不接管原已运行的进程。

网页入口可以留空、填写固定地址、从启动输出提取，或在点击时执行获取链接命令。默认从标准输出和标准错误提取 HTTP 和 HTTPS 地址；自定义正则时取首个捕获组，没有捕获组则取完整匹配。动态地址只保存在内存，不进入配置或日志。

- 固定地址和启动输出：点 **打开** 直接访问唯一的网址。多个网址会列在服务下方，点其中一个打开。点 **打开** 右侧的小三角可以预览或收起网址，不打开新标签页。
- 命令获取：点 **获取网址** 执行一次命令，再点列出的网址打开。选择、复制或重新尝试打开被拦截的网页都不会再次执行命令。收起后重新获取会再次执行命令。
- 预览只列出当前设备的访问地址。预览隐藏查询参数值、片段和动态地址的路径，打开时仍使用完整网址。浏览器支持剪贴板写入时，点地址旁的复制按钮可复制完整网址，包括登录凭据。请勿把登录链接发给他人。

同机访问时，即使通过局域网 IP 或主机名进入主界面，网页也使用 `127.0.0.1`。远程访问时使用浏览器地址栏中主界面的主机名或 IP，端口仍取自 Service。此规则适用于 `localhost`、回环地址、通配地址、本机网卡 IP 和所有 `.local` 域名，包括其他设备注册的名字。其他主机保持不变。替换后相同的完整网址只列一次，顺序以首次出现为准。原配置不变。

例如，手动添加 `pi-roam` 时填写启动命令 `pi-roam`、停止命令 `pi-roam stop`，选择命令获取并填写 `pi-roam login --link`。每次获取会生成一次性登录链接，旧链接失效。该命令也可能启动服务，新启动的进程同样由 Pi-Argonauts 托管。替换网址不会改变服务的监听范围。手机访问仍需服务允许远程连接，且目标端口可达。

### 关机

在 **Service** 页右上角点 **更多操作（···）** → **关闭主机…**，确认后才开始倒计时。确认页默认选中 **返回**，返回不会发起关机。手动与监听完成触发共用同一个后端倒计时。监听中的会话离线但登记尚未清除时，仍阻塞自动倒计时。倒计时一旦开始，后续会话变化不会撤销安排；切换 tab、刷新或关闭页面也不会取消。

倒计时出现时，导航抽屉自动收起，焦点移至“取消关机”。点击该按钮或按 Enter、空格键提交取消，再等待后端明确确认。Esc 不会关闭提醒或取消关机。无响应不表示已经取消，电脑仍可能关机。执行已开始时取消会被拒绝。后端重启会清空尚未执行的安排，不会撤回已发出的关机指令。指令已发出不代表已经观察到断电；失败不会自动重试。参见[后端关机倒计时](adr/0005-backend-authoritative-shutdown-countdown.md)与[会话生命周期](adr/0006-server-authoritative-session-lifecycle.md)。

## Suite 管理与权威定义

打开 **Suite** 后，按 OMP、Pi 分区浏览，可折叠分区、按宿主筛选，或搜索名称、ID、资源路径和 MCP／LSP／DAP 声明的名称。点铭牌进入概览，点铭牌下方的能力图标直达明细。点“收起”返回概览。已配置的能力优先展示，空项集中为可点击的虚线入口。能力预览单列展示短名称，每类最多显示 5 项。Skills 的数字是声明的来源数，不是宿主实际发现的技能数。默认只列可选的 Feature。开启 **显示固定 Suite** 可以搜索并打开各宿主的 System 和 Common。

每次用 Task 发起或恢复 Pi、OMP 时，都会应用当前宿主的固定 Suite。System 只读，按终端和实际执行角色提供接入、状态和交付工具。Common 保存在本机 SQLite，可像 Feature 一样编辑，也可清空。新库预置对应宿主的 model-cost，移除后不会自动补回。多个页面保存 Common 时，最后成功提交的整份内容生效。

在 Feature 详情开启 **显示固定资源**，可查看合并后的资源和来源，以及按 System、Common 分组的只读 Brick 铭牌。固定资源在此只读。两个开关都不改变发起、保存或分享内容。

在工作区用侧栏（手机点“切换 Suite”）浏览同一批筛选结果。切换 Suite 时保留展开项，目标宿主不支持该能力时返回概览。保存后即使当前 Suite 不再匹配，也会停留在详情。可在侧栏清除筛选，或返回列表修改搜索条件。

Pi Feature 的 **Codemode only** 开关位于能力区顶部。关闭时为 `on`，开启时为 `only`，两种模式都启用 Codemode。切换会进入编辑状态，点“保存 Suite”才写入包，取消编辑可放弃修改。

在 Suite 概览中，悬停 Brick 铭牌可查看它在各类资源中的贡献数量，预览优先显示关联项。悬停能力徽章可反查提供该类资源的 Brick；悬停单条资源可查看同一 Brick 的其他贡献。展开后的明细始终保持原顺序。编辑时暂停联动，保存或取消后恢复。

较淡的铭牌表示该引用没有资源保留在当前组合中，例如同一 Brick 在后面再次被引用。铭牌上的感叹号表示 Brick 检查出现问题，悬停可查看原因。点击相应的 Brick 进入详情，可阅读 `setup.toml`、`setup.md` 并检查该 Brick 的资源入口和声明问题。入口检查不运行探测命令，也不连接服务。要执行环境检测，请在本机打开 **Config**。Suite 没有独立的配置说明或检查结论。

创建时先填写 ID、名称和宿主，再展开需要配置的区块。在编辑模式中，各区块共用一份草稿。原生文件直接编辑完整 JSON，只有主动格式化才重新排版；清空已有文件后保存会删除该文件。点“保存 Suite”统一提交。若提示文件已被其他人修改，先复制需要保留的草稿，退出编辑，点“重新加载定义”后再合并。配置错误的包从列表顶部展开“配置错误”进入原文修复。

### 用 Brick 组合 Suite

在 **Suite** 列表切换到 **Brick**，只读清单先列出 Feature，再列出 Builtin，包括尚未被引用的组件。每区依次展示通用（同时支持 OMP 和 Pi）、仅 OMP、仅 Pi 的卡片。每个 Brick 只出现一次。卡片列出已声明的能力类型、检测状态和引用它的 Suite 数量。定义错误集中显示在顶部；缺少本机依赖的 Brick 仍在原分区。

可以搜索名称、ID、描述、来源地址、资源或引用方 Suite ID。点卡片查看完整声明、引用关系、依赖检查和已有的配置说明。详情按声明顺序展示「原始仓库」和「二次开发」链接。用侧栏（手机点 **切换 Brick**）筛选和切换组件。点 **全部 Brick** 返回清单时保留搜索词，清除宿主筛选。

Builtin Brick 随产品更新，Feature Brick 由用户[通过文件维护](../meta-data/docs/usage.md#brick-定义)。外部定义重号时保留原文件，引用仍指向内置定义。

编辑 Suite 时，在 **Brick 引用** 中添加、移除或调整顺序。保存后，各资源区域显示组合结果和来源。只能编辑 Suite 自有的条目。按 System、Common、Feature 排列，每层先加入 Brick，再加入自有资源。同一 Brick 只在最后一次引用的位置展开。技能、扩展和提示模板分别保留相同路径声明的第一次出现。启动时，解析后路径相同的扩展入口只传第一次。MCP、LSP、DAP 各自按 ID 组合，同名时后一项整体替换前一项，不逐字段合并。

在外部修改 Suite 或 Brick 定义后，点 **重新加载定义**。服务启动时也会加载全部定义。切换页面或刷新浏览器不会采用外部修改。保存 Feature 只更新该场景。保存 Common 会更新同一宿主的所有组合，不重读外部定义。发起和新进程 Resume 使用已加载的组合结果，已运行的进程不受影响。重新加载只更新资源定义。新增、修改或移除 `setup.toml`，或修改 `config.toml` 后，须重启服务。否则可能已能看到新资源，却还不能使用新增的依赖入口。

Suite 导航入口的数字提示定义错误。进入页面查看原因和受影响的引用。Brick 缺失、损坏或不支持目标宿主时，修复文件后重新加载，或在受影响的 Suite 中移除或替换引用。Common 会跳过无效的 Brick。Common 整体损坏时跳过该层。引用错误的 Feature 不可用，无关 Suite 仍可用。Task 保留原选择，手动发起时可以改选其他兼容的 Suite 或明确不选 Suite。

Common 和 Feature 都可以引用同一个带功能依赖的 Brick，也可以直接填写路径、命令或引用已有配置和依赖入口。Suite 自有资源不增加声明来源，不参加 Brick 检查。即使所有 Brick 都通过，也要另行核实自有资源。依赖未配置或检查失败不会使资源定义失效，也不会移除引用。若实际装配无法解析必要入口，服务会拒绝本次装配，指出资源来源和依赖键。

### 复制一个 Suite 到另一台机器

先审查扩展、脚本、服务命令及 `env`、`headers`、URL 中的敏感值。将选定的 `<id>/` 复制到目标的 `[suites].directory` 下。Feature 包只包含本场景的资源定义、引用和随包文件，不含 Brick、依赖声明、配置说明或本机设置。接收方使用自己的 System 和 Common。把 `suite.json` 引用的各个 Feature Brick 连同已有的 `setup.toml` 和 `setup.md` 复制到目标 Suite 根目录旁的 `bricks/`。Builtin Brick 无需另装。不要覆盖同名目录，替换共享 Brick 会影响其他 Suite。保留目录名才能沿用已有引用。若要独立副本，复制时换用未占用的 ID。

在目标机准备外部依赖和 Suite 自有资源所需的本机配置，按[包格式与路径规则](../meta-data/docs/usage.md#suite-管理与权威定义)核对相对路径和本机配置键。点 **重新加载定义** 加载新包。读取新增依赖声明并补齐本机键仍须重启。新建 Task 进入根文件，改动已有 Task 只写回原来源。删除 Suite 前核对预览中的包内 Task 和包外引用。确认会删除包内受管文件，保留外部引用、本机值和历史。不要复制认证、缓存或备份。Brick 入口检查不验证技能成员或服务连接，实际结果以宿主为准。

### OMP Suite 调试器（DAP）

#### Windows Rust / CodeLLDB 安装与使用

1. 从 [CodeLLDB v1.12.3 发布页](https://github.com/vadimcn/codelldb/releases/tag/v1.12.3) 下载完整 `codelldb-win32-x64.vsix`，不是 bootstrap 包。按 ZIP 解压，保留整个 `extension` 目录及其 LLDB、DLL 和脚本，不要只复制 exe。
2. 在本机配置 `[features.brick.dap]` 中设置 `codelldb = 'E:/实际解压目录'`，使 `${features.brick.dap.codelldb}/extension/adapter/codelldb.exe` 指向真实程序。启动补缺只添加配置项，不安装工具。修改配置后重启服务。
3. 打开 `code-implementation-omp`，核对引用的 [CodeLLDB 配置](../meta-data/bricks/codelldb/dap.json)。[codelldb Brick](../meta-data/bricks/codelldb/setup.toml) 已声明 `features.brick.codelldb`，其他 OMP Suite 也可直接引用该 Brick。用所选 Suite 发起新的 Agent。
4. 用带调试符号的 Rust 构建产物，例如 `cargo build` 后的 `target/debug/app.exe`。明确让 OMP 使用 `adapter: "codelldb"`，以该 exe 为 `program`，在源码设置断点，再继续、单步和读取变量；不是以 `.rs` 文件充当可执行程序。

[Suite 配置与装配检查](agents/testing.md#suite-配置与-task-api-格式)覆盖保存、修复和原生配置交付。它不启动 CodeLLDB，不能代替下面的原生调试验收。

交付配置覆盖 `args: []` 与 `connectMode: "stdio"`：CodeLLDB 不传端口参数时使用 stdio，不能保留 OMP 默认 `--port 0` 却按 stdio 连接。`launchDefaults.terminal: "console"` 使用内部控制台，避免无交互终端的 OMP 调试会话尝试附着 Windows 控制台而失败。Rust MSVC 的 PDB 可用，但 enum 解码存在限制。本次交付支持范围为 Windows x64 CodeLLDB/Rust；包虽可声明其他适配器，未因此验证其他语言，也未接入 Java。验收需实际命中源码断点、单步并读取预期变量；配置显示、路径存在和启动受理均不替代该证据。

### Task 单 Suite 选择与删除影响

在 Suite 只读页选择“删除 Suite”，先核对两组 Task。包内 Task 会随包删除，即使它选择了其他 Suite。包外引用该 Suite 的 Task 留在原处，使用前需要改选 Suite 或恢复原包。如果清单不完整，先检查提示的来源文件。取消不会写入；确认后不会自动修复 Task 或 Bot 引用。

产品定向入口为 `cargo test --manifest-path backend/Cargo.toml --test suites --test suite_references`，页面用例见 `suites.spec.ts` 和 `suiteReferences.spec.ts`。隔离配置见[测试指引](agents/testing.md)。这些检查证明定义和引用管理，不证明原生资源消费。

### Scrapling MCP 安装与更新

`scrapling-pi` 引用 [Scrapling MCP](../meta-data/bricks/scrapling/mcp.json) 和 [pi-web-access 扩展](../meta-data/bricks/pi-web-access/brick.json) 两个 Brick。扩展安装见 [pi-web-access 配置说明](../meta-data/bricks/pi-web-access/setup.md)。随包 Task “GitHub Trending 推荐”使用的 `features.roots.myhub` 和 `core.server.proxy` 见[产品填写说明](../setup.md)。本包使用 `codemode: "on"`，不会修改现有 Task 的 Suite 选择。

通过 uv 安装官方 PyPI 包并准备浏览器依赖：

```powershell
uv tool install "scrapling[ai]"
scrapling install
```

Scrapling Brick 使用 `"command": "${environment.features.brick.scrapling-mcp}"`。默认通过 `PATH` 查找 `scrapling-mcp`。用 `uv tool dir --bin` 查看工具入口目录，更新 `PATH` 后重启服务。也可以[手动指定程序](../setup.md#手动指定程序)。

更新前结束使用 Scrapling 的 Agent，再执行：

```powershell
uv tool upgrade scrapling
scrapling install --force
```

Scrapling 0.5.1 的安装器下载 Playwright Chromium，但浏览器 MCP 工具使用 Patchright；两者版本不一致时还需安装 Patchright 对应的 Chromium。首次安装和升级后，在 Windows 上执行：

```powershell
$ScraplingPython = Join-Path (uv tool dir) 'scrapling/Scripts/python.exe'
& $ScraplingPython -m patchright install chromium
```

此命令从 uv 查询环境位置，不把本机绝对路径写入 MCP 定义。

重新发起选择该 Suite 的 Task。uv 管理包环境，浏览器使用安装器的默认存储位置；启动 Agent 不自动安装或升级。官方说明见 [Scrapling MCP](https://scrapling.readthedocs.io/en/latest/ai/mcp-server.html)。

## 动态脚本验收

产品内的 HTTP 和文件回归见[脚本测试指引](agents/testing.md#typescript-空白创建公开-http文件回归)。外部验证项目保留 `accept-rust-script-bots` 入口名；按[隔离与授权规则](agents/testing.md)设置 `$TESTER`、`$BOT`，并从对应产品 worktree 构建页面、`pi-argonauts`、`herdr-fixture`、`pi-argonauts-paths` 和 `safe_shutdown_shell`，使用独占的绝对 `CARGO_TARGET_DIR`。Toolkit 也须使用本次指定 worktree 的已准备依赖和 OMP dock。

```powershell
python "$TESTER/run.py" --pi-argonauts-worktree "$BOT" accept-rust-script-bots `
  --toolkit-worktree $TOOLKIT_WT `
  --backend (Join-Path $env:CARGO_TARGET_DIR 'debug/pi-argonauts.exe') `
  --static-dir (Join-Path $BOT 'backend/static') `
  --native-entry (Join-Path $TOOLKIT_WT 'scripts/rust-script-acceptance.ts') `
  --isolation-config $ISOLATION_JSON --evidence-dir $NEW_EVIDENCE_DIR
```

路径须为绝对路径，证据目录必须尚不存在。隔离 JSON 指定 `externalMode:"controlled-protocol-only"` 和 `bun`、`node`、`piCli`、`piNode`、`ompBaselineRecordRoot`、`chrome` 的绝对安装位置。`piCli` 是安装版 Pi 的 CLI JS，`piNode` 须满足该安装要求；OMP baseline 仅供只读定位。不要使用用户认证、现有会话或 daemon。外部 runner 的输入参数不证明它已验证当前发布定义；按实际结果检查 TS/Bun 执行、真实 OMP／Pi 管理者工具及实际文件。受控编写者的 `abc`、`hello`、空串只能证明字节原样保存和交接机制，不证明模型理解或指南质量。

### H1／H2：只由用户确认

自动化不代签人工验收。使用明确授权的真实 Herdr、管理者会话和模型、当前生产后端和完整发布图，另备隔离定义、文件根、会话存储和数值回环服务。只授权创建和修改本例的 Bot，不运行目标业务，不使用受控 provider 或 fixture 冒充真宿主。

- **H1 正常交接。** 分别派发 `create_blank` 与 `save_bot`，核对派发回执、当前 execution、真实通知、`collect` 和管理者原生读取的 `baseline`／`handoff`、`saved`／`handoff`。通知与读回分别取证，不以 `collect` 冒充收到消息。两脚本均无 Agent 或 Tab；成功报告不自动完成，仍须管理者显式 `complete`。完整读回 Bot、真实 revision、未变目标和完成记录。由用户判断管理者是否准确解释派发、报告和交接。
- **H2 部分保存与重跑。** 在另一个独占 Run 用本例拥有的 `handoff.json` 碰撞造成保存后的材料失败。核对真实 `canComplete:false`、可读的 `saved`、已变 revision、`write`／`readBack` 成功与 `complete` 拒绝；不得自动失败、重跑、回滚或刷新 baseline。只解除本例碰撞，经管理者显式 `fail` 和用户确认 `retry`。新 execution 使用原 baseline 时须报 `revision-conflict`，即使四段正文相同；旧报告和输出不授予新执行完成资格。确需继续时另取授权建立有效基线，保留原错误、新旧 execution 和原始文件。由用户判断管理者是否正确解释部分效果及重跑边界。

保留实际身份、授权、原生工具结果和通知、公开完整配置与 revision、原始材料字节和真实绑定、当前与旧执行事实、拒绝和完成记录。记录实际观察窗口，区分业务失败与清理错误；缺真实授权或证据保持未验证。
