# 共享业务能力由 Bot 更名为 Behavior

- 状态：accepted
- 日期：2026-12-29
- 取代：[ADR 0013](0013-rename-node-template-to-bot.md) 的能力命名决定。保留 [ADR 0012](0012-rename-bot-preset-to-task.md) 的 Task 定义和 [ADR 0040](0040-progressive-flat-navigation.md) 的导航位置。

**Behavior 是可复用的业务能力，不是执行它的 Agent，也不是一次执行。** 中文界面直接使用 Behavior。它可以绑定一个 Task、一张 Map 或一个 TypeScript 脚本，也可以暂不绑定。更名不改变目标选择、可见性、委派审批、Trigger 快照或交付规则。

## 三仓同步切换

Pi-Argonauts、Pi-Babel 和 pi-argonauts-tester 一次切换。旧名称不作为运行时别名。否则同一次委派可能用不同字段查询能力、确认提案和提交执行。前后端、随包工作流扩展、模型指引和验收工具必须使用同一套契约。

| 用途 | 原名称 | 新名称 |
| --- | --- | --- |
| 能力目录 | `scheduler.bot_directory`、`meta-data/bots/` | `scheduler.behavior_directory`、`meta-data/behaviors/` |
| 管理与工具接口 | `/api/scheduler/bots`、`/api/tools/scheduler/bots` | `/api/scheduler/behaviors`、`/api/tools/scheduler/behaviors` |
| Map 节点与 Trigger 引用 | `bot_id` | `behavior_id` |
| Trigger 调用动作 | `call_bot` | `call_behavior` |
| `chief_definitions` 的 `kind` | `bots` | `behaviors` |
| `chief_delegate` 的能力标识 | `botId` | `behaviorId` |

## 保留创建 V2，退役创建 V1

随产品交付的创建流程使用 V2。`create-bot-v2` 更名为 `create-behavior-v2`，`bot_requirements` 和 `created_bot` 改为 `behavior_requirements` 和 `created_behavior`。父子 Map、材料契约、内置 Task 提示词和示例一起切换。内置分组 `meta-bot` 改为 `meta-behavior`，不改其他分组。

本决定取代 [ADR 0019](0019-rust-script-bots.md) 中交付和验收两个 V1 专用脚本的要求。删除 `create-blank-bot.ts`、`save-bot-guides.ts` 及 V1 专用的依赖、材料、文档和测试，不为它们提供新名称。保留通用 TypeScript 脚本执行、文件交接和审批能力。

pi-argonauts-tester 删除只服务于退役流程的场景和专属设施。共用的审批、嵌套 Map 和脚本执行验收按现行接口维护，不恢复旧管理者或 Run 接口。

## 定义与历史分开处理

一次性切换已完成，不再交付迁移工具。服务只使用配置指定的定义目录和运行数据目录，不再从旧位置复制 Task、Behavior、Map 或 Dock 登记。这取代 [ADR 0016](0016-unified-file-persistence.md) 的启动搬迁规则。新库仅使用[当前数据库声明](../../backend/database/schema.sql)初始化，已有库不自动升级。

已有能力 ID 及其引用值保持不变，即使 ID 包含 `bot`。新生成的能力 ID 使用 `behavior-` 前缀。不对用户名称、提示词和业务材料做全文替换。`bot-playground` 等宿主名称、Dock ID、历史项目名和与能力无关的测试配置不改名。

切换前结束旧工作并处理待审批委派。保留原有数据和旧版本供查阅，不迁移冻结的 Map、待审批状态、会话正文或执行记录。新版不承诺读取或恢复旧编排状态，也不重放业务。历史 ADR 和验收记录保留原文。
