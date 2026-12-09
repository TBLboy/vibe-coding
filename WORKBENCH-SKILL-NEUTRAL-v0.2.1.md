# Vibe Coding / Workbench v0.2.1：项目 Skill 公共路径收尾

基线：v0.2.0 Workbench Integration。用户已确认尚未实际安装项目 Skill，今后以 Codex 为主要宿主，因此本次直接修改公共路径契约，不做旧路径迁移、双写或兼容层。仍保留两个宿主插件、一个公共同步客户端、一个 Workbench 服务。

## 1. 统一规范

| 公共资产 | 路径 |
|---|---|
| 项目规则 | `AGENTS.md` |
| 工程记录 | `.vibe/`（不含设备私有 `.vibe/.sync/`） |
| 项目专属 Skill | `.agents/skills/<id>/SKILL.md`，及其相关资源 |

`.opencode/skill/` 不再属于 Workbench 公共同步范围；不另设 `.codex/skills/`。OpenCode 全局受管插件 Skills 及宿主安装器仍保留，不与项目 Skill 混淆。Workbench 仅提供资产管理、选择发布、版本、同步及冲突处理，不判断宿主、调用 Skill、执行 Task 或建立额外执行权限。

依据（本次查阅）：OpenAI API CLI 官方安装说明 https://developers.openai.com/api/reference/cli （Codex 项目目录 `.agents/skills/`）；OpenCode 官方 Skills 文档 https://opencode.ai/docs/skills/ （项目兼容目录 `.agents/skills`，按祖先目录与优先级发现）。宿主发现规则不等于强隔离；相同 ID 可能遮蔽，应避免重复。仅选择可信 Skill 发布；同步文件本身不会由 Workbench 执行，但原生宿主可能自动发现，不能把同步当作纯惰性文本安装。

## 2. 实际变更

- 两个源码目录的 `shared/team-contracts/layout.ts` 使用同一个 `PROJECT_SKILL_ROOT` 常量和路径校验，更新 SHA256SUMS；服务端及共享客户端共用契约。
- Workbench 的 `server/domain/org.ts`、`inherit.ts`、`sources.ts` 修订组织 Skill 文件校验、项目创建/继承、冲突路径、导入与更新投影。仍用现有来源追踪、版本/摘要及冲突机制。无新 API、数据库表、宿主标记。
- `shared/workbench-client/scan.ts` 只扫描新的公共目录，并通过现有 SafeFiles 路径检查避免祖先符号链接穿透；私有 receipt 边界同时覆盖新目录。
- 更新 OpenCode 项目 Skill 编写指引（不是修改其宿主调度机制）、当前产品文档及 Codex Workbench 参考文档，明确共享目录与受管插件 Skills 的区别。历史 v0.2.0 适配报告保留，标明旧路径结论被本报告替代。
- Codex manifest、CLI 版本与 README 更新为 0.2.1，重新编译 JavaScript 发布产物。服务端和插件源码仓库内部 package 版本号保留原值（集成版本为 0.2.1）。
- 公共 Task Schema、初始化模板及数据库结构不变；不改 Task 所有权、Reviewer、五工程方法、同步 API 及已有设备绑定。旧的 OpenCode 宿主执行代码仍保留。

## 3. 验证结果

Linux / Node.js 22.16.0，实际执行：

| 检查 | 结果 |
|---|---|
| 插件全量 npm run test:core | 268/268 |
| Workbench npm run verify | 87/87，类型检查通过 |
| Codex 构建及 CLI --version | 成功，0.2.1 |
| 插件 Codex 与 Core TypeScript 类型检查 | 通过 |
| OpenCode Python 安装器 | 10/10 |
| 评估工具 | 5/5 |
| 双端共享 layout.ts 与 Task Schema/模板对比 | 契约一致；Schema、模板与基线逐字节一致 |

真实本地 Workbench 进程 + SQLite：原 OpenCode adapter 与编译后的独立 CLI 对同一 workspace 双向交换 `.agents/skills/demo/SKILL.md`，保留原文件内容、更新与冲突处理；旧目录不传输；既有 Task 和进度同步继续通过。服务端继承/导入/更新/删除/冲突用例使用新路径，并拒绝旧 `.opencode/skill/`、`.opencode/skills/`、`.codex/skills/` 和其他 `.agents/` 路径。新增扫描测试拒绝符号链接祖先，并检查 CODEX_HOME 不能将 receipt 写入新共享树。

第一次插件回归 267/268：一处版本正则仍为 0.2.0，修正后重新运行全量 268/268。最终结果不是复用历史报告。真实 Codex/OpenCode 桌面 Skill 发现、模型执行及生产部署没有在本环境验证；官方文档支持目录选择，不代表桌面验收已通过。

## 4. 部署边界

本次是有意修改公共路径的协调更新。请一起更新单个 Workbench 服务端与两个客户端，暂停旧客户端同步；无需改变现有非 Skill 工程记录、绑定或数据库结构。以尚未发布旧路径 Skill 的项目为前提，不自动迁移任何旧文件或历史版本。若实际服务器或本地 manifest 中已有旧路径记录（包括历史变更），先备份并单独评估，不能直接承诺旧数据可继续同步；新客户端会拒绝不合法的远端或 manifest 路径。不要混跑旧版本。未操作用户生产服务、真实桌面或实际项目。保留 `.vibe/` 统一产品契约。
