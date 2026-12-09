# 设计说明 · Apple-inspired Engineering Library

## 设计基线

- 原型：用户提供的 Workbench HTML 原型；上一版 `Workbench-Engineering-Archive-v0.1.0.zip` 的业务页面、示例数据及 API 映射作为功能基线。
- 官方技术模板：Vite React–TS starter（https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts）。本项目按官方脚手架结构手工搭建，没有使用旧 HTML/JS 作为应用实现。
- 视觉规范：Apple Human Interface Guidelines 的 [Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)、[Split views](https://developer.apple.com/design/human-interface-guidelines/split-views)、[Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars)，以及 Finder/Xcode 的目录、上下文工具栏、Inspector 模式。参考了 [macOS Tahoe portfolio 的 Finder 概念](https://github.com/nerdynikhil/macos-tahoe-portfolio) 和 [hyperExplorer 的文件管理结构](https://github.com/callback-io/hyperExplorer)。未复制其视觉资产或代码，未使用模拟整个桌面的主题模板。没有声称采用 Apple 官方 Web UI Kit；这是自有设计实现。

## 设计决策

1. **真正的资料库，而不是报表面板。** 总览以可操作的工程索引、变更记录和来源队列为主；首页唯一的重点视觉区以自绘工程档案插画说明产品。没有重复 KPI 卡片、泛化趋势图或无意义徽章。
2. **窗格优先。** 左侧为工程导航，文件工作台再用浏览器/内容/检查器三栏组织信息。按实际任务显示控制；检查器可隐藏，窄屏用覆盖式窗格。不同工作模式保留一致的导航结构。
3. **原生材质与自有图形。** 系统字体、蓝灰色基底、清晰内容层级、克制的透明材质、微弱边框和阴影、蓝色操作焦点。状态以小圆点和文本表达，色彩有语义，不把每个字段都变成标签。原创 SVG 品牌、文件夹、功能图标与工程记录插图；不依赖远程字体、CDN 或第三方图像。
4. **专业的阅读与审查。** Markdown 有清晰标题、复选项、代码和引用。Task JSON 以交付契约、阶段、验收、验证证据表达，不能改变 Runtime 状态。三方来源用真实模拟内容比较，红色标记基线被至少一侧替换/删除的行，绿色标记新增/替换行；不是自动合并工具。
5. **动作与事实一致。** 来源状态不是本地同步冲突；模拟数据不是生产 telemetry。预检和提交分离，危险操作需要确认，版本不符拒绝写入。
6. **明暗一致。** 使用同一套 CSS Variables，支持系统字体、focus-visible、键盘快捷键、原生 dialog 焦点限制、窄屏可达性及 reduced-motion。没有正式完成 WCAG 审计或 Safari/macOS 真机验收。

## 没有为追求视觉而改变的边界

- 不新增业务实体，不改变 .vibe/、AGENTS.md、.agents/skills/ 或 Task 格式。
- 不引入真实客户端同步、任务执行、设备管理、用户/成员体系。
- 不复制桌面交通灯、Finder 商标、SF Symbols 字体或第三方私有视觉资源。
