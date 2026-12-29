# GitHub #140 批量移动与改名

开发基线为 `dolag_dev` 的 `9faea6d4`，对应 0.4.1。以下是 macOS arm64 工作副本证据。未发布，未做 Windows、安装包或用户验收。

## 复现与修复

附件日志中托管移动在提交前报告任务租约过期。同步移动循环期间定时器无法运行。用真实磁盘操作配合模拟时钟，每次移动后推进 6 秒，4 个文件即可在原代码触发 `LIBRARY_NOT_WRITABLE`，底层为 `LIBRARY_BUSY` 和丢失租约。现在文件操作及数据库循环按剩余时间主动续租，保留所有权和提交前检查。单次系统调用若阻塞超过剩余租期，仍会安全失败。托管批次只查询是否存在链接源，省掉一次全量摘要和排序。

官方插件一次调用 `assets.renameFiles`。原来每个文件在制作计划、重新校验和执行时都会读取整目录。现在每阶段各建独立目录索引，改名成功后维护新旧名称，写入前额外检查目标，保留逐文件事务、回滚和冲突跳过。纯改名复用路径索引更新器，并汇总变更通知。历史记录用集合筛选成功项。附件中的插件取消记录不足以证明所有取消都由性能问题引起。

## 验证与审查

| 需求 | 实现 | 自动化 | 平台和人工证据 |
| --- | --- | --- | --- |
| 长批次移动与撤销 | asset-move-and-copy-service.ts:141、394 | file-batch-progress.test.ts:39，managed-move.test.ts:9（E2E） | macOS 后台 Electron 实测 9713 项移动，另测右键单项移动及撤销。Windows 待测 |
| 批量改名性能和冲突 | path-and-source-discovery.ts:125，text-zip-and-content-replace-service.ts:2345 | file-batch-progress.test.ts:48–69，asset-rename.test.ts:202 | Worker 大批次核对成功。官方插件完整界面待测 |
| 两类操作的反馈 | file-batch-progress.ts:4，shared-and-operation-schemas.ts:509，App.tsx:15057、17832 | file-batch-progress-overlay.test.tsx:8，file-batch-progress.test.ts:15 | Electron 移动截图检查见下。改名仅渲染测试，独立 Computer Use 未执行 |

- `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts` 指定 Worker 的 file-batch-progress、managed-move、asset-rename、linked-folders、automation-write-fencing、trash-relink，以及 unit 的 file-batch-progress-overlay、asset-mutation-handler、protocol、automation-file-plan-approval。312 通过，真实系统回收站测试按环境开关跳过 1 项。新回归另单跑通过。
- `npm run test:library-availability` 9 个文件、248 项通过，FTS5 可用。
- `npm run test:perf:large-library -- "$SERPENT_LARGE_LIBRARY_PERF_PATH"` 使用隔离的 20000 项混合媒体库。生成器用支持 lavfi 的本地 FFmpeg，媒体池文件用 APFS 写时复制。首次与类型检查、资源库套件并行时最大事件循环延迟 263.6 ms，超过 150 ms。两次单独执行各 3 项通过，最大值 79.4 和 77.9 ms。样本目录分布经过批量移动，不能将重跑视为已定位或消除波动。最后一次文件夹首屏 0.6 ms，搜索 19.4 ms，Inspector 0.1 ms。
- 临时 Vitest 在上述库调用真实 Worker mutation handler，排除界面与缩略图调度。单文件夹 9713 个混合文件移动 3.118 秒，改名预检 377 ms，含复核和历史的改名 9.127 秒，目标目录 9713 个文件均带新前缀。未模拟用户的纯视频库或硬件。
- 隐藏窗口、隔离 userData 下用 `node scripts/run-e2e.mjs` 构建并运行临时批量移动和 managed-move。前者通过真实 preload 操作，截图显示“正在移动文件”、已处理 3276/9713、34% 和“隐藏进度”，完成后面板消失。后者原全局撤销选择器同时命中导入和移动通知，改为限定移动通知后 `playwright test tests/e2e/managed-move.test.ts` 通过，核对撤销前后磁盘路径。临时脚本、截图与库不保留。
- 独立双轴审查指出缓存需同步新名称、链接分支缺少进度、预览同名候选重复扫描。已更新缓存、链接复制和混合来源计数，复用候选序号表。界面复用 BlockingProgressOverlay、标准进度条与双语文案，400 ms 内完成不弹出，隐藏不取消。未改变数据库结构、删除语义或权限。未签署最终验收。
- `npm run typecheck` 通过。ESLint 默认堆不足，调大 Node 堆后发现新测试两处类型导入写法，修正并单独复查通过，其余改动文件无报错。

