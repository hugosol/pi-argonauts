# Agent Handover 首版概要设计

Agent 交接让用户在同一条 Pi 或 OMP 对话中更换工具集，继续下一阶段的工作。例如，需求讨论结束后，用户可以换用编码工具集。新进程打开原会话，用户不必把需求和决策复制到另一条对话里。

本文是详细设计的依据，描述目标行为，不代表功能已交付。「已定决策」约束首版实现。「建议方案」给出基于现有代码的最小改造路径，具体类型、表结构和执行时序可在详细设计中调整。

## 为什么需要独立的交接操作

Pi-Argonauts 用 **Agent** 表示持久的对话身份。一个 Agent 可以包含多条 **Session**，每条 Session 都是 Pi 或 OMP 管理的原生会话。**viewer** 是查看和回复指定 Session 的页面。交接的对象是页面选中的那一条 Session，不是整个 Agent，也不是把任务转交给另一个 Agent。

**Task** 是发起 Agent 时可复用的预设。**Suite** 决定宿主加载哪些技能、扩展和 MCP 服务。每次受管启动都按宿主规则装配固定的 System 和 Common Suite，用户还可以选择一份 Feature Suite。更换 Feature Suite 需要重新装配运行环境。原生对话历史仍由宿主保存，与运行实例的生命周期不同。

