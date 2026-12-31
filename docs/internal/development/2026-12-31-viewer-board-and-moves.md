# 查看器、文件移动和 SerpentBoard 缩放

工单 `Serpent-45e267`。开发态隔离库，未提交。用户说明的切换指 Serpent 工作区标签。

## 复现

- 浅色菜单使用不透明的浅色分隔线，100% 被独立隔开。分组断言先失败，再通过。
- 已提交移动只在浏览页移除卡片，目录徽标等待 300 ms 防抖和延迟导航，局部移除又安排了 1500 ms 后的第二次对账。
- 画板在布局阶段对切片宽高和偏移取整，高倍缩放放大了误差。原有绘制去掉了重叠采样区。Chromium 像素探针在 0.21 采样比例下测得最大通道差 47，透明度差 5。
- 10800 × 8400 的合成四色图切回原标签，原节点已销毁，记录到 1 次额外解码和 9 次 WebGL 纹理上传。修改后连续两次切回验证节点、像素与调用计数。

## 修复与验收索引

下表应用代码以主仓库为准，画板代码相对于独立的 SerpentBoard 仓库。所有视觉条目保留为待用户验收。

| 需求 | 实现位置 | 自动化测试 | 人工或平台证据 |
| --- | --- | --- | --- |
| VIEW-MENU-45E 查看器菜单 | src/renderer/ViewerContextMenu.tsx:265、src/renderer/styles.css:132、4795 | tests/unit/viewer-context-menu.test.ts:219 | macOS Computer Use 浅色右键和后台 Electron 深色截图。100%、适应、全屏同组，明暗背景下分隔线跟随文字色 |
| MOVE-COUNT-45E 移动与撤销即时更新 | src/worker/library-service/infra/asset-move-counts.ts:14、src/renderer/asset-move-projection.ts:173、src/renderer/App.tsx:14711 | tests/unit/asset-move-projection.test.ts:160、176，tests/worker/managed-move.test.ts:44、tests/e2e/managed-move.test.ts:101 | macOS Computer Use 移动与撤销，侧栏和根目录卡片均核对。跨目录、公共祖先和忽略项另有自动化 |
| MOVE-LINK-45E 链接目录、序列及中断恢复 | src/worker/library-service/infra/linked-move-sources.ts:12、linked-copy-plan.ts:34、linked-copy-io.ts:84、linked-copy-journal.ts:128、189 | tests/worker/linked-folders.test.ts:1137、1205、1282、1303、1353、1393、1485，tests/worker/linked-transfer-io.test.ts:56、tests/e2e/file-operation-process-recovery.test.ts:216 | macOS 真实 Worker 退出和完整应用重启，三个中断点对账。跨卷和无硬链接由故障模拟验证，真实异盘未执行 |
| FILTER-NAV-45E 筛选后快速切目录 | src/renderer/workspace-navigation-coordinator.ts:6、src/renderer/App.tsx:12065、12142 | tests/unit/workspace-navigation-coordinator.test.ts:12、tests/e2e/filtered-folder-visibility.test.ts:39、147 | macOS 后台 Electron 进入两级文件夹，检查编辑后的可见范围和缩略图解码 |
| BOARD-ZOOM-45E 缩放比例和分块接缝 | src/ui/canvas/large-image-cache.ts:21、289、623，src/ui/components/MediaNode.tsx:173、442 | tests/large-image-and-zoom.test.ts:224 | macOS 原生 GPU 实际画板中检查 100%、125%、381%、745% 大图。另用 Chromium 对比整图和分块像素 |
| VIEW-TABS-45E 标签间复用高清层 | src/renderer/viewer-tab-images.ts:23、ViewerTabRaster.tsx:13、zoomable-preview-image.tsx:681、viewer-gpu-image-stage.ts:363 | tests/unit/viewer-tab-images.test.ts:21、34、55，tests/unit/zoomable-preview-image-cached-load.test.tsx:204、tests/e2e/large-image-viewer-zoom-pan.test.ts:266 | macOS Computer Use 两张大图往返，后台 Electron 10800 × 8400 两次切回复用原节点，额外解码和上传各为 0 |

## 实现边界

- 菜单沿用共享分组、主题文字色和细线宽度。调整旋转、视图和复制的分组顺序。
- 移动和撤销以 Worker 实际完成的资产为准，按受影响的 ID 分批计算移动前后的直接计数差值，沿用目录可见性条件。事件在防抖前更新侧栏、根目录、所有资产和目录卡片。复用父级汇总与目录变更版本检查，防止迟到的旧查询回填。筛选视图重新计算匹配数。已排队的搜索、语义查询和排序任务在导航后失效。
- 序列封面原先可能只复制首帧就展开整组删除。现在按序列预检文件、索引冲突和可用空间，跳过一组时释放其名称。目标为链接目录时按帧登记，回到托管目录保留原分组与帧率。核对实际复制的所有文件后才允许移除来源。
- 写入链接目录前记录相对路径、目录身份摘要和操作状态。替换前保留原文件。分块复制续租，使用目标卷暂存并防止覆盖外部新增的文件。对账时排除未提交的位置，重启后按租约和提交状态恢复或清理。外部改动或清理失败会提示并保留重试入口。
- 画板仅在栅格裁剪处对齐相邻切片的边界。采样保留相邻的 16 像素，显示变换保留小数，预览、高清层、裁剪和翻转使用同一映射。已同步插件跟踪的构建文件。
- 复用限于当前资源库内仍然打开的静态图片标签，校验资产、版本和已授权的图像地址。关闭、切库或版本失配会释放旧资源。后台按最近使用顺序保留最多 3 张，估算像素与纹理合计预算 1 GiB。单张超出预算时可以单独保留。被淘汰后再次查看会重新加载。

