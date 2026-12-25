# 决策

完整的设计取舍见 `docs/claude-code/DESIGN.md`。这里记录实现层面的决定。

## D-101：分支根就是插件根

**状态：** 已接受

分支根是唯一的源码、安装和构建根。`.claude-plugin/` 放清单，`skills/`、`hooks/`、`context/`、`agents/`、`runtime/`、`scripts/`、`tests/`、`schemas/`、`shared/`、`docs/` 直接位于分支根下。

## D-102：一份运行时，服务本宿主

**状态：** 已接受

本分支只维护 Claude Code 宿主的实现。与宿主无关的能力（Task 状态机、证据规则、Workbench 同步协议、共享契约）沿用既有代码；不保留其他宿主的运行时、适配层、启用探测或标识。

## D-103：设备状态按宿主隔离

**状态：** 已接受

设备状态放在 `<CLAUDE_CONFIG_DIR 或 ~/.claude>/vibe-worklog/`，由 `stateHome(env)` 统一解析，可用 `VIBE_STATE_HOME` 覆盖。回执的 owner 为 `claude`。本插件不读取、不推断其他宿主插件的状态目录；Vibe Task 不能跨宿主续做。绑定与凭据永不写进 `.vibe/`。

## D-104：同步服务只由 service-install 启动

**状态：** 已接受

除 `workbench service-install` 和系统服务管理器外，任何命令都不启动、不替换后台同步服务。某个工程停止同步的途径是 `workbench disconnect` 或 `workbench service-uninstall`。运行时不判断“插件是否启用”。

## D-105：系统服务运行状态根下的稳定副本

**状态：** 已接受

`service-install` 把构建产物复制到 `<状态根>/runtime/<版本>/`，服务定义指向这份副本。安装前核对已有服务定义的归属，不属于本插件时拒绝安装，不卸载、不覆盖。macOS 的服务名是 `com.vibe-coding.codex.syncd`，Windows 的服务名是 `VibeCodingCodexSyncd`。旧的同名计划任务只用于迁移，服务安装成功后删除。

macOS 保留用户登录域的 LaunchAgent；主服务由 launchd 在异常退出后重启，另一个 `.watchdog` Agent 每 60 秒短暂运行。它只处理同一受管进程连续两次心跳停滞（超过 90 秒），不处理正常退出、缺失实例、身份不明或业务同步错误。采样间隔超过 90 秒或时钟回退后宽限 120 秒；看门狗的恢复请求每 10 分钟最多 3 次，不限制 launchd 自身异常重启。`kickstart -k` 按 label 操作，最后复核与系统调用之间仍有进程切换窗口。

安装、卸载、看门狗共用 plist 旁的互斥锁。安装暂存副本，先停看门狗再停主服务，确认新代次、构建、进程锁和心跳，再验收看门狗及主服务。失败时尝试恢复之前的定义、副本和已加载任务；无法证明已停时保留文件并提示人工检查。卸载仅在确认停用后清理。临时 `VIBE_WORKBENCH_LAUNCHD_DIR` 使用按状态根隔离的测试 label，必须同时隔离 `VIBE_STATE_HOME`，避免触碰生产副本。

## D-106：记忆根只有一个解析器

**状态：** 已接受

`locateMemoryRoot`（`runtime/project.ts`）是唯一的解析器：git 主工作树优先，其次向上最近的带 `.vibe/` 的目录，两者不同即冲突。hook 额外要求 `.vibe/progress.md` 存在，并且不越过用户主目录。

## D-107：hook 是 CLI 的只读子命令

**状态：** 已接受

SessionStart hook 以单条 shell 命令字符串经 `${PLUGIN_ROOT}` 占位符调用 `node "${PLUGIN_ROOT}/scripts/vibe.mjs" hook session-start`（Codex 的 hook 处理器没有 `args` 字段，且 hook 进程 cwd 是会话工作目录；占位符由 Codex 展开，不能用只在 POSIX shell 下生效的 `$PLUGIN_ROOT`——Windows 的 hook 命令在 PowerShell 里执行），只依赖 Node 一种运行时，stdout 只输出纯 ASCII JSON。hook 失败时会话照常进行。

## D-108：构建产物入库

**状态：** 已接受

Claude Code 安装插件时不执行构建，所以 `dist/` 入库。`npm run build` 校验清单、`package.json` 与 CLI 的版本一致，并写入构建身份 `dist/runtime/build-info.json`。测试会检查入库的 `dist/` 是否与源码一致。

## D-109：Task 与审查契约保持不变

**状态：** 已接受

本次迁移改变的是宿主外壳与设备状态的位置。Task 的数据契约、状态迁移、证据新鲜度规则和 reviewer 摘要绑定保持不变；reviewer 的输出格式与 `task apply-review` 的校验规则对齐。修改这些契约需要新的需求基线和回归证据。

## D-110：Windows 使用 SCM 管理同步生命周期

**状态：** 已接受

Windows 由 Service Control Manager 管理 `VibeCodingCodexSyncd`，WinSW 2.15.0 作为随插件分发的固定版本包装器。服务设置为自动启动、延迟启动并在失败后 5 秒重启。服务账户使用 `LocalSystem`，状态根通过显式 `VIBE_STATE_HOME` 保持为当前 Codex 用户的 `~/.codex/vibe-worklog/`。安装前校验服务和旧计划任务归属，先成功启动 SCM 服务，再删除旧计划任务。卸载只删除属于本插件的服务与旧任务。
