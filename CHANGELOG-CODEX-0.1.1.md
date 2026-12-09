# Vibe Coding Codex v0.1.1 — 收尾修改说明

- 基线：用户提供的 `shared.zip`（Codex 插件 v0.1.0 源码及已有 OpenCode 宿主实现）。
- 交付版本：Codex 插件 **0.1.1**；原 OpenCode 产品版本与仓库 package 版本保持原有谱系，未将 OpenCode 重新发布为新版。
- 状态：源码收尾、构建及本地回归完成；**Codex 桌面实机发布门禁尚未执行**。
- 原则：同一产品、同一套 `.vibe/`、同一 Task Schema、同一工程方法；仅适配宿主。无迁移、双写、第二套身份/Runtime 或权限控制框架。

## 1. OpenCode 残留清理与发布包纯化

| 变更 | 实施结果 |
|---|---|
| 构建 | `scripts/build-codex-plugin.mjs` 使用原有 TypeScript 5.9.3 编译 CLI 实际 import 依赖闭包，新增 `tsconfig.codex.build.json`。不再递归复制整个 Core 和 Codex TypeScript 源码。 |
| 发布入口 | `codex-plugin/scripts/vibe.mjs` 直接调用 `dist/runtime/codex/cli.js`；发布目录内为 JavaScript 和模板，不需要运行时 TypeScript、npm 依赖或 `--experimental-strip-types`。 |
| 公共 Policy | 新增 `runtime/core/policy.ts`，抽取原 `MODES`、`Mode`、`isMode`、`normalizeMode`。原 `mode.ts` 保留 OpenCode 原有导入接口及 Session/命令行为，公共 Task Core 改用纯 Policy 定义。 |
| 依赖裁剪 | Codex 发布包不再包含 `mode.ts` 的 Session/斜杠命令机制、`roles.ts`、`session-memory.ts`、`review-authorization.ts`、`memory-policy.ts`，也不携带未被 CLI 引用的 `task-policy.ts`。Task 创建语义仍由路由 Skill 完整继承。 |
| 版本与产品定位 | manifest、CLI 版本为 0.1.1；根 README 和私有 package 描述明确共同 Core、两个宿主及各自入口。原 OpenCode 文档仍保留。 |

**清理边界：**完整源码仓库仍包含 OpenCode 原有实现、Skills、安装器和测试，这是维护另一个宿主所必需，不是 Codex 发布依赖。逐字节核对确认原 `runtime/opencode/` 和原 `skills/` 下的 85 个文件不变。`codex-plugin/` 独立复制运行测试通过，发布目录共 26 个文件，无 TypeScript 源码、OpenCode 宿主 adapter、Session 工具、权限 Hook 或 Reviewer 调度器。

以下内容故意保留，不属于待清理的宿主运行机制：

- `shared/team-contracts/templates/engineering-dev.json` 原版 v6（含已有角色/Session 条件规则）：公共模板逐字节不变，避免与 Workbench 的模板版本和既有项目发生分叉。Codex Skill 明确仅在宿主实际提供对应能力时适用条件规则，不模拟这些工具、不创建 Session 记录。
- 现有共享路径校验器中的 `.opencode/skill/`：这是原 Workbench 同步契约的一部分；Codex 复用校验并避免私有 receipt 落入该路径，不调用 OpenCode。
- `schemas/task.schema.json`、共享 `layout.ts`/`limits.ts`、模板、共享契约 SHA256SUMS 以及 `artifact-evidence.ts` 均逐字节不变。`task-machine.ts`、`task-policy.ts` 的唯一语义相关差异为 Mode 类型导入路径；状态机、Policy 冻结和证据算法未重写。

## 2. 确定性缺陷修复

