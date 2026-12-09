# Workbench 服务端收尾 — 2026-12-09

## 基线与范围

服务端取自 `Vibe-Coding-Workbench-Integration-v0.2.1.zip`，插件对照取自 `vibe-coding-plugin(1).zip`。只修改独立 Workbench 服务端，不改正在由另一 Agent 收尾的插件。保留原 API、数据库 schema 7、workspace / Key、组织知识库、同步路径、模板、版本、change feed、冲突协议。没有部署腾讯云，没有访问生产数据库。交付包标识为 server-hardening-r1，非新的公共协议版本；package.json 的原有版本保持不变。

## 已确认并修复的服务端缺陷

`server/http/router.ts` 原来在等待请求体之前认证工作空间 Key，等待期间可能有其他请求归档工作空间或内部 Key 签发函数替换凭据。真实 HTTP 测试复现：归档后的在途 PUT 返回 200；Key 替换后的在途 DELETE 返回 200；归档后的在途 connect 返回 404 而非既定 410。修复：保留早期认证；读完请求体后重新校验，在写事务内、幂等结果读取及变更之前再次检查；避免已结束的请求流等待 end 事件导致挂起。覆盖 connect、PUT/DELETE、knowledge/check、knowledge/import、sources/update。没有新增接口，也没有新增 Key 轮换 API；轮换测试直接调用已有内部签发函数。已提交的操作不能由随后发生的归档撤销。客户端解绑是本地生命周期问题，不由服务器代替处理。

## 公共契约对齐阻塞项

最新插件的 `shared/team-contracts/layout.ts` 和 SHA256SUMS 退回 `.opencode/skill/` 规则；`runtime/workbench/scan.ts` 也扫描旧路径。服务端仍只接受 `.agents/skills/`。除 layout.ts 外，其余共有 TypeScript 契约内容一致（已逐文件对比）。服务端导出的工程初始化模板与最新插件 `shared/team-contracts/templates/engineering-dev.json` SHA-256 完全一致：bdd3b7e45f1a0e839b9434d73c92984ad9ff7938a48c997084f076c3c07c31cc。

插件 Agent 应使用本包 `shared/team-contracts/layout.ts`，同步 SHA256SUMS，修复公共扫描路径及相关文件路径验证、私有状态边界、文档、测试与构建产物。保留插件 `shared/team-contracts/templates/`，不得整目录覆盖丢失模板。两个宿主共同使用 `.agents/skills/`，不新增旧路径别名或双写。不修改正在收尾的插件源码。

## 测试证据

- 环境：Linux，Node 22.16.0，真实本机 HTTP 与临时磁盘 SQLite。
- 修复前新增第一批 4 项测试：1 PASS / 3 FAIL（上述三项缺陷）。见 `test-evidence/repro.log`。
- 修复后新增专项测试：5/5 PASS，包括双客户端同版本争用仅一个成功、另一个 409；后续显式写入、删除、恢复、分页序列连续、Key 隔离、新旧 Skill 路径校验、知识路由重新认证。
- `npm run test:core`：92/92 PASS，0 fail，0 skip。包含既有 87 项，见 `test-evidence/full.log`。
- `tsc --noEmit -p tsconfig.core.json --typeRoots /opt/nvm/versions/node/v22.16.0/lib/node_modules/ts-node/node_modules/@types`：PASS，使用环境现有 TS 5.8.3 / @types/node 25.1.0。锁定的 TS 5.9.3 / @types/node 22.20.5 未在本轮安装成功，离线 npm ci 缓存缺少 undici-types，因此不能声称锁定版本的 npm run verify 已执行。部署前按锁文件安装并运行 verify。
- 真实 Codex/OpenCode 客户端持续自动同步与生产腾讯云验收：NOT RUN；本轮双客户端测试是 HTTP 协议测试，不是实际宿主运行验证。
- 无吞吐量、长时间负载或生产可用性承诺。

## 腾讯云部署前检查

1. 确认当前运行代码、数据库 schema、配置及备份；本包以 v0.2.1 为基线，不覆盖生产独有改动。使用现有 TLS / 反向代理及服务进程管理方式，不公开新增端口，不变更 Key。
2. 用 SQLite 一致性备份（例如 VACUUM INTO），验证备份能恢复；不直接复制活跃 WAL 数据库的单个主文件。备份必须限制访问权限，因为含工程内容和凭据。
3. 在备份副本上只读核对旧 Skill 路径记录（包括归档与历史记录）。schema 7 可分别检查 `document.path`、`change.path`、`org_knowledge_file.path`、`org_source.workspace_path`、`org_source_file.path` 是否以 `.opencode/skill/` 开头。若存在，暂停切换，先单独确认处理方案，不自动迁移。即使已删除的旧路径也可能出现在历史 change feed。
4. 等待插件 Agent 恢复公共路径契约，核对两端共享 TypeScript 文件和 SHA256SUMS，再发布匹配版本。
5. 在隔离环境按锁文件 `npm ci`、`npm run verify`。使用实际配置运行 `npm run start:team`，检查 `/api/healthz` 的 ok 和 schemaVersion=7。使用专用测试 workspace 验证双向同步、409、401/403、410、备份与恢复；不使用生产工程日志做破坏性测试。
6. 采用现有服务管理方式切换代码，保留配置、TLS、数据库、Key；复核健康与专用 workspace。异常时回退代码并评估数据状态，不盲目覆盖当前数据库。未完成真实宿主验收和部署检查前，不宣称整套系统正式发布通过。
