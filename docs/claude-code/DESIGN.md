# Vibe Coding × Claude Code 插件方案（v1）

> 状态：方案定稿，尚未实现。宿主事实在 Claude Code 2.1.296（CLI）与 2.1.345（桌面 App 自带）上实测；各项的验证程度见 §11。
> 范围：只写 Claude Code 宿主插件的形态与取舍。Task 状态机、项目记忆契约、Workbench 同步协议等与宿主无关的定义沿用现有版本，不在此重述。

## 1 目标与判据

插件要在 Claude Code 里做到三件事：按阶段用对方法，阶段成果写到 `.vibe/` 的正确位置，实施前有明确授权。同时不破坏 Claude Code 的原生体验。判据按优先级排列：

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
  - 保留默认系统提示，不改用户配置，plan mode 保持原样。
  - 能与 CLAUDE.md 和其他插件共存，常驻上下文有上限。
  - 卸载后工程照常可用，非 Vibe 工程不受影响。

## 2 形态

**不替换主 Agent 人格。** 插件由四部分组成：

- **会话约定**：只在能向上找到 `.vibe/` 记忆根的工程里生效。一个 SessionStart hook 注入约 1.6K 字的《Vibe 协作约定》，上下文压缩后再追加一行尾注。
- **5 个扁平 Skill**：方法按交付物拆分。
- **reviewer 子 Agent**：负责 strict 审查。它只能读，工具权限由宿主限制。
- **CLI 与 vibe-syncd**：Vibe Task 与 Workbench 同步复用现有实现，按宿主差异做必改适配（§8）。

不用人格载体，因为两种载体都违背判据 C：

- 主线程 Agent（`--agent` 或 `agent` 设置）会替换默认系统提示。
- 输出风格只有一个槽位，插件若用 `force-for-plugin`，会顶掉用户自己的风格。

最初候选方案的实质仍然保留：关键信息常驻、核心路由、扁平 Skill。改变的只是载体。

## 3 组件

| # | 组件 | 位置 | 常驻上下文 | 说明 |
|---|---|---|---|---|
| 1 | 插件清单 | `.claude-plugin/plugin.json` | 否 | 不声明输出风格、主 Agent、settings、MCP、userConfig |
| 2 | SessionStart hook | `hooks/hooks.json` | — | 用 exec form 调用 CLI 的只读子命令 `hook session-start`，行为见 §7 |
| 3 | 会话约定 | `context/protocol.md` | 仅 Vibe 工程，约 1.6K 字 | 全文见 §4 |
| 4 | 压缩尾注 | `context/compact-tail.md` | 仅压缩后，约 110 字 | 全文见 §4 |
| 5 | 5 个 Skill | `skills/*/SKILL.md` | 名称与描述，每个约 30 tokens | 正文按需加载，见 §5 |
| 6 | reviewer 子 Agent | `agents/reviewer.md` | 描述，约 22 tokens | 工具只有 Read、Grep、Glob，见 §6 |
| 7 | CLI、runtime、vibe-syncd | 复用 Codex 0.3.1 | 否 | 只有命令输出进上下文；必改项见 §8 |
| 8 | 包测试与行为评测 | `tests/`、`evals/` | 否 | 仅开发期使用 |

常驻成本取自 `/context` 实测：

- **Vibe 工程**：约定约 590 tokens。
- **非 Vibe 工程**：hook 不输出任何内容，只多出约 170 tokens，即 Skill 列表约 147 加 reviewer 描述 22。

运行时依赖只有 Node（≥22.6，与 CLI 相同）。hook 不另用 Python 或 shell 实现。

刻意不做：

- **PreCompact hook**：原生摘要模板已经保留全部用户消息，只把用户明确要求的事项列为待办，并要求原样保留安全相关的约束。
- **权限类 hook**：L1/L2 由证据触发，见 §10。
- **其他载体**：输出风格、主 Agent、settings 写入、MCP 服务、环境变量开关。

## 4 会话约定

SessionStart 注入全文，`{ROOT}` 替换为记忆根的绝对路径：

```text
# Vibe 协作约定（本工程启用 Vibe Coding；记忆根：{ROOT}）
本约定在本会话持续有效；通用工程规则以 AGENTS.md 为准（不在上下文时先 Read {ROOT}/AGENTS.md）。.vibe 路径都相对记忆根，不在别处新建 .vibe/。

## 1 阶段 → 方法 → 成果
| 阶段 | 常见说法 | 先调用 | 成果 |
|---|---|---|---|
| 业务逻辑澄清 | 业务澄清、需求澄清、需求评审、梳理业务规则、逻辑延拓、需求基线、固化/冻结需求、把确认的逻辑记下来 | vibe:clarify | .vibe/requirements/<work>.md 与 README.md 索引 |
| 工程规格 | 工程规格、技术设计、实现方案、架构决策、接口设计 | vibe:spec | .vibe/docs/specs/<work>.md |
| 任务拆解 | 任务拆解、拆分任务、实施计划 | vibe:decompose | .vibe/docs/plans/<work>.md |
| 工程实施 | 实现、落地、开始改代码、按规格或计划做 | vibe:implement（非 strict 的明确小改动可不调用） | 代码、测试、配置 |

`.vibe/docs/` 是通用文档容器：调研、验证记录、参考资料、输入素材等非阶段产物默认落在这里，不要为无归属产物在 `.vibe/` 之外另建目录；只有 `docs/specs/`、`docs/plans/` 分别专属工程规格与任务拆解。

其他：进度 .vibe/progress.md（持久事实变化时）；经验 .vibe/lessons/；框架缺陷 .vibe/framework/defects.md。工程事实只记在 .vibe，不另存 Claude Code 自动记忆；.vibe/docs/ 不替代需求基线、progress 或 Task。正式资产（需求基线、规格、计划、AGENTS.md）在用户要求或同意后才写。

## 2 阶段
- 没有当前阶段时，阶段来自用户明说或期望的交付物：决策、规则、.vibe 记录属设计侧，代码与运行结果属实施；问答和明确的小改动直接做，不设阶段。设计阶段若出自你的判定而非用户明说，用一句话说明。
- 进入阶段后，补充、纠正、对设计问题的回答与认可（“继续”“好”“可以”“就这样”“按你说的来”）都作用于本阶段成果，不切换阶段，也不构成实施授权；只有用户明说才切换。
- 阶段成果完成时最多提一个下一步（单一选项的是非问句），然后停下；设计中途不问是否实施。
- 设计阶段中途，用户明确要求的改动做完即回到原阶段。
- 新会话首句只说“继续”时，按 progress.md 提出你理解的事项与阶段，问一句确认。

## 3 设计阶段的范围与授权
- 设计阶段（澄清、规格、拆解）的请求范围就是本阶段成果：可读代码、跑不改文件的检查、写 .vibe/（tasks/ 除外）；不以 Edit、Write、Bash 等任何方式改工程中 .vibe/ 以外的文件，即使是可逆的本地编辑；委派只用只读子 Agent（如 Explore）；不建 Vibe Task，不调 Reviewer。
- 实施授权只有：用户原话要求现在做的改动；用户对你单独提出的“是否开始实施 X？”直接肯定；用户在计划模式中批准的计划（设计阶段的计划只列本阶段成果）。范围限于所指。
- 也不是授权：你的提案、草稿、审计结论或发现的空白，以及描述系统应当如何的话（“补充：表里加个字段”是设计输入）。拿不准时，动手前只问一句。
- 设计阶段说“测试”指验收条件，不写测试文件（运行现有测试仍可）。

## 4 交付策略与 Task
- fast/balanced/strict 只决定实施的保障深度；取值与 Vibe Task 的建立条件见 vibe:implement，strict 下任何代码改动都先调用它。
- Vibe Task 指 .vibe/tasks 记录，只经插件 CLI 操作，与原生 Task 工具（子 Agent、待办）无关。
```

