# 资产浏览与查看器 UX QA 报告

## 基线与结论

- 工单：`Serpent-737cda`（U-01–U-13）、`Serpent-a1af15`（V-01–V-08）。规格分别见 [浏览决策](../ui/2026-12-09-browse-ux-decisions.md) 和 [查看器决策](../ui/2026-12-09-viewer-ux-decisions.md)。
- 分支：`dolag_dev`；基线 HEAD：`d01fd126`；本轮无提交。
- 环境：macOS arm64 开发副本；当前工作树构建，未打包。
- 结论：自动化静态检查、所列定向 UI/Worker 测试和资源库可用性套件通过；**整体验收未完成**。受影响的隔离 Electron E2E 被用户中断且未取得结果；真实桌面 Computer Use / 截图、packaged、Windows 均未执行。21 项逐条追踪如下，均不进入待人类验收队列。

## 命令与结果

| 命令 | 结果 |
| --- | --- |
| `NODE_OPTIONS=--max-old-space-size=6144 npm run lint` | 通过，0 errors / 0 warnings。默认堆上限运行 OOM；加大堆后通过。 |
| `NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck` | 通过：应用与扩展 TypeScript 检查。默认堆上限运行 OOM；加大堆后通过。 |
| `NODE_OPTIONS=--max-old-space-size=6144 npx vitest run tests/unit/zoomable-preview-image-cached-load.test.tsx tests/unit/toast-notifications.test.ts tests/unit/protocol.test.ts tests/unit/canvas-prefix-typeahead.test.ts` | 4 files / 155 tests passed；覆盖原图 URL 解析中的提示、导入撤销提示消费、BrowseSession 前缀协议与画布前缀控制器。 |
| `NODE_OPTIONS=--max-old-space-size=6144 node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/worker/browse-session.test.ts` | 1 file / 2 tests passed；新增快照内文件名前缀查询。 |
| `git diff --check` | 本轮复审修复后通过。 |
| `npx vitest run tests/unit/use-asset-selection-masonry.test.tsx tests/unit/canvas-prefix-typeahead.test.ts tests/unit/viewer-failure-details.test.tsx tests/unit/dimension-filter-bar.test.tsx tests/unit/asset-date-filter.test.ts tests/unit/browse-selection-history.test.ts` | 6 files / 22 tests passed。 |
| `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/worker/asset-delete-progress.test.ts tests/worker/linked-folders.test.ts tests/worker/import-space-and-undo.test.ts` | 3 files / 48 tests passed。 |
| `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/worker/search.test.ts` | 1 file / 100 tests passed，包含新增的添加/修改日期真实查询断言。 |
| `npm run test:library-availability` | 9 files / 246 tests passed。 |
| `git diff --check` | 本轮最终检查通过（tracked diff）。 |

隐私扫描：全仓已跟踪树的路径形态扫描命中 54 个既存文件；本轮差异新增/修改行与未跟踪文件均为 0 命中，精确本机用户目录扫描为 0。未改写或清理与本轮无关的历史内容。

本轮较早的定向验证另有 renderer 30 files / 163 tests、子树计数与侧栏 2 files / 52 tests、Worker 6 files / 70 tests 通过。默认堆上限的 `lint` 和 `typecheck` OOM 不是通过结果；重跑结果以上述高堆命令为准。

## 需求追踪