| 编号 | 问题 | 修改 | 证据 |
|---|---|---|---|
| F01 | 原 CLI 直接导入 `.ts`，普通 Node 启动失败 | 编译发布闭包，独立 JS 入口与模板；构建时校验 manifest/CLI 版本 | 普通 Node 22.16.0 `--version`；隔离复制发布包后完成项目初始化及 balanced Task 生命周期 |
| F02 | 子目录或另一设备历史 evidence 路径导致公共 Task 无法读取 | `task.ts` 读取仅做记录结构校验；同一文件字节同时解析及计算 digest；不访问历史外部路径。仅在已确认 ownership 的验证提交与审查环节验证当前执行根及证据新鲜度 | 子目录读 owned Task、跨设备 Windows 路径历史 Task 只读及禁止外部 Task transition；错误执行根不能完成 |
| F03 | `validateTaskRecord` 未覆盖公共 Schema 的重复/空验收、未知属性、嵌套字段等约束 | 在共享 `runtime/core/task-record.ts` 补足结构及状态条件校验。新增共享严格写入校验函数 `validateTaskRecordForWrite`，Codex 所有 Task 写入及转移均使用；Schema 文件不修改 | 32 个真实 CLI 生成/落盘 Task 快照通过独立 Draft 2020-12 Schema oracle；28 个不符合 Schema 的变体均被共享写入校验器拒绝 |
| F04 | 原 `example.json.tmp-*` 临时文件可能被现有 Workbench 扫描 | `paths.ts` 统一采用现有 `.tmp-<uuid>` 同目录临时文件命名；复用共享 path/size/UTF-8 约束 | 直接调用原 `scanSyncFiles()`，正常 Task 可同步，模拟中断临时文件被排除 |
| F05 | receipt 目录不可用（ENOTDIR）时返回未分类异常 | 写入前检查私有路径，转成可诊断业务错误；已写 Task 而 receipt 更新失败时明确提示停止写入/不一致，不自动重建所有权 | 原专项 receipt 失败及跨进程恢复测试通过 |
| F06 | 创建文件的 exists+rename 可能覆盖另一个创建者 | 新建资产采用同目录 hard link 原子 no-clobber 发布；修改已有文件仍使用 digest+rename，保持单 Task 串行边界 | 两个并发创建者仅一个成功，最终内容为成功方，无临时残留；不声称修改操作已获得跨进程锁 |
| F07 | 私有状态或路径存在共享边界风险 | 拒绝 CODEX_HOME receipt 落入 `.vibe/` 或现有项目 Skill 共享树；拒绝保留设备名、非法相对路径、symlink、非普通 JSON 文件、非法 UTF-8 和超限文件 | 私有路径、symlink、UTF-8、保留文件名和 1 MiB 边界负向测试 |
| F08 | 初始化 preview 仅绑定模板摘要，不能区分不同项目；双记忆根可能被默默选择 | previewToken 绑定目标根和模板；继续使用原公共 memory-root 解析及 Git common root 优先；存在冲突根时拒绝擅自选择 | 不同根复用 preview 被拒；原 Git worktree、非 Git、子目录及符号链接用例通过 |
| F09 | 旧发布测试正则只接受 LF；实际跨进程 CLI 未通过 | 兼容 CRLF 的测试、独立 release smoke、跨进程普通 Node 恢复验证 | Codex 专项 41/41 通过 |

### 2.1 公共 Schema 与历史非文件验证的既有不一致

这是本轮实现期间发现的真实契约差异，不应掩盖：旧 Core 可以表达 `scope.kind=non_file` 且 `evidence.paths=[]` 的记录，也允许通过结构化 `nonFileChecks` 提交通过结果而 `verification.checks=[]`；但现有 JSON Schema 要求 evidence 存在时 paths 非空，并要求 passed 的 checks 非空。

按照用户要求不擅自改公共 Schema：

- 历史非文件格式继续可读，不批量重写；不承诺旧格式可直接由 Codex 接管或继续写入。
- 新 Codex 纯非文件验证在确实不存在文件产物时使用现有 `nonFileChecks`，不编造文件 evidence；由真实提交结果形成文本 checks；必须先声明检查，提交结果匹配 name/target/revision。存在文件覆盖范围就保留原 evidence 指纹，不将代码工作伪装成纯非文件工作。
- 纯非文件外部状态的新鲜度仍需实际宿主确认，CLI 不可独立证明外部观察或真实执行。该取舍只使用现有字段，无新持久化格式。若需要跨宿主接管这类运行中 Task 或统一旧 OpenCode 写入表达，须作为共享产品契约问题单独确认，不能通过本次迁移暗改 Schema。

## 3. 恢复五个工程方法的专业能力

保留一个 `vibe-coding` 路由 Skill 和五个按需参考文件，不恢复 22 个固定入口，不引入阶段调度器。原五方法共 3,429 字节，本轮补全后 26,007 字节；只在对应任务需要时读取，不一次性灌入全部内容。

| 方法 | 恢复的主要能力 |
|---|---|
| business-design | 事实与推导分级、原子规则、可观察验收、用户决策 A/B/C、draft/active/superseded、需求版本/索引/审批及变更影响。 |
| engineering-design | 真实生产路径、方案取舍、模块/接口/状态/数据/失败边界、验证追溯、按需规格和现有计划文档；不新增 steps 字段。 |
| engineering-delivery | 保留既有责任、增量交付、实际 wiring、用户改动保护、失败和回归、材料决策及已冻结验收变更边界。 |
| engineering-quality | 业务↔代码↔测试双向审计、独立 oracle、按失败机制选择验证、实际证据/限制、风险与 Policy 分离、strict 原生 Reviewer 裁决。 |
| project-knowledge | 单一事实源、按需索引、当前事实与历史分离、需求/文档/进度/经验/缺陷既有规范、经验去重累计及三次提炼建议、AGENTS.md 用户审批、项目认知恢复和复盘。 |

路由明确八个 Task 持久化信号，仅尊重用户对当前任务的显式 Policy 选择；未声明 balanced；不持久 Session mode。操作参考补充真实 CLI 参数及证据边界；Reviewer prompt 加强按验收、真实入口、失败路径及证据局限的审查要求。