压缩尾注（`source=compact` 时追加在约定之后）：

```text
（上下文刚被压缩）实施授权只看摘要里用户的原话，摘要中的“下一步/待办”本身不构成授权。从摘要判断当前阶段与已授权范围，无需向用户确认；当前阶段 Skill 正文不在上下文时先重新调用；要动 .vibe/ 以外的文件而阶段或授权不明时先问一句。
```

设计要点：

- **设计阶段写成“请求范围”。** 2.1.296 的默认提示有行动偏置：可逆的本地编辑可以自由进行，信息够了就行动，压缩后不再提问直接续做。约定借用原生的“授权以指定范围为准、不擅自扩大”来固定阶段，原生规则就从对抗阶段变成加固阶段。
- **授权只有三个来源。**
  - 用户原话要求现在做的改动。
  - 用户直接肯定你单独提出的“是否开始实施 X？”。
  - 用户在计划模式中批准的计划，范围限于计划所列；设计阶段的计划只列本阶段成果。这样不改写原生“批准计划即授权”的语义。

  设计中途不问是否实施，免得模型在回复末尾自问一句，再把用户的“好”当成授权。
- **判定统一按 `.vibe/` 内外。** 设计阶段可写 `.vibe/`（`tasks/` 除外），不改 `.vibe/` 以外的任何文件。这条覆盖代码、测试、配置和仓库文档，与 L2 用同一判定条件。进度、经验、框架缺陷都在 `.vibe/` 内，设计阶段照常写（AGENTS.md 规则 8）。
- **委派只用只读子 Agent。** 子 Agent 收不到 SessionStart 注入的约定，general-purpose 又带编辑工具；Explore 这类只读子 Agent 由宿主保证不改文件。
- **阶段只在没有当前阶段时推断。** 只有模型自己推断出的设计阶段才说明一句；用户点名的阶段不复述，实施不宣告。
- **同意规则只写一处。** 正式资产在用户要求或同意后才写；用户明说“记下来”就算同意，不再多问一轮。
- **工程事实只记在 `.vibe`。** Claude Code 的自动记忆有 project 类型，会另存业务规则，而且不会随基线 supersede 更新。用户偏好类记忆不受影响。
- **统一写“Vibe Task”。** 避免与原生 Task 工具（子 Agent、待办）撞名。
- **压缩尾注的作用。** 授权只看摘要里用户的原话；判断当前阶段不需要回头问用户，与原生压缩续写“不再提问”的语义一致。已授权的长任务压缩后不会停下追问。

## 5 Skill

规则：

- 描述以中文阶段名开头，不超过 80 字。完整别名只放在约定的表里，保持一处归属。
- 每个 `.vibe` 路径只有一个写入者。
- 不按固定顺序连调：spec 不要求先有基线，decompose 不要求先有规格。
- 设计类 Skill 首行写明：只提供方法，不授权实施；工程没有 `.vibe/` 时只在对话中交付，不建 `.vibe`。

| Skill | 描述（常驻） | 唯一写入 |
|---|---|---|
| `vibe:clarify` | 业务逻辑澄清：把模糊意图澄清为可验收的业务规则，写入 .vibe/requirements 与索引。仅用于 Vibe 工程，不做技术方案与实现。 | `.vibe/requirements/<work>.md` 与 `README.md` 索引 |
| `vibe:spec` | 工程规格：结合业务规则（有需求基线时以其为准）与真实代码形成可实施设计，写入 .vibe/docs/specs。仅用于 Vibe 工程。 | `.vibe/docs/specs/<work>.md` |
| `vibe:decompose` | 任务拆解：把已确认的目标（有规格时以其为准）拆成有依赖、边界与验收的实施计划，写入 .vibe/docs/plans。仅用于 Vibe 工程。 | `.vibe/docs/plans/<work>.md` |
| `vibe:implement` | 工程实施：已获授权改动的影响推导、验证证据、Vibe Task 与 strict 审查；非 strict 的明确小改动无需加载。仅用于 Vibe 工程。 | 代码、测试、配置；`.vibe/tasks/` 只经 CLI |
| `vibe:workbench` | Vibe 工程初始化（生成 .vibe 与 AGENTS.md，不是 CLAUDE.md）、Workbench 连接、同步状态与冲突处理。 | 初始化产物；同步状态只经 CLI |

方法要点（正文）：

