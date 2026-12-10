# 资产浏览与查看器 UX 开发记录

## 基线与状态

- 工单：资产浏览 `Serpent-737cda`（U-01–U-13）；查看器 `Serpent-a1af15`（V-01–V-08）。
- 规格：[资产浏览裁决](../ui/2026-12-09-browse-ux-decisions.md)、[查看器裁决](../ui/2026-12-09-viewer-ux-decisions.md)。
- 分支：`dolag_dev`；开发基线：`d01fd126`；本轮未提交，工作树中代码改动仍待审查。
- 日期：2026-12-10（Asia/Shanghai）。
- 状态：实现已进入独立代码审查；自动化检查通过的范围见 QA 报告。Electron E2E 与真实界面视觉验收未完成，工单保持 `in_progress`。

## 已实现范围

- 浏览：批量逗号标签、链接源删除失败回执、托管子树移入链接目录及影响说明、选区撤销/重做、当前目录导入目标与撤销导入、导入目标磁盘空间预检、大小与日期过滤、修饰键快捷色卡筛选、画布文件名前缀定位、精简空状态、选中资产在查询变化期间保持可见位置。
- 查看器：失败原因分类及可复制详情、缺失贴图文件名、相机方向指示、时间/帧位置读数切换、大图原图加载提示、平台/用户快捷键提示、100% 原像素菜单动作、iframe 与插件查看器 Esc 转发。
- U-03 的确认数量按整个托管文件夹子树统计，包括嵌套文件夹中的资产。
- U-02 沿用当前链接资产“显式删除源文件”语义：补充失败原因、失败数量及保留失败项选择，不把链接源文件改成进入系统回收站。若裁决文件中的“移入系统回收站”仍要求改变该语义，应在产品确认后单独调整。
- 未实现/未展开：SerpentBoard UX；查看器画面位置标记与时间轴标记（产品决定另开 P2）；多张资产并排对比。

## 验证记录

- `NODE_OPTIONS=--max-old-space-size=6144 npm run lint`：通过，0 errors / 0 warnings。默认堆内存下曾 OOM；提高堆上限后通过。
- `NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck`：通过（应用与扩展 TypeScript 检查）。默认堆内存下曾 OOM；提高堆上限后通过。
- 代码审查复查修复后再次运行：`NODE_OPTIONS=--max-old-space-size=6144 npx vitest run tests/unit/zoomable-preview-image-cached-load.test.tsx tests/unit/toast-notifications.test.ts tests/unit/protocol.test.ts tests/unit/canvas-prefix-typeahead.test.ts`：4 files / 155 tests passed。
- 代码审查复查修复后再次运行：`NODE_OPTIONS=--max-old-space-size=6144 node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/worker/browse-session.test.ts`：1 file / 2 tests passed。
- 代码审查复查修复后再次运行：`NODE_OPTIONS=--max-old-space-size=6144 npm run lint`：通过；`NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck`：通过；`git diff --check`：通过。
- `npx vitest run tests/unit/use-asset-selection-masonry.test.tsx tests/unit/canvas-prefix-typeahead.test.ts tests/unit/viewer-failure-details.test.tsx tests/unit/dimension-filter-bar.test.tsx tests/unit/asset-date-filter.test.ts tests/unit/browse-selection-history.test.ts`：6 files / 22 tests passed。
- `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/worker/asset-delete-progress.test.ts tests/worker/linked-folders.test.ts tests/worker/import-space-and-undo.test.ts`：3 files / 48 tests passed。
- `npm run test:library-availability`：9 files / 246 tests passed。
- 本轮较早的定向回归：renderer 30 files / 163 tests passed；子树计数与侧栏移动用例 2 files / 52 tests passed；Worker 6 files / 70 tests passed。它们的结果未被用于宣称 Electron 旅程通过。
- Electron E2E：含导入/撤销、链接目录移动/删除、查看器快捷键和 iframe/插件 Esc 的隔离用例曾启动，运行约 1208.9 秒后被用户中断；未取得通过或失败结果。未重启该组。
- Computer Use：用户要求 U-01–U-13、V-01–V-08 全部逐项操作。本轮 21 项均未执行：隔离开发态的 Vite 回环监听在 IPv6 与 IPv4 上都被环境拒绝（`listen EPERM`）；当前源码打包在获取 Electron 制品时因无 GitHub DNS（`getaddrinfo ENOTFOUND github.com`）失败；Computer Use 未发现运行中的 Serpent 窗口。未检查截图，视觉验收未执行，未操作任何用户库或默认用户数据。打包版和 Windows 均未验证。
- 复审修复：导入撤销成功后关闭对应 token 的旧通知，避免重复提交已消费的 undo；画布前缀查询在有 BrowseSession 时改走 Worker 快照 ID 查询，匹配仅在当前有序快照内进行。独立复审未发现残留问题；其边界是静态代码复查，不包含 App/Electron/Computer Use。
- 隐私扫描：当前差异新增/修改行及未跟踪文件未发现盘符路径、用户目录路径或 UNC 路径；全仓已跟踪树的路径形态扫描有 54 个既存文件命中，当前差异没有新增命中，精确的本机用户目录匹配为 0。

## 后续

1. 完成独立双轴审查并处理阻断发现。
2. 获得安全的前台窗口时，补做代表性桌面操作和截图检查；另外重跑受影响的隔离 Electron E2E。
3. 只有自动化路径和人类步骤均具备可操作证据后，再将细分条目加入待人类验收；未获用户确认前不标通过、不关闭工单。
