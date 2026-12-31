# 插件文件操作、任务栏和右键菜单

用户已确认 PLUGIN-141-A 和 PLUGIN-141-B 通过。此次未重复验证命名插件。

| 需求 | 实现 | 自动化 | 人工与平台 |
|---|---|---|---|
| 非安全模式下已授权插件的普通文件操作免确认 | src/main/runtime/automation-and-mcp-coordinator.ts:1115，src/main/automation-file-plan-approval.ts:32 | tests/unit/automation-file-plan-approval.test.ts:588 | 策略单测，未实测完整插件调用链。可恢复的移入回收站按普通操作处理，永久删除不在免确认范围内 |
| 任务按钮和进度条 | src/renderer/UnifiedJobsProgressBanner.tsx:127，src/renderer/styles.css:23455 | tests/unit/sync-progress.test.tsx:75 | 静态渲染，未实测运行中任务 |
| 文件夹菜单分组和显示位置 | src/renderer/AssetContextMenu.tsx:1495、1541 | tests/e2e/folder-context-menu.test.ts:694，tests/unit/main-media-shell-result.test.ts:127 | macOS 开发态实机截图核对根目录显示在复制路径之前，打开组在后。隔离 Electron 截图核对创建与样式二级菜单 |
| 文件封面与忽略命令归组 | src/renderer/AssetContextMenu.tsx:2655、2829 | 未独立跑文件菜单交互 | 待验证 |

定向运行 `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts -t "routine plugin plans|deactivates unrestricted plugins under Safe Mode|reveals the folder itself|job banner actions|文件夹分支|注册表完整性"`，限定 automation-file-plan-approval、plugin-activation-coordinator、main-media-shell-result、sync-progress、sidebar-commands 五个单测文件，31 项通过。隔离运行 `playwright test tests/e2e/folder-context-menu.test.ts --workers=1 -g "folder menu groups"`，1 项通过。Luna 复审后补充导入阻塞时保留确认的断言，区分展开与收起方向，定向单测复跑通过。打包版和 Windows 未执行。
