---
name: workbench
description: Vibe 工程初始化（生成 .vibe 与 AGENTS.md，不是 CLAUDE.md）、Workbench 连接与绑定、同步状态与冲突处理。
---

# Workbench

处理 Vibe 工程的初始化、Workbench 连接、同步状态、冲突、断开和诊断，全部通过插件 CLI 完成。加载本 Skill 不等于用户同意建立工程、连接、重新绑定或解决冲突，这些都要用户明确提出。

## 1 调用 CLI

JSON 经 stdin 传入，用带引号的 heredoc。下文只写各命令的输入字段。

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/vibe.mjs" workbench conflicts --input - <<'JSON'
{ "workspaceRoot": "<工程的绝对路径>" }
JSON
```

- 成功时 stdout 是一行 JSON：`{ok:true, command, ...}`。失败时 stdout 是 `{ok:false, code, message, ...}`，stderr 是 `CODE: message`，退出码为 2–5。每次调用后检查 `ok` 和退出码。
- `workbench status`、`workbench doctor`、`workbench service-install`、`workbench service-uninstall` 可以不带输入，此时省略 `--input -`。前两个带 `workspaceRoot` 时只看单个工程。
- 绑定、凭据和同步状态保存在工程之外的设备状态目录，由 CLI 管理。不手工编辑，不在 `.vibe/` 下另建绑定目录，不把输入写成临时文件。

## 2 Key

1. 默认从环境读取：输入里没有 `key` 时，CLI 用 `WORKBENCH_KEY`，服务地址用 `WORKBENCH_URL`。
2. 用户明确给出 Key 并要求连接时，直接把 `key` 放进本次 `connect` 的输入，不必先让用户改环境变量。Key 因此会出现在本次命令和会话记录里，这是用户知情的选择。
3. Key 只用于本次调用：不写进 Vibe Task、`.vibe/` 下的文件、源码、日志或临时文件，不在回复里复述，不替用户写进 shell 启动文件。不猜测，不轮换。
4. 用户自己创建了含 Key 的输入文件时，只把文件路径交给 `--input`，不读取，不复述其内容。

## 3 初始化

默认路径是远端：在 Workbench 上创建工作区并用 Key 绑定，首次同步会下载远端的工程记录。获得授权的远端连接之前，不做本地初始化。只有用户明确要求本地或离线使用时，才走下面三步，输入都带 `workspaceRoot`：

1. `project inspect`：返回 `memoryRoot`、`memoryExists`、`agentsMd` 等。`memoryExists` 或 `agentsMd.exists` 为 true 时停下并告诉用户。
2. `project prepare-init`：可带 `template`，默认 `engineering-dev`。返回 `files` 和 `previewToken`，把文件清单给用户看。
3. 用户同意后执行 `project apply-init`：加上 `previewToken`（原样带回）、`userApproved: true`，以及与预览一致的 `template`。

初始化生成 `.vibe/`（含 `progress.md`、`requirements/README.md`、`lessons/README.md`、`framework/defects.md`）和 `AGENTS.md`，不生成 `CLAUDE.md`，不覆盖已有文件。用户没有同意时，不传 `userApproved: true`。

## 4 连接

1. 用 `workbench status` 查看当前绑定，`bound` 为 false 表示尚未绑定。它只说明现有的绑定，不证明一把新 Key 对应哪个工作区。
2. 用户明确提出连接且 Key 已就绪后执行：

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/vibe.mjs" workbench connect --input - <<'JSON'
{ "workspaceRoot": "<工程的绝对路径>", "serverUrl": "<https 地址>", "budgetMs": 100000 }
JSON
```

   `serverUrl` 可选，省略时用已有绑定的地址，其次用 `WORKBENCH_URL`。公网地址必须是可验证的 HTTPS，不绕过证书校验。
3. 按返回的 `status` 处理：
   - `connected` 或 `already_connected`：绑定成功。
   - `bound_to_other`：Key 对应的工作区与当前绑定的不同。把当前工作区的身份和类型告诉用户，取得同意后先 `workbench disconnect`，再重新连接。不凭未经核实的 Key 断开。
4. 用户明确要求连接并提供了 Key，只授权这一次绑定。一把 Key 只对应一个工作区，不改变目录名。
5. 连接的结果里，绑定状态与首次同步结果是分开的。读 `sync` 中的 `ok`、`lastError`、`halted`、`warnings`、`conflicts`、`pending`，不把绑定成功当成同步成功。

## 5 同步服务与预算

1. 同步由机器级的后台服务 vibe-syncd 执行，已绑定的工程自动同步。不要循环调用 `workbench sync`。
2. vibe-syncd 只由 `workbench service-install` 安装。在连接过程中或连接之后向用户说明，取得同意后执行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/vibe.mjs" workbench service-install`。
3. 停止某个工程的同步，用 `workbench disconnect`。停止整台机器的同步服务，用 `workbench service-uninstall`。
4. 卸载本插件之前，先征得用户同意并执行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/vibe.mjs" workbench service-uninstall`。它保留已登记的工作区、凭据和 `.vibe/`。
5. `connect` 和 `sync` 的默认预算是 120 秒，与 Bash 工具的默认超时相同。调用时二选一：在输入里传 `"budgetMs": 100000`，或给这次 Bash 调用设置 `timeout: 300000`。

