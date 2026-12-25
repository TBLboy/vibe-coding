# 测试矩阵

## 命令

| 命令 | 范围 | 说明 |
|---|---|---|
| `npm run typecheck` | `runtime/` 与 `tests/plugin-*.test.ts` | `tsc --noEmit` |
| `npm run test:core` | 产品规则、共享契约、Workbench 端到端 | Vibe Task、证据、记忆根、团队同步 |
| `npm run test:plugin` | 本插件（Codex 宿主）的包与回归测试 | 布局、hook、CLI、状态根、同步服务、安装器 |
| `npm run verify` | 构建、类型检查和两组测试 | 提交前的必过门槛 |
| `python scripts/verify-task-schema.py` | 可选的独立 JSON Schema 校验 | 需要 Python 的 `jsonschema`；不使用宿主或网络凭据 |

测试直接导入 `runtime/` 的 TypeScript 源码。`plugin-package`、`plugin-task`、`plugin-workbench`、`plugin-manage-script` 中经 `scripts/vibe.mjs`（或 `scripts/manage-plugin.mjs`）调用 CLI 的用例依赖入库的 `dist/`，所以运行前要先执行 `npm run build`；`plugin-build` 会检查 `dist/` 是否与源码一致。

每个测试文件在独立进程中运行，`tests/canonical-tmp.mjs` 为它分配一个私有的 `VIBE_STATE_HOME`，测试不会读写真实的用户目录；涉及 `CODEX_HOME` 的测试同样各自隔离，不读真实 `~/.codex`。

## 保证与对应的测试

| 保证 | 测试 |
|---|---|
| 插件结构：清单（`.codex-plugin/plugin.json`、`.agents/plugins/marketplace.json`）、单个单命令字符串的 SessionStart hook（插件根目录的 `hooks.json`，跨版本字节稳定有 SHA-256 守护）、五个 Skill、描述宽度预算、约定字数上限、安装副本可运行 | `plugin-package` |
| hook：非 Vibe 工程零输出；需要 `.vibe/progress.md` 签名；不越过主目录；子目录和 worktree 解析到记忆根；冲突时只提示；reviewer 等子 Agent 经 `SubagentStart` 分发，本插件从不订阅该事件，故不会收到协议注入；纯 ASCII 输出；CLI 失败时放行 | `plugin-session-start` |
| 需求索引检查：一致、缺行、孤儿行、断表、重复 id、缺索引 | `plugin-check-index` |
| 状态根：`CODEX_HOME` 默认位置、`VIBE_STATE_HOME` 覆盖、符号链接规范化、状态与回执都在工程之外 | `plugin-state-home`、`team-device-state` |
| 构建身份与版本比较；入库的 `dist/` 与源码一致 | `plugin-build`、`plugin-worker-resilience` |
| reviewer 契约（`skills/implement/references/reviewer-contract.md`，不是宿主识别的 agent 清单，只读是职责约束不是宿主强制）的输出示例能通过 `task apply-review` 的校验 | `plugin-reviewer-contract`、`plugin-review-binding` |
| 记忆根只有一个解析器；`project inspect` 与 Workbench 的结论一致；工程初始化先预览后写入 | `plugin-project`、`plugin-workbench`、`memory-root` |
| 只读命令不启动进程、不写状态；`status` 不登记工程；`disconnect` 注销工程并清除凭据，不停止服务 | `plugin-workbench` |
| `workbench doctor` 的各项诊断：OS 同步服务状态、hook 信任状态（`hook_trust`，子串匹配 `config.toml` 的 `[hooks.state]`，不做哈希校验）、`vibe-syncd` 进程与构建一致性、已注册工作空间 | `plugin-workbench` |
| macOS：模拟 launchctl、真实隔离 Node worker；双任务安装与卸载、同版本回滚、权限及不明归属拒绝、心跳失效、代次切换、睡眠宽限和限流 | `plugin-service-macos`、`plugin-syncd-sse`、`plugin-workbench` |
| 同步服务：SCM 服务名与旧任务迁移、`--state-root`、归属检查拒绝时不写入任何内容、稳定副本、单实例、`disconnect` 后不再同步该工程；Windows SCM XML、失败重启配置、服务归属拒绝、旧任务迁移、旧任务本地化输出、去引号命令、隐藏启动器的解析与父进程守卫 | `plugin-syncd-sse`、`plugin-service-windows`、`plugin-workbench`、`workbench-e2e` |
| 同步的退避、预算重试、文件监听重挂 | `plugin-worker-resilience` |
| 安装器：`manage-plugin.mjs` 的参数校验（不碰 `codex` 或 OS 服务）；在真实 Codex CLI 可用时，隔离 `CODEX_HOME` 下的完整 `install`/`uninstall` 往返（marketplace add → plugin add → service-install → service-uninstall → plugin remove → marketplace remove） | `plugin-manage-script` |
| Vibe Task 的状态机、证据规则、策略、记录校验、回执归属 | `task-machine`、`task-policy`、`task-record`、`artifact-evidence`、`memory-policy`、`plugin-task`、`plugin-boundaries`、`plugin-release-regressions` |
| 与 Workbench 服务端的共享契约未被修改 | `shared/team-contracts/*.test.ts`（含 SHA256SUMS 漂移守卫） |
| 同步引擎：扫描、清单、变更流、冲突、同步计划、镜像、端到端 | `team-scan`、`team-mirror`、`team-conflicts`、`team-sync-plan`、`workbench-e2e` |
| `.vibe/docs/` 附件：分类、设备私有清单、流式读写、未同步计划、独立同步通道与预算、双向 kind 切换、二进制冲突与恢复、删除/复活/恢复 | `team-assets-io`、`team-assets-plan`、`team-mirror`、`workbench-e2e` |
| 兼容：修改前客户端快照对 v8 服务端仍可用；新客户端连 schema<8 服务端只警告一次且保留本地；单附件 404 不触发能力降级；文档与附件路径冲突返回 409 | `asset-compat` |

