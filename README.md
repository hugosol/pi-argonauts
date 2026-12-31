# Pi-Argonauts

[中文文档](./README.cn.md)

Pi-Argonauts helps you organize and reuse your agent workflows. It's a **harness of harnesses** for [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) and [oh-my-pi (OMP)](https://www.npmjs.com/package/@oh-my-pi/pi-coding-agent) on Windows.

Pi-Argonauts takes its name from the Argonauts, the heroes who sailed aboard the Argo in Greek mythology.

When you find a good way to work with an agent, save it as a **Task**. The next time you need it, pick a repository and start a fresh session. You can also borrow someone else's approach by installing their skills and extensions. Choose which sessions load them instead of adding every tool to your global setup.

[Install on Windows x64 (中文)](./docs/GETTING-STARTED.md) · [Build from source](#build-on-windows) · [Browse the Tasks](./meta-data/tasks.json) · [Browse the Suites](./meta-data/suites/)

## What can you do with it?

### Bring pstack into one OMP session

Select the [pstack Suite](./meta-data/suites/pstack-grilling-suite-omp/) for an OMP Task. Once you've [set up the tools](#use-a-suite), that one choice loads pstack's skills, its OMP extensions and the `codebase-memory-mcp` server. Use `/poteto-mode` to toggle pstack's engineering rules in the session. Your other Tasks can keep their own toolsets.

Two [Tasks in this repository](./meta-data/tasks.json) use the same [pstack-grilling-suite](./meta-data/suites/pstack-grilling-suite-omp/suite.json) but start very different conversations:

- **pstack** starts with `grill-with-docs` to work through open questions and record decisions.
- **对话式架构重构** (interactive architecture refactoring) starts with `improve-codebase-architecture`. Its saved instructions ask the agent to discuss options in the conversation instead of generating an HTML report.

The Suite determines which tools are available. The Task captures how you like to use them.

### Keep several sessions open

Start a Pi or OMP session in Herdr App or Herdr TUI. Use **agent** to see which sessions are working, find one in its terminal, or resume a past conversation. In **dock**, browse the files and review the Git diff alongside the agent's work.

### Run a routine on demand or on a schedule

Combine TypeScript scripts and agent sessions into a workflow you can launch in one go. The [GitHub repository exploration Map](./meta-data/workflow-maps/github-repository-exploration.json) uses scripts to make a shallow clone over SSH and register the directory. In **scheduler**, choose **检查** to check the Map and its child Maps without starting a run. Enter the GitHub URL (`github_url`) and parent directory (`parent_directory`) as separate text inputs. After the scripts finish, the Map opens an OMP session in the repository so you can ask questions.

[Map variables](./meta-data/docs/scheduler.md#map-公开输入与输出规则) refer to files. Steps can use different local names for the same file. To edit it in place, pass it as an input. To keep the original, save a second file and report it as a new output.

Use [Trigger](./meta-data/docs/usage.md#trigger-页面) to call a Behavior at startup, at a specific time, or on a cron schedule. One-time and recurring rules can also [message the current chief](./meta-data/docs/usage.md#trigger-消息动作). Startup rules can only call a Behavior.

[Create a startup rule](./meta-data/docs/usage.md#启动时发起普通对话) with a pi-durable Task and choose **仅启动** to open a fresh conversation in Console and wait for your first message. The rule keeps the target and settings you saved, even if you later rebind the Behavior.

## Why a web interface?

Your repositories, tools and sessions stay on your Windows machine. Open the single-use sign-in link printed at startup within ten minutes. To replace it, type `login` in the running server console. Bookmark the ordinary URL, not the link: browser sign-ins survive restarts until revoked or unused for 400 days.

The server listens only on `127.0.0.1`. To use a phone, open **security** locally, enable [Tailscale Serve](https://tailscale.com/kb/1312/serve) or configure a same-machine HTTPS proxy, then scan a fresh sign-in QR code. See [remote access and API tokens](docs/usage.md#登录与远程访问). Direct LAN access and mDNS are no longer supported.

> **Keep the service private.** A signed-in browser can run scripts, modify repositories and shut down the host. Do not share sign-in links, QR codes or terminal captures.

## Core primitives

**Everything is a Task.** Start by describing how you want a session to begin. You can reuse that setup in another repository, give it a different toolset, or make it a step in a larger workflow.

| Primitive | What you control |
| --- | --- |
| Task | Choose a harness, model, instructions, initial skill and optional Suite. You can launch multiple Agents with one Task. |
| Agent | A conversation with a persistent identity. Through `connect-argo`, one Agent can group multiple native sessions. Choose a specific session to resume. |
| Harness | The software that runs an Agent. Choose Pi, OMP or pi-durable to match the Task. |
| Suite | Choose resources and Bricks for one harness, either Pi or OMP. |
| Brick | Group reusable resources, such as an MCP server and its skills, with their dependency declarations and setup instructions. |
| Dock | Where to work. Register a local directory, manage its Git repository and use it as the session's working directory. |
| Behavior | A reusable capability backed by a Task, a TypeScript script or a workflow. Call it on its own or use it as a step. |
| Scheduler | How Behaviors work together. Define a workflow as a **Map** of steps, dependencies and handoffs. A Map can call another Map. |
| Console | Where you talk to Agents and follow workflows. Ask the **chief** to clarify a request, propose a Behavior and delegate the work with your approval. |

## Durable orchestration

You don't have to leave a workflow running until it finishes. **pi-durable** saves the chain of calls, including nested Maps. You can shut down the service, start it again later and choose **Resume** in the Console history. Open a child Map to see where it left off, then return to its parent.

For example, [Create Task](./meta-data/workflow-maps/create-task-v2.json) calls [Create Behavior](./meta-data/workflow-maps/create-behavior-v2.json) to make the new Task available to other workflows. When you resume, calls that already started keep the definitions they started with.

## Bootstrapping

A system bootstraps when you can use its own rules and tools to extend what it can do. In Pi-Argonauts, creating a workflow can itself be a workflow.

- In `meta-task`, **Task 创建者** asks about the job, expected inputs, result and permissions, then saves a reusable Task.
- In `meta-map`, [创建map](./meta-data/workflow-maps/plan_workflow.json) turns a request into a Map and refines the instructions for its steps. You can review the saved workflow before running it.

You can work on Pi-Argonauts itself, too. Register its checkout as a Dock and run **taste-skill页面重构**. This developer Task uses the [taste-skill Suite](./meta-data/suites/taste-skill-omp/) to inspect and redesign a page for desktop and mobile. Like any code change, you can review the diff before you keep it.

## Share your workflows

To share a Suite, copy its directory, such as [`pstack-grilling-suite-omp/`](./meta-data/suites/pstack-grilling-suite-omp/), into `meta-data/suites/` on the other machine. Copy each referenced Feature Brick into `meta-data/bricks/` with its `setup.toml` and `setup.md` if present. Builtin Bricks ship with Pi-Argonauts. Keep the directory names and compare any existing definitions before replacing them. The recipient installs the tools and supplies local settings, including those used directly by the Suite.

For a whole workflow, put the [Map and its supporting files](./meta-data/workflow-maps/), referenced [Behaviors](./meta-data/behaviors/), [scripts](./meta-data/scripts/) and Suites in a Git repository or archive. Include entries from the [root Task file](./meta-data/tasks.json) only if they are not already in a Suite’s `tasks.json`. Keep each Task ID in exactly one file. List the Dock IDs and dependencies they'll need to configure.

Review commands, prompts and credentials before sharing. Keep `config.toml`, `config.local.toml`, `.data/` and authentication files private. See [how to copy a Suite](./docs/usage.md#复制一个-suite-到另一台机器).

## Getting started

### Install the Windows x64 release

[Console with pi-durable](./docs/usage.md#console-平台支持与工具权限) runs on Windows only. Linux is not supported or tested.

Extract `pi-argonauts-<version>-windows-x64.zip` into an empty folder. Double-click `pi-argonauts.exe` to generate `config.toml`. Open **Config** and follow [setup.md](./setup.md) for the capabilities you use. An explicit `--config` takes priority. Otherwise, the service looks for `pi-argonauts.toml` beside the EXE first and in the working directory only if that file is absent. The release defaults to Direct and listens on `127.0.0.1:18787`. Follow the [installation guide in Chinese](./docs/GETTING-STARTED.md), also included as `GETTING-STARTED.md` beside the EXE.

Install Node.js with native TypeScript support. The release includes pi-durable and its npm dependencies. For terminal sessions, install Pi or OMP. OMP and script Behaviors also need Bun at runtime. See `toolchain.node.minimum_version` and `toolchain.bun.version` in [pi-argonauts.toml](./pi-argonauts.toml) for the minimum supported versions. At startup, Pi-Argonauts warns and tries to run on older Node.js versions. It does not check the Bun version when launching OMP or running a script Behavior. Direct doesn't need Herdr. App needs `herdr-app` and `hc`, TUI needs `herdr`, and Git operations need Git.

Finish active work and resolve pending delegations before you stop the service. Stop all writers and back up the installation, definitions, and runtime data. Migrate [old Suite declarations](./docs/GETTING-STARTED.md#离线迁移依赖声明) offline. The new version does not resume old workflows or read setup files in Suite directories. Use only `pi-argonauts-<version>-windows-x64-update.zip` to replace product files. It preserves `config.toml`, `meta-data/`, and `.data/`. If you use the bundled Dock registration script, update it separately from the matching full package. See [how to upgrade and preserve your data](./docs/GETTING-STARTED.md#升级并保留数据).

### Build on Windows

Install Git, a [Rust toolchain with edition 2024 support](./backend/Cargo.toml), Bun, and Node.js with npm. Builds and tests use `toolchain.node.version` and `toolchain.bun.version` in [pi-argonauts.toml](./pi-argonauts.toml) as baselines. Older versions fail the check. A newer major version produces a warning but can proceed. JavaScript bundles always target the configured Node.js baseline. Run `node scripts/check-toolchain.mjs` to check your environment.

The build needs a local Pi-Babel repository containing the [piBabelCommit](./extensions/package.json) revision. By default, `pi-babel` sits next to `pi-argonauts`. For a different location, set `$env:PI_BABEL_REPO = 'D:\src\pi-babel'` in PowerShell. Skip the clone command for any repository you already have.

```powershell
git clone https://github.com/hugosol/pi-argonauts.git
git clone https://github.com/hugosol/pi-babel.git
cd pi-argonauts
bun install --cwd=frontend --frozen-lockfile
npm --prefix pi-durable ci --engine-strict
npm --prefix extensions ci --engine-strict
```

Development and release builds use `git archive` and `tar` to read the pinned Pi-Babel commit. Local edits are excluded. You don't need to push first. To change versions, set `piBabelCommit` in `extensions/package.json` to the full commit ID, check the npm dependencies, and rebuild. Other build machines also need that commit.

To produce both ZIPs, run this command in the checkout:

```powershell
node scripts/release.mjs
```

Run `node scripts/check-release.mjs` after the build to validate both packages.

The release script takes the version from `backend/Cargo.toml` and the shared configuration, setup files, installation guide and initial `meta-data/` from `git archive HEAD`, excluding local edits and backups. It writes both ZIPs to `dist/`. Treat `dist/pi-argonauts/` as disposable build output, not an installation.

### Run from source

To run in the checkout instead, build the web UI in `backend/static/`, the backend and the pi-durable CLI in `pi-durable/dist/cli.mjs`:

```powershell
npm --prefix frontend run build
cargo build --release --locked --manifest-path backend/Cargo.toml --bin pi-argonauts
npm --prefix pi-durable run build
npm --prefix extensions run build
```

`start.ps1` rebuilds the web UI and the pinned Pi and OMP extensions before starting the service. If you build manually, rerun `npm --prefix extensions run build` after updating `piBabelCommit`. Already running terminals keep their loaded extensions. To use the new ones, finish the current turn, close the terminal and resume the saved session.

### Configure the source checkout

From the repository root, run:

```powershell
.\backend\target\release\pi-argonauts.exe --config .\pi-argonauts.toml
```

Open [Config](http://127.0.0.1:18787/). First launch creates `config.toml` from product and Feature Brick declarations, even for Bricks no Suite references. You can open the main interface without setting the toolkit or harness directories. Before starting a terminal Agent, set the matching `core.agent.harnesses.omp` or `core.agent.harnesses.pi` directory, then restart. See [setup.md](./setup.md). Leave unused features at `/*unset*/`. The service fills gaps on restart without replacing your choices. Override shared defaults from [pi-argonauts.toml](./pi-argonauts.toml) locally.

[Config](./docs/usage.md#config-只读页面) shows the main and local files as they were read at startup. Run the dependency check locally to see results for the product and each Brick. Review third-party commands and arguments before you confirm. Pi and OMP are product checks. A Brick’s supported harnesses do not add checks. In normal mode, open **Task** to find unreadable definitions or duplicate Task IDs.

| To use | Set up |
| --- | --- |
| Console in the browser | Open **Login** locally to add an API key or sign in with a Codex subscription. Upgrades keep the [existing credential file](./meta-data/docs/usage.md#pi-durable-的本机认证). A plain conversation needs neither Pi CLI nor Herdr. |
| Pi or OMP in a terminal | Install and sign in to Pi or OMP. Point the matching entry in `core.agent.harnesses` at its data directory. The release includes `connect-argo`. Only external Pi-Babel tools need `core.agent.toolkit`. Choose a host below. |
| Chief or Maps | Configure pi-durable. It uses the [bundled workflow module](./docs/usage.md#console-中的-chief-与-map-编排). Pi and OMP steps need their terminal host. Script Behaviors need Bun on `PATH`. |

Select a [terminal host](./docs/usage.md#选择-herdr-宿主) in `[core.agent_host]`. The source checkout defaults to App.

- **Direct**: set `active = 'direct'` for standalone Pi or OMP terminals without Herdr.
- **App**: set `active = 'app'`. Install `herdr-app` and its matching core CLI, `hc`. Open a Space named `bot-playground`.
- **TUI**: set `active = 'tui'`. Install `herdr`. The release includes both status extensions. Open a Workspace named `bot-playground`.

If you use another name, set `workspace_name` to match it exactly.

### Start your first session

1. Open [Pi-Argonauts](http://127.0.0.1:18787/). In **dock**, choose **登记已有目录** to register a project directory.
2. In **task**, create a normal Task with your harness and an available model. For a first run, leave the Suite and initial skill empty.
3. Choose **Launch Agent** (**发起 Agent**), select the Dock, enter your request and click **发起**. Open **agent** for Pi or OMP, or **Console** for pi-durable.

### Use a Suite

Open a referenced Brick in a Suite to see its status, read its setup instructions, or check its resource paths without running any commands. A Suite has no separate check. Its own resources can use existing settings and dependency entries, but a passing Brick check does not cover them.

Feature Brick authors [declare dependencies and settings](./docs/usage.md#随包配置声明) in `meta-data/bricks/<id>/setup.toml` and explain installation in `setup.md` alongside it. Restart after changing declarations or `config.toml`. Reloading definitions updates resources only.

[Bundled Tasks](./meta-data/docs/usage.md#随包-task) appear alongside root Tasks and edits go back to their source. Review the deletion preview carefully. Deleting a Suite removes its bundled Tasks but keeps external references and local settings.

For Rust, run `bun run rust:build` in Pi-Babel and select [Rust](./meta-data/suites/rust-omp/) for an OMP Task. You don't need pstack or Claude Code. Use `/rust-mode` to toggle automatic routing and `/sync-crate-skills` to generate project skills on demand. See the [Rust Suite setup](./meta-data/docs/usage.md#rust-omp) for optional tools and workspace discovery.

For pstack, run `bun run pstack:build` in Pi-Babel. In `config.toml`, set the paths for [codebase-memory-mcp](./meta-data/bricks/codebase-memory-mcp/mcp.json), the [language servers](./meta-data/docs/usage.md#omp-语言服务与调试器) and [CodeLLDB](./meta-data/bricks/codelldb/dap.json). Set `features.brick.dap.codelldb` to the extracted VSIX directory.

The pstack Suite also requires [Matt Pocock's skills](https://github.com/mattpocock/skills) and [Oh My Wayfinder](https://github.com/hugosol/oh-my-wayfinder). In `config.toml`, set `features.brick.skills.matt_pocock` and `features.brick.skills.wayfinder` to their respective repository roots.

Restart the backend after editing TOML. Select **pstack** as the Suite for an OMP Task and launch a new Agent. Use `/skill:setup-pstack` in OMP to configure models for pstack roles.

[Deployment and upgrades](./docs/usage.md) · [Task and Suite reference](./meta-data/docs/usage.md) · [Workflow examples](./docs/example/README.md) · [Glossary](./GLOSSARY.md)