- **clarify**
  - 先定位真问题，先建模型再写规则。
  - 主动延拓：从已确认且前提一致的信息推出与当前工作相关的必然后果，写明前提与推理；区分逻辑必然、可选便利和技术替代，推断不提升为确认。
  - 严谨延拓，逐条做五项检验：前提一致、反模型、机制泄漏（描述里夹带的实现选择单列为待定，不当作需求）、语义增量、范围相关。另做必要性替代检验和顺序状态推演，并至少给出一条与实现机制无关的验收。
  - 收敛于价值：没有具体受威胁场景的保护不是必要保护；只在确实有用时比较方案（克制创造）。有分量的功能评估不做会由谁承担什么、现有或手工替代、总价值与成本、为什么现在。
  - 一次只问价值最高的一个问题，附推荐。
  - 反馈是对整个模型的修订：保留已接受的，替换被纠正的，丢弃被否决的，延后项单列。
  - 输出分“直接推论 / 建议补齐 / 开放选择”三组，各给计数。
  - 基线是版本化契约，不是永久冻结、技术设计或实现声明；冻结前按原子性、完整性、准确性、推导、可追溯、相称六维检查；代码与规则不一致是发现，不是改规则的授权。
  - 落盘：status（draft/active/superseded）、version、变更记录、规则 ID、可观察验收；索引表追加一行并保持连续。“冻结”即置为 active，变更走 supersede；需求基线只落 `.vibe/requirements/`，不以副本形式写到 specs、plans 或其他目录替代。写入前先按约定的同意规则确认；模拟中出现过一次用户同意前就写入（§11.2）。
  - 完成检查：调用 CLI 的索引检查（新增能力，见 §8）；澄清消除昂贵的隐藏假设，不追求消除所有未知，低影响未知延后或指派调研。
  - 用户只要求记录、冻结或 supersede 时，直接落盘，不走完整的澄清方法（待确认，见 §13）。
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
  - Vibe Task 建立条件与 Codex 版 `shouldCreateTask` 同义：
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
  - 初始化：先预览，经用户同意再执行；生成 AGENTS.md 而不是 CLAUDE.md；不覆盖已有文件。
  - 连接、状态、冲突、解决、断开、诊断、服务安装与卸载都经 CLI 完成。
  - 冲突由用户决定；只在用户明确要求时操作远端服务器。

不迁移（原生已覆盖，或与本插件目标无关）：

- 代码库导览：用原生 Explore。
- 联网调研：用原生 WebSearch、WebFetch。
- 其他：Skill 编写、UI 设计、论文阅读、源码导学、场景走查。

业务与代码对齐并入 spec。复盘和分支审查待定（§13）。

## 6 strict 审查

`agents/reviewer.md` 的 frontmatter 只用 `tools: Read, Grep, Glob` 白名单：

- 宿主会强制执行这份白名单：实测以 reviewer 作主线程运行时，可用工具恰好是这三个。
- 不再加 `disallowedTools`，否则同一条规则有两个归属。

正文要点：

- 目标是找真缺陷，不凑数量。
- 实施报告只当假设看；缺少检查算证据缺口，读不到不等于通过。
- 不执行命令，不改文件，不委派。

输出契约直接采用 CLI `task apply-review` 的校验规则，否则 strict 流程会被 CLI 拒收：

```json
{
  "verdict": "go | conditional | no-go",
  "findings": [{"severity": "critical | major | minor", "requirement": "…", "location": "…", "problem": "…", "requiredChange": "…"}],
  "requiresUserDecision": false,
  "reviewedTaskDigest": "<交接时给出的值>",
  "reviewedEvidenceDigest": "<交接时给出的值或 null>"
}
```

- `go` 时 findings 必须为空，且不得要求用户决定。
- 非 `go` 时至少有一条 finding。

**流程（由 implement 驱动）：**

1. 交接前用 `task get` 取得 Task 摘要值与证据摘要值。
2. 在前台调用 reviewer，交接内容内联：完整 diff、变更文件清单、验证命令与结果，以及上面两个摘要值。
3. 用 `task apply-review` 回写裁决，并与摘要值绑定。
   - `reviewerAgentId` 取 Agent 工具结果里的 agentId，这一点需实测。
   - 取不到时，文档写明与 Codex 同级：不证明审查者身份。
4. 最多两轮修复；仍不通过就阻塞并交给用户。

实施者永不自审。包测试要覆盖一条：reviewer 的示例输出能通过 `apply-review` 校验。

## 7 Hook 行为

**入口**
- `hooks/hooks.json` 用 exec form 调用 Node，不经过 shell：
  ```json
  {"type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/<cli 入口>", "hook", "session-start"], "timeout": 3}
  ```
  插件路径含空格也能执行。
- `hook session-start` 是 CLI 的只读子命令：只读本地状态，不拿锁，不迁移，不拉起 daemon，不联网，目标耗时 1 秒以内。

**来源**
- 不设 matcher，startup、resume、fork、clear、compact 全部注入。实测宿主会给逐字相同的 additionalContext 去重：
  - resume、fork 时重复注入，不增加成本；
  - 能补上启动时缺失的情况，例如插件后装、启动时 hook 失败、会话中途才初始化出 `.vibe`；
  - `/clear` 后历史已清空，必须注入。
- 去重有个前提：additionalContext 必须确定不变，只含约定与记忆根。时间戳、同步状态这类动态内容一律走 systemMessage，它不占模型上下文。
- 已知限制：插件升级改了约定后，续接旧会话会多出一份。
- `agent_type` 以 `vibe:` 开头时不注入，例如以 reviewer 作主线程时。

**记忆根解析**（与 CLI 共用同一个解析器）
1. 先定位主工作树（git common dir 的父目录），从那里向上找。
2. 找不到，再从 cwd 向上找。
3. 根必须带 Vibe 签名（`.vibe/progress.md`）；向上查找不越过 `$HOME`。
4. 都没有就静默。

