# vibe-coding

本仓库是一个按产品线用分支隔离的 monorepo，每条分支都是一套可独立使用的完整代码。`main` 分支只保留本说明，不含代码。

## 分支

| 分支 | 内容 |
| --- | --- |
| `workbench` | Workbench 工程记录服务：Node API（`server/`）、Web BFF（`gateway/`）、React 控制台（`web/`）；SQLite 存储，支持 SSE 实时同步 |
| `plunging-opencode` | OpenCode 插件：V2 工程包，含 `skills/`、`runtime/core`、`runtime/opencode`、`schemas/`、`scripts/` |
| `plunging-codex` | Codex 插件：单宿主插件，含 Workbench 同步服务、CLI 与 skills |
| `plunging-claude` | Claude Code 插件：在 Codex 线基础上适配 Claude Code 宿主 |
| `main` | 仓库导航（本文件） |

## 产品线关系

- **插件线**：opencode → codex → claude 依次演进，共享 `.vibe/` 工程记忆与 skills 体系；Codex 从 OpenCode 线分出，Claude Code 接在 Codex 之上。
- **Workbench 线**：独立的工程记录与同步服务，包含服务端、Web BFF 与 React 控制台，通过 SSE 与本地 syncd 实时同步。

## 获取代码

```sh
git clone <repo-url>
cd vibe-coding
git checkout workbench   # 或其他产品线分支
```

## 约定

- 每条产品线分支都是一套完整代码，`main` 只做导航。
- Workbench 需要 Node 24+。
