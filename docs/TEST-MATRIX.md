# 测试矩阵

## 命令

| 命令 | 范围 | 说明 |
|---|---|---|
| `npm run typecheck` | `runtime/` 与 `tests/plugin-*.test.ts` | `tsc --noEmit` |
| `npm run test:core` | 产品规则、共享契约、Workbench 端到端 | Vibe Task、证据、记忆根、团队同步 |
| `npm run test:plugin` | Claude Code 插件的包与回归测试 | 布局、hook、CLI、状态根、同步服务 |
| `npm run verify` | 构建、类型检查和两组测试 | 提交前的必过门槛 |
| `python scripts/verify-task-schema.py` | 可选的独立 JSON Schema 校验 | 需要 Python 的 `jsonschema`；不使用宿主或网络凭据 |

测试直接导入 `runtime/` 的 TypeScript 源码。`plugin-package`、`plugin-task`、`plugin-workbench` 中经 `scripts/vibe.mjs` 调用 CLI 的用例依赖入库的 `dist/`，所以运行前要先执行 `npm run build`；`plugin-build` 会检查 `dist/` 是否与源码一致。

每个测试文件在独立进程中运行，`tests/canonical-tmp.mjs` 为它分配一个私有的 `VIBE_STATE_HOME`，测试不会读写真实的用户目录。

## 保证与对应的测试

| 保证 | 测试 |
|---|---|
| 插件结构：清单、单个 exec form 的 SessionStart hook、五个 Skill、reviewer 工具白名单、描述宽度预算、约定字数上限、安装副本可运行 | `plugin-package` |
| hook：非 Vibe 工程零输出；需要 `.vibe/progress.md` 签名；不越过主目录；子目录和 worktree 解析到记忆根；冲突时只提示；`vibe:*` 子 Agent 不注入；纯 ASCII 输出；CLI 失败时放行 | `plugin-session-start` |
| 需求索引检查：一致、缺行、孤儿行、断表、重复 id、缺索引 | `plugin-check-index` |
| 状态根：默认位置、`VIBE_STATE_HOME` 覆盖、符号链接规范化、状态与回执都在工程之外 | `plugin-state-home`、`team-device-state` |
| 构建身份与版本比较；入库的 `dist/` 与源码一致 | `plugin-build`、`plugin-worker-resilience` |
| reviewer 的输出格式能通过 `task apply-review` 的校验 | `plugin-reviewer-contract`、`plugin-review-binding` |
| 记忆根只有一个解析器；`project inspect` 与 Workbench 的结论一致；工程初始化先预览后写入 | `plugin-project`、`plugin-workbench`、`memory-root` |
| 只读命令不启动进程、不写状态；`status` 不登记工程；`disconnect` 注销工程并清除凭据，不停止服务 | `plugin-workbench` |
| 同步服务：新服务名与任务名、`--state-root`、归属检查拒绝时不写入任何内容、稳定副本、单实例、`disconnect` 后不再同步该工程；Windows 本地化输出、去引号命令、隐藏启动器的解析与父进程守卫、任务加固（电池/运行上限/失败重启/重复自愈） | `plugin-syncd-sse`、`plugin-service-windows`、`plugin-workbench`、`workbench-e2e` |
| 同步的退避、预算重试、文件监听重挂 | `plugin-worker-resilience` |
| Vibe Task 的状态机、证据规则、策略、记录校验、回执归属 | `task-machine`、`task-policy`、`task-record`、`artifact-evidence`、`memory-policy`、`plugin-task`、`plugin-boundaries`、`plugin-release-regressions` |
| 与 Workbench 服务端的共享契约未被修改 | `shared/team-contracts/*.test.ts`（含 SHA256SUMS 漂移守卫） |
| 同步引擎：扫描、清单、变更流、冲突、同步计划、镜像、端到端 | `team-scan`、`team-mirror`、`team-conflicts`、`team-sync-plan`、`workbench-e2e` |
| `.vibe/docs/` 附件：分类、设备私有清单、流式读写、未同步计划、独立同步通道与预算、双向 kind 切换、二进制冲突与恢复、删除/复活/恢复 | `team-assets-io`、`team-assets-plan`、`team-mirror`、`workbench-e2e` |
| 兼容：修改前客户端快照对 v8 服务端仍可用；新客户端连 schema<8 服务端只警告一次且保留本地；单附件 404 不触发能力降级；文档与附件路径冲突返回 409 | `asset-compat` |

## 没有自动化测试的部分

- 在真实 Claude Code 会话里的模型行为：阶段黏性、授权判断、成果位置（设计文档 §12 的行为评测）。
- 修改前客户端以真实宿主安装形态连接 v8 服务端；`asset-compat` 使用冻结源码快照，不是旧宿主进程。
- 上下文压缩后的 hook 行为、桌面 App 里启动提示行的显示方式。
- Windows 上的安装、计划任务、路径和编码。
- 系统服务的真实安装与卸载（测试使用临时目录和模拟的系统命令）。