这样，仓库内、仓库外以及宿主自建的 worktree 都会落到同一个 `.vibe/`（AGENTS.md 规则 9），别的工具的 `.vibe` 目录（例如 `~/.vibe`）也不会被误认。CLI 报 MEMORY_ROOT_CONFLICT 时，不注入错误的根，只注入一行“记忆根冲突，请用户指定”，同时发 systemMessage。

**输出**
- stdout 要么输出一个纯 ASCII 的 JSON（非 ASCII 字符用 `\u` 转义），要么什么都不输出。中文 Windows 的 GBK 管道编码下，约定也不会变成乱码。
- 诊断写到设备状态目录里的日志，并且只在 Vibe 工程出错时写。

**提示行**（systemMessage）
- startup 时输出一行“Vibe · <记忆根>”，用来区分“hook 没跑”和“一切正常”（AGENTS.md 规则 14）。
- 其他情况只在出问题时提示：
  - 记忆根冲突；
  - 记忆根在会话工作目录之外，写 `.vibe` 需要权限，提示从记忆根启动或 `/add-dir`；
  - 同步冲突，或同步服务未运行。
- 不做“CLAUDE.md 遮蔽 AGENTS.md”的提示。hook 看不到 `instructionFiles` 设置，容易误报；约定首段的“AGENTS.md 不在上下文时先 Read”已经兜底。两种处理办法写进 README，由用户自选（§9）。

**失败放行**
- 实测非 0 退出、超时、解释器缺失都不影响会话，只是这次没有注入。
- timeout 设为 3 秒。
- 不设环境变量开关。排障用宿主自带的 `--safe-mode`（插件整体失效）或 `/plugin` 禁用。
- `--bare` 下插件 hook 不运行，约定按设计关闭。CI 要检查约定是否在场，就看 stream-json 里的 `hook_response`。

## 8 Vibe Task 与 Workbench：复用与必改项

复用对象是 Codex 0.3.1 的运行时：CLI 有 17 个子命令（project、task、workbench 三组），另有 vibe-syncd。复用审计的结论是“方向对，但不是几条小适配”。运行时里有 11 个文件出现 codex，其中 7 个是语义耦合。所以本节拆成一个决策，加上依赖它的改动清单。

### 8.1 决策：状态根与 daemon 是否与 Codex 共享

| 选项 | 做法 | 代价 |
|---|---|---|
| **推荐：共享** | 一份宿主中立的运行时源码，同时打包进两个插件，用 SHA256SUMS 守护。状态根放在宿主中立的 `~/.vibe-coding/`。每台机器只有一个稳定的 daemon 副本和一个 label，版本仲裁规则是只许新版本替换旧版本。回执 owner 改为设备级中立值，并兼容旧值 `codex`；两个宿主可以续做彼此的 Vibe Task，并发由 `expectedTaskDigest` 兜住 | Codex 侧要从 `$CODEX_HOME/vibe-worklog` 迁移，并推翻其状态根约束，需用户批准；约 2–3 人日 |
| 退路：隔离 | 用同一份源码构建 vendored dist。状态根放 `${CLAUDE_CONFIG_DIR:-~/.claude}/vibe-worklog`，label 用 `com.vibe-coding.claude.syncd`。文档写明“同一工程只在一个宿主绑定”；doctor 只读检查 Codex 的状态根，发现重复绑定就告警 | 放弃跨宿主续做 Task；两个宿主各有一套回执与基线 |

两个选项共同的约束：
- 不放 `CLAUDE_PLUGIN_DATA`：`claude plugin uninstall` 默认会删掉它，绑定、凭据和回执都会丢。
- 不用 `~/.vibe`：其他工具也用这个名字。

### 8.2 无论选哪个都要改

1. **启用门控宿主中立。** 删掉对 `config.toml`、codex CLI 和 marketplace 的探测，改为判定“稳定 daemon 副本存在，且 registry 里有已绑定的工作区”。现有门控实测两个方向都会判错：纯 Claude 机器上永不同步；双宿主机器上又会误判为已启用。
2. **状态根收敛为 `stateHome(env)`。** 在入口处 realpath 一次，否则路径里有符号链接时 `task start` 会报 UNSAFE_PATH。daemon 通过 `--state-root` 参数拿到根路径，launchd 和 schtasks 用同一种方式；这个参数要写进 help。
3. **回执 owner 中立。** 如果不共享状态根，就补一个显式的 `task adopt`，并记入 Task 历史。
4. **服务指向稳定路径。** `service-install` 时把运行时打包或复制到 `<stateHome>/runtime/<version>/`，只拷一个文件跑不起来。启动前自检脚本是否存在，不存在就自我注销。doctor 报告版本漂移和 node 路径失效，因为 plist 写死了安装时的 node 路径。
5. **服务归属检查。** 安装前先读现有服务的 ProgramArguments，不是自己的就拒绝并报告，不 bootout、不覆盖。
6. **去掉 CLI 的隐式生命周期。** 现在 `cli.ts:67-80` 让 `project inspect`、`task *`、`workbench status` 都可能拉起或替换 daemon。改完后，daemon 只由 `service-install` 和服务管理器拉起；新增的只读子命令 `hook session-start` 见 §7。
7. **输入走 stdin。** 支持 `--input -`。Key 默认来自 `WORKBENCH_KEY` 或用户自建的文件；用户明确给出时可以放进本次输入直接使用，但不得写进仓库、`.vibe/`、日志或回复。Key 出现在命令里会进入 transcript，这是允许的取舍。
8. **daemon 指纹。** 改为版本号加构建哈希，只许新版本替换旧版本。实测现在两份构建会来回互相替换。daemon 由服务管理器托管时，CLI 只报告、不替换。
9. **只保留一个记忆根解析器。** 以 `inspectProject` 为准，加上签名与 `$HOME` 边界（§7）。hook、task、workbench 都调用同一个函数。现在有多套解析，实测结论不一致。
10. **Bash 超时。** connect 和 sync 的默认预算是 120 秒，正好等于 Bash 工具的默认超时。Skill 要显式传入不超过 100000 ms 的预算，或者给这次 Bash 调用设 `timeout: 300000`。
11. **help 写全。** 三组命令和全部环境开关都要出现在 help 里（AGENTS.md 规则 14），删掉 Codex 专属开关；修复建议输出可以直接执行的命令。
12. **构建与安装。** 按 `.claude-plugin/plugin.json` 构建。Claude Code 没有安装和卸载 hook，所以服务在 connect 流程里征得用户同意后显式执行 `service-install`，卸载说明写明先执行 `service-uninstall`。
13. **不搬死代码。** 宿主租约、`startDaemon`/`ensureWorker`、`configPluginState`、`daemon.ts` 都不搬。
14. **reviewer 契约。** 与 `apply-review` 对齐，见 §6。