## 没有自动化测试的部分

- 在真实 Codex 会话里的模型行为：阶段黏性、授权判断、成果位置（C1，取决于 Q-02，本轮未做）。
- 真实、交互式的 hook 信任流程（"Trust all hooks" 提示）及卸载后 `[hooks.state]` 条目是否被清除——需要真实鉴权会话，`plugin-manage-script` 与 `workbench doctor` 的 `hook_trust` 测试都只覆盖了非交互、无信任记录或已有信任记录字符串匹配的分支。
- 修改前客户端以真实宿主安装形态连接 v8 服务端；`asset-compat` 使用冻结源码快照，不是旧宿主进程。
- 上下文压缩后的 hook 行为、桌面 App（如有）里启动提示行的显示方式。
- Windows 上的安装、计划任务、路径和编码。
- macOS 真机：在 GUI 登录会话运行 `npm run verify`，有 Codex CLI 时 `plugin-manage-script` 使用独立目录和测试 label 执行真实安装/卸载。模拟测试不能证明当前系统的 `launchctl print` 输出兼容或休眠行为。
- 手工故障验收：仅在独立测试账号、空白 `CODEX_HOME`、独立 `VIBE_STATE_HOME` 和 `VIBE_WORKBENCH_LAUNCHD_DIR` 下运行 `node scripts/vibe.mjs workbench service-install`。从 `workbench status` 核对 `.test-` label、两个任务、PID 和状态根；只暂停该测试 worker，检查两次过期后新 PID/心跳及 `syncd/watchdog.log`，另测崩溃、睡眠唤醒、断网不误重启。用相同环境执行 `workbench service-uninstall`，确认两个测试 job 均消失且 registry 保留。勿对生产 label 注入故障。
- 真机验收（P8）：清零后的真实环境上完整走一遍安装、信任、`workbench connect`、`sync`、一个 strict Task 的真实 Reviewer 裁决、卸载。
