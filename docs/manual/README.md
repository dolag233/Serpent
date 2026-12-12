# Serpent 扩展作者手册

本目录面向为 Serpent 编写 **插件（Plugins）**、**自动化脚本（Scripts）** 与 **MCP 客户端集成** 的开发者，所有扩展表面共享统一的 164 项自动化网关命令契约、能力权限模型、无路径泄露投影与可撤销操作历史。

## 手册目录

- **插件手册（`plugins/`）**
  - [插件开发指南](plugins/development.md)：标准插件与受信任插件架构、命令/视图/检视器扩展点及官方示例（含 `SerpentBoard`、`Batch Renamer`、`MediaConverter`）。
  - [插件 API 参考](plugins/api-reference.md)：23 个 `serpent.*` Guest 命名空间、UI 对话框与文件选择器（`ui.pickFiles`）、自定义视图四位置挂载、跨格式 `replaceContent(..., { newFileName })` 及插件专属存储/作业接口。
  - [插件最佳实践](plugins/best-practices.md)：错误边界、大批量分页、`dryRun` 预检与幂等设计。
  - [分发、预装与更新](plugins/distribution-and-updates.md)：开箱预装官方插件、社区封面与安全代理 README 渲染、全局/资源库作用域、崩溃归因与卸载数据清理。
- **脚本手册（`scripts/`）**
  - [脚本开发指南](scripts/development.md)：QuickJS 沙箱触发上下文、队列控制（`serpent.jobs.*`）、批量重连与文件计划确认。
  - [脚本 API 参考](scripts/api-reference.md)：完整 `serpent.*` 命名空间签名与返回值说明。
- **MCP 手册（`mcp/`）**
  - [MCP 接入指南](mcp/development.md)：无状态显式 `libraryId` 路由、多模态 `image` 内容块、新标签页无损导航与二阶段危险操作确认挑战。
  - [MCP 工具参考](mcp/api-reference.md)：全部 `serpent_*` 工具清单（语义搜图、衍生图读取、AI 图层写回、序列/精灵图、3D PBR 材质、查重、忽略规则、文本/ZIP、零凭据同步、队列管理与桌面联动）。