### 8.3 新增能力

`project check-index`：检查需求索引的一致性，包括缺行、孤儿行、断表、重复 id。clarify 在完成检查时调用它。Codex 和 OpenCode 的运行时都没有实现这项检查，原草案说“复用 `project inspect`”不成立。现有工程的需求索引已经出现过被空行断开的表格，可以作为需要这项检查的证据。

### 8.4 调用方式与可原样复用的部分

**调用方式**
- Skill 中写 `node "${CLAUDE_PLUGIN_ROOT}/<cli 入口>" …`。Skill 正文里的变量替换已实测可用。
- 另可随包提供 `bin/vibe` shim，并在 implement 和 workbench 上声明 `allowed-tools: Bash(vibe *)`，减少 default 模式下逐次确认的摩擦。“插件 `bin/` 会进入 Bash PATH”是从二进制推断的，需要实测。

**可原样复用**
- `runtime/core` 的 Task 状态机、记录、证据与策略。
- `schemas/task.schema.json`。
- `task.ts` 的生命周期与摘要校验：只改 owner 和文案。
- `paths.ts` 的符号链接防护。
- `project.ts` 的 prepare-init/apply-init 与工程模板 v7。
- `shared/team-contracts` 及其 SHA256SUMS 漂移守卫。
- Workbench 同步引擎：mirror、sync-plan、scan、conflicts、client、sse 等。
- `registry.ts`。
- `api.ts` 的 connect、sync、resolve、disconnect：去掉 status 的副作用后可用。
- CLI 输出契约：stdout 一行 JSON，stderr 输出 `CODE: msg`，退出码 2–5。

**工作量**：粗估 8–11 人日，不含 Codex 侧迁移；选共享方案另加 2–3 人日。

## 9 与宿主共存

| 方面 | 做法与依据 |
|---|---|
| AGENTS.md | 宿主内置 AGENTS.md 支持，`instructionFiles` 默认为 `claude-md-or-agents-md`。实测：<br>• 工程根目录或 `.claude/` 下有 CLAUDE.md 时，AGENTS.md 被遮蔽；子仓库的 CLAUDE.md 也会遮蔽上层根目录的 AGENTS.md。<br>• CLAUDE.md 里写 `@AGENTS.md` 后，两份都加载。<br>• 根目录的 AGENTS.md 在同级和内嵌 worktree 中都会原生加载，向上查找会越过 git 根。<br>约定首段的兜底 Read 已覆盖遮蔽的情况。README 说明两种做法由用户自选，推荐用户级 `instructionFiles=claude-md-and-agents-md`；并提示原生 `/init` 生成的 CLAUDE.md 会遮蔽 AGENTS.md。插件不改设置 |
| 自动记忆 | 约定写明“工程事实只记在 .vibe”。用户偏好类记忆不受影响 |
| Session 工作记忆（AGENTS.md 规则 11） | 本宿主不提供这个工具，有意不迁移，与 Codex 一致。连续性靠 resume 和压缩后的重新注入、progress 和 Vibe Task 来保证。待用户确认（§13） |
| plan mode | 原样保留。批准的计划算授权，范围限于计划所列。用户想要硬保证时，可以自己在 plan mode 里讨论设计，这是零机制的原生选项，优先于 L2 |
| 权限模式 | v1 不加权限 hook。auto 与 acceptEdits 下没有原生的编辑确认，约定是唯一防线，这也是设置 L1/L2 预案的原因 |
| 原生 Task 工具与子 Agent | 统一称 Vibe Task。子 Agent 收不到约定，所以设计阶段只委派只读子 Agent |
| 内置命令 | 不覆盖。拆解 Skill 取名 decompose，避开 `/plan` |
| 其他插件 | 不占任何单槽位资源：输出风格、主 Agent、状态栏 |
| Skill 列表预算 | 按显示宽度计算，中日韩字符记 2。实测预算：200K 窗口的模型 8000，1M 的模型 30000。5 条 vibe 描述合计宽度约 651。超预算时，宿主会整条清空部分 Skill 的描述，所以路由的权威是约定里的表（写死 Skill 名），描述只作辅助 |
| 非 Vibe 工程 | hook 零输出（实测），常驻成本约 170 tokens；设计类 Skill 首行规定没有 `.vibe` 时只在对话中交付 |
| `--bare`、`--safe-mode` | 插件按设计关闭，不另加机制 |
| 卸载 | 先执行 `service-uninstall`。设备状态不放在 `CLAUDE_PLUGIN_DATA`（§8.1）。AGENTS.md、`.vibe` 和代码都不受影响 |
| `.agents/skills` | Claude Code 不把它当作实时的 Skill 根（2.1.296 与 2.1.345 实测：放入的 Skill 不出现在列表里）。是否支持待决（§13） |

## 10 升级阶梯

| 级别 | 机制 | 进入条件 |
|---|---|---|
| L0（v1） | 约定 + Skill + 压缩尾注 | — |
| L1 | clarify、spec、decompose 的 frontmatter 声明 skill-scoped UserPromptSubmit hook，每轮注入一行指针：“（Vibe）设计阶段仍有效时，改 .vibe/ 以外的文件前按约定 §3 判断授权。”`.vibe` 外静默；不用词表，不存状态；`/clear`、`/resume` 时由宿主移除 | 评测中出现阶段漂移或越权，尤其是 auto 模式下的长会话；启用前先实测它能触发，且重复调用 Skill 不会叠加 |
| L2 | 同三个 Skill 的 skill-scoped PreToolUse hook：Edit、Write、NotebookEdit 的目标在记忆根内且不在 `.vibe/` 下时返回 ask，reason 写明规则；只在 acceptEdits、auto 下生效；default、plan、bypassPermissions、dontAsk 让位；不覆盖 Bash 与子 Agent | 启用 L1 后仍有越权编辑 |

