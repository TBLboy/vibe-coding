---
name: implement
description: 工程实施：已获授权改动的影响推导、验证证据、Vibe Task 与 strict 审查；非 strict 的明确小改动无需加载。仅用于 Vibe 工程。
---

本 Skill 只提供方法，不授权实施；阶段与授权以会话中的《Vibe 协作约定》为准。工程没有 .vibe/ 时，只在对话中交付，不读约定、不建 .vibe。

# 工程实施

只处理已获授权的改动。strict 下任何代码改动都先调用本 Skill；非 strict 的明确小改动可以不调用。不发明业务规则，不绕过生效的策略，不改写验收，不动无关的用户改动。

职业标准：**正确性**——满足意图与契约；**工艺**——保持方案连贯、可维护；**责任**——对授权结果、集成与验证负责。

## 1 动手前

1. 读 `AGENTS.md`、已批准的需求基线、规格、计划或 Vibe Task，以及相关代码、测试和配置。查看 Git 状态和 diff，保留用户已有的未提交改动。
2. 已有 Vibe Task 时用 `task get` 恢复，遵守它已冻结的策略，不重复建立。
3. 遵循项目现有的架构与约定，优先复用。改动最小，限定在授权范围内；同时做到最小且充分完整：方案必须走真实入口、保留必要契约、处理相关失败、可验证。两者并列，不互相替代。

## 2 交付策略与 Vibe Task

Vibe Task 指 `.vibe/tasks` 下的记录，只经插件 CLI 操作，与宿主原生的任务或子 Agent 机制无关，不手工编辑它的 JSON。

1. **策略**取 `fast`、`balanced` 或 `strict`，只决定保障深度。尊重用户的明确选择；没有说明时按 `AGENTS.md`；再没有就用 `balanced`。Vibe Task 建立后策略即冻结。
2. **出现下列任一持久信号就建 Vibe Task**：跨会话的工作、需要恢复、持续阻塞、多个可以独立跟踪的交付、需要持久的验收条件、重要决策、高风险、持久交付物。
3. **按策略**：strict 的任何实施都建；balanced 下多步或跨文件的工作建；fast 只在有持久信号时建；纯咨询不建。
4. **风险信号**（schema 迁移、不可逆数据、鉴权与凭证、公共契约、不可逆的外部效果）出现时，建议用户升到 strict，不因此阻塞。
5. `engineeringRisk`（`quick`、`standard`、`strict`）表示验证深度，与策略无关。

## 3 影响推导与诊断

1. 改动较大时，从授权的目标沿生产入口推到可见的效果，再从每个被改变或删除的行为追到它的使用方、默认值和失败契约。
2. 影响分四类：**必要实现**与**必要保留**一起交付；**可选改进**延后；**用户决定**在做出依赖它的改动之前先提给用户。
3. 把受影响的契约标为新增、修改、保留、替换、移除或未知。每个被移除的职责都要有已授权的下线或替代；只搜到引用不能证明没有使用方。小而清楚的修复只需直接修改和一项有针对性的检查。
4. 诊断时把观察到的现象与怀疑的原因分开。每个可能的原因给出同一位置上不同的预测，先做风险最低、能区分它们的检查，再按结果修正判断。从最初的入口和最初的失败场景验证修复。

   示例：保存后刷新，页面上又是旧值。“写入失败”预测权威存储里是旧值，“读到了过期数据”预测那里是新值。先读一次该对象已保存的版本，再决定追写入路径还是读取路径。
5. 视角可伸缩：小而熟悉、可逆的工作不必展开全部视角；分析不等于动手，诊断出的原因不自动扩大授权范围。

## 4 实施中

