# Vibe Coding for Codex

把 Vibe Coding 的工程方法带进 Codex：按阶段用对方法，阶段成果写进 `.vibe/` 的正确位置，实施之前有明确授权。插件不替换 Codex 的系统提示，不改用户配置，在非 Vibe 工程里不产生任何输出。

设计与取舍见 [docs/codex/DESIGN.md](docs/codex/DESIGN.md)。

## 组成

| 组件 | 作用 | 常驻上下文 |
|---|---|---|
| `hooks.json`（插件根目录） | 一个 SessionStart hook，调用只读子命令 `hook session-start` | 无 |
| `context/protocol.md` | 《Vibe 协作约定》：阶段、授权、成果位置。只在带 `.vibe/progress.md` 的工程里注入 | 约 580 tokens（仅 Vibe 工程） |
| `skills/` | `clarify`、`spec`、`decompose`、`implement`、`workbench`（裸名调用，如 `$clarify`，不带 `vibe:` 前缀） | 名称与描述，约 150 tokens |
| `skills/implement/references/reviewer-contract.md` | strict 审查用的 reviewer 契约，创建原生子 Agent 时内联为 prompt；只读是职责约束，不是宿主强制（Codex 无 per-child 沙箱，见 `docs/codex/DESIGN.md`） | 仅在 strict 审查时内联 |
| `scripts/vibe.mjs` + `dist/` | CLI：Vibe Task、工程初始化、Workbench 同步、需求索引检查 | 仅命令输出 |
| `scripts/manage-plugin.mjs` | 安装/卸载便捷脚本：注册/移除 marketplace 与插件、串联 OS 同步服务 | 无（独立脚本，不随插件加载） |

## 环境要求

- Node.js ≥ 22.6（唯一运行时依赖；hook 与 CLI 都用它）。
- Codex CLI `0.176.0-alpha.10` 上实测过安装、注入与卸载；更早的版本未验证。

## 安装

开发或试用：从仓库根启动，让 Codex 直接加载本目录。

```bash
codex --plugin-dir /path/to/plunging-codex
```

正式安装：用 `scripts/manage-plugin.mjs` 把本地路径注册为 marketplace 并安装插件，同时注册 OS 同步服务。

```bash
node scripts/manage-plugin.mjs install
```

这条命令依次执行 `codex plugin marketplace add`、`codex plugin add vibe-coding@vibe-coding-codex --json`、`workbench service-install`；也可以手工分步执行同样的三条命令（命令与 JSON 返回形状见 `.vibe/docs/verification/codex-p5-installer-20261215.md`）。

### 信任 hook

Codex 对每个插件的 hook 都有信任门：首次会话会显示 "Hooks need review"（或类似提示），需要选择 **Trust all and continue**（或等效选项），SessionStart 才会真正运行。未信任前，hook 在非交互执行下静默不运行，不会报错也不会提示。

安装后、第一次在目标工程里启动 Codex 会话时完成这一步；之后用 `node scripts/vibe.mjs workbench doctor` 检查 `hook_trust` 这一项诊断——它读取 `<CODEX_HOME>/config.toml` 的 `[hooks.state]` 记录，`pass` 表示曾经信任过这个 hook，`warn` 表示还没有信任记录，并给出去开一个会话接受信任提示的建议。这个检查不验证信任记录的哈希是否与当前 `hooks.json` 内容一致（算法未确认），只证明"曾经信任过"。

### 只读加固（可选）

本插件没有 plan mode 那样的会话级只读开关；需要在整个会话强制只读时，用 Codex 自己的沙箱策略：

```bash
codex --sandbox read-only
```

`--sandbox` 接受 `read-only`、`workspace-write`、`danger-full-access` 三个值（`codex --help` 可查看），与本插件的设计阶段授权约定是两套独立机制，互不替代——约定靠的是模型自律遵守 `context/protocol.md`，`--sandbox read-only` 是宿主级的硬限制。

## 工作方式

- **只在 Vibe 工程里生效。** hook 从当前目录和 git 主工作树向上查找带 `.vibe/progress.md` 的目录作为记忆根，查找不越过用户主目录。找不到时不输出任何内容。
- **约定在部分会话事件时注入**（启动、`/clear`、压缩之后；`resume`/`fork` 不重新注入，见 `docs/codex/DESIGN.md` 对 Q-06 的裁决）。内容相同只保留一份。
- **方法在 Skill 里。** 说"业务澄清""工程规格""任务拆解"时，模型会调用对应的 Skill（`$clarify`/`$spec`/`$decompose`/`$implement`/`$workbench`）；明确的小改动直接做。
- **实施需要授权。** 设计阶段里，补充、纠正、"继续""好"都不算实施授权；只有用户原话要求的改动，或对"是否开始实施 X？"的明确肯定，才算授权。
- 启动时会显示一行 `Vibe · <记忆根>`。看不到这一行，说明 hook 没有运行——先检查是否已信任（见上）。

