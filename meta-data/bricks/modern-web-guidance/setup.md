# 配置 Modern Web Guidance

在 `config.toml` 中将 `features.brick.repositories.modern_web_guidance` 设为包含 `dist/skills-cli` 的目录，例如 `D:/projects/modern-web-guidance`。保存后重启服务。

Brick按源码仓库的构建布局加载技能。选择一种方式即可。

- **使用成品**。将 [GoogleChrome/modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance) 的完整仓库放到示例目录下的 `dist/skills-cli`。配置填 `D:/projects/modern-web-guidance`，不要填 `dist/skills-cli`。
- **从源码生成**。获取 [GoogleChrome/modern-web-guidance-src](https://github.com/GoogleChrome/modern-web-guidance-src)。使用 Node.js 22.18 或更高版本和仓库 `package.json` 指定的 pnpm。在源码根目录依次执行 `pnpm install --frozen-lockfile` 和 `pnpm run build`。配置填源码根目录。

两种方式都应能在所填目录下找到 `dist/skills-cli/skills/modern-web-guidance/SKILL.md`。
