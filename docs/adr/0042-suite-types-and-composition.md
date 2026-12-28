# Suite 分类、固定能力与多层资源组合

- 状态：accepted（设计已确认，尚未实施）
- 日期：2026-12-28
- 术语：[固定 Suite、System Suite、Common Suite、Feature Suite](../../GLOSSARY.md#task-与-agent)

用户希望所有 Task 共用一组工具，又不希望分享工作场景时带走本机偏好。产品还需要保证接入和委派能力不被普通编辑操作移除。决定按宿主组合三类 Suite，不让一个 Suite 继承另一个 Suite。同一份 Feature 包在不同实例上使用各自的固定 Suite。

## 类型决定维护权和应用方式

`SuiteType` 决定存储方式、可用操作和是否自动应用。用户不能通过修改定义中的字段切换类型或存储方式。

| 类型 | 归属和存储 | 应用方式 | 可引用的 Brick |
| --- | --- | --- | --- |
| `System` | 产品内置，只读 | 自动应用，按执行条件筛选 | 仅 Builtin |
| `Common` | 本实例 SQLite，用户可编辑和清空，不可删除 | 自动应用 | Builtin、Feature |
| `Feature` | 用户维护的可分享文件包 | 每次至多选择一份 | Builtin、Feature |

Pi 和 OMP 各有一份 System 和一份 Common。固定 Suite 的名称、ID 和宿主不可修改。Task 和 Agent 发起选项只选择与宿主匹配的 Feature，不保存固定 Suite 的副本。pi-durable 不加入这套组合。Brick 的交付和重名规则见 [ADR 0043](0043-builtin-bricks-and-extension-delivery.md)。

Common 与 Feature 共用资源编辑能力，可引用完整 Brick，也可声明自有资源。Suite 页面按宿主统一展示，默认隐藏固定 Suite，用户可切换显示。Feature 详情默认只展示自身组合，可打开「显示固定资源」查看固定部分及来源，不可在这里修改固定部分。两个开关都不影响加载和分享。Brick 清单只读，用户仍通过文件维护 Feature Brick。

## 组合规则

1. 按 **System、Common、所选 Feature** 的顺序组合。每份 Suite 先按声明顺序引入 Brick，再加入该 Suite 的自有资源。保留原始定义和来源，组合结果不写回任何一方。
2. 后端根据宿主、终端类型、执行角色和委派关系决定系统能力是否适用，不提供自定义条件表达式。条件跟随能力，不能因 Common 或 Feature 再次引用而绕过。例如 `herdr-agent-state` 仅用于 TUI，`node-agent` 和 `chief-report` 分别按分步交接和单次交付条件加载。引用不授予业务权限。
3. 对本次适用的引用按 Brick ID 去重，保留最后一次的位置，再整体展开。单份 Suite 内和跨 Suite 使用同一规则。例如 Common 引用 `A、B`，Feature 引用 `C、A`，最终 Brick 顺序为 `B、C、A`。去重不改变系统能力的必需性。
4. 技能、扩展、提示模板分别按路径声明去重，保留首次出现的位置。相同的 `${cwd}/skills` 无需知道工作目录即可去重；不尝试证明它与某个绝对路径等价。不为判重扫描目录、跟随符号链接或新增文件查询。保留启动参数中已有的扩展入口去重。
5. MCP、LSP、DAP 分别按服务或适配器 ID 合并，同名时后者整项替换前者，不合并字段。后端先合成一份配置，不依赖宿主重复加载多份配置来实现覆盖。

沿用 [ADR 0041](0041-brick-as-reusable-suite-capability.md) 的目录快照。服务启动和重新加载定义时预先计算与运行上下文无关的结果。保存 Feature 只更新该场景；保存 Common 更新同宿主的相关组合，包括未选 Feature 的组合。页面、配置检查、发起和新进程 Resume 共用组合规则。只有实际执行时才能确定的条件和工作目录留到装配时处理，不热更新已运行的进程。

## 未选择 Feature 也是显式配置

通过 Task 发起时，即使未选择 Feature 且 Common 为空，也显式装配 System 和 Common，不恢复宿主默认的技能、扩展或提示模板发现。需要原生发现的用户可自行启动宿主，再通过 `connect-argo` 接入。该决定不禁止宿主读取自身的原生 MCP 配置，也不把无来源 Task 的原生会话当作选了空 Feature。

只有 Pi 的 Feature 可以声明 `codemode`。未选 Feature 时，装配层使用 `on`，不在 Common 或 System 增设默认值。保留现有 `pi-suite` 协议，不依赖 MCP 自动激活 codemode。

## 失败范围与升级

- 本次必需的 System Brick 缺失、损坏或不兼容时，拒绝受影响的发起并报告原因。其他宿主和不适用该能力的角色不受牵连。
- Common 引用无效时，报告并跳过该 Brick，继续应用其余资源。保留引用以便修复。清空 Common 是有效选择。
- Feature 引用无效时，整份 Feature 不可用，不使用部分结果。未选择它的发起不受影响。定义有效不代表本机工具已经安装。

新建数据库时一次性写入两份 Common，分别引用本宿主的 `model-cost` Brick。已有库停服备份后单独离线升级，迁移原有用户配置。正常启动不补写初始值，不恢复用户移除的引用。固定扩展不再由 `task-options.toml` 声明，离线切换时移除旧声明，不保留双读路径。

这部分取代 [ADR 0024](0024-portable-suite-packages.md) 的无选择发现规则、[ADR 0025](0025-sqlite-runtime-data.md) 对 Suite 定义一律使用文件的约定，以及 [ADR 0041](0041-brick-as-reusable-suite-capability.md) 的重复路径和错误隔离规则。Feature 保留文件分享能力，Common 作为本机偏好不随包分享。代价是修改 Common 会影响同一宿主的所有后续 Task 会话。