## Workbench 同步

同步由一个机器级的后台服务 `vibe-syncd` 完成，它只由 `workbench service-install` 和系统服务管理器启动，其他命令不会启动或替换它。

1. `workbench connect` 绑定工程并同步一次。Key 默认来自 `WORKBENCH_KEY` 环境变量或用户自建的文件；用户明确给出时也可以直接放进本次输入，但不写进仓库、`.vibe/`、日志或回复。
2. 征得同意后执行 `workbench service-install`，注册并启动后台服务（macOS 为 launchd，Windows 为 Windows Service Control Manager 服务（由 WinSW 包装））。
3. Windows 服务由 SCM 设置为自动启动并配置失败后 5 秒重启。服务使用固定版本、随插件分发的 WinSW 包装器，运行目录和状态根位于 `~/.codex/vibe-worklog/`。升级时先启动新服务，再清理旧的计划任务。
4. 同步冲突由用户决定；远端服务器上的操作只在明确要求时执行。
5. `.vibe/docs/` 中二进制或超过 1 MiB 的文件按附件单独同步：单文件上限 50 MB，保留当前版本与最近 3 个历史版本。附件冲突和文档一样进入冲突列表并保留本地副本；删除留下墓碑，重建或恢复旧版本都作为新版本同步。旧版服务端（schema < 8）只警告一次并保留本地附件。文档与附件使用独立通道和预算，`connect`/`sync` 可传 `assetBudgetMs`（或设置 `VIBE_ASSET_BUDGET_MS`，默认 300000）控制附件预算。
6. `workbench disconnect` 停止同步某个工程；`workbench doctor` 用于诊断，包括服务端 schema v8、附件端点与 hook 信任状态。

本插件的状态根默认在 `<CODEX_HOME 或 ~/.codex>/vibe-worklog/`，与机器上其他宿主插件的状态互不相通，Vibe Task 不能跨宿主续做。同一个工程请只在一个宿主里绑定。

## 卸载

```bash
node scripts/manage-plugin.mjs uninstall
```

这条命令依次执行 `workbench service-uninstall`（先停止并移除后台服务）、`codex plugin remove`、`codex plugin marketplace remove`。`.vibe/`、`AGENTS.md` 和代码不受影响，Codex 仍然会原生读取 `AGENTS.md`。

**已知限制**：是否会一并清除 `~/.codex/config.toml` 里这个插件的 `[hooks.state]` 信任记录未独立验证（需要真实鉴权的交互式信任流程才能产生一条真记录去测试）；卸载脚本不会尝试自动编辑 `config.toml`去清理它——如果你介意残留，手工删除其中匹配 `[hooks.state."vibe-coding@vibe-coding-codex:..."]` 的小节即可。

## 排障

- 用 `node scripts/vibe.mjs workbench doctor` 检查 hook 信任状态、同步服务与已注册工程。
- `node scripts/vibe.mjs --help` 列出全部命令和环境变量开关。
- 本地路径 marketplace 的限制：`source.path` 必须是相对路径且被包含在 marketplace 根目录树内，否则 `codex plugin list --available` 会静默返回空，`marketplace add` 本身不报错。

## 开发

```bash
npm ci
npm run verify
```

`npm run verify` 依次构建、类型检查并运行全部测试。`dist/` 入库，因为 Codex 安装插件时不执行构建；改动 `runtime/` 或 `shared/` 之后必须重新构建，测试会检查入库的 `dist/` 是否过期。

## 已知限制

- 上下文压缩后的行为、Windows、桌面 App（如有）里启动提示行的显示方式尚未实测。
- 真实宿主上的行为评测（C1）与 `SubagentStart` 注入（C2）均有意未做，详见 `docs/codex/DESIGN.md`。
- 真实、交互式的 hook 信任流程及卸载后的 `[hooks.state]` 残留清理未独立验证。
- 本地路径 marketplace 安装会把插件根目录下所有未被 `.gitignore` 排除的本地文件（包括开发态的 `node_modules`、`.vibe/`）一并复制进安装缓存，这是 Codex 自身行为，不是本插件可控范围。
