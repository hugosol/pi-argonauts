# 配置日常工作（OMP）

在 `config.toml` 的 `[features.suite.skills]` 下填写以下仓库的根目录。其他 Suite 已填的路径可以直接复用。

| 配置键 | 仓库 | 示例 |
| --- | --- | --- |
| `expert_translate` | [hugosol/expert-translate](https://github.com/hugosol/expert-translate) | `D:/skills/expert-translate` |
| `pdf_book_translate` | [hugosol/pdf-book-translate](https://github.com/hugosol/pdf-book-translate) | `D:/skills/pdf-book-translate` |
| `matt_pocock` | [mattpocock/skills](https://github.com/mattpocock/skills) | `D:/skills/matt-pocock` |

保留两个翻译仓库中 `SKILL.md` 的配套文件。保留 `matt_pocock_skills` 的默认值 `${features.suite.skills.matt_pocock}/skills`。Suite 直接引用该目录下的 `productivity/grill-me` 和 `productivity/grilling`。

修改本机路径后重启服务。用已有的 OMP Task 发起 Agent，选择 **日常工作**。可选的初始 Skill 有 `/expert-translate`、`/pdf-book-translate` 和 `/grill-me`。`grill-me` 调用 `grilling` 进行访谈，无需另选依赖。