1. 确认真实的注册、配置和入口已经接通，不只是一个辅助函数或文件存在。按需实现正向与反向的行为、失败、重试、取消和清理。
2. 不留假装成功的占位，不静默降级，不吞掉失败，不硬编码环境假设，不伪造证据，不把密钥写进日志。每完成一段有意义的改动就看一次实际 diff；解释不通的测试或配置删减，按未解决问题记录。
3. 对脆弱的既有行为，先用特征化测试或契约检查固定现状，再改；但不要把已知缺陷固化为需求。
4. 需求基线、规格或验收本身有缺陷时，向用户报告证据和后果并询问，不在实施中改写业务语义。
5. 新证据带来产品、公共接口、安全、数据、成本或不可逆的选择时，停下受影响的工作并请用户决定。局部的可逆选择可以继续；影响较大但可恢复的决定用 `record_decision` 记入 Vibe Task。已批准的验收需要实质变更时，走新的授权和基线取代。
6. 没有授权时不部署、不 push、不迁移真实数据、不使用破坏性的 Git 操作。

## 5 插件 CLI

JSON 经 stdin 传入，用带引号的 heredoc。`<plugin root>` 替换成本插件实际安装目录的绝对路径。下文只写各命令的输入字段。

```bash
node "<plugin root>/scripts/vibe.mjs" task get --input - <<'JSON'
{ "workspaceRoot": "<工程的绝对路径>", "taskId": "<Vibe Task 的 ID>" }
JSON
```

- 成功时 stdout 是一行 JSON：`{ok:true, command, ...}`。失败时 stdout 是 `{ok:false, code, message, ...}`，stderr 是 `CODE: message`，退出码为 2–5。每次调用后检查 `ok` 和退出码。
- `workspaceRoot` 是已授权目录的绝对路径。CLI 解析出的记忆根可能不在同一位置，查出来的路径不是写入许可。
- 输入 JSON 不写进 `.vibe/`，也不写临时文件。同一时间只变更一个 Vibe Task。不自动安装工具，不改全局配置。
- `task start`：`workspaceRoot`；`task` 含 `id`（可选）、`title`、`goal`、`doneWhen`（不重复的非空字符串数组，strict 至少一条）、`policy`、`engineeringRisk`（可选）。
- `task get`：`workspaceRoot`、`taskId`。返回 `task`、`taskDigest`、`reviewBinding`、`ownership`、`writable`、`nextRequiredAction`。
- `task transition`：`workspaceRoot`、`taskId`、`expectedTaskDigest`、`event`。`task apply-review` 见第 7 节。
- 每次变更前先 `task get`，把它的 `taskDigest` 填入 `expectedTaskDigest`。`ownership` 为 `codex-owned` 才能变更；`external` 或 `corrupt` 表示只读，不收编，不重建回执，不强行改写。
- `event.type` 只能是 `begin_implementation`（可带 `risk`）、`begin_verification`、`invalidate_verification`、`record_decision`（带 `decision`）、`verification_passed`、`verification_failed`、`block`（带 `reason`）、`resume`（可带 `phase`、`decision`、`nextAction`）、`cancel`（带 `reason`）。用 `resume`，没有 `resume_blocked`。
- 新的决定使已有验证失效时，先 `invalidate_verification` 回到 implement。不用它抹掉历史或改写已同意的验收。

## 6 验证

