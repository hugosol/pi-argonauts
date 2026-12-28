# Brick 调研：Suite 的 MCP 配置由谁读取

2026-12-28，本地源码静态阅读，未运行宿主。**两端可以共用服务器映射，但不是同一种启动文档，也不能无条件透传字段。** 下文 `A` = `pi-argonauts/backend/src`，`B` = `pi-babel`，`P` = `pi/packages/coding-agent/src`，`M` = `pi/packages/mcp/src`，`O` = `oh-my-pi/packages/coding-agent/src`。行号以磁盘为准。

## 创建 Brick 时的 MCP 字段对照表

**不要假定另一端会忽略高级字段。** 有的字段只在一端生效，有的两端都读但含义不同，还有的会令另一端拒绝服务配置。下表针对 Pi-Argonauts 实际使用的 Pi 扩展注册和 OMP 插件目录入口，不是两种宿主所有配置入口的通用规范。

Brick 的设计约定是每个 `bricks/<id>/` 目录用 `brick.json` 描述组件，用可选的 `mcp.json` 声明服务。`brick.json` 的 `description` 是给组装 Suite 的人看的组件说明，与下表中单个 MCP 服务的 `description` 无关。`mcp.json` 顶层使用 `mcpServers`，下表字段均位于 `mcpServers.<服务名>` 内。

| 字段或取值 | Pi | OMP（插件目录） | 双宿主编写建议 |
| --- | --- | --- | --- |
| `command` | stdio 程序字符串 | stdio 程序字符串 | 只写程序入口，参数分开放；可用完整的 `${environment.features.…}` 引用 |
| `args` | 字符串数组，支持展开开头的 `~` | 字符串数组，先展开环境变量 | 每项一个参数，优先使用字面量，不依赖变量替换 |
| `cwd` | 本地程序工作目录 | 本地程序工作目录 | 显式路径由 Pi-Argonauts 解析；不要把 `args` 中的路径当作 `cwd` 处理 |
| `env` | 字符串映射，逐值解析 | 字符串映射，经过插件展开和凭据解析 | 两端的空值、变量和命令解释不同，见下文 |
| `type: "stdio"` | 支持，可省略 | 支持，可省略 | 本地只写 `command`，不要同时写 `url` |
| `type: "http"`、`url` | Streamable HTTP，支持 HTTP(S) URL | Streamable HTTP，插件也可由 `url` 推断 | 远程显式写 `"type": "http"` 和 `url`，不写 `command` |
| `type: "streamable-http"` | HTTP 的别名 | 不是识别的传输类型，转换函数回退到 stdio | 改用 `"http"` |
| `type: "sse"` | 拒绝注册 | 支持旧 SSE | 仅适用于 OMP；不能靠改名把旧服务变成 HTTP 服务 |
| `headers` | HTTP 请求头，解析变量及命令 | HTTP 或 SSE 请求头，解析规则不同 | 不在可分享文件中写密钥；逐端核对认证 |
| `enabled` | 布尔值，默认启用 | 布尔值，用户设置可覆盖 | 可设默认开关，不是最终启用保证 |
| `timeout` | 正数，单位秒，默认 60；拒绝 `0` | 毫秒，`0` 关闭；`OMP_MCP_TIMEOUT_MS` 优先 | 通常省略。`60` 在 Pi 是 60 秒，在 OMP 是 60 毫秒，不是同一个时长 |
| `auth` | HTTP 如填写 `auth`，须提供 `auth.provider`；非回环地址还须用 HTTPS | `auth.type` 为 `oauth` 或 `apikey` | 不能直接互换；只有 `auth.type` 的对象会被 Pi 的 HTTP 校验拒绝 |
| `oauth` | 支持 `callbackUrl`、`clientRegistration` 等 | 支持 `redirectUri`、`callbackPath` 等 | 共有 `clientId` 等字段不代表回调和授权流程相同 |
| `description` | 服务摘要，参与工具搜索等 | 插件入口不转交 | 仅作为 Pi 的服务说明 |
| `protocol` | 校验协议版本，默认 `auto` | 插件入口不转交 | 不用它约束 OMP 的协议版本 |
| `exposure`、`toolExposure` | 控制工具暴露，后者可按工具覆盖 | 插件入口不转交 | Pi 的 `hidden` 不会替 OMP 隐藏工具 |
| `requestIdFormat` | 无对应的 OMP 配置语义 | `number`（默认）或 `string` | 仅按 OMP 选项使用 |
| `instructions` | 不按此字段控制服务指示 | 布尔值，默认包含服务指示 | 不依赖它关闭 Pi 侧指示 |
| `platforms` | 不按此字段筛选系统 | 按 `process.platform` 筛选，可被显式启用覆盖 | 不能用它限制 Pi 启动本地程序 |
| `envPolicy`、`envLiteralKeys`、`headerPolicy` | 无对应的 OMP 策略语义 | 内部类型有定义，但此插件入口不转交 | 不依赖这些字段阻止变量展开或命令执行 |

