# Vibe Coding Codex v0.2.1 — Workbench 自动同步与领域 Skill

- 日期：2026-12-09
- 目标宿主：Codex 桌面/TUI（本机 `0.174.0-alpha.17`）
- 前序版本：`0.1.1`

## 交付内容

1. 将 OpenCode 的宿主中立同步引擎迁入 `runtime/workbench/`，旧 OpenCode 路径保留兼容 re-export；绑定、Key、manifest、冲突、恢复和操作锁继续共用。
2. 新增 Codex `workbench` 六操作：`connect`、`status`、`sync`、`conflicts`、`resolve`、`disconnect`。
3. 新增五个 Codex Hooks 与每工程 detached daemon：会话登记、宿主 PID、10 秒周期、2 秒防抖、串行执行、stale lock 恢复、解绑停止、未绑定零请求。
4. 将 Skill 包重构为顶层单路由 + 九领域完整 Skill 目录，每个领域含 `SKILL.md`、`agents/openai.yaml`（不隐式调用）和 `references/`。
5. 版本升级到 `0.2.1`，补充生命周期、未绑定、debounce、周期、Skill 布局和包闭包测试。

## 2026-12-09 收尾修复

- P01：移除有效会话的用户空闲退出；空会话固定 30 秒宽限；启动前立即检查插件状态。
- P02：所有有效 Hook 在绑定检查前幂等登记真实会话，先开 Codex 后绑定无需重启。
- P03：daemon 锁改为完整 owner 原子发布、部分写入宽限、token 所有权释放；启动同时校验 PID 启动时间。
- P04：disconnect 增加 fail-closed 标记，关闭 daemon/Hook 重启窗口后再清凭据。
- P05：插件卸载、禁用和无法确认状态均 fail-closed；daemon 发现禁用后立即退出。
- P06：生产只接受进程树中已验证的宿主；会话校验 PID 启动时间与命令行；多会话独立清理。
- P07：PostToolUse 覆盖 `Bash|apply_patch`，并只对这两个写工具推进 activity。
- P08：Codex 控制层统一 realpath，复用 OpenCode 的工程根与私有绑定目录。
- 公共契约：恢复 `PROJECT_SKILL_ROOT = ".agents/skills"`，共享扫描器和 Codex 私有 receipt 边界同步切换；`.opencode/skill/` 不再属于公共同步范围，不增加双目录或宿主专属同步协议。

验证：`verify:codex` 56/56 + typecheck；`test:core` 280/280（含真实本地 Workbench server + SQLite E2E）；`typecheck:core`；安装器 10/10（canonical TMPDIR）；评估 2+3 通过。真实 CLI 宿主 Hook 链路通过。远端生产 Workspace 写入与桌面 UI 验收本轮 NOT RUN，原因与步骤见 `.vibe/docs/verification/codex-workbench-closeout-20261209.md`。

## 当前证据

自动测试与本地真实 Workbench 端到端验收已通过；远端生产 Workspace 写入与桌面宿主验收仍为 NOT RUN。服务端工程模板漂移作为 `FD-CODEX-SYNC-002` 单独保留，不在本版本内修改服务端。