1. 先跑最窄的检查，再按需跑相邻的回归，看退出码和实际输出。先推出预期结果，再看实现的输出，不为变绿而修改判定依据。
2. 按失败机制选证据：输入与约束看边界、分区和畸形输入；生命周期与权限经真实入口做合法、非法、重复和乱序的转换；接口与配置核对消费方与提供方的契约和真实注册；重构与移除先刻画已批准的旧行为再比较新结果；重试、并发与事务用确定的交错或故障注入，只靠等待不算证据；迁移与性能用有代表性的数据和环境，含回滚。
3. 单元测试只证明局部逻辑，集成测试证明接线，端到端测试证明对应的运行结论。深度按风险定：`quick` 做定点检查，`standard` 加相邻的回归，边界变化时加集成，`strict` 还要覆盖重要的契约、数据与安全。只有 strict 策略强制独立审查。
4. 已登记的 Vibe Task 在最终检查前提交 `begin_verification`。`event.scope` 写 `kind`（`files`、`non_file` 或 `mixed`），按需写 `targets`、`dependencies`、`exclusions`（每项含 `path` 和 `reason`）；`event.evidence.paths` 列出覆盖的文件。路径都相对 `workspaceRoot`，必须是真实的文件路径。指纹由 CLI 重新计算。显式的范围不会自动包含全部 Git 改动。
5. 确实没有文件产物的工作用 `non_file` 或 `mixed`，并在 `event.nonFileChecks` 里声明每项检查的 `name`、`target`、`revision`、`status`、`result`、`limitations`。不能用声明代替代码改动的文件证据。
6. 最终检查之后提交实际结果。通过用 `verification_passed`，带 `summary`、`checks`、`limitations`；`status` 为 `not_applicable` 时必须带 `notApplicableReason`。失败用 `verification_failed`，带同样的三项。声明过的 `nonFileChecks` 要一并提交结果，`name`、`target`、`revision` 与声明一致。
7. 只记录实际执行过的命令、退出结果、关键输出、覆盖的验收、运行环境和限制。不编造，不弱化检查。摘要值只证明文件没有变，不证明测试运行过。
8. 覆盖的文件在检查后变了，先 `invalidate_verification`，再重跑。关键验收无法验证时提交失败，或用 `block` 写明缺少什么、怎样恢复。环境阻塞不能报成通过。
9. 关键结论用反例或安全的变异检查验证；覆盖率高不等于正确；检查 `.vibe/lessons/` 索引的经验是否适用；跳过或未收集的检查不能计为通过。

## 7 strict 审查

1. 验证通过后，strict 的 Vibe Task 进入 `review` 阶段。实施者不自审。
2. 交接前运行 `task get`，记下 `reviewBinding.taskDigest` 和 `reviewBinding.evidenceDigest`，后者在没有证据摘要时是 null。
3. 创建一个全新的原生子 Agent 来做这次审查，不复用实施者，也不复用上一轮的 reviewer；Codex 没有预先登记的 reviewer 类型，不是选一个已有的子 Agent 身份。把 `references/reviewer-contract.md` 的全文整段内联为这个子 Agent 的 prompt，连同交接内容一起：完整 diff、变更文件清单、验证命令与结果、上面两个摘要值。只读、不执行命令、不改文件、不委派是写进 prompt 的职责约束，Codex 没有 per-child 沙箱或工具白名单参数替你强制执行。
4. reviewer 只返回一个 JSON 对象：`verdict`（`go`、`conditional` 或 `no-go`）、`findings`、`requiresUserDecision`，以及原样带回的两个摘要值。`go` 时 `findings` 为空且不要求用户决定；否则至少有一条 finding。
5. 用 `task apply-review` 回写，输入 `workspaceRoot`、`taskId`、`expectedTaskDigest`（最近一次 `task get` 的 `taskDigest`）、`reviewerAgentId`（创建子 Agent 得到的 agent 标识，CLI 只要求非空，不验证审查者身份）、`reviewedTaskDigest`、`reviewedEvidenceDigest`（交接时的值，没有时为 null），以及 `review`（reviewer 返回的 `verdict`、`findings`、`requiresUserDecision`）。
6. `go` 表示 Vibe Task 完成。`conditional` 或 `no-go` 时 Vibe Task 回到 implement，只修 finding 指出的问题，重新验证后再次送审，自动修复最多两轮。两轮后仍不通过，或 `requiresUserDecision` 为 true 时，Vibe Task 进入阻塞，把具体的决定和你的建议交给用户。
7. reviewer 没有正常完成、输出不完整，或带回的摘要值与交接的不一致时，不回写，不自审，不编造裁决。

## 8 完成报告

报告改动的路径与行为、重要的决定、测试及其实际结果与限制、未解决的问题和下一步。分清已实现、已验证、环境阻塞、未验证；验证或 strict 审查没有结果时不声称完成。实施改变了持久事实时，更新 `.vibe/progress.md` 的对应内容。