| 需求 | 实现位置（文件:行） | 自动化测试（文件:行） | 人工 / 平台证据 |
| --- | --- | --- | --- |
| U-01 批量标签逗号输入 | `TagPickerMenu.tsx:165`、`useBatchActions.ts:130` | `tag-picker-batch-input.test.tsx:42`、`batch-assign-tag-names.test.tsx:22`（renderer 定向套件通过） | 真实菜单批量操作未执行；待隔离 E2E 与桌面验收。 |
| U-02 链接资产删除失败反馈 | `App.tsx:12861`、`useBatchActions.ts:427`、`asset-mutations.ts:440` | `asset-delete-progress.test.ts:78`（本轮 48 tests 通过）；`linked-folders.test.ts:324`（E2E 未得结果） | E2E 被中断。采用现有“显式删除链接源文件”语义，不改变为系统回收站；是否完全符合裁决文字须在复验时核对。 |
| U-03 托管子树移入链接目录并确认后果 | `App.tsx:12491`、`managed-folder-subtree.ts:12`、`library-service.ts:14711` | `managed-folder-subtree.test.ts:6`（2 files / 52 tests 通过）；`linked-folders.test.ts:203`（E2E 未得结果） | 确认/继续及真实磁盘与资产身份未由 E2E 证明；桌面未操作。 |
| U-04 选区撤销/重做 | `browse-selection-history.ts:25`、`App.tsx:4357`、`App.tsx:12559` | `browse-selection-history.test.ts:13`（本轮 22 tests 通过） | 多选、滚动定位与重做桌面路径未执行。 |
| U-05 导入到当前文件夹并显示落点 | `use-external-import-handlers.ts:220`、`App.tsx:11436` | `asset-ingestion-handler.test.ts:163`、`asset-ingestion.test.ts:262`（E2E 未得结果） | 菜单导入、拖入和粘贴路径的落点未在真实应用复验。 |
| U-06 通知条撤销导入并清理副本/空目录 | `library-service.ts:47484`、`App.tsx:17356` | `import-space-and-undo.test.ts:144`（本轮 48 tests 通过）；`asset-ingestion.test.ts:262`（E2E 未得结果） | 临时目录、磁盘副本与通知有效期未由 E2E 证明；Computer Use 未执行。 |
| U-07 导入前目标盘空间检查 | `import-space-preflight.ts:15`、`library-service.ts:47338` | `import-space-preflight.test.ts:5`、`import-space-and-undo.test.ts:57`（Worker 通过） | 真实磁盘不足和取消无写入路径未执行。 |
| U-08 独立长边大小过滤 | `DimensionFilterBar.tsx:943`、`filter-presets.ts:64` | `filter-presets.test.ts:51`、`active-discovery-filters.test.ts:105`（renderer 定向套件通过）；既有查询测试 `search.test.ts:1590` | UI/查询真实组合及过滤条视觉未检查；Electron E2E 未得结果。 |
| U-09 添加/修改日期范围过滤 | `AssetDateFilterPopover.tsx:39`、`catalog-read.ts:332`、`App.tsx:9044` | `asset-date-filter.test.ts:9`、`filter-clause.test.ts:62`；新增真实查询 `search.test.ts:895`（本轮 100 tests 通过） | 桌面筛选器操作与结果集未由 E2E/Computer Use 验证。 |
| U-10 Ctrl/Cmd 点击色卡快筛 | `ColorFilterPopover.tsx:58` | `color-filter-popover.test.tsx:83`（renderer 定向套件通过） | 真实快捷点击及条件条视觉未检查。 |
| U-11 画布前缀定位与读数 | `canvas-prefix-typeahead.ts:35`、`App.tsx:4534`、`CanvasPrefixReadout.tsx:3` | `canvas-prefix-typeahead.test.ts:15`、`canvas-prefix-readout.test.tsx:11`（本轮 22 tests 通过） | 焦点、滚动、输入法与选区保持的桌面路径未验证。 |
| U-12 空状态只留两个导入入口 | `BrowseEmptyActions.tsx:3`、`App.tsx:18296` | `browse-empty-actions.test.tsx:10`（renderer 定向套件通过） | 空库/空文件夹文案与按钮视觉未检查。 |
| U-13 选中资产在查询更新期间冻结 | `freeze-selected-assets.ts:9`、`App.tsx:3580` | `freeze-selected-assets.test.ts:7`（renderer 定向套件通过） | 批量修改评分/筛选、取消选择后恢复的完整桌面旅程未执行。 |
| V-01 按原因说明查看失败并复制详情 | `viewer-open-failure.ts:9`、`ViewerFailureDetails.tsx:5`、`AssetPreviewModal.tsx:1848` | `viewer-open-failure.test.ts:5`、`viewer-failure-details.test.tsx:12`（后一项本轮通过） | 损坏、不支持、缺失源等真实查看失败表面未检查。 |
| V-02 缺失贴图列文件名 | `missing-texture-notice.ts:17`、`viewer-surface.tsx:435` | `3d-viewer-missing-texture-notice.test.ts:9`（renderer 定向套件通过） | 真实模型缺贴图提示和长列表截断未检查。 |
| V-03 3D 轴向指示 | `viewer-orientation.ts:24`、`viewer-surface.tsx:143` | `3d-viewer-orientation.test.ts:29`（renderer 定向套件通过） | 必须看旋转模型的真实窗口视觉；Computer Use 未执行。 |
| V-04 时间/帧位置读数切换 | `viewer-position-readout.tsx:23`、`VideoPlayerControls.tsx:728` | `media-controls-playback-mode.test.tsx:51`、`viewer-position-readout.test.tsx:40`（renderer 定向套件通过） | 视频/GIF/序列帧/精灵图实播切换及播放位置未由 E2E 验证。 |
| V-05 原图加载期间显示“预览中” | `zoomable-preview-image.tsx:431`、`AssetPreviewModal.tsx:1901` | `zoomable-preview-image-cached-load.test.tsx:131`（renderer 定向套件通过） | 真实原图解码、切换资产提示清除未由 Electron 旅程验证。 |
| V-06 查看器删除快捷键按平台和绑定显示 | `AssetPreviewModal.tsx:2024`、`ViewerContextMenu.tsx:384` | `viewer-context-menu.test.ts:119`；`custom-shortcut-runtime.test.ts:187`（E2E 未得结果） | macOS 默认/自定义均未实测；Windows 未验证。 |
| V-07 右键菜单 100% 原像素切换 | `AssetPreviewModal.tsx:2025`、`ViewerContextMenu.tsx:264` | `viewer-context-menu.test.ts:175`（renderer 定向套件通过） | 原像素尺寸、返回适应窗口和原图未就绪提示未在真实媒体上检查。 |
| V-08 iframe/插件查看器 Esc 关闭 | `main/index.ts:2701`、`App.tsx:14428`、`preload/bridge/shell.ts:410` | `document-preview.test.ts:392`、`plugin-format-viewer-escape.test.ts:73`（隔离 E2E 未得结果） | iframe 消费/未消费、插件焦点和全屏先退出规则均未由当前 Electron 结果证明。 |

