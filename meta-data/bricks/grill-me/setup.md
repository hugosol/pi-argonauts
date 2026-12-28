# 配置 grill-me

在 `config.toml` 中将 `features.brick.skills.matt_pocock` 设为 [mattpocock/skills](https://github.com/mattpocock/skills) 仓库根目录，例如 `D:/skills/matt-pocock`。保留 `features.brick.skills.matt_pocock_skills` 的默认值 `${features.brick.skills.matt_pocock}/skills`。保存后重启服务。

保留 `skills/engineering` 和 `skills/productivity`。用 `/skill:grill-me` 讨论方案，用 `/skill:grill-with-docs` 同时维护术语表和架构决策。两者共用 `grilling`，后者还会调用 `domain-modeling`。`improve-codebase-architecture` 使用 `codebase-design`。
