# 配置 pstack

在 `config.toml` 中填写以下路径，保存后重启服务。

`core.agent.toolkit` 指向 [hugosol/pi-babel](https://github.com/hugosol/pi-babel)，不是 [cursor/plugins](https://github.com/cursor/plugins) 的上游源码目录。在 toolkit 根目录执行 `bun install --frozen-lockfile`。

仓库已提交 `pstack-suite/generated/skills`。运行 `bun run pstack:check` 校验生成文件。需要重新生成时，先退出使用同一份 pstack 的会话，再运行 `bun run pstack:build` 和 `bun run pstack:check`。

本机模型绑定不随仓库分发。需要指定子代理模型时，在 OMP 中运行 `/skill:setup-pstack`，按 [pstack 配置说明](https://github.com/hugosol/pi-babel/tree/master/pstack-suite) 确认方案。单独执行构建不会替你选择模型。