**Reviewer 维持用户确认的设计：**原生新 Codex 子 Agent；不强制宿主级只读权限。业务上仍只审查、不修复、不改 Task/验收。主 Agent 维护验证与 Task、使用真实成功 child 的返回并绑定 Task/evidence digest。CLI 无法认证 child ID，也不能证明所有曾发生又被撤销的文件变动；不把这种职责分离宣称为安全隔离。

## 4. 回归验证（实际执行）

环境：Linux；Node.js v22.16.0；TypeScript 5.9.3；Python 3.13.5；Git 2.47.3；独立 Schema oracle 使用 Python jsonschema 4.26.0。测试在临时目录及隔离配置中执行，无真实用户项目、凭据或远程服务改动。

| 检查 | 最终结果 |
|---|---|
| `npm run verify:codex`：构建、专项测试、类型检查 | 通过，41/41 专项测试（原 32 + 新 9） |
| `npm run typecheck:core` | 通过 |
| `npm run verify`：Core/共享契约/宿主集成回归 | 265/265 通过（包含上述 41 项），无失败或跳过 |
| `npm run verify`：Python 安装器 | 10/10 通过 |
| `npm run verify`：已有评估脚本 | 5/5 通过（工具测试，不是实际模型对照评估） |
| `python3 scripts/verify-codex-schema.py` | 32/32 实际 CLI Task 快照通过原 Schema，28/28 非法变体拒绝 |
| 原 Workbench 导出模板与公共模板字节比较 | 一致 |
| 发布包独立复制后正常 Node 运行 | 通过 |
| 实际 Codex 桌面 marketplace/Skill/原生 child/禁用/卸载 | 未执行 |

全量回归中的 Workbench 导出及双设备同步 E2E 测试使用用户先前上传的 `vibe-coding-workbench-plugin-20261208-152703.zip` 中的原 Workbench 源码，在临时 sibling 目录启动真实本地进程，未修改服务端。这证明已有 OpenCode/Workbench 回归通过，不代表 Codex 已实现 Workbench 接入。第一次全量回归因本轮同时启动 release 重建而使独立包复制测试读取到构建中的目录，待构建完成后顺序复跑通过全部 265 项。评估工具及 Reviewer fixture 不是实机模型质量证据。

## 5. 交付方式及安装

最终 ZIP 是完整可维护源码包，保留原目录布局，同时内含可直接使用的 `codex-plugin/` JavaScript 发布产物及 `.agents/plugins/marketplace.json`。原 ZIP 中的 Windows `node_modules`、本机 `.git` worktree 指针、Python bytecode caches 均不分发。没有增加运行时依赖。内含 `MANIFEST.sha256` 供文件完整性核对。本说明也随 ZIP 提供。

解压到新的本地目录（先不要覆盖当前开发目录）。如目标 Codex 支持原生 marketplace 命令，按 `codex-plugin/README.md` 执行：

```text
codex plugin marketplace add <解压根目录的绝对路径>
codex plugin add vibe-coding@vibe-coding-local
node <已安装插件根目录>/scripts/vibe.mjs --version
```

插件执行需要宿主有可调用的 Node 22+；已用 22.16.0 测试。只安装/运行已构建插件不需 npm ci；源码维护时才需要：

```text
npm ci
npm run verify:codex
npm run typecheck:core
npm run verify
```

完整回归需要原 Workbench sibling 源码或设置 `VIBE_WORKBENCH_EXPORTER` 和 `VIBE_WORKBENCH_SERVER` 指向它。不要一边重建插件一边运行检查发布包文件的测试。独立 Schema oracle 是可选开发检查，需要环境中安装 Python jsonschema，不是插件依赖。

## 6. 实机发布前保留的边界

1. 本次不具备你的 Windows Codex 桌面环境，不能实际确认 marketplace 安装/更新、Skill 自动加载、真实新 child 执行、插件禁用/移除或原生对照评价。使用隔离 CODEX_HOME 在目标桌面完成这些验收后再认定可正式发布。普通 Node CLI smoke 已通过，不等于真实桌面验收。
2. 仍只支持单 Task 串行写入，digest+rename 不等于跨进程原子 CAS；新建文件采用 hard link 防覆盖，目标文件系统/沙箱不支持时拒绝写入，Windows 上需实际确认。Task 与私有 receipt 分别落盘，进程中断可能导致不一致，必须停止写入并报告，未增加日志/WAL/恢复服务。
3. 不接管另一宿主正在运行的 Task，不伪造 receipt，不自动迁移或同步、不改 Workbench、不改既有项目 AGENTS.md。真实 Workbench 接入仍第二期；公共 Schema 与模板原字节保留。
4. 之前遗留的 Design/Build 交接和公共 Task 结构化步骤问题仍属于产品级后续候选，不借本次收尾修改统一数据契约。

结论：0.1.1 是完成本地修复、包纯化及回归的交付候选。保留已有产品能力，用最少的宿主适配机制实现 Codex 工程增强；未把尚未验证的实机能力宣称为通过。