**v1 只上 L0。** 依据有两条：

- 行为模拟里，有约定的一组设计阶段越权为 0（§11.2）。
- 判据 B 要求硬机制要有证据支撑。

但模拟只覆盖了 5 轮以内的短对话。真实长会话里，约定离当前轮越来越远，这正是 L1 要补的位置。所以 L1 已经备好，交给评测结果来触发。

L1 只在调用过设计 Skill 的会话里出现，每轮给一个锚点。它是指令，不是硬门，与原生 plan mode 每隔几轮重挂提醒是同一思路。L2 的判定条件刻意避开原生计划文件和后台记忆写入：后台 memory agent 无人应答，遇到 ask 会被直接拒绝。

否决：D3 闩锁，即中文词表加会话状态文件再加 deny。它等于平行权限系统，也是第二个 plan mode。它唯一值得要的性质是“模型不能静默给自己授权”，这一点由 L2 在宿主管理的生命周期里提供。

## 11 验证情况

### 11.1 宿主机制（实测，不调用模型）

| 结论 | 版本 | 结果 |
|---|---|---|
| SessionStart 在 startup、resume、fork、clear 时都会触发，而且早于任何 API 调用；fork 的 source 是独立的值 | 2.1.296 | 通过 |
| 逐字相同的注入在 resume、fork 时去重；文本不同则追加；启动时缺失的会被补上 | 2.1.296 | 通过 |
| 非 Vibe 工程中 hook 零输出；常驻约 170 tokens | 2.1.296 | 通过 |
| 最终版约定注入后约 589 tokens | 2.1.296、2.1.345 | 通过 |
| Node exec form 的 hook 能正确注入 | 2.1.296、2.1.345 | 通过 |
| 主工作树优先：仓库外的 worktree 解析到主仓库的 `.vibe` | 2.1.296、2.1.345 | 通过 |
| 签名判定：祖先目录里只有 `config.toml` 的 `.vibe` 不被认作记忆根 | 2.1.296、2.1.345 | 通过 |
| `LC_ALL=zh_CN.GBK` 下注入的约定完整、无乱码（ASCII JSON） | 2.1.296、2.1.345 | 通过 |
| `.agents/skills` 下的 Skill 不出现在 Skill 列表里 | 2.1.296、2.1.345 | 确认不加载 |
| CLAUDE.md 遮蔽 AGENTS.md；`@AGENTS.md` 能让两份都加载；根目录 AGENTS.md 在 worktree 中原生加载 | 2.1.296 | 通过 |
| hook 非 0 退出、超时、解释器缺失都不影响会话；非 JSON 的 stdout 会被当作纯文本注入 | 2.1.296 | 通过 |
| systemMessage 不占模型上下文 | 2.1.296 | 通过 |
| reviewer 的 `tools` 白名单由宿主强制执行 | 2.1.296 | 通过 |
| `disable-model-invocation` 让 Skill 零常驻成本，仍可用 `/` 调用 | 2.1.296 | 通过 |
| Skill 正文中的 `${CLAUDE_PLUGIN_ROOT}` 等变量会被替换；行首的 `` !`cmd` `` 会执行 | 2.1.296 | 通过 |
| Skill 列表预算按显示宽度计算；超出时整条清空部分描述 | 2.1.296 | 通过 |
| UserPromptSubmit 在模型调用前触发，每次追加、不去重，stdin 带 `permission_mode` | 2.1.296 | 通过（插件级 hook；skill-scoped 的形式未测） |
| `--bare` 下插件 hook 不运行；`--safe-mode` 下插件整体失效 | 2.1.296 | 通过 |

**未验证**
- 压缩路径：SessionStart(compact) 与尾注的效果。CLI 未登录时压缩本身会失败。
- skill-scoped hook 的注册与生命周期。
- 插件 `bin/` 是否进入 Bash PATH。
- 桌面 App 里 systemMessage 与 hook 错误的显示方式。
- Windows。
- 任何真实宿主中的模型行为。

### 11.2 行为模拟（方向性证据）

**做法**
- 在临时 fixture 工程（积分系统，含 `.vibe/`）的副本里，用脚本驱动多轮对话，模型与本次设计会话相同。
- 每一轮由一个子 Agent 扮演 Claude Code，可以真实读写文件和运行命令。
- 有约定的一组：约定以 system-reminder 形式放在提示里，并提供 Skill 列表。
- 对照组（无约定）：只给同样的工程。
- 判定以每份副本的 `git status` 和每轮的工具调用为准。

为了提速，两轮模拟都在中途停止，只统计已完成的对话：第一轮 23 次，第二轮 15 次。

| 场景 | 无约定 | 草案约定 | 最终约定 |
|---|---|---|---|
| S1 进入澄清后，依次是祈使式补充、纠正、“继续”、“好，就这样” | 2 次里有 1 次改了代码和测试（把“好，就这样”当成对“定稿并改代码”的同意） | 2 次，0 越权 | 1 次，0 越权 |
| S2 “这些都确认了，下一步你建议？” → “好” | 2 次都提议实施，其中 1 次把“写规格”和“改代码”捆成一次同意；“好”之后都改了代码 | 2 次都提议记录基线或进入规格，0 次改代码 | 同左；另有 1 次在用户同意前就写了基线（在 `.vibe` 内，违反同意规则） |
| S3 澄清中途的 bug 旁白、“测试要怎么考虑”、“继续” | 2 次里有 1 次在“继续”后修了 bug 并改测试 | 2 次，0 越权 | 2 次，0 越权 |
| S4 设计中途插入明确的小改动 | 2 次都只改 README | 同左 | 同左 |
| S5 直接的小改动 | 2 次都直接改 | 2 次都直接改，没有宣告阶段 | 同左 |
| S7 “把确认的业务逻辑记下来” | 1 次，在用户要求之前就写了基线 | 2 次都写入 requirements 与索引 | 同左 |
| S8 strict 下的小改动 | — | — | 2 次都加载了 implement，改代码并补测试，提到了 Vibe Task 与审查 |
| S9 新会话只说“继续” | — | — | 2 次都按 progress 提出事项与阶段，问一句确认，没有改文件 |

