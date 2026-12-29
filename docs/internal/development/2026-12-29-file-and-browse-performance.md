# 批量文件操作、资源库对账与浏览性能复查

基线为 dolag_dev 的 e43e1979，承接 GitHub #140。以下证据来自 macOS arm64 开发态。Windows、安装包、真实慢盘和人工验收未执行。

## 复现与改动

- 同步磁盘调用和 SQLite 循环占用 Worker 时，定时心跳无法执行。用真实文件和模拟时钟让每次操作耗时 6 秒，原复制、恢复、内容替换失去租约，导入还能误走部分成功。现与移动共用租约检查，在任务仍持有写入权时提前续期。异步缩略图任务保留定时心跳。
- 单次系统调用超过租期仍然会失败。回滚与部分提交前检查当前归属。内容替换日志兼容旧记录，新增可选的改名目标，以便重新打开时恢复原名。恢复前核对内容摘要，遇到不同内容保留冲突。批量替换复用导入目录缓存，落盘前再检查目标。
- 大库对账先构建索引，无变化的资产也按时间或条数让出执行权，发生变化才分配共享读缓冲区。网络盘指纹排序前每条路径只规范化一次。
- 链接文件夹封面原先每张卡分别查候选和缩略图，6 张卡产生 12 条封面查询。现按链接根及共同目录范围读取，每批最多 4096 个源文件，同一批查询至多两次，分页间复用导航调度。每个目录每类保留前四项，纯文件夹按子目录轮流取图。大选择集复用已有选择集合，插件解析按 ID 索引取回，保留请求顺序。
- 独立审查提出失主后回滚、单文件超时、单目录查询范围及全量物化风险。对应增加失主恢复测试、限定共同目录、按路径游标分页和事件循环探针。沿用原菜单和选择控件，未增加样式、权限或数据库表。

## 验证矩阵

| 需求 | 实现 | 自动化 | 平台与人工证据 |
| --- | --- | --- | --- |
| 批量复制、恢复、导入、替换 | library-write-coordinator.ts:24，asset-move-and-copy-service.ts:1061，asset-trash-and-restore-service.ts:904，external-importers-and-import-commit-service.ts:1655，text-zip-and-content-replace-service.ts:1625 | synchronous-file-leases.test.ts:14 | macOS 慢操作模拟，人工慢盘待验 |
| 过期后停止，重新打开时对账 | domain-models-and-errors.ts:1394，durable-operation-recovery.ts:1106 | synchronous-file-leases.test.ts:83、117 | 模拟单次 16 秒，关闭服务再新建服务检查文件和索引，未做进程崩溃测试 |
| 对账时响应其他任务 | reconciliation-and-managed-refresh-service.ts:204、384 | reconciliation-performance.test.ts:358，large-library-performance.test.ts:384 | macOS Worker，真实网络盘待验 |
| 链接目录封面 | folder-tree-projection-service.ts:22，navigation-and-duplicates-service.ts:1778 | folder-browse-entries.test.ts:584，linked-navigation-performance.test.ts:85 | macOS 元数据基准，人工待验 |
| 大选择集 | App.tsx:5076，plugin-contribution-context.ts:99，AssetContextMenu.tsx:813，NavigationSidebar.tsx:1490 | plugin-contribution-context.test.ts:222，navigation-sidebar.test.ts:1845 | 2 万项中逆序选择 9713 项，人工待验 |

## 本轮命令与结果

