# 开发者文档

面向要在本地开发 Serpent、或成为项目贡献者的人：环境搭建、架构、测试、打包与贡献流程。

开发者文档分两部分：

## 第一部分：软件开发

面向参与 Serpent 本身开发的开发者：架构、源码构建、测试规范。

- [环境搭建](setup.md)——依赖、首次构建、开发环境
- [构建与打包](build-packaging.md)——package / make / 发布流水线 / 签名
- [架构](architecture.md)——进程模型、目录结构、关键设计
- [测试](testing.md)——测试体系与运行方式
- [新增媒体格式支持](media-format-support.md)——从共享注册表到导入、预览、过滤、协议和验收
- [分支与开发工作流](workflow.md)——分支策略与贡献流程
- [贡献指南](contributing.md)——开源协作、Pull Request 与代码门禁要求
- [术语表](../glossary.md)——核心领域术语
- [贡献者名单](https://github.com/dolag233/Serpent/blob/main/CONTRIBUTORS.md)——已被项目接受并合并的贡献列表

## 第二部分：扩展开发

面向编写插件、脚本、MCP 适配器的开发者。**不需要了解软件架构**，直接看[扩展作者手册](../manual/README.md)：

- [插件开发指南](../manual/plugins/development.md) + [最佳实践](../manual/plugins/best-practices.md) + [API 参考](../manual/plugins/api-reference.md)
- [插件分发与更新](../manual/plugins/distribution-and-updates.md)
- 官方插件参考实现：
  - [Serpent-Plugin-Renamer](https://github.com/dolag233/Serpent-Plugin-Renamer)——非受限模式（`unrestricted`），基于 Host 标准对话框与列表控件实现资产批量重命名与实时改动预览
  - [Serpent-Plugin-MediaConverter](https://github.com/dolag233/Serpent-Plugin-MediaConverter)——媒体转码与压缩扩展，演示多规格媒体计划、后台 Job 队列任务生命周期与全平台包分发（`any`）
  - [Serpent-Plugin-ImageUpscaler](https://github.com/dolag233/Serpent-Plugin-ImageUpscaler)——非受限模式（`unrestricted`），演示外部 AI 推理二进制文件管理、跨平台独立 ZIP 分流打包发布（`darwin-arm64` / `win32-x64`）与分块内容回写
  - [Serpent-Plugin-SerpentBoard](https://github.com/dolag233/Serpent-Plugin-SerpentBoard)——非受限模式（`unrestricted`），基于侧栏视图、自定义格式查看器（`.serpboard`）、格式筛选项与缩略图提供者实现的无限参考画板与评审批注插件
- [脚本开发指南](../manual/scripts/development.md) + [API 参考](../manual/scripts/api-reference.md)
- [MCP 开发指南](../manual/mcp/development.md) + [API 参考](../manual/mcp/api-reference.md)

最终用户使用插件的方法见[插件使用](../user-guide/plugins.md)，浏览器扩展见[浏览器扩展](../user-guide/browser-extension.md)，自动化脚本和 MCP 见[自动化功能](../user-guide/automation.md)。
