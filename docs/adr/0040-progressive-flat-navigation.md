# 主导航首次聚焦常用入口，展开后全部平铺

- 状态：accepted
- 部分取代：[ADR 0013](0013-rename-node-template-to-bot.md) 后续导航调整中 Bot 归入配置组的决定。Bot 保留独立入口和从 Scheduler 关联访问的能力。

> [ADR 0041](0041-brick-as-reusable-suite-capability.md) 取代下文不增加中间能力对象的决定。桌面端为 Brick 提供独立入口，移动端仍从 Suite 页面切换进入。

## 决策

主导航分三组。桌面端每行两个入口：第一组为 Task / Dock、Agent / viewer、Suite / Brick；第二组为 Scheduler / Console、Behavior / Trigger；第三组为 Service / Config。移动端第一组不单列 Brick，其余顺序相同。分组用于导航，不引入新的领域对象或可见组名。

[原生会话阅读器](0046-native-session-reader.md) 作为 viewer 常驻 Agent 旁，方便用户在管理会话和阅读对话之间切换。用户可以在 Agent 中点 **view** 添加原生会话。手动发起 Pi 或 OMP 成功，或重新投递初始指示成功，也会加入本次会话并打开 viewer，省去回到 Agent 查找会话的步骤。用户提前关闭发起弹窗或从 Agent 历史中执行 Resume 时，成功后只将实际接入的会话加入列表，不跳转，也不替换已有选择。接入变化本身不会添加、重排或移除会话。

桌面端第一组三行常驻，首次默认收起其余两组。双列让 Brick 与 Suite 并排可见，同时给首次使用者保留逐步展开的选择。一个开关同时展开或收起后两组，展开后所有入口平铺，只用分隔线保留组界。浏览器记住主动选择。当前页在后两组时必须展开且不可收起；自动展开不改变偏好，回到第一组时恢复偏好。移动端保留滑动和完整菜单，按组分三页，首尾不循环。切换布局时保持当前内容，查看 Brick 时移动端选中 Suite，桌面端选中 Brick。

## 取舍

**学习有先后，日常访问不分主次。** 首次展示全部入口，会让用户在发起第一个 Agent 前就面对编排概念。永久嵌套则让熟练用户在设计流程、查看 Agent 和调整 Task 之间反复展开菜单。选择只改变初始可见范围，不按熟练程度切换模式，也不把编排视为替代基础工作的独立工作区。代价是首次访问其余功能需要主动展开一次；页面内跳转仍直接抵达目标并显露其位置。

**Suite 的价值不取决于编辑频率。** 用户可以为不同目标选用经过搭配的工具，避免每次对话都加载无关能力。把 Suite 与 Task、Dock、Agent 一起展示，让用户在学习编排之前就能发现、复用和打磨工具组合。沿用 [ADR 0020](0020-single-harness-suite-types.md) 和 [ADR 0024](0024-portable-suite-packages.md) 的单宿主与分享边界。Brick 提供可复用的能力声明，但 Task 仍然只选择 Suite。

Console 位于第二组，但仍容纳普通对话与编排会话，沿用 [ADR 0034](0034-rename-orchestrate-to-console.md)。导航分组不改变 [ADR 0031](0031-orchestrate-history-sqlite.md) 确定的两类历史目录边界。
