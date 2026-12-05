import { readFileSync } from "node:fs";

export interface TemplateFile { path: string; content: string }
export interface TemplatePack { type: string; version: number; files: TemplateFile[] }

export const TYPE = "engineering-dev";
export const VERSION = 5;

const BEGIN = "<!-- VIBE-PROJECT-GENERAL:BEGIN -->";
const END = "<!-- VIBE-PROJECT-GENERAL:END -->";

// Generic rules are the authoritative "engineering-dev" template source. Local packages no longer carry a copy.
const rules = readFileSync(new URL("./general-rules.md", import.meta.url), "utf8").replace(/\r\n/g, "\n").trim() + "\n";

const agents = `${BEGIN}\n${rules}${END}\n\n## 项目级规则\n\n（暂无，可在此补充项目级规则。）\n`;

const progress = `# Project Progress

## Current stage

Not yet established.

## Completed milestones

None recorded.

## Durable decisions

None recorded.

## Known limitations

None recorded.

## Important remaining work

Not yet established.

<!-- Maintain current facts, not an append-only diary. Update only on durable changes; distinguish verified and unverified behavior, link relevant authoritative records, reconcile stale summaries. -->
`;

const requirements = `# Requirements Index

| id | title | status | version | tasks |
|---|---|---|---|---|

<!-- 每次创建 / 激活 / 取代基线时同步更新本表。 -->
`;

const lessons = `# Lessons Index

| id | 类型 | 状态 | 关键词 | 摘要 |
|---|---|---|---|---|

<!-- 每条经验独立成文件；先查索引再写，合并同类机制并维护状态、关键词与摘要。记录触发条件、证据和预防方法，不把未确认原因写成事实。 -->
`;

// Framework defects only: the project's own business-code bugs belong in lessons or a Task.
const defects = `# Framework Defects

<!-- 只记录 Vibe Coding 框架自身的缺陷：规则、人格文档、脚本、插件、模板、框架文档。
     业务代码缺陷走 .vibe/lessons/ 或当前 Task。维护当前状态，不写流水账。
     每条含：现象、复现步骤、期望与实际、涉及文件、状态（未修复 / 已修复 / 已绕过）。 -->

## DEF-001 <简短标题>

- 现象：
- 复现步骤：
- 期望 / 实际：
- 涉及文件：
- 状态：未修复
`;

export const engineeringDev: TemplatePack = {
  type: TYPE,
  version: VERSION,
  files: [
    { path: "AGENTS.md", content: agents },
    { path: ".vibe/progress.md", content: progress },
    { path: ".vibe/docs/.gitkeep", content: "" },
    { path: ".vibe/requirements/README.md", content: requirements },
    { path: ".vibe/tasks/.gitkeep", content: "" },
    { path: ".vibe/lessons/README.md", content: lessons },
    { path: ".vibe/framework/defects.md", content: defects },
  ],
};
