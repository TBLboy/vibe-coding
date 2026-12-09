# Vibe Coding Codex + Workbench 0.2.2 — 最终收尾修改说明

## 1. 交付基线与范围

以用户提供的 `Vibe-Coding-Codex-Workbench-20261209-152932.zip` 为唯一工程修改基线；原包 SHA256 为 `37b863be6ee5387d290562235aca025c1f8d0e29830c854c4dfe48b45715e7bf`，原包 372 项文件校验全部一致。工程方法对照最初 OpenCode V2 源码包，不以此前简化后的 Codex 方法作为能力上限。

本次发布版本号为 Codex 0.2.2。仅修复已发现的缺陷、恢复核心工程方法、更新交付产物。没有增加新的顶层 Skill、Agent Runtime、MCP、独立同步服务、公共资产格式、Task Schema 或 Workbench 协议。Workbench 生产源代码保持不变。

## 2. 硬性缺陷收尾

| 编号 | 修正 | 状态与证据 |
| --- | --- | --- |
| F01 | `workbench connect` 允许尚未创建 `.vibe/` 的工程直接绑定远端 workspace，并从远端首次同步模板；统一 Git/非 Git 工程根；首次同步失败后仍可查询、重试或解绑。真实 Hook 会话在绑定前登记到设备私有状态，不发网络请求。 | 已修复；真实本地 HTTP + SQLite 服务、编译后 CLI、模板下载及 daemon 调度集成测试通过。宿主会话身份和授权为测试注入，不是桌面实测。 |
| F02 | `operation.lock` 采用完整 owner 信息原子发布、唯一 generation、活性识别、确认死进程后的回收及所有权释放；两个宿主复用同一实现。 | 已修复；真实子进程持锁后 SIGKILL、重获锁、旧 token 无法释放新锁、完整旧版死锁恢复测试通过。 |
| F03 | daemon 锁与公共同步锁共用 `owner-lock.ts`。回收只删除指定 generation 的 owner 文件，空目录才可移除，避免删除较新持有者；退出先清理自身状态再释放锁。停止进程前重新验证进程身份。 | 已针对已知竞态修正；24 个并发获取请求及现有 daemon 生命周期测试通过，不宣称穷尽 OS 调度或外部编辑器并发。 |
| F04 | Reviewer 提示、真实结果绑定、无子 Agent 结果时阻塞、权限限制说明统一；修正 router 中结果 JSON 缺少摘要字段的问题。 | 约束已澄清，宿主强制能力差异仍存在：CLI 校验提供的标识和摘要，不能独立证明真实子 Agent 身份或只读隔离。未验证桌面宿主强制只读能力，不能宣称与 OpenCode 强制权限等价。 |
| F05 | 移除 Codex 安装 Skill 与安装 README 中的个人服务器地址、SSH 别名/账号及本机隧道配置；改为读取经授权的实际部署配置。 | 已修复所审查的安装范围。原 OpenCode Skill 原样保留；不是整个历史仓库的秘密扫描。 |

主要文件：`runtime/codex/workbench/{api,paths,hooks,control,daemon}.ts`、`runtime/workbench/{device-state,owner-lock}.ts`、`tests/{codex-workbench,team-device-state,workbench-e2e}.test.ts`。

同步行为仍为本地插件主动访问远端服务、先绑定后同步、10 秒周期、2 秒写入防抖、工作前尽力同步；不更改原有 Workbench 数据库、API、认证、版本/冲突语义或绑定身份。旧版完整锁可在确认进程死亡后自动回收；缺少所有者信息的损坏旧锁保持 fail-closed，不能仅凭时间猜测进程死亡。遇到这种情况须先停止两个宿主、核实没有持锁者，再备份并仅清理确认失效的锁。更新两客户端前应停止旧宿主及 daemon；避免新旧私有锁实现同时运行。此处仅涉及设备私有运行状态，不涉及工程资产或绑定迁移。

## 3. Codex Skill 取舍：保留工程主干，而非扩张技能库

实际 Codex 安装入口为 `vibe-coding-plugin/codex-plugin/skills/vibe-coding/SKILL.md`，manifest 指向 `codex-plugin/skills/`。其中只有一个顶层 Skill，内部按需路由五个工程领域与四个必要执行/操作入口。仓库外层 `skills/` 中 22 个 OpenCode Skill、共 57 个文件均与输入快照逐字节一致，不进入 Codex 安装与路由。

| 核心领域 | 原版方法的保留方式 |
| --- | --- |
| Business Design | 业务澄清、需求基线：原子规则、业务权威、证据分级、异常与验收、版本与变更控制。 |
| Engineering Design | 架构决策、工程规范、任务分解。恢复状态所有权、真实依赖/失败边界、现状/最小变更对比、A/B/C 决策授权、纵向切片、依赖/阻塞/验收、必要技术研究及反证方法。 |
| Engineering Delivery | 工程落地：实际生产链路、范围与契约保全、逐片验证、已有 Task 恢复与冻结策略。仅有需要时引用任务分解方法。 |
| Engineering Quality | 业务—代码—测试双向对齐、证据与失败机制、保全审查。恢复原分支审查的 B/T/F/M 四状态方法与能力契约清单、正向新增/反向保全、维护者决策、必要性与可逆性判断；只在用户请求相应审查时使用。快照审查不伪造 Git 状态。 |
| Project Knowledge | 工程认知、上下文简报、复盘、持久知识：区分轻量静态结构图与真实运行路径调查，候选业务规则不得自行激活，沿用现有记忆/经验资产。 |

