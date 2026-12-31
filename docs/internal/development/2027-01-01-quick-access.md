# 快捷访问、图片预览和插件兼容性

| 需求 | 实现 | 自动化 | 实机和平台 |
| --- | --- | --- | --- |
| 再按空格关闭静态图片，保持播放和适应窗口快捷键 | src/renderer/App.tsx:15774，src/renderer/zoomable-preview-image.tsx:536 | tests/e2e/tiff-image-preview.test.ts:73、89 | 隔离 macOS Electron 打开、解码、关闭 TIFF。未实测所有播放格式 |
| 右键、拖入、添加当前位置、固定项排序 | src/renderer/NavigationSidebar.tsx:3932，src/renderer/QuickAccessSection.tsx:82，src/renderer/AssetContextMenu.tsx:562 | tests/e2e/folder-context-menu.test.ts:724，tests/unit/quick-access.test.ts:22 | macOS 实机查看侧栏和右键，隔离截图确认固定文件夹、合集和常用文件夹可区分。链接和智能合集未单独实测 |
| 常用文件夹与开关 | src/renderer/quick-access.ts:72、83，src/renderer/AppSettingsPages.tsx:819 | tests/unit/quick-access.test.ts:32、53，tests/e2e/folder-context-menu.test.ts:724 | macOS 隔离设置搜索、关闭和重新开启，未做进程重启验证 |

每个资源库单独保存固定项和最近访问过的 100 个文件夹的计数。进入至少三次后候选，按次数、最近访问排序取五个。固定项不重复展示，手动移除后不自动回填，重新添加可恢复。设置是本机全局开关。复用 NavRow、Section、IconActionButton、设置开关和现有导航。Luna 指出本地写入异常可能打断导航，已隔离统计写入失败，主动保存失败给出提示。

- 使用隔离构建目录及隐藏窗口运行 `playwright test tests/e2e/{folder-context-menu,tiff-image-preview}.test.ts --workers=1 -g "quick access|opens a TIFF viewer"`。首次合集选择器同时匹配外层和按钮，且隔离目录缺少 OIIO。限定按钮并指定项目 OIIO 后 2 项通过，增加当前位置和设置搜索检查后再次 2 项通过。实机开发窗口最初显示翻译键，更新语言目录后截图确认中文已生效。
- `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/unit/quick-access.test.ts` 通过 3 项。TypeScript API 定向检查 15 个文件无诊断。Windows 和打包版未执行。
- SerpentBoard 仅有画板内部渲染调整，`vitest run tests/large-image-and-zoom.test.ts` 通过 9 项，已发布 0.1.2。安装包 SHA-256 与 GitHub 资产一致。插件池 `npm run catalog:check` 通过，V1、V2 均已更新。批量重命名新排序使用 orderOnly，自动命名使用 settings-editor，Serpent 0.4.2 尚无对应支持，因此没有覆盖已发布包或分发不兼容的插件。

## 侧栏拖拽回归

| 需求 | 实现 | 自动化 | 实机和平台 |
| --- | --- | --- | --- |
| 拖动时只显示偏离指针的源图标 | src/renderer/NavigationSidebar.tsx:3681 | tests/unit/navigation-sidebar.test.ts:2090、2116、2132、2418 | 单测检查托管文件夹、链接文件夹、合集及快捷访问的原生拖影调用。页面截图不包含系统拖影 |
| 插入线跟随目标行，顶层左侧仍允许根操作 | src/renderer/styles.css:2527，src/renderer/NavigationSidebar.tsx:2286 | tests/e2e/nav-pane-background.test.ts:349、591 | macOS 隔离 Electron 实拖，Windows 和打包版未执行 |

Luna 指出快捷访问、合集源图标和顶层空白命中缺少直接证据，已补相应用例。非自定义排序时，链接文件夹仅为快捷访问提供拖放数据，关闭快捷访问后仍禁用拖拽。旧测试读取行内 padding，现改查计算样式。空操作检查改为对比新增通知 ID，避免旧通知自然消失造成误报。

真实拖动从行下缘移到中间再到上缘时，反复出现 dragover 只命中外层行容器。同步读取布局会改变复现结果。插入线移除时原来同步切回 content-visibility: auto，现在保持行容器的渲染方式不变，仅扩大绘制边界。移除调试探针后，跨行重排和移回根目录再嵌套均通过。定向运行 `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/unit/navigation-sidebar.test.ts tests/unit/quick-access.test.ts`，按拖放、落点和排序用例名称筛选，22 项通过。

最终运行 `playwright test tests/e2e/{nav-pane-background,folder-context-menu}.test.ts --workers=1 -g 'quick access|sidebar folder drag|folder-section|right-clicking the blank area'`，5 项通过。截图范围扩大到文件夹分组后再运行单项，确认蓝线和三角标记完整。Luna 复核未发现阻断问题。
