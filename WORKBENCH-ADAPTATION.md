> Historical v0.2.0 report. The project Skill path in this report is superseded by `WORKBENCH-SKILL-NEUTRAL-v0.2.1.md`.

# Vibe Workbench 中立化适配交付说明

版本：Codex 插件 0.2.0（适配候选）；OpenCode 原版本的同步客户端接入同一共享实现；Workbench 保持原服务、数据库 Schema 7、API 与现有数据。本文是本次新增的有效交付说明，旧版 VERIFICATION/ROADMAP 等历史文件不代表本次实机验收。

## 1. 产品边界

- 一个 Vibe Coding 产品，OpenCode 与 Codex 两个宿主实现；一个 `.vibe/` 工程资产契约。
- 一个独立的 Workbench 服务。服务按 workspace ID、Key、路径、文件内容、版本、摘要和变更序号工作，不按 AI 宿主或插件版本建立服务、数据库、workspace 类型、API、Key 或执行规则。
- 插件负责理解需求、设计、实现、验证、Reviewer 和 Task 执行控制。Workbench 负责记录存储、同步、历史、冲突依据、组织知识与归档。同步不是任务执行所有权、跨宿主继续活动 Task 的授权或本地验证证明。
- Git 与源码不在同步范围。保留现有 UTF-8、1 MiB、路径限制、版本控制、If-Match、tombstone、change feed 和冲突/恢复协议。不新增公共 Schema、`.vibe/v3/`、迁移、宿主专属记录、后台服务、Hooks、MCP 或自动 Codex 同步。

## 2. 实际改动

| 位置 | 改动 |
|---|---|
| plugin/shared/workbench-client/ | 从原 OpenCode team 目录提取 HTTP 客户端、绑定、设备状态、扫描、安全文件操作、同步计划、mirror、冲突与导入函数，保持一份实现；新增独立 CLI 及说明。 |
| plugin/runtime/opencode/plugins/vibe-v2/team/ | 原客户端模块成为共享模块的 re-export，现有 host tools、自动同步调度、角色检查、Session 行为仍由 OpenCode adapter 管理；本地初始化查找祖先绑定时不误触发实际项目私有路径检查。 |
| plugin/scripts/vibe_v2_installer.py | 纳入共享客户端目录；同步更新安装器测试 fixture。 |
| plugin/codex-plugin/ | 增加按需 `references/workbench.md`、编译后的 `scripts/workbench.mjs`，路由 Skill 仅在用户显式要求时加载。manifest 和工程 CLI 同步升级为 0.2.0。 |
| plugin/scripts/build-codex-plugin.mjs, tsconfig.codex.build.json | 编译共享 CLI 的实际依赖闭包，发布包不需要 TS loader、npm 依赖或 OpenCode Runtime。 |
| shared/workbench-client/device-state.ts | 新未配置项目采用中立设备状态根；发现旧设备状态则原位复用，不复制凭据、manifest 或冲突。检测到多个候选目录时拒绝同步。显式配置必须在项目树外。 |
| shared/workbench-client/mirror.ts | 维持原同步行为，增加显式 CLI 冲突版本检查入口和本地状态扫描警告。原有调用接口仍可用。 |
| workbench/README.md, server/README.md, package.json, package-lock.json | 改正产品定位及 Schema 7 描述、包名称；不改变数据库、路由、存储、API 或模板实现。 |
| 两端 shared/team-contracts/README.md | 文档明确协议属于中立服务和共享客户端；TS 契约与校验规则不变。 |
| plugin/tests/workbench-neutral-client.test.ts | 新增设备状态边界及真实服务端/编译 CLI 跨宿主集成验收。 |

以上表中 `plugin/` 与 `workbench/` 分别指交付包的 `vibe-coding-plugin/`、`vibe-coding-workbench/`。

## 3. 使用与升级

### Workbench 服务端

现有已部署 Workbench 不需要为 Codex 开设新实例，也不需要迁移数据库。需要新部署时：在 `vibe-coding-workbench/` 下执行 `npm ci`、`npm run verify`、`npm run start:team`，按 server/README.md 配置管理员凭据、HTTPS、私有数据库目录和备份。已有 workspace 和 Key 仍然有效；不要重建 workspace 来区分宿主。服务器仍支持原有工程初始化、导入、归档和组织知识管理 API。

### 插件

更新 OpenCode 插件（既有安装器，重新加载宿主）后再和 Codex 新版本共享同一个物理项目。避免旧版和新版客户端同时运行。Codex 的 `codex-plugin/` 包已编译；按其 README 的本地 marketplace 安装或更新，确认新线程 Skill 已加载。既有独立 Task CLI 和五个方法不改变。

Codex 内显式提出“使用 Vibe Coding 同步这个项目的 Workbench 工程记录”，Agent 使用 `project inspect` 获取真实 memoryRoot，再调用 `workbench.mjs`。也可在没有 AI 宿主的终端直接执行：

```text
node <installed-plugin>/scripts/workbench.mjs status --input input.json
node <installed-plugin>/scripts/workbench.mjs connect --input input.json
node <installed-plugin>/scripts/workbench.mjs sync --input input.json
node <installed-plugin>/scripts/workbench.mjs conflicts --input input.json
node <installed-plugin>/scripts/workbench.mjs resolve --input input.json
node <installed-plugin>/scripts/workbench.mjs disconnect --input input.json
```

