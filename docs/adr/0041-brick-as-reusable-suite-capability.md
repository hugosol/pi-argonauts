# Brick 作为 Suite 的可复用能力组件

- 状态：accepted
- 日期：2026-12-28
- 术语：[Brick、Suite 自有资源、Suite 组合结果](../../GLOSSARY.md#task-与-agent)

`ok-use-pi` 与 `ok-use-omp` 分别维护相同的技能来源和 MCP 服务。为使作者只需维护一份配套声明，允许单宿主 Suite 引用独立的 Brick，同时保留自有资源。共享的是能力声明，不是整个场景，也不是一次会话的环境快照。

## 决策

- **Task 仍然只选 Suite。** 沿用 [ADR 0020](0020-single-harness-suite-types.md) 的单宿主、稳定 Suite ID 和 Task 兼容规则。Brick 作者声明适用 Pi、OMP 或两者。Suite 按稳定的 Brick ID 整体引用，不挑选内部条目，不提供逐项改写语法。Brick 不能嵌套。
- **共享当前定义，不复制展开结果。** 列表、详情、配置检查、发起和新进程 Resume 使用同一套后端组合逻辑。组合结果保留各项声明的来源，普通相对路径以声明者目录为基准。保存 Suite 不修改 Brick。已运行的进程不热更新。
- **只组合声明，不模拟宿主。** 按引用顺序加入各 Brick，再加入 Suite 自有资源。技能来源依次拼接，不去重；同名 MCP 服务由后者整体替换，不合并内部字段。宿主沿用原有发现、校验和加载规则。高级字段不做跨宿主语义转换，见 [MCP 字段对照表](../research/brick-mcp.md#创建-brick-时的-mcp-字段对照表)。作者负责验证组合在目标宿主上的可用性。
- **无法组合与工具不可用是两件事。** 引用缺失、定义损坏或宿主不匹配时，不把部分结果当作完整 Suite 交给宿主。保留原始定义供修复，不影响其他可独立组合的 Suite。组合成功不保证工具已安装或服务已连接。

## 取舍及对既有决策的影响

[ADR 0024](0024-portable-suite-packages.md) 和 [ADR 0027](0027-distributed-configuration.md) 选择了独立分享，代价是多个包重复维护声明。现在接受共享修改影响后续使用者，也接受仅复制引用方的包不足以带走 Brick。无引用的包不增加这项要求。没有恢复全局工具选项目录，也不强制将所有资源迁入 Brick。首版依赖仍由 Suite 按 [ADR 0030](0030-unified-dependency-declarations.md) 声明，不能借用其他 Suite 的依赖。

部分取代 [ADR 0040](0040-progressive-flat-navigation.md) 中不增加中间能力对象的决定，保留其主导航。Suite 内提供可独立浏览全部 Brick 的只读清单；具体 Suite 只管理自己的引用。资源区域常驻展示组合结果，不增设另一套预览或编辑入口。
