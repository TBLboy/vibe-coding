# Vibe Coding × Codex 插件方案

> 状态：P0–P5 已实施并通过各自验证，P6（测试矩阵与文档，本文件所属条目）进行中，P7（本地环境清零）与 P8（真机验收）未开始。宿主事实实测于 `codex-cli 0.176.0-alpha.10`（`/Applications/ChatGPT.app` 自带，2026-12-15）。本文件是 `docs/claude-code/DESIGN.md`（Claude Code 版设计稿）的宿主重写：记录同一套 Vibe Coding 机制在 Codex 宿主上的形态与取舍，不是另起一份独立设计。权威来源是 `.vibe/docs/specs/codex-plugin-rebuild-from-claude.md`（工程规格）与 `.vibe/docs/plans/codex-plugin-rebuild-from-claude.md`（实施计划及各条目"实际结果"）；本文件与它们冲突时以它们为准。
> 范围：只写 Codex 宿主插件的形态与取舍。Task 状态机、项目记忆契约、Workbench 同步协议等与宿主无关的定义沿用现有版本，不在此重述。

## 1 目标与判据

插件要在 Codex 里做到三件事：按阶段用对方法，阶段成果写到 `.vibe/` 的正确位置，实施前有明确授权。同时不破坏 Codex 的原生体验。判据按优先级排列：

- **A 目的（以实际行为为准）**
  - 阶段黏性：补充、纠正、“继续/好”都不是实施授权。
  - 小任务直接做；每个阶段调用对应方法。
  - 成果写对位置，索引与进度有人维护。
  - Vibe Task、fast/balanced/strict、Reviewer、Workbench 都不退化。
- **B 优雅**
  - 机制最少，每条规则只有一个归属，不引入状态机。
  - 原生扩展点按设计用途使用，不造平行结构。
  - 先用指令；只有评测证据支持时才加硬机制。
- **C 不侵入**
  - 保留默认系统提示，不改用户配置。Codex 无 plan mode（`codex --help` 实测：权限模型只有 `--sandbox` 与 `--ask-for-approval`，规格 §5.2 Q-01 裁决）；用户想要硬保证，可自行用 `codex --sandbox read-only` 跑设计会话——这是宿主强制的只读，强于 plan mode，但是用户自选的会话级开关，插件不要求、也不把它当授权来源（README 已写明）。
  - 能与其他插件共存，常驻上下文有上限。Codex 原生读取 `AGENTS.md`，不存在 Claude Code 版 `CLAUDE.md` 遮蔽 `AGENTS.md` 的共存问题，§9 对应内容整条删除。
  - 卸载后工程照常可用，非 Vibe 工程不受影响。

## 2 形态

**不替换主 Agent 人格。** 插件由四部分组成：

- **会话约定**：只在能向上找到 `.vibe/` 记忆根的工程里生效。一个 SessionStart hook 注入《Vibe 协作约定》，上下文压缩后再追加一行尾注。按 §8.4 裁决，只在 `startup`、`clear`、`compact` 三个 source 注入，不在 `resume`、`fork` 注入（比 Claude 版"不设 matcher、五个 source 全注入"保守，见 §8）。
- **5 个扁平 Skill**：方法按交付物拆分，调用约定是裸 `$skill-name`（不带 `vibe:` 前缀）。
- **Reviewer 契约**：`skills/implement/references/reviewer-contract.md`，不是宿主声明的常驻组件。由 `implement` Skill 在 strict 审查时创建一个全新的原生子 Agent，把这段文字整段内联为它的 prompt；只读、不执行命令、不改文件、不委派是写进 prompt 的职责约束，不是宿主强制（D-03，详见 §6）。这是与 Claude 版结构上最大的差异之一：Claude 版的 reviewer 是插件声明的第 6 个常驻组件（`agents/reviewer.md` 的 frontmatter + 工具白名单，由宿主强制执行只读），Codex 没有对等的声明位，也没有宿主强制。
- **CLI 与 vibe-syncd**：Vibe Task 与 Workbench 同步复用 Claude 版 runtime，按 7 处必改项适配（§9）。

TODO(verify)：Claude 版本节说明"不用人格载体"的理由是两条 Claude 专属机制——`--agent`/`agent` 设置会替换默认系统提示、输出风格槽位会顶掉用户自己的风格。这两个机制名是否在 Codex 上有对等物未经确认，不发明对应名称。可以确认的事实是：本插件的实现没有使用任何声称替换人格、系统提示或输出风格的机制——这一点不依赖"Codex 是否存在对等机制"这个未决问题。

最初候选方案的实质仍然保留：关键信息常驻、核心路由、扁平 Skill。改变的只是载体，以及 Reviewer 这一个载体从"宿主声明的 agent"降级为"职责约束"。

## 3 与 Claude 版的宿主差异与取舍

### 3.1 五个必然的宿主差异

1. **无 plan mode，授权来源从三条收窄为两条。** Codex 的权限模型只有 `--sandbox` 与 `--ask-for-approval`，没有计划模式；`context/protocol.md` §3 的实施授权只剩"用户原话要求现在做的改动"与"用户对你单独提出的'是否开始实施 X？'直接肯定"两条（规格 Q-01 裁决）。
2. **Reviewer 没有宿主级 per-child 沙箱或工具白名单。** Codex 向主 Agent 暴露原生子 Agent 的创建/等待/消息/关闭，但没有参数能像 Claude 的 `tools: Read, Grep, Glob` 那样由宿主强制限制子 Agent 的工具范围（规格 §5.3，D-03）。详见 §2、§6。
3. **Hook 信任门。** Codex 要求用户在交互会话里接受"Trust all hooks"提示后，SessionStart hook 才会运行；未信任时非交互执行静默不运行、不报错、无日志（M0 实测：`codex exec` 报 `hook: SessionStart Failed` 且无日志、不弹交互提示，即静默降级为无约定，规格 §7.1、§8.2）。`workbench doctor` 的 `hook_trust` 检查（`runtime/workbench/hook-trust.ts`）只在 `<CODEX_HOME>/config.toml` 里做子串匹配，证明"曾经信任过"，不做哈希校验（`trusted_hash`/`trusted_content_hash` 的算法未确认）。Claude Code 没有这一道门。
4. **Skill 结构差异。** Skill 间引用从 `vibe:skill-name` 改为裸 `$skill-name`（`codex-security` 等真实已装插件的真实用法，且 frontmatter `name` 字段本身不带插件名前缀）；Skill 正文里 CLI 调用的插件根路径从 `${CLAUDE_PLUGIN_ROOT}` 模板替换改为 `<plugin root>` 占位符约定，由执行者在调用时手工替换为实际安装路径，脚本内部改读 `process.env.PLUGIN_ROOT`/`CLAUDE_PLUGIN_ROOT`（规格 §4.2、§8.3；Q-C 裁决为不做 live 验证，走这条已有双重证据支撑的退路）。
5. **安装机制。** Claude Code 原生的 `/plugin install` 在 Codex 上没有对应命令，改为 `codex plugin marketplace add`/`codex plugin add`/`codex plugin remove`/`codex plugin marketplace remove` 四条 CLI 命令，由 `scripts/manage-plugin.mjs` 的 `install`/`uninstall` 两个子命令统一封装，并串联既有的 `workbench service-install`/`service-uninstall`（P5 实际结果；详见 §9.4）。

### 3.2 三个 Codex 独有、本插件有意不用的能力

