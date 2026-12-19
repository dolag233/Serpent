# 2026-12-12 开发分支回归修复与自查

基线为本地 cd723f14。初次 npm test 失败 74 项，另有 24 个未捕获的监听错误。以下为本次增量证据，未做最终验收。

| 需求 | 实现位置 | 自动化 | 人工与平台 |
| --- | --- | --- | --- |
| META-NOTICE-059 仅评分成功静默，其他编辑保留撤销记录 | src/renderer/use-inspector-asset-metadata.ts:358 | tests/unit/inspector-rating-save.test.tsx:53 | 待人工 |
| NAV-INDENT-060 树行、编辑和拖动共用缩进 | src/renderer/styles.css:2501、2526，src/renderer/NavigationSidebar.tsx:240 | tests/unit/navigation-sidebar.test.ts:339、2074 | 待人工 |
| DROP-THEME-061、VIEWER-BANNER-062 采用现有主题色与阴影 | src/renderer/styles.css:24063、24118 | tests/unit/theme-css-tokens.test.ts:50 | 仅静态检查，待人工 |
| RADIUS-063 圆角跟随偏好 | src/renderer/styles.css:22636 起 | tests/unit/a93-appearance.test.ts:19 | 待人工 |
| 迁移快照仅追加 v62–64 | src/worker/library-service/infra/database-migrations.ts:238–250（未改 SQL） | tests/worker/migration-checksum-snapshot.test.ts:85 | 未对真实库执行迁移 |
| 校验读取拆分后的注册表常量 | scripts/verify-package.mjs:19，src/automation/registry/capabilities-and-helpers.ts:32 | tests/unit/media-binaries.test.ts:197 | 签名夹具通过，未打包应用 |

## 复核与测试

- 恢复非评分元数据成功提示，复用原有通知与历史 ID。侧栏将原来散落的行缩进与插入线计算收拢到 CSS。主题修复复用已有文字、表面、警告色、阴影与圆角变量。
- 旧测试将浏览首屏与会话 ID 列表等同。现分别检查首屏长度、完整缓存顺序及后续分页。20,000 项合集用例在预热前检查首次布局 SQL，保留 COUNT、排序、行数与首屏耗时断言。未改查询和缓存策略，未做全库性能结论。
- 缩略图用例按失败任务类型选诊断，避免观察器先报错时误读首条记录。保留解码路径只在本地诊断中可见的断言。导入测试核对撤销令牌，文件夹测试模拟异步重命名。同步外部库迁移文案、合并确认、最近库离线标记、精灵图筛选和媒体任务本地化断言。
- 测试服务器监听失败时直接拒绝启动，未跳过网络用例。动态 GIF 改为用已有 Sharp 生成并检查 12 帧。真实媒体用例通过 SERPENT_FIXTURE_FFMPEG_PATH 指定支持软件编码的工具，仅生成 MP4 输入，Worker 仍用内置工具。签名包夹具补齐运行时文件、插件清单和归档。没有调整实际打包要求。
- 在隔离且规范化的临时目录下执行 node scripts/run-vitest-with-electron.mjs run，范围为上次失败的全部 34 个文件及新增 listen-on-loopback.test.ts。35 文件合计 286 通过、8 跳过、50 失败，耗时 30.99 秒，无额外未捕获错误。其中 42 项明确为回环监听被拒，2 项无法获取端口，4 项运行时进程启动失败，1 项连接错误码不符，1 项缺少 libsai 工具。需要在允许监听且已构建工具的环境复测。未以重跑代替真实平台验证。
- 未执行真实窗口、Windows、发布包验收。此前 Electron 在应用启动时退出，界面条目待人工确认。

## 追加回归和修复

修复前 npm test 为 7145 通过、40 跳过、1 失败（缺少 libsai）。npm run test:library-availability 为 248 通过。

| 需求 | 实现位置 | 自动化 | 人工与平台 |
| --- | --- | --- | --- |
| TAG-FOCUS-064 子菜单测量时隐藏，提前聚焦无效，改在可见后聚焦 | src/renderer/context-menu.tsx:707 | tests/e2e/context-menu.test.ts:795 | macOS 后台通过，待人工 |
| 隐藏窗口按工作区身份计数，指定目标窗口执行原生撤销 | tests/e2e/electron-test-helpers.ts:80 | tests/e2e/multi-window-workspace.test.ts:67、482 | macOS 后台通过，未验证系统快捷键 |

修复后以 SERPENT_E2E_HIDE_WINDOW=1 运行 node scripts/run-e2e.mjs tests/e2e/multi-window-workspace.test.ts tests/e2e/context-menu.test.ts:716，两项通过。同一构建用 Playwright 串行运行两个完整文件，11 项通过。页面模拟按键未触发 macOS 原生菜单，现直接调用窗口 B 的菜单项。Windows 和打包版未执行。

node scripts/run-vitest-with-electron.mjs run tests/unit/context-menu.test.ts tests/unit/sai-libsai-thumbnail.test.ts 为 3 通过、3 跳过。两种 libsai 工具均未安装时跳过，部分安装仍检查完整性。改动源码和测试的 ESLint 通过。