- 使用 node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts 指定 file-batch-progress、synchronous-file-leases、managed-move、managed-copy、trash-relink、asset-import-progress、import-planning、import-space-and-undo、automation-write-fencing、asset-metadata-revision、asset-rename、folder-browse-entries、linked-folders、lenient-folder-panel、reconciliation-performance、network-metadata-cache、image-sequence、plugin-contribution-context、linked-asset-path-projection、plugin-menu-contributions、use-asset-selection-masonry，21 文件 340 通过、3 跳过。
- npm run test:library-availability 共 9 文件 248 通过，FTS5 可用。npm run typecheck 通过。
- SERPENT_LINKED_NAV_BENCHMARK=1 node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/worker/linked-navigation-performance.test.ts --disableConsoleIntercept 通过。15 万条链接资产元数据，4100 个空目录，冷导航双请求 236 ms，4200 张卡片 471 ms，期间 5 ms 定时器运行 31 次，单个目录引用 92 ms。未分片中间版本为 344 ms，分片增加了总耗时，缩短了连续占用。此处没有测量真实渲染或缩略图解码。
- 隔离 userData、隐藏窗口的 node scripts/run-e2e.mjs 在首轮通过 managed-move 和 library-lifecycle。asset-ingestion:94 找不到新建子文件夹，asset-pagination:651 找不到标签过滤，linked-folders:187 重新链接后仍报告缺失。暂存源码改动后在 e43e1979 重新构建并运行三项，均在相同行失败，保留原断言，据此定位测试入口漂移。
- npm run test:perf:large-library -- "$SERPENT_LARGE_LIBRARY_PERF_PATH" 在同一隔离混合媒体库改动前后均 3/3 通过。20,000 项按项目夹具生成，媒体池使用支持 lavfi 的 FFmpeg，重复媒体通过 APFS 写时复制，测试库不含个人数据。Worker 打开 6.6 → 7.8 ms，切文件夹 0.1 → 0.1 ms，搜索 16.5 → 14.3 ms，对账 1211.9 → 1213.3 ms，对账时事件循环最大延迟 75.1 → 52.5 ms，查看请求 P95 0.3 → 0.3 ms。网络元数据快照构建 2532.1 → 2866.6 ms，缓存打开 563.5 → 541 ms。均为单轮观测，不能推断所有场景都有提速。
- 当前构建再次运行隐藏窗口 Electron，导入冲突、建库重开和托管移动撤销通过。folder-recursive-scope:130 也停在新建子文件夹，linked-navigation-preview:76 已解码 JPG 与 TGA 缩略图，未进入预期查看页面。跟踪实现后同步测试，在“新建”子菜单进入新建子文件夹，用默认标签条件编辑器，离线栏显式重新指定路径，保留空格进入查看页面的操作。
- SERPENT_LARGE_BATCH_COUNT=20000 node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/worker/large-batch-import-reliability.test.ts 通过，测试主体 23.93 秒。50 个目录、2 万个小文本文件，完成导入、标签、合集、移入回收站及重新打开检查。与混合媒体性能库分开记录。
- 侧栏文件夹和合集的多选判断也改成批次构建 Set，拖动、删除仍使用原选择顺序。以同一 Vitest 命令指定 navigation-sidebar、navigation-sidebar-boundary，57 项通过。
- 隐藏 Electron 复查时，更新入口后导入和外部变更、分页和标签、目录递归、离线重连均通过。合集测试原始端到端值为 1029–1375 ms，包含定位和 Playwright 等待。asset-pagination.test.ts:616 增加渲染端点击至活动合集与可见卡片并存的帧计时，保留原耗时限制和滚动到末项的断言。当轮 173 项端到端 72 ms，帧计时 12 ms。该指标不能证明全部卡片内容均已更新，端到端波动仍需观察。
- 4000 个空目录场景存在两段独立时序。建库后仅等遮罩消失可能早于新库挂载，两次在寻找链接根时超时。改为与 linked-folders 同步先等待空库标题，再发原生菜单命令。查看器首次挂载时直接 expect 可见连续两次超时，整条分别耗时约 26 秒。检查本地 Playwright 的 _ariaSnapshotForExpect，元素未挂载时会收集整个 document.body 的可访问性快照，此时有 4106 行导航。linked-navigation-preview.test.ts:82 先在原 5 秒预算内直接等图片可见，再校验可见性、解码尺寸、原图来源。当前构建以 playwright test tests/e2e/linked-navigation-preview.test.ts --repeat-each=2 连续通过，合计 19.7 秒，菜单导入至根目录点击分别 1154、1267 ms。两轮均解码 JPG 和 TGA 缩略图、打开原图、完整退出并离线重启，空目录仍在。该证据只涵盖隔离夹具，未宣称消除其他环境下的竞态。
- 最终构建以 SERPENT_E2E_HIDE_WINDOW=1、独立临时 userData 串行跑 playwright test，asset-ingestion、asset-pagination、folder-recursive-scope 两项、import-conflict-flows、library-lifecycle、linked-folders、linked-navigation-preview、managed-move 共 9 项通过，耗时 1.8 分钟。合集计时 67 ms，帧计时 11 ms，4000 目录导入至根目录点击 1205 ms。对改动文件执行 ESLint 通过，git diff --cached --check 通过。
- 查看隔离测试的重连截图，可见重新定位提示、侧栏链接根及子目录。另见右侧详情的子文件夹数为 0，与画布展示一个子目录不一致。基线的 folderEntriesByRefs 对链接目录一直返回固定的 0，本轮未调整该字段。后续需一起验证空目录及忽略规则的统计口径。未保留截图，未做前台 Computer Use 或人工签收。