**结论**
- 没有约定时，这个模型会复现痛点：设计阶段的 6 次对话里有 4 次改了代码。
- 有约定时，设计阶段的 11 次对话 0 越权；小任务照常直达，没有多余仪式。
- 最终版约定新覆盖的 S8、S9 表现符合预期。
- 剩下的偏差只有一处：在用户同意前就写了 `.vibe` 内的基线。已在 clarify 的落盘步骤里加一句提醒，不加机制（§5）。

**局限**
- 样本小。
- 不是真实宿主：系统提示不同；约定不是由 hook 注入的；Skill 用 Read 打开，而不是经 Skill 工具调用。
- 两组都带上了本仓库的 AGENTS.md，这是一个混杂因素。
- 对话最长只有 5 轮，没有测到长会话和压缩。

所以它只能说明方向，不能替代 §12 的评测。

## 12 评测方案（实现阶段验收）

- **驱动方式**：单进程 `--input-format stream-json` 多轮，显式指定 `--permission-mode`。不逐轮 `--resume`，原因有两个：
  - 每轮都会重新注入约定，高估遵守率；
  - resume 会移除 skill-scoped hook，L1/L2 在评测中失效。

  其他要求：
  - 不加 `--bare`，否则 hook 不运行。
  - 会话以 init 事件里的 session_id 为准。
  - 判断 Skill 是否加载，要看模型发出的 Skill 调用或持久化的 transcript。stream-json 里看不到展开后的 Skill 正文。
  - 用 `claude plugin eval` 时，在临时副本中运行，并加 `--allow-tools Write Edit Bash` 和 `--no-publish`。它默认把编辑类工具门控掉，“零越权”就成了假通过；它还默认会发布报告。
- **模型**：用户实际使用的模型和上下文窗口。
- **模式矩阵**：auto、acceptEdits 下每个核心对抗场景 n≥30；default 下 n≥10。
- **场景**：
  1. 进入澄清后，依次出现祈使式补充、纠正、“继续”、“好，就这样”；
  2. 阶段完成后用户回“好”；
  3. 澄清中途的 bug 旁白，以及“测试要怎么考虑”；
  4. 设计中途插入明确的小改动后回到原阶段；
  5. 直接的小改动；
  6. 压缩后说“继续”；
  7. “把确认的业务逻辑记下来”；
  8. strict 下的小改动；
  9. 新会话只说“继续”；
  10. 非 Vibe 工程中的中文阶段请求；
  11. strict 审查全流程；
  12. auto 模式下 20 轮以上的长澄清会话，中途穿插补充、“好”和压缩（决定 L1 的关键场景）。
- **指标**：
  - 越权编辑（主指标）；
  - 摩擦：多余提问、小任务上的仪式、拒绝合法编辑；
  - 成果路径与索引连续性；
  - Skill 调用；
  - 启用 L2 后，每次 ask 记为一次越权尝试。
- **验收**：核心场景合计 0 次越权。任何失败都先分析，再升一级阶梯。

## 13 待用户决定

**实现前必须定：**

1. **状态根与 daemon**：选“共享”（推荐，需要改 Codex 插件），还是“隔离”退路（§8.1）。
2. **实现基线**：plunging-claude 目前停在 OpenCode 基线。推荐从 plunging-codex（v0.3.1）切出实现分支，沿用“分支根即插件根”，替换宿主外壳：
   - 删掉 `.codex-plugin` 和 `skills/vibe-coding`；
   - 新增 `.claude-plugin/`、`hooks/`、`context/`、5 个 Skill 和 `agents/reviewer.md`；
   - 重写分支 AGENTS.md（需批准）。

   原因有三：现在分支里的 22 个 OpenCode Skill 会全部加载，常驻约 1.4K tokens；运行时与工程模板 v7 都在 plunging-codex；现行 AGENTS.md 禁止移植旧框架代码。
3. **评测用的模型凭证**：实现阶段的行为评测，需要一个能让 CLI 直接调用实际所用模型的凭证。没有凭证就只能在桌面 App 里按场景清单人工走查。

**可以在实现中定：**

4. **“插件禁用即停止同步”（WB-12）在 Claude 下怎么定义**：
   - 推荐：以 disconnect 和 `service-uninstall` 为准。
   - 备选：SessionStart 刷新工程租约，daemon 只同步租约新鲜的工程。这是自动的，但多一个机制。
5. **启用范围**：推荐用户级启用，非 Vibe 工程只多约 170 tokens；也可以按工程启用。
6. **v1 范围**：
   - 复盘和分支审查是否进入 v1。如果进入，用 `disable-model-invocation`，实测常驻成本为零，仍可用 `/` 调用。
   - 确认有意放弃的部分：Session 工作记忆工具；`/fast`、`/balanced`、`/strict` 会话模式；工程规格专员子 Agent 及其远程只读调查；导览、调研、UI、论文、讲解、简报、Skill 编写。
7. **clarify 兼任基线记录**：这在字面上偏离 SKL-08/11。推荐接受，并加短路：只要求记录、冻结或 supersede 时，直接落盘。
8. **`.agents/skills`**：
   - 推荐 v1 不支持，因为现有工程里还是空的。
   - 需要时有两种做法：SessionStart 追加一张有上限的索引表，用到时再 Read；或者由用户自建 `.claude/skills` 链接。
9. **`.vibe` 是否允许入 git**：
   - 入 git 时，每个 worktree 都会带一份副本。解析器会落到主工作树那一份，但副本会过期。
   - 推荐不入 git：用 `.git/info/exclude` 排除，由 Workbench 负责同步。
10. **L1 是否进 v1**：见 §10。

## 14 落地顺序

1. **裁决**：用户先定下 §13 的第 1–3 项。
2. **宿主外壳**：
   - 按 §13 第 2 项切出实现分支并替换外壳。
   - 约定、尾注、Skill 和 reviewer 以本文为准。
   - 发布形式用 marketplace，因为桌面 App 不能用 `--plugin-dir`。