现有发起入口可以选择环境，但不以继续指定 Session 为目标。历史恢复（Resume）可以打开指定 Session，但按已有记录决定环境。交接同时需要这两种能力。它要替换正在运行的实例，还要记录新选择从何处开始生效。详见[项目术语](../../GLOSSARY.md#task-与-agent)。

## 首版最小改造范围

下表是详细设计的参考目录。点击范围名称可查看对应的设计依据。只有选择由 viewer 自动触发压缩时，才需要扩展 Pi-Babel 的控制能力。

| 范围 | 改动类型 | 首版改到哪里为止 |
|---|---|---|
| [viewer](#统一启动参数之外的交接功能) | 新增入口 | 复用 Suite、模型和思考级别控件。展示当前选择和阶段分界，不引入完整发起弹窗 |
| [HTTP 接口](#建议方案一次请求完成交接) | 新增一个写接口 | 增加 `POST /api/agents/handover`。扩展现有会话查询，保持发起和 Resume 的请求格式 |
| [后端交接流程](#建议方案一次请求完成交接) | 新增协调逻辑 | 复用目标核验、互斥、实例关闭和接入确认。后端负责从预检到阶段提交的全过程 |
| [Rust 启动层](#模块改造清单) | 局部重构 | 发起、Resume 和交接统一使用 `LaunchOptions`，集中生成宿主参数，保留 `AgentHost::launch` |
| [委派与外部节点](#间接调用方与重构边界) | 适配调用方 | 预览和执行共用参数生成规则，不改变批准、角色授权和输入投递时序 |
| [数据库](#建议方案只持久化交接带来的变化) | 新增一张表 | 新建库和增量迁移增加 `session_phases`，不另建配置目录或启动日志表 |
| [Resume 与 Rerun](#历史记录按原生会话分阶段) | 调整恢复优先级 | Resume 优先采用最近确认的阶段。Rerun 仍以原始发起选项预填 |
| [Pi-Babel 的 connect-argo](#统一启动参数之外的交接功能) | 按压缩方案决定 | 若自动压缩，增加受控调用和结果关联，更新本仓固定的扩展版本 |
| [Pi、OMP 宿主](#为什么在参数装配前统一) | 无需改源码 | 使用原生会话文件、压缩能力和启动参数，不重写宿主或进程启动器 |
| [Task 定义与原始历史](#建议方案只持久化交接带来的变化) | 保持不变 | 不修改 Task 文件和 `sessions.launch_options` 格式，不回填旧历史，不复制原生对话正文 |

## 已定决策

### 交接以更换 Feature Suite 为核心

- 入口位于 viewer。用户可以更换 Feature Suite，也可以从已选 Feature 改为不选 Feature。后者仍加载固定 Suite。
- 只更换 Suite 即可完成交接。首版允许同时调整模型和思考级别，未调整的选项沿用当前阶段的选择。今后可以扩展可调整字段。
- 保留原生会话身份、Agent 归属、宿主、工作位置、来源 Task 和业务角色。不选择其他 Task，不改变权限，不把同组其他 Session 一起切换。
- 首版只处理 viewer 主动发起的受管交接。不根据手工 `/resume` 推断阶段，不支持 Pi 与 OMP 互换，不处理 pi-durable 的 conversation。
- 原生压缩（Compact）决定模型下一轮看到的摘要和近期消息。打开原 Session 才能延续会话身份和历史。交接不自行改写摘要或注入隔离提示词，也不保证模型忘记历史中的旧指示。是否强制压缩尚未确定。

### 三个业务入口共用启动能力

| 业务操作 | 参数来源 | 原生目标 | 成功后的历史处理 |
|---|---|---|---|
| 发起 Agent | Task 默认值、本次覆盖和既有全局模型切换规则 | 沿用宿主启动规则，不强制新建 | 保存原始发起事实 |
| Resume | 最近确认的阶段选择。没有阶段记录时沿用现有恢复规则 | 选定的历史 Session | 更新接入信息，不新增阶段 |
| Agent Handover | 当前会话的运行选择和用户本次修改 | viewer 选中的原 Session | 追加阶段，保留原始发起事实 |

三个入口并列。业务层先确定参数，再交给同一套启动代码。启动层不读取 Task、阶段记录或 viewer 请求来推断用户意图，也不按业务操作类型决定哪些字段允许修改。

- **业务层**负责配置来源、默认值、覆盖规则、目标选择、业务授权和初始指示的内容。它根据启动结果处理分组、历史与页面反馈。
- **启动层**负责装配获准使用的资源、生成宿主参数、启动进程、核验原生身份和进程归属、等待就绪，以及实际提交文本或 Skill。需要投递时，必须先完成业务登记与授权。没有初始动作时不发消息。
- **共用的 Rust 输入**按启动所需的字段平铺。调用方提交已经决定的值。页面只开放三个字段并不限制启动输入的字段范围。Task 文件、Trigger 快照和会话历史各自保留适合业务的存储格式。

### 历史记录按原生会话分阶段

运行阶段表示一条 Session 连续采用同一组运行选择的时期。只有已确认的交接才追加阶段。每次交接应能追溯到对应的原生记录位置。无法可靠定位时保留未知，不按时间猜测。

例如，某条 OMP 会话经历以下操作：

| 操作 | Feature Suite | 模型 | 思考级别 | 结果 |
|---|---|---|---|---|
| Task 发起 | 需求分析 | M1 | high | 保留原始发起选项 |
| 第一次交接 | 编码 | M1 | high | 进入编码阶段 |
| 关闭后 Resume | 编码 | M1 | high | 继续编码阶段 |
| 第二次交接 | 需求分析 | M2 | medium | 进入新的需求分析阶段 |

此后 Resume 默认采用最后一行的选择。重新发起（Rerun）仍以第一行的原始选项预填，并沿用既有全局模型切换规则。Rerun 不加载原对话正文。

## 建议方案：统一启动参数，保留现有进程接口

### 为什么在参数装配前统一

普通发起和 Resume 已经共用 [`startup::start`](../../backend/src/agents/startup.rs) 和 `AgentHost::launch`。但两条路径到这里时已经各自准备好了命令行参数。普通发起从 `Task` 和 `ResolvedPreset` 取值，`start_task` 同时构造历史记录。Resume 在 `PlannedEnvironment::assemble` 中读取历史选项并生成参数，`restore` 再追加原生会话目标。两条路径都用到了 `agent_args`，却没有共同的输入来表达「用哪组资源打开哪条会话」。

交接要组合两种已有能力：像发起一样选择新环境，像 Resume 一样验证原会话。若直接复用普通发起请求，就要提供并不存在的新 Task 选择。若复制恢复流程，宿主参数和模型覆盖规则就会多出一个维护点。

改造目标是让**业务入口只决定值，启动层只实现这些值在 Pi 和 OMP 上的含义**。例如，交接选择 Suite B 后，下一次 Resume 从阶段历史读到 B。两次调用的参数来源不同，但在相同的宿主、目录、资源定义和授权范围下，应该装配出相同的环境。

```mermaid
flowchart TD
    A[发起：合并 Task 与本次覆盖] --> O["agents::startup::LaunchOptions"]
    B[Resume：读取恢复选择] --> O
    C[交接：确认新选择和原会话目标] --> O
    O --> P[共用装配：Suite 资源、模型、思考级别、会话目标]
    P --> R["host::LaunchRequest"]
    R --> H["AgentHost::launch"]
    H --> V[核验实际身份与接入，按需等待就绪并投递]
    V --> F[业务入口处理结果与阶段记录]
```

图中只展示启动参数与结果的传递。登记和业务授权仍在原有时点执行，不推迟到初始输入提交之后。交接的压缩、关闭旧实例和阶段提交由交接业务协调，不是每次启动都执行的步骤。

### 数据对象与职责

| 对象 | 建议改动 | 负责什么 |
|---|---|---|
| [`history::LaunchOptions`](../../backend/src/agents/history.rs) | Rust 类型改名为 `history::OriginalLaunchOptions`，保持数据库列、HTTP `launchOptions` 和 JSON 格式不变 | 保存第一次发起时的选择、输入、来源和角色，供历史与 Rerun 使用 |
| `agents::startup::LaunchOptions` | 复用 `LaunchOptions` 这个名字，吸收 `Destination` 和 `RestoreEnvironment` 中的启动参数 | 表达这一次如何启动，不包含历史、角色或业务操作类型，不要求直接序列化 |
| [`host::LaunchRequest`](../../backend/src/agent_host/host/types.rs) | 保持现有接口 | 将装配好的 CLI 参数、启动关联及绑定回调交给宿主进程实现 |

建议按以下语义确定 `LaunchOptions` 的字段。具体 Rust 类型由详细设计确定。

| 字段 | 调用方必须表达的选择 |
|---|---|
| `harness`、`cwd`、`title` | 宿主、实际工作目录和终端标题。启动层不查 Task 或工作位置预设 |
| `session` | 不指定原生目标，或给出原生 ID 及可用的会话文件。优先使用已核验文件，保留现有仅凭 ID 恢复的能力 |
| `suite` | 已确定的同宿主资源选择。受管但无 Feature 与历史降级时允许宿主自行发现资源是两种不同情况 |
| `provider_model`、`thinking` | 目录解析后的模型标识和思考级别。未指定覆盖时不传对应 CLI 参数，不再回查 Task |
| `skill`、`skill_args`、`instructions` | 原生 Skill、参数和业务层合成的指示。投递复用 [`Input::Text` 和 `Input::Skill`](../../backend/src/sessions/input.rs) |

调用方可以借用已解析的资源和文本。对必须等接入后才能生成的指示，可通过已启动实例完成投递，不提前执行业务动作。启动结果要区分进程已启动、实际原生身份、接入已确认和输入回执。任何一项都不能替代另一项。

### 模块改造清单

下表按职责划分改造范围。首版不要求把所有调用方的内部结构都替换为 `LaunchOptions`，只要求它们在进入通用启动路径前完成转换。

| 模块 | 需要改变的职责 | 留在原处的职责 |
|---|---|---|
| [普通发起 `agents/mod.rs`](../../backend/src/agents/mod.rs) | `prepare_launch` 确定本次选择，`run_launch` 在启动前将其转换为 `LaunchOptions`。把 `start_task` 中构造 `TaskLaunch` 的工作移回发起业务，让共用启动代码不再接收整个 `Task` | Task 覆盖、Cutover、命名、原始输入、指示合成、委派关联和进度反馈 |
| [恢复 `agents/resume.rs`](../../backend/src/agents/resume.rs) 与新增交接入口 | 提取两者共用的目标核验、恢复选择和角色范围解析。先确定应采用的 Suite，再装配。`PlannedEnvironment::assemble` 不再向下传已经拼好的 CLI 参数 | Resume 决定历史降级和恢复目录。交接负责预检、互斥、压缩、关闭与阶段提交。二者不互调 HTTP 处理函数 |
| [选项目录 `tasks/catalog.rs`](../../backend/src/tasks/catalog.rs) 与 [Suite 装配 `suites/assembly.rs`](../../backend/src/suites/assembly.rs) | 从依赖 `Task` 的 `resolve_trigger_for_launch` 中提取按宿主、模型和思考级别校验及解析的部分。交接无需构造临时 Task。共用 `managed_environment`，保留预检与正式发布的区别 | 目录维护可选值和映射。Suite 负责固定资源组合、范围筛选与配置文件生成。历史已保存的模型标识不因重新读取 Task 被改写 |
| [启动 `agents/startup.rs`](../../backend/src/agents/startup.rs) | 统一消费 `LaunchOptions`。归并 `agent_launch_args`、`agent_args` 与 `restore` 中目标参数的生成，集中处理 Pi `--session`、OMP `--resume` 和目录覆盖。移除已被替代的参数转传 | 使用现有 `start` 启动进程，区分启动、接入、就绪和提交结果。无目标时保留宿主正常启动行为 |
| [历史 `agents/history.rs`](../../backend/src/agents/history.rs) 与[历史列表](../../backend/src/agents/history/page.rs) | 分开读取原始发起事实和阶段选择。向恢复业务提供最新阶段，向历史和 Rerun 继续提供原始选项 | 原生身份、Agent 分组、原始发起选项的存储与对外格式 |
| [启动跟踪 `agent_host/launch.rs`](../../backend/src/agent_host/launch.rs)、[接入登记](../../backend/src/sessions/events.rs)与[输入投递](../../backend/src/sessions/input.rs) | 解除 `StartedTask::initial_input`、`skill_args` 经 `Launch::options()` 反取历史选项的依赖。改由业务持有待合成的输入，启动层接收实际待投递的内容 | `begin_task` 和 `begin_restore` 的身份要求、凭据确认、角色授权、输入就绪检查及回执语义 |

`Launch::options()` 目前假定只有 Task 发起才有初始动作，恢复路径调用它会进入 `unreachable!`。因此不能仅把历史结构改名后交给三个入口共用。应让历史记录回答「当时如何发起」，让本次投递参数回答「现在是否有内容要发」。

### 间接调用方与重构边界

- **委派预览与批准。** [chief 委派](../../backend/src/chief_delegation.rs)的 `digest` 使用 `agent_launch_args` 计算预览摘要，[批准流程](../../backend/src/chief_delegation/review.rs)会重新核对选择。抽取参数生成时，预览和实际发起必须共用同一套规则。预览不发布资源、不启动进程，批准后才正式发布。不能让批准校验继续使用旧的参数生成逻辑。
- **外部工作节点。** [`pi_durable/external_task.rs`](../../backend/src/pi_durable/external_task.rs) 也调用 `startup::start_task` 启动 Pi 或 OMP。同步适配其启动参数，保留节点角色、指示合成和投递时序。无需让 pi-durable 自身支持交接。
- **其他入口。** [Trigger](../../backend/src/trigger.rs) 继续通过普通发起准备逻辑转换快照。[Run](../../backend/src/runs/launch.rs) 与 [Console](../../backend/src/pi_durable.rs) 使用现有目录解析能力，不因提取公共字段校验而改变模型选择规则。保留 `TriggerConfig`、`EnvConfig` 等业务结构和各自的存储格式。
- **进程实现。** [`AgentHost`](../../backend/src/agent_host/host/mod.rs) 和 [`Worker`](../../backend/src/agent_host/worker.rs) 继续接收装配结果，不读取业务选项或阶段表。无需新增另一套进程启动接口。

### 如何判断统一已经完成

详细设计应能说明一个新入口如何只提供启动参数和所需的接入证明，就能打开原会话，而不复制 CLI 拼接、伪造 Task 或新增宿主业务分支。今后若交接开放已有的启动字段，只需调整业务选择、校验和阶段持久化。只有新增宿主能力时，才需要扩展通用启动实现。

## 建议方案：只持久化交接带来的变化

保留 [`sessions.launch_options`](../../backend/database/schema.sql) 作为原始发起依据。新增 `session_phases`，每次成功交接追加一行。无需复制初始阶段，也不为普通 Resume、断线重连或失败尝试增加记录。历史缺少原始选项时保留未知，不用当前 Task 回填。

| 字段 | 含义 |
|---|---|
| `harness`、`session_id` | 联合外键指向 `sessions`，不按 Agent 分组保存 |
| `sequence` | 同一 Session 内递增，与前两列组成主键。按提交顺序而非时间戳排序 |
| `options` | 用 JSON 保存完整的阶段选择，不要求逐次重放差量 |
| `boundary_entry_id` | 分界处的原生记录 ID。无法可靠定位时为空 |
| `started_at` | 后端确认新阶段的时间 |

首版 `options` 示例表示不选 Feature，并明确选择模型和思考级别：

```json
{
  "suite": null,
  "model": "catalog-model-id",
  "providerModel": "provider/model-id",
  "thinking": "high"
}
```

`model` 是用户选择的目录 ID，`providerModel` 是当时解析出的宿主参数。两者记录选择事实，不证明模型实际采用的思考级别。Suite 保存稳定 ID，恢复时使用当前定义，不复制资源内容。阶段不保存接入凭据、CLI 参数、临时文件、原生摘要或初始输入副本。

恢复时先取该 Session 序号最大的阶段，再解析对应 Suite。存在阶段且 `suite` 为 `null` 时，明确只用固定 Suite。不能回退到原始 Suite。最新选择无效时报告原因，不静默改用早期选择。反过来，原始 Suite 已删除也不应阻止恢复仍然有效的最新阶段。运行选择不覆盖原有角色、委派来源或工作位置。

这改变了 [ADR 0020](../../docs/adr/0020-single-harness-suite-types.md) 中按原发起 Suite 恢复的优先级，实施时需同步修订。沿用 [ADR 0022](../../docs/adr/0022-session-identity-and-fork-groups.md) 的身份规则、[ADR 0025](../../docs/adr/0025-sqlite-runtime-data.md) 的数据库升级方式和 [ADR 0042](../../docs/adr/0042-suite-types-and-composition.md) 的资源组合规则。

## 建议方案：一次请求完成交接

新增 `POST /api/agents/handover`，保留普通发起和 Resume 的请求格式。页面提交 `RecordSelector` 的 `agentId`、`harness`、`sessionId` 和用户确认的 `suite`、`model`、`thinking`。即使只换 Suite，页面也带上沿用的模型和思考级别。防止过期操作的版本信息由页面自动携带。服务端自行取得原生文件、工作目录和权限信息。

建议首版先支持已落盘、可核验、可关闭且空闲的受管实例。由后端执行完整流程，不让浏览器依次发送关闭和启动请求。

1. **核验目标和新配置。** 检查原生身份、工作目录、控制权、Suite 兼容性、模型组合和必需扩展。新环境无法装配时保留旧实例。
2. **锁定本次操作。** 扩展 `ResumeExecutions`，同一 Session 的交接与 Resume 互斥。绑定当前登记代次，拒绝过期请求。防止并发投递或关闭，保留已有业务接入互斥。普通 `post_resume` 会拒绝在线目标，不能直接用它替换当前实例。
3. **确定阶段分界。** 若采用原生压缩，建议由 connect-argo 调用 Pi Compact 或 OMP `soft`。关联本次请求与 `session_compact` 返回的记录 ID，再核对该记录已写入原生文件当前分支。压缩失败或无法确认时不关闭旧实例。若允许免压缩，详细设计需另定分界取证方式。
4. **释放旧实例。** 再次核对身份、空闲状态和分支位置。复用 [`close_native`](../../backend/src/sessions/mod.rs) 的所有权检查，等待进程退出和登记释放。不要调用会移除条目的 [`Viewer::close`](../../backend/src/sessions/viewer.rs)。关闭未确认时，不启动第二个写入者。
5. **打开原会话。** 通过统一启动路径传递 Pi `--session` 或 OMP `--resume`。核验原生身份、文件、Agent 归属和本次接入凭据。OMP 遇到写入冲突时可能生成带 `continuationOf` 的续接副本。沿用现有校验并返回实际身份，不把副本记成原 Session 交接成功。
6. **提交阶段并刷新 viewer。** 登记写入后还需等本次凭据确认。复核目标后，在短事务内校验预期阶段序号并追加记录，再尝试聚焦终端。聚焦失败不撤销已确认阶段。viewer 保留条目、阅读位置、草稿和批注。

进程操作和数据库写入不能一起回滚。原生压缩成功后即使交接失败，也不改写历史来撤销压缩。旧实例已关闭而新实例未启动时，仍可按原阶段 Resume。新实例已运行但接入或阶段提交结果不明时，分别报告已知事实，不自动重启或重复提交。只有阶段保存成功后，才能声称后续恢复默认值已改变。

## 统一启动参数之外的交接功能

| 现有能力 | 首版需要补齐的部分 |
|---|---|
| [`GET /api/tasks`](../../backend/src/controllers/tasks_controller.rs)、[Suite 控件](../../frontend/src/tasks/TaskSelectionControls.tsx)和[模型控件](../../frontend/src/tasks/TaskModelControls.tsx) | viewer 复用选项目录、兼容性校验和控件，预填当前阶段。不开完整发起弹窗，不套用全局模型切换设置 |
| [会话查询](../../backend/src/controllers/sessions_controller.rs)和[原生索引](../../backend/src/sessions/reader/index.rs) | 返回当前选择和阶段分界。压缩记录本身不是可见消息，需沿当前分支定位到可见消息之间。分页不重复，不在其他分支显示 |
| 交接进度与结果 | 复用现有观察流。普通发起的 `AgentLaunch` 要求 Task 和初始输入状态，交接不伪造这些事实。向 viewer 返回实际目标、失败步骤和阶段提交结果 |
| Pi-Babel 的 connect-argo | 现有输入通道接收文本和 Skill，压缩事件只刷新读数。若由 viewer 自动压缩，需增加受控操作及结果关联，更新本仓固定的扩展版本。文本回执、读数下降和 `CompactReport` 都不是压缩完成凭据 |

## 详细设计需要回答的问题

- **压缩条件。** 是否每次交接都要求压缩？已有压缩点何时可复用？会话过短无法压缩时，允许继续还是停止？
- **并发与恢复。** 如何绑定页面、登记代次和原生分支？请求中断或接入成功但阶段写入失败时，用户如何核实结果并安全继续？
- **交互与反馈。** 如何展示进度、失败步骤和实际接入身份？初始动作的具体交互另行设计，首版不增加第四个可编辑字段，也不自动重放原始指示。

## 首版验收依据

- 对比改造前后的普通发起、仅启动、历史恢复、Trigger 发起、chief 委派和外部节点。核对资源选择、模型覆盖、原生目标、首条输入和投递次数。委派预览后改变被批准的参数，应拒绝沿用旧批准。
- Pi 和 OMP 分别走完示例中的两次交接与一次 Resume。确认原生 ID、文件和 Agent 归属不变。通过实际工具调用和模型请求验证新配置，不只检查启动参数。
- 验证明确不选 Feature、原 Suite 已删除、最新 Suite 不可用、旧库无阶段记录。确认 Resume 与 Rerun 各自采用正确来源，同组其他 Session 不受影响。
- 验证压缩失败、旧实例未释放、重复请求、身份不符、凭据未确认、阶段写入失败和聚焦失败。分别核对实际运行实例、阶段记录和用户收到的结果。
- 验证 viewer 草稿、批注和阅读位置仍在。阶段分界在当前分支正确显示，跨页不重复，无法确认的位置不伪造。