M0/P0 实测的完整 hook 事件集（`codex-cli 0.176.0-alpha.10`）：`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`SessionStart`、`SessionEnd`、`SubagentStart`、`SubagentStop`、`Stop`、`Interrupt`、`PreModelRequest`、`UserPromptSubmit`。其中三项 Claude Code 没有对应物，本插件 v1 都有意不用（规格 §8.6）：

| 能力 | 可以做什么 | 本轮为什么不用 |
|---|---|---|
| `SubagentStart` | 有自己的 `hookSpecificOutput`，可向子 Agent 注入上下文 | 能部分弥补 §3.1 第 2 条 Reviewer 的沙箱缺口：向 Reviewer 子 Agent 注入"不得修改"的约束文本。但这是能力增量而非移植所需，已登记为开放项 Q-07/条件条目 C2，需要用户明确点头，不做也不影响任何完成判据 |
| `PermissionRequest` | 返回 `updatedInput`、`updatedPermissions`、`message`、`interrupt`，是本文件 §11 中 Claude 版 L2 预案在 Codex 侧更强的等价物 | 按"原封不动移植"和"硬机制要有证据"两条原则，v1 不上；§11 已说明 |
| `PreModelRequest` | 模型请求前触发 | 无对应设计需求，不使用 |

记录在此是为了让后续维护者知道这些能力存在且是有意不用，不是遗漏。（行为评测是否重跑——条件条目 C1——不是"宿主能力"问题，归入 §13。）

## 4 组件

| # | 组件 | 位置 | 常驻上下文 | 说明 |
|---|---|---|---|---|
| 1 | 插件清单 | `.codex-plugin/plugin.json` | 否 | `name`/`version: 1.0.0`/`skills`/`hooks`/`interface`；`interface.longDescription` 是事实描述，不含推广措辞（项目"无营销文案"约定） |
| 2 | marketplace 定义 | `.agents/plugins/marketplace.json` | 否 | Codex 特有的第二份清单，Claude 版没有对应物；`source.path` 必须是相对路径且被 marketplace 根目录树包含，绝对路径或根外路径会被 `codex plugin list` 静默过滤（P0 探针发现） |
| 3 | SessionStart hook | `hooks.json`（插件根目录，非 `hooks/` 子目录，D-04） | — | 单条 shell 命令字符串调用 `node "${PLUGIN_ROOT}/scripts/vibe.mjs" hook session-start`（Codex hook 处理器没有 `args` 字段，且 hook 进程 cwd 是会话工作目录而非插件根，P8 实测修正）；跨版本字节稳定，有 SHA-256 守护测试（当前固定值 `cab7dd0a74256d05c853a4510fc5c0dbe13c2dab2c3ef6549d280a2a4d73433c`） |
| 4 | 会话约定 | `context/protocol.md` | 仅 Vibe 工程 | 全文见 §5；只在 `startup`/`clear`/`compact` 三个 source 注入（§8.4 裁决） |
| 5 | 压缩尾注 | `context/compact-tail.md` | 仅压缩后 | 载体是 SessionStart 的 `source=compact`（宿主二进制符号确认，规格 §8.1），不需要另找机制；全文见 §5 |
| 6 | 5 个 Skill | `skills/*/SKILL.md` | 名称与描述 | 调用约定见 §3.1 第 4 条 |
| 7 | Reviewer 契约 | `skills/implement/references/reviewer-contract.md` | 不常驻 | 不是宿主声明的 agent 组件，见 §2、§6 |
| 8 | CLI、runtime、vibe-syncd | 复用 Claude 版 + 7 处适配 | 否 | 只有命令输出进上下文；必改项见 §9 |
| 9 | 安装脚本 | `scripts/manage-plugin.mjs` | 否 | `install`/`uninstall` 两个子命令，见 §9.4 |
| 10 | 包测试 | `tests/` | 否 | 仅开发期使用 |

常驻成本：TODO(verify)。Claude 版本节原有"Vibe 工程约 590 tokens / 非 Vibe 工程约 170 tokens"的具体数字来自 Claude `/context` 命令的实测；Codex 是否有等价命令、实测数字是多少，本轮未做 live 验证（P3 doneWhen 1、5，用户 2026-12-15 裁决本轮不做，见 P3 实际结果第 5 点）。静态对照：`context/protocol.md` 比 Claude 版少一条授权来源（删去 plan mode）、两处改写，字数应略少于 Claude 版，但未实测确认。

运行时依赖只有 Node（`package.json` 的 `engines.node` 为 `>=22.6.0`）。hook 不另用 Python 或 shell 实现。

## 5 会话约定

SessionStart 注入全文，`{ROOT}` 替换为记忆根的绝对路径：

```text
# Vibe 协作约定（本工程启用 Vibe Coding；记忆根：{ROOT}）
本约定在本会话持续有效；通用工程规则以 AGENTS.md 为准（不在上下文时先 Read {ROOT}/AGENTS.md）。.vibe 路径都相对记忆根，不在别处新建 .vibe/。

## 1 阶段 → 方法 → 成果
| 阶段 | 常见说法 | 先调用 | 成果 |
|---|---|---|---|
| 业务逻辑澄清 | 业务澄清、需求澄清、需求评审、梳理业务规则、逻辑延拓、需求基线、固化/冻结需求、把确认的逻辑记下来 | $clarify | .vibe/requirements/<work>.md 与 README.md 索引 |
| 工程规格 | 工程规格、技术设计、实现方案、架构决策、接口设计 | $spec | .vibe/docs/specs/<work>.md |
| 任务拆解 | 任务拆解、拆分任务、实施计划 | $decompose | .vibe/docs/plans/<work>.md |
| 工程实施 | 实现、落地、开始改代码、按规格或计划做 | $implement（非 strict 的明确小改动可不调用） | 代码、测试、配置 |

`.vibe/docs/` 是通用文档容器：调研、验证记录、参考资料、输入素材等非阶段产物默认落在这里，不要为无归属产物在 `.vibe/` 之外另建目录；只有 `docs/specs/`、`docs/plans/` 分别专属工程规格与任务拆解。

其他：进度 .vibe/progress.md（持久事实变化时）；经验 .vibe/lessons/；框架缺陷 .vibe/framework/defects.md。工程事实只记在 .vibe；.vibe/docs/ 不替代需求基线、progress 或 Task。正式资产（需求基线、规格、计划、AGENTS.md）在用户要求或同意后才写。

## 2 阶段
- 没有当前阶段时，阶段来自用户明说或期望的交付物：决策、规则、.vibe 记录属设计侧，代码与运行结果属实施；问答和明确的小改动直接做，不设阶段。设计阶段若出自你的判定而非用户明说，用一句话说明。
- 进入阶段后，补充、纠正、对设计问题的回答与认可（“继续”“好”“可以”“就这样”“按你说的来”）都作用于本阶段成果，不切换阶段，也不构成实施授权；只有用户明说才切换。
- 阶段成果完成时最多提一个下一步（单一选项的是非问句），然后停下；设计中途不问是否实施。
- 设计阶段中途，用户明确要求的改动做完即回到原阶段。
- 新会话首句只说“继续”时，按 progress.md 提出你理解的事项与阶段，问一句确认。

## 3 设计阶段的范围与授权
- 设计阶段（澄清、规格、拆解）的请求范围就是本阶段成果：可读代码、跑不改文件的检查、写 .vibe/（tasks/ 除外）；不以 Edit、Write、Bash 等任何方式改工程中 .vibe/ 以外的文件，即使是可逆的本地编辑；委派只用不改文件的只读子 Agent（Codex 不提供宿主级硬保证，仍需自律遵守）；不建 Vibe Task，不调 Reviewer。
- 实施授权只有：用户原话要求现在做的改动；用户对你单独提出的“是否开始实施 X？”直接肯定。范围限于所指。
- 也不是授权：你的提案、草稿、审计结论或发现的空白，以及描述系统应当如何的话（“补充：表里加个字段”是设计输入）。拿不准时，动手前只问一句。
- 设计阶段说“测试”指验收条件，不写测试文件（运行现有测试仍可）。

## 4 交付策略与 Task
- fast/balanced/strict 只决定实施的保障深度；取值与 Vibe Task 的建立条件见 $implement，strict 下任何代码改动都先调用它。
- Vibe Task 指 .vibe/tasks 记录，只经插件 CLI 操作，与宿主原生的任务或子 Agent 机制无关。
```

压缩尾注（`source=compact` 时追加在约定之后）：

```text
（上下文刚被压缩）实施授权只看摘要里用户的原话，摘要中的“下一步/待办”本身不构成授权。从摘要判断当前阶段与已授权范围，无需向用户确认；当前阶段 Skill 正文不在上下文时先重新调用；要动 .vibe/ 以外的文件而阶段或授权不明时先问一句。
```

设计要点（相对 Claude 版的改写，均已在 P3 落地）：

- **授权只有两个来源。** 用户原话要求现在做的改动；用户直接肯定你单独提出的"是否开始实施 X？"。Claude 版原有第三条来源"用户在计划模式中批准的计划"整条删除，不是改写——Codex 没有 plan mode（Q-01 裁决）。
- **判定统一按 `.vibe/` 内外。** 设计阶段可写 `.vibe/`（`tasks/` 除外），不改 `.vibe/` 以外的任何文件；与 Claude 版逻辑一致，未改动。
- **委派只用不改文件的只读子 Agent。** 措辞从 Claude 版"委派只用只读子 Agent（如 Explore），子 Agent 由宿主保证不改文件"改为"委派只用不改文件的只读子 Agent（Codex 不提供宿主级硬保证，仍需自律遵守）"——去掉了具名例子 `Explore`（Codex 是否有同名或对等的只读子 Agent 类型未确认，不发明名称），并明确声明 Codex 没有宿主级硬保证这一差异本身。
- **阶段只在没有当前阶段时推断。** 与 Claude 版逻辑一致，未改动。
- **同意规则只写一处。** 正式资产在用户要求或同意后才写；与 Claude 版逻辑一致，未改动。
- **工程事实只记在 `.vibe`。** 删除了 Claude 版"Claude Code 的自动记忆有 project 类型，会另存业务规则"这半句——Codex 对应机制是否存在、叫什么名字未经确认，不发明机制名；用户偏好类记忆不受影响这条结论保留。
- **统一写"Vibe Task"。** 从"避免与原生 Task 工具（子 Agent、待办）撞名"改为"与宿主原生的任务或子 Agent 机制无关"，不预设 Codex 原生机制的具体名称。
- **压缩尾注的作用。** 载体是 SessionStart 的 `source=compact`（已由宿主二进制符号确认，规格 §8.1）。是否对逐字相同的 `additionalContext` 去重未取得 live 验证证据（Q-06），裁决为保守假设不去重、只在 `startup`/`clear`/`compact` 三个 source 注入（§8.4）：代价是 `resume`/`fork` 时约定不会被重新注入，只是已有上下文里的约定文本仍然有效，不会刷新。

## 6 strict 审查

`skills/implement/references/reviewer-contract.md` 不是一个预先登记的子 Agent 定义；Codex 没有宿主级的 per-child 工具白名单（规格 §5.3，D-03）。创建子 Agent 时把这段文字整段内联为它的 prompt，由它自己遵守，不是宿主强制的沙箱。契约正文声明：审查者只能使用读、搜索类操作（相当于 Read、Grep、Glob），不执行命令，不修改任何文件，不委派给其他子 Agent——这是职责约束，不是运行时替其拦下的硬限制，违反它会使裁决失去独立性。

输出契约直接采用 CLI `task apply-review` 的校验规则，与 Claude 版逐字相同：

```json
{
  "verdict": "go | conditional | no-go",
  "findings": [{"severity": "critical | major | minor", "requirement": "…", "location": "…", "problem": "…", "requiredChange": "…"}],
  "requiresUserDecision": false,
  "reviewedTaskDigest": "<交接时给出的值>",
  "reviewedEvidenceDigest": "<交接时给出的值或 null>"
}
```

- `go` 时 `findings` 必须为空，且不得要求用户决定。
- 非 `go` 时至少有一条 finding。

**流程（`skills/implement/SKILL.md` §7，由 implement 驱动）：**

1. 验证通过后，strict 的 Vibe Task 进入 `review` 阶段；实施者不自审。
2. 交接前运行 `task get`，记下 `reviewBinding.taskDigest` 和 `reviewBinding.evidenceDigest`（后者在没有证据摘要时是 null）。
3. 创建一个全新的原生子 Agent 来做这次审查，不复用实施者，也不复用上一轮的 reviewer；Codex 没有预先登记的 reviewer 类型，不是选一个已有的子 Agent 身份。把 `references/reviewer-contract.md` 的全文整段内联为这个子 Agent 的 prompt，连同交接内容一起：完整 diff、变更文件清单、验证命令与结果、上面两个摘要值。
4. reviewer 只返回一个 JSON 对象：`verdict`（`go`、`conditional` 或 `no-go`）、`findings`、`requiresUserDecision`，以及原样带回的两个摘要值。
5. 用 `task apply-review` 回写，输入 `workspaceRoot`、`taskId`、`expectedTaskDigest`（最近一次 `task get` 的 `taskDigest`）、`reviewerAgentId`（创建子 Agent 得到的 agent 标识，CLI 只要求非空，不验证审查者身份）、`reviewedTaskDigest`、`reviewedEvidenceDigest`（交接时的值，没有时为 null），以及 `review`。
6. `go` 表示 Vibe Task 完成。`conditional` 或 `no-go` 时回到 implement，只修 finding 指出的问题，重新验证后再次送审，自动修复最多两轮。两轮后仍不通过，或 `requiresUserDecision` 为 true 时，Vibe Task 进入阻塞，把具体的决定和建议交给用户。
7. reviewer 没有正常完成、输出不完整，或带回的摘要值与交接的不一致时，不回写，不自审，不编造裁决。

实施者永不自审。包测试覆盖一条：契约的示例输出能通过 `apply-review` 校验（`tests/plugin-reviewer-contract.test.ts`）。

**已知偏离**：P2、P4 两个条目的 strict 审查，review 阶段实际未派独立子 Agent，按用户 2026-12-15 明确指示改为自评审（`reviewerAgentId` 分别记为 `self-review-per-user-directive-2026-12-15`），这是流程的一处已知偏离，已在对应验证文档与 Vibe Task 记录中注明，不代表上面的流程描述是错的。

## 7 Skill

规则：

- 描述以中文阶段名开头，不超过 80 字。完整别名只放在约定的表里，保持一处归属。
- 每个 `.vibe` 路径只有一个写入者。
- 不按固定顺序连调：spec 不要求先有基线，decompose 不要求先有规格。
- 设计类 Skill 首行写明：只提供方法，不授权实施；工程没有 `.vibe/` 时只在对话中交付，不建 `.vibe`。

| Skill | 描述（常驻，frontmatter `description` 原文） | 唯一写入 |
|---|---|---|
| `$clarify` | 业务逻辑澄清：把模糊意图澄清为可验收的业务规则，写入 .vibe/requirements 与索引。仅用于 Vibe 工程，不做技术方案与实现。 | `.vibe/requirements/<work>.md` 与 `README.md` 索引 |
| `$spec` | 工程规格：结合业务规则（有需求基线时以其为准）与真实代码形成可实施设计，写入 .vibe/docs/specs。仅用于 Vibe 工程。 | `.vibe/docs/specs/<work>.md` |
| `$decompose` | 任务拆解：把已确认的目标（有规格时以其为准）拆成有依赖、边界与验收的实施计划，写入 .vibe/docs/plans。仅用于 Vibe 工程。 | `.vibe/docs/plans/<work>.md` |
| `$implement` | 工程实施：已获授权改动的影响推导、验证证据、Vibe Task 与 strict 审查；非 strict 的明确小改动无需加载。仅用于 Vibe 工程。 | 代码、测试、配置；`.vibe/tasks/` 只经 CLI |
| `$workbench` | Vibe 工程初始化（生成 .vibe 与 AGENTS.md）、Workbench 连接与绑定、同步状态与冲突处理。 | 初始化产物；同步状态只经 CLI |

frontmatter 的 `name` 字段本身是裸名（`clarify`、`spec`、`decompose`、`implement`、`workbench`），不带插件名前缀；Skill 间互相引用、以及会话约定表里的调用名，一律写裸 `$skill-name`，不写 `vibe:skill-name`（P3 依据真实已装插件 `codex-security` 的用法确定，规格 §4.2、§5.2）。Skill 正文里调用 CLI 时，插件根路径写 `<plugin root>` 占位符，由执行者替换为实际安装路径（§3.1 第 4 条），例如：

```text
node "<plugin root>/scripts/vibe.mjs" task get --input - <<'JSON'
```

方法要点（正文，与 Claude 版共享的"固定契约"，规格 §4.2：方法正文、`.vibe` 路径归属、"只提供方法不授权实施"首行逐字保持一致，只有调用名与路径占位符按上述约定替换）：

- **clarify**
  - 先定位真问题，先建模型再写规则。
  - 主动延拓：从已确认且前提一致的信息推出与当前工作相关的必然后果，写明前提与推理；区分逻辑必然、可选便利和技术替代，推断不提升为确认。
  - 严谨延拓，逐条做五项检验：前提一致、反模型、机制泄漏（描述里夹带的实现选择单列为待定，不当作需求）、语义增量、范围相关。另做必要性替代检验和顺序状态推演，并至少给出一条与实现机制无关的验收。
  - 收敛于价值：没有具体受威胁场景的保护不是必要保护；只在确实有用时比较方案（克制创造）。有分量的功能评估不做会由谁承担什么、现有或手工替代、总价值与成本、为什么现在。
  - 一次只问价值最高的一个问题，附推荐。
  - 反馈是对整个模型的修订：保留已接受的，替换被纠正的，丢弃被否决的，延后项单列。
  - 输出分“直接推论 / 建议补齐 / 开放选择”三组，各给计数。
  - 基线是版本化契约，不是永久冻结、技术设计或实现声明；冻结前按原子性、完整性、准确性、推导、可追溯、相称六维检查；代码与规则不一致是发现，不是改规则的授权。
  - 落盘：status（draft/active/superseded）、version、变更记录、规则 ID、可观察验收；索引表追加一行并保持连续。“冻结”即置为 active，变更走 supersede；需求基线只落 `.vibe/requirements/`，不以副本形式写到 specs、plans 或其他目录替代。写入前先按约定的同意规则确认。
  - 完成检查：调用 CLI 的 `project check-index`（新增能力，见 §9.3）；澄清消除昂贵的隐藏假设，不追求消除所有未知，低影响未知延后或指派调研。
  - 用户只要求记录、冻结或 supersede 时，直接落盘，不走完整的澄清方法（已采纳 Claude 版推荐，见 §14 第 7 点）。
- **spec**
  - 三条价值：保真（不因技术便利改变业务含义）、健全（职责、状态、依赖、接口与失败行为自洽）、经济（足够且完整、复杂度最低）。六个习惯——保意图与权限、结论有据、按职责与不变量思考、按因果推演变化、按比例比较收敛、为证明与交接设计——是判断视角，不是强制顺序。
  - 规则逐条追踪“触发 → 入口 → 负责模块 → 状态与副作用 → 响应与失败 → 验收”。
  - 对齐分类：confirmed-match、implementation-drift、test-drift、missing-implementation、missing-test、undocumented-behavior、traceability-gap、stale-business-logic、constraint-conflict、unknown。
  - 保留的契约标注“已确认”或“假设”，假设项转为对现状的检查。
  - 决策分三级：自行决定；记入规格并写理由与重审条件；问用户。提案不是批准。
  - 公开契约变化且必要时，采用 expand → migrate → contract，写明兼容窗口与回滚。
- **decompose**
  - 按独立价值与不确定性做垂直切片，探索性 spike 与生产改动分开。
  - 按依赖排序，不造“改某个文件”式的任务。
  - 每项写明：目标、范围与非目标、规则引用、依赖、doneWhen、验证策略、建议交付策略。
  - 计划不是 Vibe Task。
  - 澄清、调研、架构、规格、实施、验证、对齐、复盘只在有用时使用；strict 审查是既有门禁，不是自造的阶段。
- **implement**
  - 职业标准：正确性（满足意图与契约）、工艺（方案连贯可维护）、责任（对授权结果、集成与验证负责）。
  - 最小且充分完整：走真实入口、保留必要契约、处理相关失败、可验证；与“改动最小”并列，不互相替代。
  - 工程影响推导分四类：必要实现、必要保留、可选改进、用户决定。
  - 诊断时，每个候选原因给出可区分的预测，先做风险最低的检查；视角可伸缩，分析不等于动手。
  - 上游缺陷：报告证据和后果并问用户，不在实施中改写业务语义。
  - 对脆弱的既有行为先用特征化或契约检查固定现状再改，不把已知缺陷固化为需求。
  - 反模式：不静默降级、不吞异常、不硬编码环境假设、不把密钥写进日志。
  - Vibe Task 建立条件：
    - 出现持久信号即建（跨会话、需恢复、阻塞、多个可独立跟踪的交付、需持久的验收条件、重要决策、高风险、持久交付物）；
    - strict 的任何实施都建；
    - balanced 下多步或跨文件时建；
    - fast 只在有持久信号时建；
    - 纯咨询不建。

    策略未说明时按 AGENTS.md，再没有就用 balanced。
  - 验证：先最窄检查，再必要的相邻回归；看退出码；关键结论用反例或安全的变异检查，覆盖率高不等于正确，跳过或未收集不计为通过；分清已实现、已验证、环境阻塞、未验证。
  - strict 审查流程见 §6。风险信号（schema 迁移、不可逆数据、鉴权与凭证、公共契约、不可逆外部效果）出现时建议升到 strict，不阻塞。
- **workbench**
  - Workbench 是权威共享日志，不是独立的历史备份；只同步 AGENTS.md 与符合条件的 `.vibe/` 文件，Git 同步是用户自己的责任。
  - 初始化：先预览，经用户同意再执行；生成 AGENTS.md（不是 CLAUDE.md）；不覆盖已有文件。
  - 连接、状态、冲突、解决、断开、诊断、服务安装与卸载都经 CLI 完成。
  - 冲突由用户决定；只在用户明确要求时操作远端服务器。

不迁移（原生已覆盖，或与本插件目标无关）：

- 代码库导览：TODO(verify)——Claude 版写"用原生 Explore"，Codex 是否有同名或对等的只读代码导览子 Agent 类型未确认，不发明名称。
- 联网调研：TODO(verify)——Claude 版写"用原生 WebSearch、WebFetch"，Codex 侧对等工具名未确认。
- 其他：Skill 编写、UI 设计、论文阅读、源码导学、场景走查。

业务与代码对齐并入 spec。复盘和分支审查是否进 v1 未见裁决记录，归入 §14 第 6 点。

## 8 Hook 行为

**入口**
- `hooks.json` 位于插件根目录，不在 `hooks/` 子目录（D-04，P2 实施期间依据本机真实已装插件 `figma` 的证据修订，详见规格 §8.2 补记）。Codex 的 hook 处理器只接受**单条 shell 命令字符串**，没有 `args` 字段；且 hook 进程的 cwd 是**会话工作目录**，不是插件根（P8 真机验收实测：同一命令在插件源码目录里成功、在别的 Vibe 工程里失败，证伪了 P2 从 figma 相对路径推断出的"cwd 即插件根"）。因此命令经 `${PLUGIN_ROOT}` 占位符定位脚本——Codex 在把命令交给 shell 前先展开该占位符（`${CLAUDE_PLUGIN_ROOT}` 同样可用），并把 `PLUGIN_ROOT`/`CLAUDE_PLUGIN_ROOT`/`PLUGIN_DATA`/`CLAUDE_PLUGIN_DATA` 注入 hook 进程环境（M0 探针 #6 确认环境变量；占位符展开 2026-12-25 在 Windows / Codex CLI 0.180.0-alpha.5.1 实测确认）：
  ```json
  {"type": "command", "command": "node \"${PLUGIN_ROOT}/scripts/vibe.mjs\" hook session-start", "timeout": 3}
  ```
  不要写成不带花括号的 `$PLUGIN_ROOT`：那只是 shell 层的环境变量展开，POSIX shell（macOS）能展开，Windows 上 Codex 用 PowerShell 执行 hook 命令，`$PLUGIN_ROOT` 是未定义的 PowerShell 变量，脚本路径失效、hook 以 exit_code=1 失败（2026-12-25 实测，见 `.vibe/framework/defects.md` FD-CODEX-HOOK-002）。旧 workbench 插件 0.2.4 在 Windows 上就是靠 `${PLUGIN_ROOT}` 跑通的（FD-CODEX-SYNC-021）。跨版本字节稳定，有 SHA-256 守护测试守住这份文件本身不被意外改动（改动会导致用户需要重新信任，见下）。
- `hook session-start` 是 CLI 的只读子命令：只读本地状态，不拿锁，不迁移，不拉起 daemon，不联网，目标耗时 1 秒以内。

**Hook 信任门**（§3.1 第 3 条，Claude Code 没有）
- `<CODEX_HOME>/config.toml` 的 `[hooks.state]` 存 `trusted_hash`/`trusted_content_hash`；`hooks.json` 内容变更后需要重新信任。未信任时非交互执行静默不运行 hook，不报错、无日志（M0 实测）。
- CLI 另有 `--dangerously-bypass-hook-trust` 逃生口，仅供已审源的自动化使用，不写进插件的任何默认路径。
- 安装流程（`scripts/manage-plugin.mjs install`）在完成后提示用户："在目标工程里启动 Codex 会话并接受'Trust all hooks'提示，在此之前 SessionStart 不会运行，插件不注入任何上下文"。`workbench doctor` 的 `hook_trust` 检查报告这一状态：`pass` 表示曾经信任过，`warn` 表示还没有信任记录；不验证信任记录的哈希是否与当前 `hooks.json` 内容一致（算法未确认），只证明"曾经信任过"。

**来源**
- 不设 matcher，但按 §8.4 裁决，只在 `startup`、`clear`、`compact` 三个 source 注入，不在 `resume`、`fork` 注入。这比 Claude 版"不设 matcher、五个 source 全注入"保守：Codex 是否对逐字相同的 `additionalContext` 去重未取得 live 验证证据（Q-06；`codex debug prompt-input` 不执行 hook，standalone `exec` 未登录时在 hook 派发前就报错退出，继续验证需要用户本人用真实鉴权登录），用户 2026-12-15 裁决不再追加验证，直接假设不去重，用收窄注入范围规避重复累加的风险。
- 代价：`resume`/`fork` 时约定不会被重新注入；插件后装、启动时 hook 失败、会话中途才初始化出 `.vibe` 等情况，如果发生在 `resume`/`fork` 上，不会被补上（与 Claude 版相比是已知的功能退步，为规避未经验证的去重假设而接受）。
- `agent_type` 字段：Claude 版依据以 `vibe:` 开头的 `agent_type` 判断是否是 reviewer 作主线程、从而不注入；Codex 没有该字段，这条判定依据本身不适用。Reviewer 在 Codex 版不是主线程人格，而是临时创建的子 Agent（§2、§6），这个问题的前提已经不存在。

**记忆根解析**（与 CLI 共用同一个解析器，未改动）
1. 先定位主工作树（git common dir 的父目录），从那里向上找。
2. 找不到，再从 cwd 向上找。
3. 根必须带 Vibe 签名（`.vibe/progress.md`）；向上查找不越过 `$HOME`。
4. 都没有就静默。

**输出**
- stdout 要么输出一个纯 ASCII 的 JSON（非 ASCII 字符用 `\u` 转义），要么什么都不输出。
- 诊断写到设备状态目录里的日志，并且只在 Vibe 工程出错时写。

**提示行**（systemMessage）
- startup 时输出一行提示，用来区分"hook 没跑"和"一切正常"（AGENTS.md 规则 14）。
- 其他情况只在出问题时提示：记忆根冲突；记忆根在会话工作目录之外、写 `.vibe` 需要权限；同步冲突或同步服务未运行；hook 未被信任（见上）。
- 不做"CLAUDE.md 遮蔽 AGENTS.md"的提示——Codex 原生读取 `AGENTS.md`，不存在这个问题，Claude 版这段内容整条删除。

**失败放行**
- 非 0 退出、超时、解释器缺失都不影响会话，只是这次没有注入；`timeout` 设为 3 秒。未信任 hook 的情况同样是静默不运行——这一点比 Claude 版的"失败放行"多一种触发方式，而且没有任何交互提示，必须在 README 与安装提示里让它可见，否则违反日志三性的"可达"（已落实：`manage-plugin.mjs install` 的提示语、`workbench doctor` 的 `hook_trust` 检查，见上）。
- 不设环境变量开关。排障手段 TODO(verify)：Claude Code 的 `--bare`/`--safe-mode` 是否在 Codex 上有对等开关未核实，不发明名称。

## 9 Vibe Task 与 Workbench：复用与必改项

复用对象是 Claude Code 版的 runtime（已验证 `codex`/`CODEX` 在 `runtime/`、`shared/`、`scripts/` 中出现 0 次，规格 §3 R-10）。

### 9.1 状态根与 daemon：已裁决为隔离，已实施（不是开放决策）

Claude 版本节原把"状态根与 daemon 是否与 Codex 共享"列为一个待用户决定的开放选项（推荐共享）。Codex 侧的实际结果与这个框架相反：规格 P-03 已裁决两宿主状态根彼此隔离，不做跨宿主续做 Task 的工作。Codex 版的状态根独立为 `${CODEX_HOME:-~/.codex}/vibe-worklog`（`runtime/workbench/device-state.ts` 的 `stateHome()`，D-02），launchd/schtasks 服务 label 为 `com.vibe-coding.codex.syncd`（`runtime/workbench/service.ts`）。两个插件各自维护自己的状态根、daemon 副本和回执 owner；`workbench doctor` 只读检查另一宿主的状态根，发现同一工程重复绑定时告警，不自动处理（规格 §7.2）。不恢复 Codex 0.3.1 的 `control.ts`/`daemon.ts`。这不是本文件的开放决策，是已执行并验证的事实（P2 实际结果）。

### 9.2 runtime 七处适配（P2 已完成）

| 文件 | 改动 |
|---|---|
| `runtime/workbench/device-state.ts` | `stateHome()` 默认基址从 `CLAUDE_CONFIG_DIR \|\| ~/.claude` 改为 `CODEX_HOME \|\| ~/.codex`；目录名 `vibe-worklog` 不变；`VIBE_STATE_HOME` 覆盖语义不变 |
| `runtime/workbench/service.ts` | `MACOS_SERVICE_LABEL` 改为 `com.vibe-coding.codex.syncd`；`WINDOWS_TASK_NAME` 同步改名；归属检查比对新 label，不 bootout 他人服务的逻辑不变 |
| `runtime/cli.ts` | help 的标题行、`VIBE_STATE_HOME` 默认值说明改为 Codex |
| `runtime/session-start.ts` | 输出契约按 Codex hook 的 stdout 约定调整；注入范围按 §8.4 裁决收窄到 `startup`/`clear`/`compact`；`agent_type` 依据不适用（见 §8） |
| `runtime/build-info.ts` | 版本号读取路径改为 `.codex-plugin/plugin.json` |
| `scripts/build.mjs` | 清单路径、产物清单 |
| 其余 `runtime/**` | 不改。Claude 版 `codex`/`CODEX` 出现 0 次，无需去宿主化 |

P2 实施期间另发现并修复 3 处不在原清单内但必须同步改的 Claude 标识：`runtime/workbench/api.ts` 的 `SERVICE_INSTALL_COMMAND`、`runtime/task.ts` 与 `runtime/task-receipt.ts` 的 `ownership`/`owner` 字面量。

`runtime/workbench/` 的文件清单与 Claude 版逐项一致（R-10）：不恢复 `control.ts`、`daemon.ts`，保留 `asset-client.ts`、`asset-manifest.ts`。`shared/team-contracts` 与 `workbench`、`plunging-opencode` 两仓逐文件哈希相同（R-11）。

### 9.3 新增能力

`project check-index`：检查需求索引的一致性，包括缺行、孤儿行、断表、重复 id。`clarify` 在完成检查时调用它。这是相对 Codex 0.3.1（净增两条命令之一，另一条是 `hook session-start`）的新增 CLI 能力，不是从 Claude 版"复用"而来——Claude 版本身也没有这项检查，是本次重建为两个宿主共同新增的能力。

### 9.4 安装与调用方式

Skill 中写 `node "<plugin root>/scripts/vibe.mjs" …`（§3.1 第 4 条）。是否随包提供 `bin/vibe` shim 并声明 `allowed-tools: Bash(vibe *)`：Claude 版列为需要实测的候选优化，本次 Codex 重建未实施（`package.json` 无 `bin` 字段，仓库无 `bin/` 目录），也未确认是否可行，TODO(verify)。

安装器（`scripts/manage-plugin.mjs`，P5 新建）不复制 Codex 0.3.1 旧三脚本（`install-plugin.mjs`/`uninstall-plugin.mjs`/`manage-plugin.mjs`）的实现，合并为一个脚本，复用已有的 `workbench service-install`/`service-uninstall` CLI 命令完成服务注册：

- `install`：`codex plugin marketplace add <插件根>` → `codex plugin add <selector> --json` → `workbench service-install` → 提示信任 hook。
- `uninstall`：`workbench service-uninstall` → `codex plugin remove <selector> --json` → `codex plugin marketplace remove <marketplace> --json`。真实 Codex CLI 验证发现 `plugin remove` 不清除 marketplace 条目，必须显式调用 `marketplace remove`，否则残留——这是相对旧三脚本纠正的一个真实缺口。
- 已知限制：hook 信任记录（`[hooks.state]`）不随卸载自动清除（需要真实鉴权的交互式信任操作校验清理效果，本轮不做 live 验证）；`manage-plugin.mjs` 不自动编辑用户 `config.toml` 清理该条目（风险超过收益），卸载提示里给出手工清理方法。

**可原样复用**（与 Claude 版相同）：`runtime/core` 的 Task 状态机、记录、证据与策略；`schemas/task.schema.json`；`task.ts` 的生命周期与摘要校验（只改 owner 和文案）；`paths.ts` 的符号链接防护；`project.ts` 的 prepare-init/apply-init 与工程模板 v7；`shared/team-contracts` 及其 SHA256SUMS 漂移守卫；Workbench 同步引擎（mirror、sync-plan、scan、conflicts、client、sse 等）；`registry.ts`；`api.ts` 的 connect、sync、resolve、disconnect；CLI 输出契约（stdout 一行 JSON，stderr 输出 `CODE: msg`，退出码 2–5）。

CLI 命令集与 Claude 版完全一致，21 条（含 `project check-index` 与 `hook session-start`，相对 Codex 0.3.1 净增两条）。

## 10 与宿主共存

| 方面 | 做法与依据 |
|---|---|
| `AGENTS.md` | Codex 原生读取 `AGENTS.md`（README 已写明："Codex 仍然会原生读取 AGENTS.md"）。不存在 Claude Code 版 `CLAUDE.md` 遮蔽 `AGENTS.md` 的共存问题，Claude 版本节对应的大段遮蔽实测内容整条删除，不需要对等记录 |
| 自动记忆 | TODO(verify)——Codex 是否有与 Claude Code 自动记忆对等的机制未确认，不发明机制名；可确认的是"工程事实只记在 .vibe"这条规则本身已在 `protocol.md` 落地 |
| Session 工作记忆 | TODO(verify)——本宿主是否提供与 AGENTS.md 规则 11 对应的工具未确认；Claude 版"本宿主不提供这个工具，与 Codex 一致"这句对照在 Codex 版文档里失去意义，已删除 |
| plan mode | 不存在（§3.1 第 1 条）。用户想要硬保证可自行用 `codex --sandbox read-only` 运行会话，这是宿主强制的只读、比 plan mode 更强，是用户自选的会话级开关，插件不依赖它、不要求它 |
| 权限模式 | `--sandbox`（`read-only`/`workspace-write`/`danger-full-access`）与 `--ask-for-approval`，不是 Claude 版的 auto/acceptEdits/plan/bypassPermissions/dontAsk 五态。v1 不加权限类 hook，结论与 Claude 版相同；但 Claude 版 §10（本文件 §11）点名的 L1/L2 机制类型是否有 Codex 对应物未确认，见 §11 |
| 原生 Task 工具与子 Agent | 统一称 Vibe Task，`protocol.md` 已落地为"与宿主原生的任务或子 Agent 机制无关"，不预设具体机制名 |
| 内置命令 | 不覆盖，拆解 Skill 取名 `decompose`。Codex 是否有同名内置命令（Claude 版避开的是 `/plan`）未确认，TODO(verify)，但命名选择本身不依赖该确认成立 |
| 其他插件 | 本插件未使用任何声称占用单槽位资源（输出风格、主 Agent、状态栏）的机制；这些槽位是否在 Codex 上存在对等物未确认，TODO(verify) |
| Skill 列表预算 | TODO(verify)——Claude 版给出具体实测数字（200K 窗口 8000、1M 窗口 30000，中日韩字符记 2）；Codex 侧对等预算与计算方式未经 live 验证（P3 doneWhen 1，本轮不做）。路由权威仍是 `protocol.md` 里的表（写死 Skill 名），描述只作辅助——这条设计原则继承自 Claude 版，不依赖具体预算数字 |
| 非 Vibe 工程 | hook 零输出（P3 静态验证：没有 `.vibe` 签名时 CLI 逻辑不产生 stdout）；常驻成本的具体 token 数未做 live 验证（同上） |
| 信任与禁用开关 | Codex 的对应机制是 hook 信任门（§8），不是 Claude 的 `--bare`/`--safe-mode`；这两个 Claude 专属开关在 Codex 上是否有对等物未确认，不发明名称，TODO(verify) |
| 卸载 | 先执行 `service-uninstall`，再 `codex plugin remove` + `codex plugin marketplace remove`（§9.4；P5 发现 `plugin remove` 不清除 marketplace 条目，必须显式调用后者）。设备状态在独立的 `${CODEX_HOME}/vibe-worklog`，不在插件自身数据目录（规格 §7.4）。hook 信任记录不随卸载自动清除，卸载提示给出手工清理方法（P5 已知限制）。`.vibe`、`AGENTS.md` 和代码都不受影响 |
| `.agents/skills` | TODO(verify)——规格与计划未涉及这项的裁决；`.agents/` 命名空间本身已被 `marketplace.json` 占用（用途不同），`.agents/skills` 是否被当作实时 Skill 根仍未确认 |

## 11 升级阶梯

Claude 版本节的 L1/L2 机制键在两个 Claude 专属 hook 类型——skill-scoped `UserPromptSubmit` hook（L1）、skill-scoped `PreToolUse` hook（L2）。Codex 侧是否存在"skill-scoped"（即绑定在单个 Skill 范围内生效）这种 hook 注册方式未经确认，TODO(verify)，因此这两个具体机制不原样移植。

Codex 自己原生就有 `PermissionRequest` hook，本身就是比 Claude 版 L2 更强的等价物（能返回 `updatedInput`、`updatedPermissions`、`message`、`interrupt`，规格 §8.6），但按 §3.2 的裁决，v1 有意不用——理由与 Claude 版相同的两条原则没有变：

- 没有新的行为模拟或评测证据支持"需要硬机制"（本轮未重跑 Claude 版 §11.2 的行为模拟，也没有对应的 Codex 版本，见 §12、§13）；
- 判据 B 要求硬机制要有证据支撑，不能仅凭"宿主提供了这个能力"就上。

**结论：v1 只上 L0**（约定 + Skill + 压缩尾注），与 Claude 版相同。若将来要加硬机制，优先评估直接使用 Codex 原生的 `PermissionRequest`（§3.2），而不是照搬 Claude 版 L1/L2 的具体 hook 类型组合——后者依赖的"skill-scoped"注册方式在 Codex 上还没有证据。

## 12 验证情况

### 12.1 Claude 侧原始验证记录（历史，不是 Codex 证据）

以下内容是 Claude Code 版设计定稿时的实测与行为模拟记录，实测对象是 Claude Code 2.1.296（CLI）与 2.1.345（桌面 App），不是 Codex。保留在此仅供追溯最初的论证过程（例如 L1/L2 为什么只是预案、为什么 v1 只上 L0）；不能当作 Codex 侧已验证的结论。

**宿主机制（实测，不调用模型）**

| 结论 | 版本 | 结果 |
|---|---|---|
| SessionStart 在 startup、resume、fork、clear 时都会触发，而且早于任何 API 调用；fork 的 source 是独立的值 | 2.1.296 | 通过 |
| 逐字相同的注入在 resume、fork 时去重；文本不同则追加；启动时缺失的会被补上 | 2.1.296 | 通过 |
| 非 Vibe 工程中 hook 零输出；常驻约 170 tokens | 2.1.296 | 通过 |
| 最终版约定注入后约 589 tokens | 2.1.296、2.1.345 | 通过 |
| 主工作树优先：仓库外的 worktree 解析到主仓库的 `.vibe` | 2.1.296、2.1.345 | 通过 |
| 签名判定：祖先目录里只有 `config.toml` 的 `.vibe` 不被认作记忆根 | 2.1.296、2.1.345 | 通过 |
| `LC_ALL=zh_CN.GBK` 下注入的约定完整、无乱码（ASCII JSON） | 2.1.296、2.1.345 | 通过 |
| `.agents/skills` 下的 Skill 不出现在 Skill 列表里 | 2.1.296、2.1.345 | 确认不加载 |
| CLAUDE.md 遮蔽 AGENTS.md；`@AGENTS.md` 能让两份都加载 | 2.1.296 | 通过 |
| hook 非 0 退出、超时、解释器缺失都不影响会话 | 2.1.296 | 通过 |
| reviewer 的 `tools` 白名单由宿主强制执行 | 2.1.296 | 通过 |
| Skill 正文中的 `${CLAUDE_PLUGIN_ROOT}` 等变量会被替换 | 2.1.296 | 通过 |
| Skill 列表预算按显示宽度计算；超出时整条清空部分描述 | 2.1.296 | 通过 |

**行为模拟（方向性证据，详见原 Claude 版 §11.2）**：有约定的一组在 11 次设计阶段对话里 0 越权，无约定的对照组 6 次里 4 次越权；样本小、非真实宿主、对话最长 5 轮，只能说明方向。

### 12.2 Codex 侧证据来源（本轮实际做法）

Codex 侧没有重新跑一遍 §12.1 式的实测清单；证据分散在以下几份文件，按阶段记录"已验证 / 环境阻塞 / 未验证"，本节不重复其内容，只作索引：

- `.vibe/docs/verification/codex-host-probe-20261215.md`：M0/P0 宿主探针，Q-A（约定注入机制）、Q-C（插件根变量）、Q-06（注入去重）的实测与保守退路裁决。
- `.vibe/docs/verification/codex-p2-runtime-20261215.md`：P2 runtime/外壳，`npm run verify` 全绿、`--help` 21 条命令、隔离 `CODEX_HOME` 下真实安装。
- `.vibe/docs/verification/codex-p3-skills-20261215.md`：P3 Skill/约定，逐文件 `diff -u` 对照 `plunging-claude` 源分支、全仓 grep 验证；live 会话验证（真实 Skill 列表、注入效果）本轮未做。
- P5 实际结果（计划文档内）：真实 Codex CLI 走完整安装/卸载命令链验证。

### 12.3 尚未验证（Codex 侧）

- Skill 列表预算、约定注入后的实际 token 数（P3 doneWhen 1、5，本轮不做 live 验证）。
- SessionStart 注入去重行为（Q-06，裁决为保守假设不去重，未证实也未证伪）。
- hook 信任门未信任状态下，交互会话里"Trust all hooks"提示的具体文案与操作路径（只确认了非交互 `exec` 的静默失败行为，M0）。
- Windows 实测（2026-12-25 已补测 Windows / Codex Desktop 0.180.0-alpha.5.1 下 SessionStart hook 的 `${PLUGIN_ROOT}` 展开与注入，见 FD-CODEX-HOOK-002；其余 Windows 项仍未验证）。
- 桌面 App（非 CLI 二进制）里的行为：TODO(verify)——Claude 版区分了 CLI 2.1.296 与桌面 App 2.1.345 两个独立实测对象；本轮 Codex 侧的实测对象是 `/Applications/ChatGPT.app` 自带的 CLI 二进制，是否存在一个行为不同的独立桌面 Codex App 未确认。
- 真机验收（P8，未开始，依赖 P7 本地环境清零）。

## 13 评测方案

Claude 版本节是一份详尽的行为评测方案（单进程驱动方式、auto/acceptEdits/default 三档模式矩阵、12 个场景、越权等指标、验收线），服务于 Claude 版自己的 L1/L2 升级判断。

Codex 侧是否要重新跑一遍同等的评测矩阵是开放项 Q-02（规格 §10.3、计划条件条目 C1），本轮未裁决、未执行。**不能默认继承 Claude 侧 §12.1 的评测与模拟结论**——宿主不同，系统提示与默认行为偏置都不同，Claude 侧"设计阶段 0 越权"的结论不能背书 Codex。

若将来裁决要做，场景设计可以参考 Claude 版原始的 12 项列表（澄清阶段的补充/纠正/"继续"序列、阶段完成后的"好"、bug 旁白、设计中途的小改动、压缩后"继续"、strict 审查全流程、长会话漂移等），但驱动方式一节（`--input-format stream-json`、`--permission-mode`、`claude plugin eval` 的已知坑）全部是 Claude CLI 专属参数，需要先确认 Codex CLI 的对等驱动方式（`codex exec` 的非交互参数、是否有等价的 eval 工具）才能复用。本轮未做这项确认，TODO(verify)。

## 14 历史决策记录

Claude 版本节原是"待用户决定"的开放问题列表，写于实现之前。以下是这些问题在 Codex 重建过程中的实际结果，不是仍待决定的开放项（除非特别标注）：

1. **状态根与 daemon**：已裁决为隔离（P-03），已实施，见 §9.1。不是开放决策。
2. **实现基线**：已执行。从 `origin/plunging-claude`（`d78e9bb`）切出 `plunging-codex` 分支（P1，force-push，用户单独授权），替换外壳为 `.codex-plugin/`、`hooks.json`（插件根目录）、`context/`、5 个 Skill、`skills/implement/references/reviewer-contract.md`（不是 `agents/reviewer.md`）。**分支 `AGENTS.md` 的改写仍需用户批准，是本条目（P6）唯一未解决的阻塞项**。
3. **评测用的模型凭证**：归入 Q-02/条件条目 C1，是否需要未裁决。
4. **"插件禁用即停止同步"（WB-12）**：TODO(verify)——规格与计划未见对应裁决记录，是否沿用 Claude 版推荐方案（以 disconnect 和 `service-uninstall` 为准）未经确认。
5. **启用范围**（用户级 vs 按工程）：TODO(verify)——规格与计划未提及，沿用 Claude 版推荐（用户级）需要用户确认。
6. **v1 范围**：复盘和分支审查是否进入 v1，未见裁决记录，TODO(verify)。有意放弃的部分（沿用 Claude 版判断，机制名是否有 Codex 对应物见本文件各处 TODO(verify)）：Session 工作记忆工具；会话模式切换命令；工程规格专员子 Agent 及其远程只读调查；导览、调研、UI、论文、讲解、简报、Skill 编写。
7. **clarify 兼任基线记录**：已采纳 Claude 版推荐，已在 Skill 正文落地（§7："用户只要求记录、冻结或 supersede 时，直接落盘"）。
8. **`.agents/skills`**：TODO(verify)——未见裁决记录，见 §10。
9. **`.vibe` 是否允许入 git**：TODO(verify)——未见裁决记录；AGENTS.md 规则 9 约束了工程记忆根必须唯一、跨子仓库与 worktree 共用，但未直接回答是否入 git。
10. **L1 是否进 v1**：已回答，见 §11——不是"是否进 v1"，而是"换成了什么"：L1/L2 的具体 hook 类型本身未被原样移植，候选硬机制改为 Codex 原生的 `PermissionRequest`，且仍未启用。

## 15 落地顺序

Claude 版本节是面向尚未实现的设计稿写的落地步骤（裁决待定项 → 宿主外壳 → 运行时改造 → 冒烟 → 评测 → 共存与平台 → 文档）。Codex 侧的实际落地顺序和结果记录在 `.vibe/docs/plans/codex-plugin-rebuild-from-claude.md` 的 P0–P8（以及条件条目 C1、C2），每个已完成条目都有"实际结果"小节，不在本文件重复。

当前状态（2026-12-15）：P0–P5 已完成；P6（测试矩阵与文档，本文件所属条目）进行中；P7（本地环境清零）与 P8（真机验收）未开始，均为不可逆或需要真实鉴权的操作，需用户单独授权。

## 附录 A 方案比较

> 以下内容记录的是 Claude Code 版设计定稿前的方案比较，评分针对 Claude 宿主机制，不是 Codex 的决策记录；保留在此供追溯最初的设计论证。

三个独立方案由三个视角各自打分（满分 10）：

| 方案 | 要点 | A 目的 | B 优雅 | C 不侵入 |
|---|---|---|---|---|
| D1 指令优先 | 1 个 SessionStart hook、约定约 2.5K 字、5 个 Skill、只读 reviewer、复用 CLI | 6.5 | 8.5 | 8 |
| D2 贴合原生 | D1 加 PreCompact、PostToolUse 索引检查、7 个 Skill | 7 | 7.5 | 7 |
| D3 确定性守卫 | 用户话语闩锁、PreToolUse deny/ask、9 个 Skill | 7.5 | 3.5 | 4.5 |

本方案以 D1 为底，并做了这些调整：嫁接 D2 的启动提示行与压缩尾注；采纳行为红队的修订（附录 B）；删去 PreCompact；把 D3 唯一可取的性质改为 L2 预案（Codex 侧见 §11，改为评估原生 `PermissionRequest`）。

## 附录 B 红队发现与处理

> 以下内容记录的是 Claude Code 版设计定稿前的红队过程，发现与处理都针对 Claude 宿主机制，不是 Codex 侧重新做过一遍同等的红队。

| # | 发现 | 处理 |
|---|---|---|
| F1 | 约定用清单对抗原生行动偏置，没有借用原生的"范围"概念 | §3 改写为"设计阶段的请求范围" |
| F2 | 模型可在回复末尾自问"要实现吗"，借用户的"好"制造授权 | 只在阶段完成时提一个单选项是非问句；设计中途不问 |
| F3 | strict 的小改动绕过 implement；Task 建立条件缺两条 | 实施行注明 strict 必调；implement 写全 Task 建立条件 |
| F4 | 原生自动记忆成为平行的项目记忆 | "工程事实只记在 .vibe" |
| F5 | L1 用短确认词表，形状不对 | 改为 skill-scoped 的每轮指针行（Codex 侧该机制未移植，见 §11） |
| F6 | 评测缺 auto 模式；逐轮 resume 高估遵守率 | 矩阵加入 auto；单进程 stream-json（Codex 侧对等驱动方式未确认，见 §13） |
| F7 | 阶段判定对每个请求都生效；宣告流于仪式 | 只在没有阶段时推断；只说明自行推断的设计阶段 |
| F8 | 设计阶段的禁写范围漏掉仓库文档，"只写"又误伤记忆写入 | 统一按 `.vibe/` 内外判定 |
| F9 | 约定与 clarify 对"机制泄漏"的说法冲突 | 约定改称"设计输入"，交给 clarify 检验 |
| F10 | 新会话说"继续"后会话仍无阶段 | 按 progress 提出事项与阶段，确认一句 |
| F11 | 同意规则在 7 处重复，用户明说后仍多问一轮 | 收为一处；用户明说即同意 |
| F12 | 尾注的"确认"与原生"压缩后不再提问"冲突 | 改写尾注 |
| F13 | "Task"与原生 Task 工具撞名 | 统一称 Vibe Task |
| F14 | spec、decompose 的描述暗示固定前置 | 改写描述；首行补无 `.vibe` 时的规则 |
| F15 | L2 的判定会拦到计划文件与后台记忆写入 | 判定改为"记忆根内且不在 .vibe/ 下"，只在 acceptEdits、auto 下生效（Codex 侧该机制未移植，见 §11） |
| F16 | 索引检查并非复用现有 CLI | 标为新增 CLI 能力（Codex 侧见 §9.3） |
| F17 | clarify 兼任基线记录，缺少合并证据 | 已采纳（§14 第 7 点） |

## 附录 C 宿主红队与复用审计的阻断项

> 以下内容记录的是 Claude Code 版的复用审计阻断项；Codex 侧对应的阻断项与处理记录在规格文档的 §7（失败行为与兼容性）与 §8（宿主能力实测结论），不在本附录重复。

| 阻断项（Claude 版） | 处理（Claude 版） | Codex 侧对应 |
|---|---|---|
| Python hook 在中文 Windows 上会静默注入乱码；没装 Xcode 命令行工具的 Mac 上会弹出安装对话框 | 只保留 Node 一种运行时，用单条 shell 命令字符串调用，输出 ASCII JSON | 同样只用 Node，结论继承，见 §8 |
| 祖先目录或 `$HOME` 下无关的 `.vibe` 会被误判；仓库外的 worktree 静默失效 | 签名判定、主工作树优先、共用一个解析器 | 解析器未改动，继承，见 §8 |
| `CLAUDE_PLUGIN_DATA` 会在卸载时默认删除 | 状态根改到宿主中立目录 | Codex 版状态根本来就独立于插件自身数据目录，见 §9.1、§10 |
| reviewer 输出不符合 `apply-review` 的契约 | 契约对齐，并加包测试 | 契约逐字保留，见 §6 |
| 分支基线与 AGENTS.md 都不对 | 待用户决定 | 已执行分支重置（P1）；AGENTS.md 改写仍待批准，见 §14 第 2 点 |
| 门控、状态根、回执 owner、崩溃循环、服务接管、隐式拉起 daemon、指纹互换 | 见 Claude 版 §8.2 第 1–8 项 | 对应改动见 §9.2 runtime 七处适配表；相关框架缺陷已登记（如 `compareVersions` 当前无生产调用方，规格 §5.6） |