**选择宿主范围**：如果某字段在另一端不生效也不影响能力，可以共用一份声明。若能力依赖某种认证、超时单位或工具隐藏行为，先分别验证；不能用同一份配置表达时，只声明实际支持的宿主，把差异配置留在对应 Suite。`harnesses` 表示作者声明的适用范围，不是字段转换指令。

字段依据：Pi 的公共校验 `M/config.ts:52-124,131-161`、扩展校验 `P/core/mcp-servers.ts:124-181`、运行时 `P/extensions/mcp/runtime.ts:99-139,227-251`；OMP 的插件字段清单 `O/discovery/omp-plugins.ts:280-334`、类型与默认值 `O/mcp/types.ts:56-157`、转换与筛选 `O/mcp/config.ts:71-136,182-225`。下文列出入口、超时和插值的具体差异。

## 从 Task 到宿主

- **入口**：发起前重读所选 Suite。可选 `mcp.json` 须为 JSON，`mcpServers` 是名称到对象的映射，未按宿主逐项校验。启动参数先加 `--no-extensions`，再加 Suite 参数及显式扩展。见 `A/agents/mod.rs:403,719-736`、`A/agents/startup.rs:80-102`、`A/tasks/mod.rs:448-462`、`A/suites/package.rs:14-25,56-84,103-116`。
- **Pi**：只取映射，缺省 `{}`，写 `pi-suite.json`（`version: 1`、`codemode: on|only`、`mcpServers`）。`--pi-suite-config <绝对路径>` 交给固定扩展 Pi-Babel 的 `pi-suite`，工厂逐条调用 `pi.registerMcpServer`，不是直接把文件交给 Pi 原生加载器。见 `A/suites/assembly.rs:71-83,100-103,118-126`、`A/suites/pi.rs:6-8,18-29`、`meta-data/task-options.toml:165-169`、`B/entrypoints/pi/pi-suite.ts:1-2`、`B/extensions/pi-suite/harnesses/pi.ts:15-43`。
- **Pi 消费**：核心 API 校验并登记；显式加载、可被替代的 `builtin:mcp` 在会话启动时合并注册项与原生文件。先读 `<agentDir>/mcp.json`，再读受信项目 `.pi/mcp.json`；文件同命名空间优先，即使禁用也遮蔽注册项。名称只允许字母、数字、`_`、`-`，后两者可能冲突。见 `P/core/extensions/loader.ts:517-534`、`M/config.ts:52-65`、`P/extensions/index.ts:4-14`、`P/extensions/mcp/config.ts:99-145`、`P/extensions/mcp/index.ts:380-398,1195-1215,1441-1445`。
- **OMP**：保留解析后的整份 JSON，写 `<装配目录>/mcp/.mcp.json`，传 `--extension <装配目录>/mcp`；`--plugin-dir` 是 LSP/DAP 分支。`--no-extensions` 下显式目录仍有效。`omp-plugins` 只提取 `mcpServers`，不是项目根的 `mcp-json` 加载器。见 `A/suites/mcp_paths.rs:8,29-36`、`A/suites/assembly.rs:79-84,94-99,122-126`、`O/main.ts:1879-1891`、`O/discovery/omp-plugins.ts:237-289,393-399`、`O/discovery/mcp-json.ts:177-199`。
- **OMP 合并**：原生项目及用户配置（优先级 100）在扩展目录（90）之前，按名称或等价连接去重，先到者优先。用户层 `disabledServers`、`enabledServers` 另读，勿写进 Suite 指望生效。见 `O/discovery/builtin.ts:48,245-280`、`O/discovery/omp-plugins.ts:47-51,280-283`、`O/capability/index.ts:159-164,267-326`、`O/capability/mcp.ts:79-116`、`O/mcp/config.ts:59-77,150-171,198-217`。

## 调研时的 Suite 与判重边界

