# 验证

## 提交门槛

在分支根执行：

```bash
npm ci
npm run verify
```

`verify` 依次完成构建、类型检查、核心测试和插件测试。

## 最近一次验证记录

日期：2026-12-11。版本：0.1.0。

| 项目 | 命令 | 结果 |
|---|---|---|
| 构建 | `npm run build` | 通过，产物写入 `dist/` |
| 类型检查 | `npm run typecheck` | 通过 |
| 核心测试 | `npm run test:core` | 92 项全部通过 |
| 插件测试 | `npm run test:plugin` | 102 项全部通过，连续 5 次运行结果一致 |
| 插件清单 | `claude plugin validate <插件根>` | 通过，有一条关于 README 安装行的提示 |
| hook 加载与注入 | `claude -p /context --plugin-dir <插件根>`，Claude Code 2.1.296（CLI）与 2.1.345（桌面 App 自带） | 见下表 |

### hook 冒烟结果（两个版本一致）

| 场景 | 结果 |
|---|---|
| 没有 `.vibe/` 的目录 | hook 执行成功，输出为空 |
| 祖先目录里有 `.vibe/` 但没有 `progress.md` | 输出为空 |
| 带 `.vibe/progress.md` 的工程 | 注入约定，约 580 tokens，启动提示行显示记忆根 |
| 同上，区域设置设为 `zh_CN.GBK` | 注入内容完整，无乱码 |
| 加载的插件 Skill | 恰好五个：`vibe:clarify`、`vibe:spec`、`vibe:decompose`、`vibe:implement`、`vibe:workbench` |
| 在 git worktree 中启动 | 解析到主仓库所在的记忆根，并提示该记忆根在会话目录之外 |

## 尚未验证

- 真实宿主中的模型行为评测（设计文档 §12）。
- 上下文压缩路径：`SessionStart(compact)` 与压缩尾注。
- 桌面 App 里启动提示行和 hook 错误的显示方式。
- Windows：安装、计划任务、`--state-root`、编码。
- 通过 marketplace 安装。
- 系统服务的真实安装、升级与卸载。
