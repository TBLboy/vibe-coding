# Agent Instructions: Vibe Coding for Claude Code

本仓库是 Claude Code 宿主的 Vibe Coding 插件。分支根就是插件根、安装根和构建根。设计与取舍以 `docs/claude-code/DESIGN.md` 为准。

## 先读

1. `README.md`
2. `docs/claude-code/DESIGN.md`
3. `docs/ARCHITECTURE.md`
4. `docs/DECISIONS.md`
5. 要改的 Skill：`skills/<name>/SKILL.md`

## 硬约束

- 分支内只放 Claude Code 插件的实现。不引入第二个宿主的运行时、适配层或兼容路由，不保留其他宿主的标识、路径或启用探测。
- 插件清单在 `.claude-plugin/plugin.json`，hook 在 `hooks/hooks.json`，约定在 `context/`，Skill 在 `skills/`，CLI 入口在 `scripts/vibe.mjs`。
- 不替换 Claude Code 的默认系统提示，不发布输出风格，不写用户配置，不添加决定权限的 hook。
- `.vibe/` 是唯一的项目记忆根。记忆根只由 `locateMemoryRoot`（`runtime/project.ts`）解析，hook、Vibe Task 和 Workbench 都调用它。
- 设备状态放在 `<CLAUDE_CONFIG_DIR 或 ~/.claude>/vibe-worklog/`，由 `stateHome` 统一解析。绑定与凭据不写进 `.vibe/`。
- 除 `workbench service-install` 和系统服务管理器外，任何命令都不得启动或替换后台同步服务；`hook session-start` 只读。
- 保持 Vibe Task 的数据契约、状态迁移、证据规则和 reviewer 摘要绑定不变。
- `dist/` 入库：改动 `runtime/` 或 `shared/` 后必须重新构建并一并提交。

## 工作方法

- 改行为之前，先读现有代码、测试和 `.vibe/` 记录。
- 做最小的连贯改动，不为假设的复用引入抽象。
- 每条规则只有一个归属；约定里有的规则，不在 Skill 描述或正文里重复。
- 每个新行为都要有测试；某一层无法测试时，写明原因。
- 声称完成之前运行 `npm run verify`。覆盖范围变化时同步更新 `docs/TEST-MATRIX.md`。
- 宿主相关的事实以实测为准，并写明验证时的 Claude Code 版本。存在需要用户裁决的产品决策时，只问一个聚焦的问题并给出推荐选项。