保留 Codex Operations、Reviewer、Workspace Connect、Workbench Remote Ops 四个现有必要操作入口；不把它们算作新增工程思想。新增的四个内部参考文档为 `engineering-design/references/architecture-decisions.md`、`engineering-design/references/task-decomposition.md`、`engineering-quality/references/change-preservation.md`、`project-knowledge/references/codebase-investigation.md`。这些没有各自独立注册或加载全部内容的要求。

明确不纳入 Codex 的独立专业 Skill：UI Design、Paper Reading、Source Code Tutoring、Scenario Product Walkthrough、Skill Authoring、通用 Web Research Tooling、通用 Deep Research。仅提取原深度研究中影响架构决策的必要证据方法，以及结构调查与分支审查中属于核心工程判断的部分；不增加它们的顶层入口。原 OpenCode Skill 保持原样。该筛选是本次基于“最核心、最骨干工程思维”的具体取舍。

新增路由闭包测试：检查单一安装入口、内层参考的可达性、链接不逃逸安装根、关键方法内容、禁止旧宿主执行调用和专业扩展路由。新增 `evaluations/CODEX-CORE-ACCEPTANCE.md`，提供真实模型行为验收场景（未执行），沿用已有评估方法，不新增评估平台。

## 4. 实际验证

执行环境：Linux、Node 22.16.0、Git 2.47.3、Python 3.13.5、TypeScript 5.8.3、@types/node 25.1.0。离线环境使用已有全局编译器及类型定义，项目锁文件要求 TS 5.9.3 和 Node 22 类型定义，精确锁定依赖环境需在目标机器用 `npm ci` 再验证。交付的 dist 已根据本次源码重新编译。

| 检查 | 实际结果 |
| --- | --- |
| `npm run build:codex` | 成功，编译后 CLI 版本 0.2.2 |
| 插件 `npm run verify`（设置 `VIBE_WORKBENCH_SERVER` 指向同包服务端） | 285/285 Node 测试通过；10/10 Python 安装器测试通过；2+3=5/5 评估工具测试通过 |
| `npm run typecheck:core`、`npm run typecheck:codex` | 均通过 |
| Workbench `npm run verify` | 92/92 Node 测试及类型检查通过 |
| `python3 scripts/verify-codex-schema.py` | 32 个真实 CLI Task 快照合法，28 个非法变异被拒绝 |
| 最后一处 fresh-project 路由描述调整后，Skill layout/native-first/package 针对性回归 | 10/10 通过 |
| 原外层 OpenCode Skill 文件、公共 schema、模板、共享契约、Workbench 生产源码 | 与输入快照逐字节一致 |
| 真实 macOS Codex 桌面安装、Hook/daemon 生命周期、模型实际调用 | NOT RUN |
| 真实 OpenCode 桌面宿主回归、腾讯云生产端到端、L3/L4 核心 Skill 行为 | NOT RUN |

一次全量回归发现原有静态测试要求 Reviewer 不可委托的明确句式；修复提示措辞后全量 285/285 通过，没有删除该约束或跳过测试。测试数量不是模型行为能力证明。

## 5. 发布与安装

完整压缩包保留 `vibe-coding-plugin/` 与 `vibe-coding-workbench/`。Codex 通过 `vibe-coding-plugin/.agents/plugins/marketplace.json` 安装同仓库 `codex-plugin/`，不安装外层 OpenCode Skills；OpenCode 原有安装器及 Skills 保留。建议先关闭 Codex、OpenCode 及旧同步 daemon，再更新双方客户端，随后验证现有 binding 直接可用。按照现有 Codex 安装说明检查插件启用及 Hook 信任，使用独立测试 workspace 验证空工程绑定、空闲期间双向同步、断网恢复、冲突与退出。生产服务端无代码升级要求（以当前输入快照所含服务端为准，尚未核对线上版本）。不要删除 `.vibe/`、绑定、凭据、manifest 或冲突恢复记录来强制重连。

重新生成包级 SHA256SUMS 及两仓库的文件清单；原工作树指针 `.git`、历史状态清单、依赖缓存和运行生成的 Python 缓存不随最终包交付。Workbench 原历史 manifest 引用的两个日志本就在输入快照中缺失；本次仅更新包内校验清单，不改服务端逻辑。原历史 CHANGELOG 与文档保留供追溯。

## 6. 剩余验收边界

本包为源码和自动化测试通过的最终收尾候选，不能作为真实宿主已验收的证明。严格 Reviewer 的强制权限/真实子 Agent 身份证明仍是宿主能力限制；普通编辑器可不参与同步操作锁，摘要检查与原子落盘不能证明任意外部并发写入绝对无损。真实宿主下的 Hook、子进程生命周期、macOS 文件系统行为、双宿主持续自动同步和真实模型工程方法均需独立验收。未部署腾讯云、未修改线上 workspace、未连接生产数据。