## 失败、阻断与未执行项

- 隔离 Electron E2E 组运行约 1208.9 秒后被用户中断；退出前未收集测试结果。不能推断为通过或失败，也没有重启。
- 主代理未操作真实 Serpent 桌面应用、未检查截图。大功能 UX 的 Computer Use 门禁仍待执行。
- 按用户要求逐项使用 Computer Use 的 21 项（U-01–U-13、V-01–V-08）本轮全部**未执行**，不得解读为通过或失败：隔离开发态启动在回环监听时报 `listen EPERM`（IPv6 与 IPv4 均被拒）；尝试从当前源码构建本机包时在获取 Electron 制品阶段报 `getaddrinfo ENOTFOUND github.com`，未生成可运行包；Computer Use 窗口枚举确认没有 Serpent 窗口。未操作任何用户库或默认用户数据。
- 逐项阻断清单：U-01、U-02、U-03、U-04、U-05、U-06、U-07、U-08、U-09、U-10、U-11、U-12、U-13、V-01、V-02、V-03、V-04、V-05、V-06、V-07、V-08 均无 Computer Use 证据；需要可运行的当前构建窗口后逐条操作。
- macOS packaged、Windows、实际屏幕尺寸/DPI 未验证。
- 默认堆上限 `npm run lint` 与 `npm run typecheck` 均 OOM；以增加至 6GB 后的最终通过结果为准。
- U-02 链接资产语义沿用显式源文件删除而不是系统回收站，需要独立验收确认与裁决一致。
- 独立审查发现的 U-06 重复撤销入口与 U-11 BrowseSession 快照越界问题已修复，并补对应提示控制器、协议与 Worker 测试；独立复审未发现残留问题。审查边界仍是静态代码，未替代 App/Electron/Computer Use 证据；此报告不签署 `accepted`。
