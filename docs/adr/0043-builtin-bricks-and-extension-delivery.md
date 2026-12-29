# 内置 Brick 与宿主扩展的统一构建交付

- 状态：accepted
- 日期：2026-12-28
- 术语：[Builtin Brick、Feature Brick、Brick 来源](../../GLOSSARY.md#task-与-agent)
- 关联：[ADR 0042](0042-suite-types-and-composition.md) 定义哪些 Suite 自动应用，本文决定谁交付其中的能力。

固定扩展依赖用户另行准备的 Pi-Babel 源码和 Herdr 集成文件。只更新 Pi-Argonauts 可能让新版 System 引用旧入口，甚至找不到新增的 Brick。决定将产品所需的定义、扩展及配套资源一起发布和更新，不让用户协调这几份文件的版本。

## Brick 的归属

`BrickType` 由定义的交付位置决定，不由 `brick.json` 自报。它与说明上游仓库和二次开发仓库的「Brick 来源」无关。

| 类型 | 定义与维护 | 允许引用的 Suite |
| --- | --- | --- |
| `Builtin` | 产品维护，定义随程序内置，只读 | System、Common、Feature |
| `Feature` | 用户在外部 Brick 目录维护和分享，产品升级不改写 | Common、Feature |

两类 Brick 使用相同的定义格式、校验和组合规则。产品将 System Suite 和 Builtin Brick 的定义编译进程序，宿主需要加载的扩展文件随包交付。**内置不等于自动加载。** 例如 `model-cost` 随产品更新，但用户可以从 Common 移除它。

两类 Brick 共用自然 ID，不添加 `builtin-` 前缀。若用户目录与内置定义重号，报告冲突并拒绝该用户定义，保留文件供用户处理。引用仍指向 Builtin Brick，不因冲突使 System 不可用。沿用 [ADR 0041](0041-brick-as-reusable-suite-capability.md) 的当前定义引用，不给 Brick 增加独立版本号、版本约束或多版本选择。

## 交付清单

| 能力 | 交付与使用方式 |
| --- | --- |
| `connect-argo`、`node-agent`、`chief-report` | 随产品构建 Pi 和 OMP 的受管入口，由 System 按本次执行条件应用 |
| `pi-suite` | 随产品构建，仅 Pi System 引用 |
| `herdr-agent-state` | 仓库分别维护 Pi 和 OMP 的上游文件，随产品交付，仅 Herdr TUI 使用 |
| `model-cost` | 随产品构建两个宿主的入口，由各自 Common 初始引用 |
| `durable-workflow` | 随产品构建，供 pi-durable 使用，不是 System Suite 的 Brick |
| `codebase-tools`、`pstack-suite`、`rust-suite` | 不内置。由 Feature Brick 引用外部资源，使用者按需准备 |

Pi 与 OMP 入口不同的能力仍拆为两个单宿主 Brick。`codebase-tools` 从普通 Suite 的自有扩展移入 `codebase-tools-pi` 和 `codebase-tools-omp`，仅原来使用它的场景引用，不与 `codebase-memory-mcp` 绑定。

## 可重复构建与更新

- **Pi-Babel 是产品扩展的构建依赖。** 参照 [pi-durable 的构建方式](../../pi-durable/build.mjs)，以 Git 依赖指定完整提交，提交依赖声明和锁文件。更新依赖时显式更新锁定版本，不跟踪分支头，不从相邻工作树取源码。生成的运行产物不提交 Git。
  - 2026-12-29 修订：跨仓联调需要在推送前构建。改由 `extensions/package.json` 的 `piBabelCommit` 锁定完整提交，构建从本地 Git 对象库导出快照，取代 npm 从远端安装 Pi-Babel 的要求。允许相邻仓库提供该提交，不读工作区文件，不跟踪分支。其余 npm 依赖仍由锁文件管理。构建机必须具备该提交，安装用户不需要 Pi-Babel 仓库。
- **开发版和发布版使用同一构建入口和同一份运行代码。** 源码开发也加载构建产物，发布时将产物放入 `lib/`，安装包与升级包都包含它们。打包要保留自动启动策略、运行配置和实际入口身份。`connect-argo` 校验的入口必须是宿主实际加载的文件，不能指回构建机上的 TypeScript 文件。
- **Herdr 扩展由仓库维护上游副本。** 记录上游提交，保留适用的署名、许可和通知，随包提供 Apache 2.0 许可，修改上游文件时注明变更。受管 TUI 会话显式加载随包文件，不要求用户另行安装状态扩展。Herdr TUI 本身以及所用的 Pi 或 OMP 仍需安装。
- **产品更新替换产品文件。** 不兼读旧扩展声明，不搜索历史入口，不回退到用户安装的旧扩展。产品扩展不再依赖用户配置的 `core.agent.toolkit`。这不排除外部 Feature Brick 使用该目录。升级保留用户定义、Common 和本机设置。

这部分取代 [ADR 0041](0041-brick-as-reusable-suite-capability.md) 中所有 Brick 都从外部目录加载的约定，保留 [ADR 0027](0027-distributed-configuration.md) 的用户文件保护。代价是产品维护者负责验证随包入口与目标宿主的兼容性。依赖声明与安装不属于本决定。后续 [ADR 0044](0044-brick-dependency-ownership.md) 将功能依赖声明和配置说明移到 Brick，保留 [ADR 0030](0030-unified-dependency-declarations.md) 的合并规则。
