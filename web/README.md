# Workbench Web · Engineering Library

**v0.2.0 · React / TypeScript / Vite · Mock-first 交互验收版**

这是全新 React 前端，不是旧 HTML 原型的外壳。面向原 Workbench 工程资产、组织知识、版本审查和绑定管理业务，兼容目标为 schema 7；本版本不接入任何真实服务端，也不参与插件同步。

## 直接体验（不需要 npm）

解压并双击 `Workbench-Preview.html`。该文件由本项目 React/TSX 源码编译生成，是离线预览，不是主要开发源码。浏览器若限制本地文件的 localStorage，示例数据仍可在当前页面运行，刷新后可能恢复初始值。也可用任意静态服务器托管该单文件。`previews/` 为实际 Chromium 渲染的界面。

## 正式开发

建议 Node.js 22 LTS 或兼容版本，npm。

```sh
cd Workbench-Web
npm install
npm run dev
```

Vite 会显示本地开发地址（默认 http://127.0.0.1:5173）。

```sh
npm test                  # 独立 Mock 数据层测试
npm run typecheck         # 完整 React / TS 类型检查
npm run build             # 正式生产构建，输出 dist/
npm run preview           # 本地预览 dist/
npm run build:standalone  # 标准构建后生成单文件预览
```

**本次环境限制：** npm 仓库 DNS 访问失败，未安装项目依赖，未生成 package-lock.json，未执行标准 Vite 构建和完整官方 React 类型声明检查。`package.json` 固定直接依赖版本，接收方首次联网安装后建议提交生成的 lockfile。交付的离线预览使用当前环境已有的 React 18.2.0 与 ReactDOM 18.2 系列运行时，通过 TypeScript 编译同一份源码后离线组装，已进行实际 Chromium 操作测试；它不是经过 Vite 生产构建的 dist，也不用于生产部署。详见 `docs/TEST-RESULTS.md`。

## 工程结构

```
Workbench-Web/
  src/
    app/                # 应用壳、路由状态、全局交互上下文
    api/                # 类型契约、Mock 实现、数据种子、接入门面
    components/         # 自有基础控件、Markdown / Task 阅读器、差异组件
    features/           # 工程总览、工作空间、组织知识、业务弹窗
    design-system/      # 自有设计 Token、主题、布局及响应式样式
    main.tsx            # React 入口
  public/               # 自绘品牌 SVG
  scripts/              # 标准 Vite 输出转离线预览
  tests/                # Mock 测试与离线浏览器验收脚本
  docs/                 # 设计说明、后端接入边界、测试和许可证
  previews/             # 实际界面截图
  Workbench-Preview.html
  package.json
  vite.config.ts
  tsconfig.json
```

有意不引入 Next.js、模板化后台组件库、大型 UI 库或额外状态管理依赖。React Context 共享导航和刷新状态，页面局部状态由 hooks 管理；类型化异步 `WorkbenchApi` 是后续接入服务端的端口。随着实际 API 接入，可在端口内加入缓存与请求策略（如 TanStack Query），再按实际需求替换编辑器为 CodeMirror。当前 Markdown 阅读器支持标题、段落、列表、任务项、代码、引用、基本表格；不会执行原始 HTML。编辑器为带行号的原生文本编辑器，不宣称具有 CodeMirror 的语法高亮、撤销管理或插件功能。

## 已实现的主要交互

- 总览：工作空间索引、排序、筛选、云端版本和审查待办，近期变更跳转。
- 工程工作台：文件分类及筛选、Markdown、只读 Task、文本编辑、新建删除、版本轨迹与历史恢复。所有普通文件写入携带预期版本；409 保留草稿并显示最新内容；离开未保存草稿时提示。
- 知识来源：基线/组织/工程副本三方逐行比较，刷新审查、显式采用、保留副本、解除来源。采用时重新检查修订和文件版本。仅显示文本差异，不执行自动合并。
- 组织知识：树、祖先作用域、规则/Skill/文档查看、创建编辑删除、组织节点新增重命名。支持查看多文件知识与编辑已有选定文件；新增 Skill 当前只创建 SKILL.md，未实现附件增删 UI。
- 工作空间：标准模板初始化、JSON 文件数组导入、显式知识选择、预检与提交、重命名/组织位置、示例 Key 查看、归档。
- 系统：Ctrl/Cmd+K 搜索跳转、Ctrl/Cmd+S 保存、明暗主题、窄屏折叠导航、恢复 Mock 数据。

示例数据来自上一版 Workbench 前端的虚构工程资产，所有 Key 都是不可认证的示例值。模拟修订、序列、来源、归档在当前页面中真实改变；若浏览器允许，保存在 localStorage，设置中可以重置。它不是多用户/多标签并发数据库，不保证跨标签同步。指纹只是 Mock 演示值。UI 没有在线设备、真实同步进度、任务执行器或多租户管理；这些均不属于既有服务端契约。

## 接入真实接口的下一步

见 `docs/API-BOUNDARY.md`。本版本只做视觉和交互验证，不包含真实 BFF、真实鉴权、云端访问、网络 API 或插件修改，不需要也不应填入真实 Admin Token、Workspace Key。
