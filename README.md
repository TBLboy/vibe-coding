# Vibe Coding for Claude Code

把 Vibe Coding 的工程方法带进 Claude Code：按阶段用对方法，阶段成果写进 `.vibe/` 的正确位置，实施之前有明确授权。插件不替换 Claude Code 的系统提示，不改用户配置，在非 Vibe 工程里不产生任何输出。

设计与取舍见 [docs/claude-code/DESIGN.md](docs/claude-code/DESIGN.md)。

## 组成

| 组件 | 作用 | 常驻上下文 |
|---|---|---|
| `hooks/hooks.json` | 一个 SessionStart hook，调用只读子命令 `hook session-start` | 无 |
| `context/protocol.md` | 《Vibe 协作约定》：阶段、授权、成果位置。只在带 `.vibe/progress.md` 的工程里注入 | 约 580 tokens（仅 Vibe 工程） |
| `skills/` | `vibe:clarify`、`vibe:spec`、`vibe:decompose`、`vibe:implement`、`vibe:workbench` | 名称与描述，约 150 tokens |
| `agents/reviewer.md` | strict 审查用的只读 reviewer，只能使用 Read、Grep、Glob | 约 20 tokens |
| `scripts/vibe.mjs` + `dist/` | CLI：Vibe Task、工程初始化、Workbench 同步、需求索引检查 | 仅命令输出 |

## 环境要求

- Node.js ≥ 22.6（唯一运行时依赖；hook 与 CLI 都用它）。
- Claude Code 2.1.296（CLI）与 2.1.345（桌面 App 自带）上实测过加载与注入；更早的版本未验证。

## 安装

开发或试用：从仓库根启动，让 Claude Code 直接加载本目录。

```bash
claude --plugin-dir /path/to/plunging-claude
```

正式安装：仓库里的 marketplace 定义在 `.claude-plugin/marketplace.json`，插件名为 `vibe`。

```bash
/plugin install vibe --marketplace TBLboy/vibe-coding
```

这条安装路径尚未实测。marketplace 定义目前只在 `plunging-claude` 分支上，默认分支（`main`）没有；直接按仓库安装前需要先把它放到默认分支。也可以从本地添加 marketplace 后安装：

```bash
/plugin marketplace add <本仓库路径>
/plugin install vibe@vibe-coding-claude
```

## 工作方式

- **只在 Vibe 工程里生效。** hook 从当前目录和 git 主工作树向上查找带 `.vibe/progress.md` 的目录作为记忆根，查找不越过用户主目录。找不到时不输出任何内容。
- **约定在每种会话开始时注入**（启动、恢复、分叉、`/clear`、压缩之后）。内容相同只保留一份。
- **方法在 Skill 里。** 说“业务澄清”“工程规格”“任务拆解”时，Claude 会调用对应的 Skill；明确的小改动直接做。
- **实施需要授权。** 设计阶段里，补充、纠正、“继续”“好”都不算实施授权；批准 plan mode 里的计划算授权。
- 启动时 Claude Code 会显示一行 `Vibe · <记忆根>`。看不到这一行，说明 hook 没有运行。

## Workbench 同步

同步由一个机器级的后台服务 `vibe-syncd` 完成，它只由 `workbench service-install` 和系统服务管理器启动，其他命令不会启动或替换它。

1. `workbench connect` 绑定工程并同步一次。Key 默认来自 `WORKBENCH_KEY` 环境变量或用户自建的文件；用户明确给出时也可以直接放进本次输入，但不写进仓库、`.vibe/`、日志或回复。
2. 征得同意后执行 `workbench service-install`，注册并启动后台服务（macOS 为 launchd，Windows 为计划任务）。
3. 同步冲突由用户决定；远端服务器上的操作只在明确要求时执行。
4. `.vibe/docs/` 中二进制或超过 1 MiB 的文件按附件单独同步：单文件上限 50 MB，保留当前版本与最近 3 个历史版本。附件冲突和文档一样进入冲突列表并保留本地副本；删除留下墓碑，重建或恢复旧版本都作为新版本同步。旧版服务端（schema < 8）只警告一次并保留本地附件。文档与附件使用独立通道和预算，`connect`/`sync` 可传 `assetBudgetMs`（或设置 `VIBE_ASSET_BUDGET_MS`，默认 300000）控制附件预算。
5. `workbench disconnect` 停止同步某个工程；`workbench doctor` 用于诊断，包括服务端 schema v8 与附件端点。

本插件的状态根默认在 `~/.claude/vibe-worklog/`，与机器上其他宿主插件的状态互不相通，Vibe Task 不能跨宿主续做。同一个工程请只在一个宿主里绑定。

## 卸载

先执行 `workbench service-uninstall` 停止并移除后台服务，再卸载插件。`.vibe/`、`AGENTS.md` 和代码不受影响，Claude Code 仍然会原生读取 `AGENTS.md`。

## 与 CLAUDE.md 共存

Claude Code 默认在有 `CLAUDE.md` 时不再加载 `AGENTS.md`。两种处理方式任选其一：

- 在用户级设置里把 `instructionFiles` 设为 `claude-md-and-agents-md`；
- 在 `CLAUDE.md` 里写一行 `@AGENTS.md`。

注意原生 `/init` 生成的 `CLAUDE.md` 会遮蔽 `AGENTS.md`。插件不会代你修改这些设置。

## 排障

- `--bare` 或 `--safe-mode` 启动时，插件的 hook 不运行，约定按设计关闭。
- 用 `--output-format stream-json --include-hook-events` 启动，可以在输出里看到 hook 的执行结果。
- `node scripts/vibe.mjs --help` 列出全部命令和环境变量开关。

## 开发

```bash
npm ci
npm run verify
```

`npm run verify` 依次构建、类型检查并运行全部测试。`dist/` 入库，因为 Claude Code 安装插件时不执行构建；改动 `runtime/` 或 `shared/` 之后必须重新构建，测试会检查入库的 `dist/` 是否过期。

## 已知限制

- 上下文压缩后的行为、Windows、桌面 App 里启动提示行的显示方式尚未实测。
- 真实宿主上的行为评测尚未执行。
- Workbench 同步到 `.agents/skills/` 的团队 Skill 不会被 Claude Code 加载。