## 追加验证，官方批量重命名插件 0.1.2

插件独立仓库 Serpent-Plugin-Renamer 的 fix/large-batch-rename 分支提交 dce2013。基于 0.1.1，使用当前 Serpent 开发构建。插件包未发布到插件社区，未替换真实安装。

| 需求 | 实现 | 自动化 | 平台和人工证据 |
| --- | --- | --- | --- |
| 大批量取名和预览 | 插件 src/plugin.js:91、src/name-transform.js:188、src/dialog-ui.js:82 | 插件 tests/plugin.test.js:193、205 和 tests/name-transform.test.js:118 | macOS 合成数据，人工未验 |
| 一次提交及可见进度 | 插件 src/plugin.js:154–161，Serpent FileBatchProgressOverlay.tsx:6 | tests/e2e/plugin-renamer-interaction.test.ts:66、105 | macOS 隐藏窗口，隔离 userData，Windows 未执行 |

- 宿主读取上限为每次 200 项。旧插件一次请求全部缺失名称，失败后用资产 ID 代替原名。现按 200 项补齐，按选择顺序重组，取名失败停止本次操作。仍是一次改名请求，最多改 10000 项。大批量提交前通过现有通知显示正在检查的数量，实际处理计数由宿主报告，旧版宿主没有新增的进度面板。
- 预览保留全量编号、重复及无效名称检查，仅为前 500 项生成高亮，复用编译的正则，提交参数与预览一致时复用结果。Node 下以 9713 个模拟视频名运行 buildRenamePreview 七次取中位，前缀 19.4 → 4.7 ms，正则替换 24.2 → 6.4 ms，无效正则 81.1 → 10.6 ms。该测试不含磁盘写入。
- 插件 npm test 新增三项回归在旧实现失败，最终 20/20 通过。npm run check、npm run package:release、unzip -t 通过。独立审查核对了 Host 上限和不完整名称保护。按反馈将夹具创建及启动纳入清理范围，进度事件必查，渲染的进度条仅在出现时采样，避免将文件数误作时间门槛。
- 原 Electron 用例依赖旧的授权弹窗且只验证取消。初次停在未勾选插件，已适配现有非受限模式确认。首次大批量用例依赖文件夹 Inspector 的选中数，界面仍显示目录信息。现对隔离小文本夹具执行刷新，在所有资产全选，以右键菜单和插件预览核对总数。测试专用 SERPENT_E2E_AUTOMATION_CONFIRM=1 代答最终文件操作确认，不改真实授权逻辑。原参数保持断言继续执行，取消行为在插件单测覆盖。
- 使用 node scripts/run-e2e.mjs tests/e2e/plugin-renamer-interaction.test.ts 构建后，设置 SERPENT_E2E_RENAMER_PACKAGE 指向解压的 0.1.2，SERPENT_E2E_RENAMER_COUNT 指定数量，复用当前构建以 playwright test tests/e2e/plugin-renamer-interaction.test.ts 串行执行。应用到完成通知的时间不含安装、勾选、全选、预览和人工确认。源码首次 9713 项 8024 ms，解压包在并行类型检查期间为 14338 ms，记录到进度条 9709/9713 和完成事件 9713。3744 项首次 3484 ms，进度条采样 906/3744。均核对磁盘总数、前缀、编号格式和扩展名，不代表真实视频和图片耗时。
- 追加进度事件断言后，3744 项复测 6813 ms，采样 3676/3744，完成计数 3744。npm run typecheck 和针对 plugin-renamer-interaction.test.ts 的 ESLint 通过。真实视频库、用户确认耗时、前台 Computer Use 和发布包未验证。