以下统计、声明归属和路径基准记录调研当日的实现。编写新配置时，以[Brick 定义](../../meta-data/docs/usage.md#brick-定义)和[路径与启动](../../meta-data/docs/usage.md#路径与启动)为准。

`pi-argonauts/meta-data/suites/*/mcp.json` 的 14 份文件共 16 条声明，只有 5 种服务，均以 `${environment.features.…}` 引用程序入口，仅部分附带 `args`。`codebase-memory-mcp` 出现 9 次，`ok-use` 3 次，`browse` 2 次，`actionbook` 与 `scrapling` 各 1 次。`auto-research/mcp.json` 把 `browse` 与 `ok-use` 配对，`rust-omp/mcp.json` 把 `codebase-memory-mcp` 与 `actionbook` 配对。同一服务出现在不同 Suite 中不是冲突。调研当时，使用非核心入口的 Suite 需要自行声明依赖，见 `A/environment/catalog.rs:278-286`。这一要求已由 [ADR 0044](../adr/0044-brick-dependency-ownership.md) 取代。

- **Pi**：`M/naming.ts:29-35` 将名称中的 `-` 换成 `_` 得到工具命名空间，保留大小写；`ok-use` 和 `ok_use` 的 JSON 键不同，却不能同时注册。见 `P/core/extensions/loader.ts:517-534`。
- **OMP**：按原名或等价连接判重。`O/capability/mcp.ts:79-116` 先比较认证、请求 ID 格式及传输方式；本地连接再比较 `command`、`args`、`env`、按字面量处理的环境键集合和 `cwd`，远程连接比较 URL 与请求头。仅凭相同命令不能认定是同一服务。`O/capability/index.ts:267-326` 保留优先项，不合并字段。

## 宿主默认行为

- **本地进程**：两端省略 `args` 相当于空参数列表，省略 `cwd` 使用会话或项目目录。Pi 继承父环境再覆盖，OMP 会先移除 Git 仓库定位变量，Windows 上还会查 `PATHEXT` 并识别 npm 包装脚本。见 `M/transports/stdio.ts:110-119`、`P/extensions/mcp/runtime.ts:106-139`、`O/mcp/client.ts:79-106`、`O/subprocess/worker-client.ts:233-247`、`O/mcp/host/stdio-upstream.ts:181-210,352-364`。
- **传输推断**：不写 `type` 而同时给出有效的 `url` 和 `command`，Pi 优先 HTTP，OMP 优先 stdio。Pi 的 HTTP 服务未提供 Authorization 头和 `auth` 时走 OAuth。见 `M/config.ts:57-80`、`P/extensions/mcp/runtime.ts:99-126`、`O/mcp/config.ts:82-136`。
- **超时**：Pi 默认 60 秒，进度通知重置计时。OMP 未配置时普通请求 30 秒，工具调用基准 600 秒，还会考虑工具参数请求的等待时间。见 `pi/packages/coding-agent/schemas/mcp.schema.json:43-89`、`P/extensions/mcp/runtime.ts:54,227-229`、`O/mcp/timeout.ts:3-24,54-77,91-93`。

## 插值与透传风险

1. **先由 Argonauts 处理路径。** 只改字符串 `command`、`cwd`；裸命令保留。Suite 自有声明的普通相对路径以 Suite 目录为基准；按 Brick 设计，Brick 声明的普通相对路径以该 Brick 目录为基准。`${environment.core.…}`、`${environment.features.…}` 只能占满 `command`。不要假定 `${VAR}` 路径能留到宿主。OMP 两种插件根标记例外：`${OMP_PLUGIN_ROOT}`、`${CLAUDE_PLUGIN_ROOT}` 指向本次生成的 `mcp` 目录，不是 Suite 源目录。`A/suites/mcp_paths.rs:8-17,49-82`、`A/paths.rs:84-136`、`A/suites/package.rs:56-84`、`A/suites/assembly/cache.rs:17-34`、`O/discovery/omp-plugins.ts:280-295`。
2. **Pi 不对参数或 URL 做通用变量替换。** `env`、`headers`、`oauth.clientSecret` 支持 `$VAR`、`${VAR}`，未设或空值报错；`$$`、`$!` 转义，前导 `!` 执行命令取输出。`P/extensions/mcp/runtime.ts:115-139,236-251`、`P/core/resolve-config-value.ts:80-113,138-151,231-253,273-284`。
3. **OMP 分两次解释。** 先递归展开映射里的字符串值，包括参数和 URL；`${VAR}` 未设保留原文，`${VAR:-默认值}` 在未设或空时回退。再将 `env`、`headers` 的整值当环境变量名查找，前导 `!` 可执行命令，空结果丢弃。此加载器只挑选列出的字段，不传 `envPolicy`、`headerPolicy`。`O/discovery/helpers.ts:527-567`、`O/discovery/omp-plugins.ts:280-334`、`O/mcp/manager.ts:2867-2902`、`O/config/resolve-config-value.ts:9,23-25,110-118`。

**只使用可信配置。** Pi 的公共校验会保留未知字段，后续由调用方再校验；OMP 插件入口先展开变量，再挑选字段。两端都可能执行配置值，且装配文件会落盘，不应预先展开密钥。见 `M/config.ts:32-40`、`P/core/mcp-servers.ts:166-181`、`O/discovery/omp-plugins.ts:280-334`、`A/suites/assembly/cache.rs:64-70`。
