# 配置 Rust-skill

在 `config.toml` 中填写以下路径，保存后重启服务。

`core.agent.toolkit` 指向 [hugosol/pi-babel](https://github.com/hugosol/pi-babel)，不要直接填上游 [actionbook/rust-skills](https://github.com/actionbook/rust-skills)。在 toolkit 根目录执行 `bun install --frozen-lockfile`。

仓库已提交 `rust-suite/generated/skills`。运行 `bun run rust:check` 校验生成文件。需要重新生成时，在 toolkit 根目录执行 `bun run rust:build`，再运行 `bun run rust:check`。

项目专属技能另行生成。在 Cargo 项目或 workspace 根目录发起 Chat，执行 `/sync-crate-skills`。下次从这个目录启动时，OMP 会加载 `${cwd}/.omp/rust-skills`。不需要项目技能时可以跳过。

## 安装 Actionbook MCP

用 `npm install -g @actionbookdev/mcp` 安装 [Actionbook](https://github.com/actionbook/actionbook)，默认从服务进程的 `PATH` 查找 `actionbook-mcp`。查询文档还需 [agent-browser](https://github.com/vercel-labs/agent-browser) 和浏览器。环境检查只查找入口，不启动服务。
