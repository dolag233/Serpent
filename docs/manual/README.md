# Serpent 扩展手册：插件、脚本与 MCP

这组手册面向希望为 Serpent 编写插件、运行批量脚本或通过 MCP 连接外部 AI 工具的用户和开发者。

## 从哪里开始

| 目标 | 入门 | API 参考 |
| --- | --- | --- |
| 编写插件 | [插件开发指南](plugins/development.md) · [最佳实践](plugins/best-practices.md) | [插件 API 参考](plugins/api-reference.md) |
| 编写与运行脚本 | [脚本开发指南](scripts/development.md) | [脚本 API 参考](scripts/api-reference.md) |
| 接入 MCP | [MCP 开发指南](mcp/development.md) | [MCP API 参考](mcp/api-reference.md) |

脚本与 MCP 共用同一套受控操作能力。你可以直接在桌面脚本窗口运行脚本，也可以由已连接的 MCP 客户端调用 `serpent_script_run` 请求执行，并在桌面端弹窗确认后运行。

## 三种方式如何选择

- 需要菜单、设置页、工具栏或扩展面板等长期能力：使用**插件**。
- 需要一次性批处理或复用已保存的脚本，或让 Agent 远程请求执行并经弹窗确认：使用**脚本**。
- 需要让外部 AI Agent 查询和整理资产：使用 **MCP**。

## 安全与边界

- 脚本运行在受限 JS/TS 沙盒中，不提供 Node.js 内置模块、任意文件系统、SQLite 或任意网络访问，也无法读取磁盘上的绝对路径。
- 受限插件同样只能使用 Serpent 提供的接口；权限声明明确、涉及文件变更的动作需要用户确认。
- MCP 是 Serpent Desktop 内嵌的本机 loopback HTTP 服务（默认关闭），可在「设置 → MCP」中启停、复制客户端配置或随时撤销授权。
- 远程通过 MCP 调用 `serpent_script_run` 执行脚本时，每次都会在桌面弹出审批窗并显示解析出的真实权限和代码预览，经用户允许后才执行。

## 更多参考

- [插件分发与更新](plugins/distribution-and-updates.md)：GitHub Release、ZIP 与文件夹安装方式。
- 如果本页与具体参考有差异，请以 [脚本 API 参考](scripts/api-reference.md) 和 [MCP API 参考](mcp/api-reference.md) 为准。
