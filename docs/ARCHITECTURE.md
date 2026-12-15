# 架构

## 结构

```
.codex-plugin/    插件清单（plugin.json）
.agents/plugins/  marketplace 定义（marketplace.json）
hooks.json        插件根目录的 SessionStart hook（单条 shell 命令调用 node）
context/          会话约定 protocol.md 与压缩尾注 compact-tail.md
skills/           五个扁平 Skill：clarify、spec、decompose、implement、workbench
                  strict 审查的 reviewer 契约在 skills/implement/references/reviewer-contract.md
scripts/vibe.mjs  CLI 入口，加载 dist/runtime/cli.js
runtime/          CLI、hook、Vibe Task、工程初始化、Workbench 同步（TypeScript）
shared/           与 Workbench 服务端逐字节同步的契约，带 SHA256SUMS 漂移守卫
schemas/          Vibe Task 的 JSON Schema
dist/             构建产物（入库）
tests/            包测试、契约测试、hook 与 CLI 测试
```

## 数据流

```
Claude Code ──SessionStart──▶ node scripts/vibe.mjs hook session-start
                                  │  locateMemoryRoot(cwd, 签名, 主目录边界)
                                  ▼
                        context/protocol.md（{ROOT} 已替换）──▶ additionalContext

Claude ──Skill──▶ skills/<stage>/SKILL.md（方法）
       ──Bash──▶ node scripts/vibe.mjs <group> <command> --input -
       ──Task──▶ agents/reviewer.md（只读）──▶ task apply-review

vibe-syncd（系统服务）◀── workbench service-install
      ▲
      └── sync-registry.json ◀── workbench connect / sync 登记工程
```

## 运行时模块

| 模块 | 职责 |
|---|---|
| `runtime/cli.ts` | 命令解析、`--input -`、完整 help、输出契约；hook 命令失败时放行 |
| `runtime/session-start.ts` | hook 的全部逻辑：签名判定、主目录边界、冲突提示、ASCII JSON 输出 |
| `runtime/project.ts` | 唯一的记忆根解析器 `locateMemoryRoot`；工程初始化（先预览后写入）；需求索引检查 |
| `runtime/task.ts`、`task-receipt.ts` | Vibe Task 生命周期与归属回执（owner 为 `claude`） |
| `runtime/workbench/device-state.ts` | 状态根 `stateHome`、绑定与凭据、状态锁 |
| `runtime/workbench/registry.ts` | 已登记工程的列表，后台服务据此决定同步哪些工程 |
| `runtime/workbench/syncd.ts` | 机器级同步服务：SSE 推送、文件监听、轮询兜底、冲突记录 |
| `runtime/workbench/service.ts` | 注册系统服务：归属检查、稳定副本、`--state-root` |
| `runtime/workbench/api.ts` | connect、sync、conflicts、resolve、disconnect、doctor |
| `runtime/build-info.ts` | 构建身份：版本号加运行时内容哈希 |

## 关键不变量

- 记忆根只有一个解析器；出现两个候选时报告冲突，不做猜测。
- hook 只读：不拿锁、不写文件、不启动进程、不联网，失败时放行。
- 后台同步服务只有一个启动入口（`service-install`），CLI 只报告版本漂移，不替换它。
- 系统服务指向状态根下的稳定副本，不指向插件缓存。
- 状态根与回执都在 `.vibe/` 之外；Key 不进入 `.vibe/`、Vibe Task、日志或对话。
