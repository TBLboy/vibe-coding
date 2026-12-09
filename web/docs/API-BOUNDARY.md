# Mock 与真实 API 的接入边界

`src/api/contracts.ts` 是前端领域端口，`src/api/mock.ts` 是当前唯一实现。组件经 `src/api/index.ts` 使用 API。聚合 Snapshot 与 SourceView 是前端视图模型，并非新增 HTTP DTO；后续真实实现要将现有 API 的分页 Change Feed、当前文档、组织知识和来源响应映射至视图模型，不能假设服务器有 `/snapshot`。

| 前端端口 | 原 Workbench 对应 API（兼容目标 schema 7） |
|---|---|
| snapshot / workspaces | GET /api/workspaces；GET /api/healthz |
| snapshot / files and revisions | GET /api/workspaces/{id}/changes?since=&limit=；GET /api/workspaces/{id}/documents/{encodedPath}?version= |
| write | PUT / DELETE /api/workspaces/{id}/documents/{encodedPath}；If-Match，Idempotency-Key |
| sourceDiff | GET /api/workspaces/{id}/sources/{sourceId}/diff |
| adopt | POST /api/workspaces/{id}/sources/{sourceId}/update?confirm=overwrite_workspace_copy；使用真实 orgRevision、orgHash、readVersions |
| detach | POST /api/workspaces/{id}/sources/{sourceId}/detach?confirm=detach_source |
| preview / create | POST /api/workspaces/preview；POST /api/workspaces；旧工程 POST /api/workspaces/import |
| preview / inherit | POST /api/workspaces/{id}/knowledge/check；POST /api/workspaces/{id}/knowledge/import |
| rename / archive / key | PATCH /api/workspaces/{id}；DELETE /api/workspaces/{id}?confirm=archive_workspace；GET /api/workspaces/{id}/key |
| saveNode / snapshot nodes | POST /api/org/nodes；PATCH /api/org/nodes/{id}；GET /api/org/tree；GET /api/org/scope?nodeId= |
| saveKnowledge / deleteKnowledge | POST /api/org/nodes/{id}/knowledge；GET/PATCH/DELETE /api/org/knowledge/{id}；真实 revision / If-Match / confirm |
| reset | 仅演示功能；生产不应保留 |

映射依据上一版前端真实 API 接入说明。此版本未执行真实 API 集成，不把 Mock 检验当作后端契约一致性的证明。Mock 的异步延迟、状态码、fingerprint、修订与模拟 Key 仅服务于界面设计，不能充当生产权限或版本校验。Mock 预检对冲突采用返回调整、拒绝提交的保守流程；后续根据真实 API 的 resolutions 细化冲突策略。

接入时使用同源 BFF 或现有受保护代理，Admin Token 保持服务端持有，浏览器不能直存管理凭据。Workspace Key 仅主动查看，并保留服务端权限检查。Codex/OpenCode 插件自动同步仍独立运行，不依赖 Web 前端。无需修改后端 schema 或绑定协议。