`input.json` 应放在共享树外，基本内容为 `{"memoryRoot":"/absolute/project"}`。在用户自己的本地终端环境设置 `WORKBENCH_URL`、`WORKBENCH_KEY`，不把 Key 放进聊天、JSON、命令参数、项目文件或日志。远端连接使用 HTTPS（本地回环 HTTP 例外）。`connect` 只绑定不同步；`sync` 才执行双向变更。`status` 是本地检查，不代表云端最新。新 CLI 进程不会伪造此前的最后同步时间。`sync` 的 `ok=true` 不表示没有冲突，必须看 conflicts、warnings 和 pending。`conflicts` 可添加 path 查看指定冲突；`resolve` 需明确用户决定、path、resolution、expectedRemoteVersion、userApproved=true；merged 另提供绝对 contentFile。断开只移除绑定和凭据，保留文件与冲突历史。完整命令契约见 shared/workbench-client/README.md 与 Codex Workbench reference。

### 同一物理项目的状态

新未配置的项目默认 `~/.config/vibe-workbench/<real-root-hash>/`。如果存在旧 `OPENCODE_CONFIG_DIR/vibe-worklog` 或旧默认目录中的对应状态，两个更新后的客户端原位复用。用户自定义旧路径时，两端必须看到相同的 `OPENCODE_CONFIG_DIR`，或把 `WORKBENCH_STATE_DIR` 指向原 `vibe-worklog` 父目录。新自定义路径应通过绝对 `WORKBENCH_STATE_DIR` 统一设置给两端。多个候选目录同时存在会阻塞；不要复制或自动合并，不要删除未检查的冲突和恢复文件。设备状态在项目外，沿用同一 operation lock。该锁只串行化同步操作，不锁普通编辑器写入，不保证 Task 与同步间事务或跨设备并发写。同步/切换前暂停工程写入。断开绑定影响同一物理项目的两个更新后客户端。不同设备/checkout 保持各自私有状态、共同连接同一远端 workspace。

## 4. 既有约束及明确未做的事项

- 现有 `.opencode/skill/` 是公共同步协议中保留的历史发布路径。组织知识库中的 skill projection 仍使用此路径。它属于既有功能，尚不能称为通用跨宿主 Skill 安装器。Workbench 不激活这些文件；Codex 不自动加载/转换。若将来需要通用 Skill 分发，需单独确认公共资产设计；不为此次记录同步增设 `.codex/` 路径或修改数据库。
- 初始化模板仍保留原有条件式角色/Session 规则；两个宿主遵守各自可用能力，不强制模拟。OpenCode 的 Session 文件可作为既有公共记录同步，Codex 不生成。Whole-file 冲突策略没有变为语义合并或区域级合并；云端文件可能落在原路径，本地冲突内容保留在设备私有恢复记录中。不得把记录同步当成 Task ownership 或当前证据转移。
- 当前 Workbench 不对任意文本做秘密识别。凭据、receipt、锁、临时文件不能主动写入共享树。既有 `.vibe/.sync/` 和 `.tmp-*` 排除机制保留。
- 未操作用户真实部署、数据库、Key、Codex/OpenCode 桌面宿主；未进行真实模型验收、Windows/macOS 宿主权限及文件系统验证。现有客户端兼容自定义旧目录依赖正确配置，不会自动遍历设备寻找所有私有状态。服务器端不存在为 Codex 增加的独立 API。

## 5. 真实测试结果

环境：Linux，Node 22.16.0，Git 2.47.3，Python 3.13.5。使用临时真实 Workbench 进程与 SQLite 数据库；不是 mock 服务器。所有测试使用临时 Key 和文件，不使用用户生产凭据。

| 验证 | 结果 |
|---|---|
| 插件完整 Node 测试 `npm run test:core` | 267/267 |
| Workbench `npm run verify` | 87/87，服务端类型检查通过 |
| 插件 `npm run typecheck:core`、`npm run typecheck:codex` | 通过 |
| 插件 `npm run build:codex` | 通过，0.2.0 编译入口和版本一致 |
| 安装器 `npm run test:py` | 10/10 |
| 评估工具 `npm run test:eval` | 5/5 |
| 新跨宿主集成 | 2/2，包含在 267 项内 |
| Workbench 非 MD server 源码对比 | 20/20 字节一致 |
| 原 Task Schema 与模板 | 字节一致 |
| 两端公共 TS 协议文件 | 9/9 内容一致（换行规范化后）；保留原 hash guard |

跨宿主测试真实覆盖：旧 OpenCode 绑定与新编译 CLI 同一项目复用；共享 lock 拒绝并发同步；两个 checkout 连接同一个 workspace；Codex CLI 创建 Task，经服务端传输至 OpenCode adapter，公共 JSON 字节一致；异地 receipt 不存在时不可写；OpenCode 写入进度，经服务端到达 Codex；同文件双边修改保存冲突；拒绝未授权及旧版本裁决；用户决定后双边一致；私有状态不出现在 change feed；断开后保留工程文件。原双设备同步、Session 冲突、归档、知识继承和原 Core/Reviewer 测试继续通过。首次重构回归发现祖先路径检查、安装器 fixture 和新增参考文档数量断言的问题，均已修复并完整重跑。

本次交付为适配代码候选，非生产上线证明。建议实机：先备份生产数据库及设备私有状态；更新 OpenCode 插件；在授权测试项目上确认既有绑定；Codex 使用同一 workspace；做双向记录同步、断网及冲突验收；确认禁用/卸载不影响原生工作；再决定生产发布。不要为接入 Codex 新建服务或迁移 `.vibe/`。