## 验证记录

- `npm run large-library:generate -- --assets 20000 --output …` 使用独立临时目录、本机完整 FFmpeg 生成视频，池内样本以 APFS 写时复制生成独立文件。随应用的 FFmpeg 不含 lavfi，运行时强制克隆标志不可用，生成时改用系统复制工具。只调整临时夹具的生成方式。
- `npm run test:perf:large-library -- …` 原样运行，混合资产 20000 个，3 项通过。最后一次 Worker 采样中导航首次 19 ms、热读 0.1 ms，固定词搜索 14.3 ms、文件夹切换 0.1 ms、磁盘对账 1260.1 ms，事件循环延时 P95 为 1.1 ms。这些时间不含界面绘制。
- `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts` 定向查看器、目录变更、筛选、移动、链接文件、中断恢复、监听和对账等 20 个文件，207 项通过。`npm run test:library-availability` 9 个文件 248 项通过。
- SerpentBoard 中 `npm test -- tests/large-image-and-zoom.test.ts` 9 项通过，`npm run typecheck` 通过。独立临时构建后确认入口与跟踪文件一致。Chromium 对照探针检查 4097 × 3073 非整分片图像，六档缩放的宽、高、原点误差均小于 0.001 像素，纯灰和半透明样本没有透明缺口。0.21 采样比例下最大通道差和透明度差都降到 0。
- `node scripts/run-e2e.mjs` 以单个后台进程串行运行大图缩放、移动、筛选、链接目录、标签页及三项替换恢复，8 项通过。Worker 在暂存中、落盘后、提交后各一次退出，进程退出日志确认已触发故障。完整退出应用并重启，核对源和目标字节、资产 ID、版本、操作记录和残余备份。前两项覆盖租约仍在时立即重启，后一项覆盖租约过期。
- macOS Computer Use 在隔离配置、虚拟显示器和真实应用上操作。移动时来源 4 → 3、目标 0 → 1，撤销后恢复。提交事件到侧栏更新分别为 4.2 ms、2.3 ms，另一次后台 Electron 采样为 6.6 ms、2.3 ms，均不含文件传输。画板 8193 × 6145 灰底圆环的显示宽高比从 1.33332195 到 1.33332188，高清区域最低透明度为 255。查看器分别打开 8190 × 5460 和 7590 × 5060 的图片，往返时累计两次解码、两次上传。九张截图保留在独立验收页，深色菜单由后台 Electron 拍摄。

## 独立审查

按用户指定由一名 GPT-6 Luna 审查代码规范与回归风险。根据反馈补齐序列完整性、冲突跳过、外部变更保护、租约与中断恢复、跨进程对账和缓存回收。末轮复核确认跳过的组不再占用独立文件的名称，未发现明确阻断。审查为只读静态复核，自动化与 Computer Use 由主执行者另行完成。

## 最终合并复测

- `tsc --noEmit` 与本轮改动文件的定向 ESLint 通过。`npm run plugins:check-bundled` 在线核对两个包通过。画板临时构建的两个入口文件与工作副本逐字节一致。
- 以下命令在隐藏窗口和隔离用户配置下串行运行，9 项通过，耗时 3.2 分钟。包含本轮 8 项和 PLUGIN-141-C 的启动升级与完整重启。此次移动与撤销从收到提交事件到侧栏更新为 6.2 ms 和 2.4 ms。

```sh
SERPENT_E2E_HIDE_WINDOW=1 SERPENT_E2E_SHOW_INACTIVE=0 node scripts/run-e2e.mjs \
  tests/e2e/large-image-viewer-zoom-pan.test.ts tests/e2e/managed-move.test.ts \
  tests/e2e/filtered-folder-visibility.test.ts tests/e2e/file-operation-process-recovery.test.ts \
  tests/e2e/workspace-tabs.test.ts tests/e2e/linked-folders.test.ts tests/e2e/plugin-bundled-upgrade.test.ts \
  -g 'upgrades a bundled plugin|promotes 10800|moves a managed asset|toolbar filters|linked replacement|keeps navigation inside explicit tabs|imports a linked folder, reconciles' --workers=1
```

开发态 macOS 已测，打包版、Windows 和真实异盘场景未执行。用户尚未验收。