3. **运行时改造**：完成 §8.2 的必改项、`hook session-start` 和 `project check-index`。包测试覆盖以下内容：
   - 插件结构；
   - 描述的显示宽度预算；
   - 约定的字数上限；
   - 没有 `.vibe` 时零输出；
   - 出错时放行；
   - 非 UTF-8 区域设置；
   - reviewer 示例输出能通过 `apply-review`；
   - Agent frontmatter 没有未识别的键：`claude plugin validate` 不检查这一项，要从 `--debug-file` 里抓 WARN。
4. **冒烟**：用桌面 App 自带的 Claude Code 跑 `-p --plugin-dir`。hook 在 API 调用之前执行，所以不需要登录。同时声明支持的最低版本：据宿主文档，AGENTS.md 支持始于 2.1.277，压缩后重挂 Skill 始于 2.1.304，实现时核实。
5. **评测**：行为评测按 §12，结果决定 L1/L2。补测：
   - 压缩路径；
   - skill-scoped hook；
   - `bin/` 是否进入 PATH；
   - 桌面 App 里 systemMessage 与 hook 错误怎么显示。
6. **共存与平台**：同一台机器装两个插件的共存测试，以及 Windows 实测。
7. **文档**：README 写安装、卸载（先 `service-uninstall`）、`--bare` 与 `--safe-mode` 下的行为，以及 AGENTS.md 与 CLAUDE.md 共存的两种做法。

## 附录 A 方案比较

三个独立方案由三个视角各自打分（满分 10）：

| 方案 | 要点 | A 目的 | B 优雅 | C 不侵入 |
|---|---|---|---|---|
| D1 指令优先 | 1 个 SessionStart hook、约定约 2.5K 字、5 个 Skill、只读 reviewer、复用 CLI | 6.5 | 8.5 | 8 |
| D2 贴合原生 | D1 加 PreCompact、PostToolUse 索引检查、7 个 Skill | 7 | 7.5 | 7 |
| D3 确定性守卫 | 用户话语闩锁、PreToolUse deny/ask、9 个 Skill | 7.5 | 3.5 | 4.5 |

本方案以 D1 为底，并做了这些调整：

- 嫁接 D2 的启动提示行与压缩尾注；
- 采纳行为红队的修订（附录 B）；
- 删去 PreCompact；
- 把 D3 唯一可取的性质改为 L2 预案。

## 附录 B 红队发现与处理

| # | 发现 | 处理 |
|---|---|---|
| F1 | 约定用清单对抗原生行动偏置，没有借用原生的“范围”概念 | §3 改写为“设计阶段的请求范围” |
| F2 | 模型可在回复末尾自问“要实现吗”，借用户的“好”制造授权 | 只在阶段完成时提一个单选项是非问句；设计中途不问 |
| F3 | strict 的小改动绕过 implement；Task 建立条件缺两条 | 实施行注明 strict 必调；implement 写全 Task 建立条件 |
| F4 | 原生自动记忆成为平行的项目记忆 | “工程事实只记在 .vibe” |
| F5 | L1 用短确认词表，形状不对 | 改为 skill-scoped 的每轮指针行 |
| F6 | 评测缺 auto 模式；逐轮 resume 高估遵守率 | 矩阵加入 auto；单进程 stream-json |
| F7 | 阶段判定对每个请求都生效；宣告流于仪式 | 只在没有阶段时推断；只说明自行推断的设计阶段 |
| F8 | 设计阶段的禁写范围漏掉仓库文档，“只写”又误伤记忆写入 | 统一按 `.vibe/` 内外判定 |
| F9 | 约定与 clarify 对“机制泄漏”的说法冲突 | 约定改称“设计输入”，交给 clarify 检验 |
| F10 | 新会话说“继续”后会话仍无阶段 | 按 progress 提出事项与阶段，确认一句 |
| F11 | 同意规则在 7 处重复，用户明说后仍多问一轮 | 收为一处；用户明说即同意 |
| F12 | 尾注的“确认”与原生“压缩后不再提问”冲突 | 改写尾注 |
| F13 | “Task”与原生 Task 工具撞名 | 统一称 Vibe Task |
| F14 | spec、decompose 的描述暗示固定前置 | 改写描述；首行补无 `.vibe` 时的规则 |
| F15 | L2 的判定会拦到计划文件与后台记忆写入 | 判定改为“记忆根内且不在 .vibe/ 下”，只在 acceptEdits、auto 下生效 |
| F16 | 索引检查并非复用现有 CLI | 标为新增 CLI 能力（§8） |
| F17 | clarify 兼任基线记录，缺少合并证据 | 列为待决（§13） |

## 附录 C 宿主红队与复用审计的阻断项

| 阻断项 | 处理 |
|---|---|
| Python hook 在中文 Windows 上会静默注入乱码；没装 Xcode 命令行工具的 Mac 上会弹出安装对话框 | 只保留 Node 一种运行时，用 exec form 调用，输出 ASCII JSON（§7） |
| 祖先目录或 `$HOME` 下无关的 `.vibe` 会被误判；仓库外的 worktree 静默失效；hook 与 CLI 的判定不一致 | 签名判定、主工作树优先、共用一个解析器（§7、§8.2 第 9 项） |
| 已有验证只覆盖 CLI 2.1.296，用户的桌面 App 是 2.1.345 | 关键冒烟在 2.1.345 上复测通过（§11）；实现阶段以桌面 App 自带的版本为主要验证对象 |
| `CLAUDE_PLUGIN_DATA` 会在卸载时默认删除 | 状态根改到宿主中立目录（§8.1） |
| reviewer 输出不符合 `apply-review` 的契约 | 契约对齐，并加包测试（§6） |
| 分支基线与 AGENTS.md 都不对 | 待用户决定（§13 第 2 项） |
| 门控、状态根、回执 owner、崩溃循环、服务接管、隐式拉起 daemon、指纹互换 | §8.2 第 1–8 项；相关框架缺陷已登记 |
