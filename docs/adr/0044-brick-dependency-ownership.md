# 依赖声明与检查跟随 Brick，不随 Suite 重复维护

- 状态：accepted
- 日期：2026-12-29
- 术语：[Brick 与 Suite 自有资源](../../GLOSSARY.md#task-与-agent)、[依赖声明来源与依赖配置说明](../../GLOSSARY.md#主界面与外部系统)

`ok-use-pi` 和 `ok-use-omp` 共用一个 Brick，却分别维护相同的 Python 入口和安装说明。Common 没有文件包，无法为同一个 Brick 提供声明。决定让产品和 Brick 声明依赖，让 Suite 只组合资源。用户无需先创建 Suite 就能检查一个 Brick。

## 谁声明，谁检查

- Pi-Argonauts 在部署根目录维护自己的 `setup.toml` 和 `setup.md`。只有产品能声明 `core` 和启动必需项。产品随附 Task 使用的 `features.cleanup.temp` 和 `features.roots.myhub` 归产品，保留原键名和 `features` 分类。
- Feature Brick 在自己的目录按需提供 `setup.toml` 和 `setup.md`。前者声明功能依赖、关联配置和额外需要的核心依赖，后者说明如何准备工具和填写配置。例如 `pi-autoresearch` 引用产品声明的 `core.git`，不重定义 Git 的检查方式。Builtin Brick 的交付仍按 [ADR 0043](0043-builtin-bricks-and-extension-delivery.md) 处理。
- 启动时发现产品和全部 Feature Brick 的声明，即使没有 Suite 引用该 Brick。沿用原有合并规则。多个 Brick 可独立声明同一依赖，按完整依赖键合并并保留各来源，冲突不按发现顺序取胜。本机值只补缺，不覆盖。说明文字不参与编译或执行。
- 每个 Brick 都是独立检查项。Brick 详情提供配置说明和资源入口检查。Config 按产品和 Brick 显示依赖来源，保留用户主动检查和第三方命令确认。浏览、加载定义和检查资源入口不运行探测命令。

## 随附 Brick 的键名

随附 Feature Brick 的配置键和功能环境依赖键统一使用 `features.brick.*`，例如仓库路径 `features.brick.repositories.ok_use` 和程序入口依赖 `features.brick.ok-use.python`。不自动插入 Brick ID，以便多个 Brick 共用同一个键。前缀是随附定义的命名约定，不是权限或归属规则。第三方 Brick 仍可自行命名 `features` 下的键。换用新版定义时[离线迁移本机键和引用](../GETTING-STARTED.md#离线迁移依赖声明)，启动时不转换旧键。

## 宿主由产品检查，功能依赖由 Brick 自行声明

Pi-Argonauts 在根目录的 `setup.toml` 中统一声明 `core.pi` 和 `core.omp`，在产品层检查各自的入口与关联配置。Brick 的 `harnesses` 只说明兼容范围，不为 Brick 增加宿主检查项。单宿主和双宿主 Brick 都遵循此规则。例如只安装 OMP 时，未安装 Pi 不影响 `ok-use` 的检查结果。实际发起 Pi 会话仍需要 Pi。

每个 Brick 必须自行声明它使用的功能依赖。两个 Brick 使用同一 Python 入口时，各自提供完整声明，合并后共用本机值和检查结果。即使另一个 Brick 已声明该入口，也不能据此认定本 Brick 的声明完整。这样单独分享任一 Brick 都能带走它的需求。引用产品已声明的核心依赖无需重复定义。

## 加载与错误隔离

「重新加载定义」更新 Brick 和 Suite 的资源定义，不重新编译依赖配置。新增或修改 `setup.toml`、修改 `config.toml` 后须重启服务才生效。仅重新加载定义时，新资源可能已可见，但新增的依赖入口尚未生效。

单个 Brick 的 `setup.toml` 无法读取或 TOML 语法错误时，忽略该文件，继续处理其他声明。Config 和 Brick 详情报告错误及来源。仍加载该 Brick 中合法的资源定义，不因声明错误跳过整个 Brick，也不把缺失的检查项算作通过。修复声明后重启服务。

## Suite 的边界

Common 和 Feature 可以引用同一个带功能环境依赖的 Brick，无需重复声明。Suite 可直接填写外部资源，也可引用已有配置和依赖入口。直接引用不会新增声明来源，Suite 自有资源不参加 Brick 检查。Suite 展示引用的 Brick 的检查状态并链接到详情，不单独维护配置说明或检查结论。引用的 Brick 全部通过不代表 Suite 自有资源可用。

依赖未配置或检查失败不使资源定义失效，也不移除引用。实际装配无法解析必要入口时，拒绝本次装配，报告对应的资源来源和依赖键。定义损坏、缺失和宿主不兼容仍按 [ADR 0042](0042-suite-types-and-composition.md) 隔离。定义格式和宿主限制继续校验。

## 分享与升级

Suite 包不再携带依赖声明和配置说明。分享 Feature Brick 时携带它自己的声明与说明。单独复制 Suite 不会带走所引用的 Brick，也不会带走它直接使用的本机配置。这个取舍使同一个 Brick 的安装步骤只需维护一份。

一次性迁移仓库提供的定义，不兼读 Suite 目录中的旧 `setup.toml` 和 `setup.md`。升级包不覆盖用户定义，已有安装须在升级前离线迁移，不由启动过程改写旧包。已有本机赋值继续保留。

本决定部分取代 [ADR 0027](0027-distributed-configuration.md)、[ADR 0028](0028-environment-checks.md)、[ADR 0029](0029-capability-scope-and-startup-requirements.md) 和 [ADR 0030](0030-unified-dependency-declarations.md) 中关于 Suite 声明、发现与检查的约定，以及 [ADR 0041](0041-brick-as-reusable-suite-capability.md) 中要求每个 Suite 自行声明依赖的决定。