## 6 同步结果

Workbench 是工程的权威共享日志，不是独立的历史备份；它只同步 `AGENTS.md` 与符合条件的 `.vibe/` 文件，Git 同步仍是用户自己的责任。

1. 状态用带 `workspaceRoot` 的 `workbench status` 查看。`workbench sync`（输入 `workspaceRoot`）只用于用户明确要求，或作为必要的即时补救。
2. 读 `phase`、`pendingTotal`、`pendingProcessed`、`pending`、`pulled`、`pushed`、`lastError`、`halted`、`warnings`，区分进行中和失败。还有未解决的冲突时 `ok` 为 false，即使 `transportOk` 为 true。
3. 首次同步：内容相同的文件已经同步；只在本地有的上传；只在远端有的下载；同一路径内容不同时，本地的版本被私下保留，远端的版本被应用。被跳过的文件是警告，不是删除，也不是冲突。
4. 只报告观察到的事实，不编造传输数量。

## 7 冲突

1. `workbench conflicts` 返回每条冲突的 `path`、`kind`、`createdAt`。把路径和类型给用户看。冲突由用户决定，你不选边。
2. 取值有五种：`keep_remote` 采用远端版本；`keep_local` 采用保存下来的冲突副本；`merged` 采用合并后的内容，必须提供 `content`；`accept_delete` 接受删除；`keep_modified` 保留修改过的副本。`keep_local` 和 `keep_modified` 用的是保存下来的副本，不一定是本地最新的修改。
3. 单条用 `workbench resolve`，输入 `workspaceRoot`、`path`、`resolution`。
4. 用户对多条路径给出决定后，用 `workbench resolve-batch` 一次提交。输入 `workspaceRoot` 和 `conflicts`（1–500 项，每项含 `path`、`resolution`，`merged` 另含 `content`）。
5. 某条返回 `cloud_changed` 时，把刷新后的状态给用户看并重新取得决定，不重复上一次的选择。

## 8 断开

用户要求时执行 `workbench disconnect`，输入 `workspaceRoot`。它只移除这台设备上的绑定和 Key，本地的 `.vibe/` 保留。

## 9 排障

用 `workbench doctor` 排障。它检查系统服务是否登记并加载、vibe-syncd 是否在运行且版本一致、已登记的工程目录是否存在、HTTP 与 SSE 是否可达，以及有没有未解决的冲突；返回 `healthy`、`checks` 和 `remediation`。按 `remediation` 处理；涉及安装、重启服务或断开的，先征得用户同意。

- Key 被拒或未知、工作区已归档：报告实际错误，请用户核对凭据，不盲目重试。
- `401` 多为凭据问题，`403` 多为权限范围问题，`410 workspace_archived` 表示该绑定无法再同步，`409` 是版本冲突，超时可能是暂时性的。
- 首次绑定失败与绑定后的同步失败是两回事。暂时性故障由后台重试；授权失败或工作区归档会停止同步。

## 10 远端服务器

只在用户明确要求时操作远端服务器。只读检查不授权创建、导入、归档、重启、迁移、恢复或部署；影响可用性的操作，执行前先确认。

1. 管理员凭据是服务端环境里的 `WORKBENCH_ADMIN_TOKEN`，只使用，不打印。工作区 Key 只在用户明确要求时展示给用户本人。
2. 先取最不侵入的证据：服务状态、脱敏日志、`/api/healthz`、监听端口、磁盘与内存、版本。区分 DNS、TCP、防火墙、代理、TLS 和应用故障。
3. 管理接口：`GET /api/workspaces` 列出；`POST /api/workspaces`，带 `{name,type?}`，新建空白工作区；`POST /api/workspaces/import`，带 `{name,type,files}`，导入；`GET /api/workspaces/{id}/key` 查看当前 Key；`PATCH /api/workspaces/{id}`，带 `{name}`，重命名；`DELETE /api/workspaces/{id}` 归档。
4. 导入要求工程里有 `AGENTS.md` 和 `.vibe/progress.md`，传输前检查敏感内容。导入失败时不改用空白创建。两个创建接口不能重复提交，响应丢失时先核对工作区列表。
5. 归档需要用户明确确认。归档不是清除数据，归档后 Key 被拒。公开接口不提供 Key 轮换，不发明接口，不直接改数据库。
6. 部署或升级前，确认源与目标的版本、服务单元、Node 版本、数据库兼容性和经过验证的备份恢复方案。改动后检查健康接口，并在授权范围内做一次小范围的同步验证。失败时停止改动，保留诊断信息，不盲目重试。

## 11 完成报告

报告工程根目录、已知的工作区名称和类型、绑定状态、实际的同步结果、重要的警告、冲突和下一步。不把绑定成功报告成同步成功，不暴露 Key。简单的连接不需要另写文档，也不需要建立 Vibe Task。
