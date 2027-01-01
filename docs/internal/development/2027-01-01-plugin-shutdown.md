# 退出时的插件异常归因

退出过程中，宿主可能在确认停用前结束。两种监督器过去都把仍在跟踪的实例记作异常。现在按实例标记 supervisor-shutdown，保留退出清理，跳过这次预期退出的崩溃通知。未请求停机的实例仍上报。

| 需求 | 实现 | 自动化 | 平台证据 |
| --- | --- | --- | --- |
| 受限宿主退出归因 | src/main/plugin-runtime-supervisor.ts:963 | tests/unit/plugin-runtime-supervisor.test.ts:340 | macOS 启动日志有成组退出，修复后真实重启未验证 |
| 无限制宿主退出归因 | src/main/plugin-trusted-runtime-supervisor.ts:928 | tests/unit/plugin-trusted-runtime-supervisor.test.ts:403 | 同上，Windows 未执行 |

运行 node_modules/.bin/vitest run tests/unit/plugin-runtime-supervisor.test.ts tests/unit/plugin-trusted-runtime-supervisor.test.ts tests/unit/plugin-crash-attribution.test.ts。新增停机用例修复前两项均失败，修复后 30 项通过。未清除既有归因数据。

## macOS 正式包对照（未包含修复）

用 shasum -a 256 核对 v0.4.3 便携 ZIP 与 GitHub 资产摘要一致。通过 Playwright Electron 在后台启动解压后的应用，独立 userData，开启内置插件预装，仅在创建和打开临时库时模拟目录选择。运行时检查 app.isPackaged、版本和两个插件宿主。使用 app.quit() 退出并等待进程结束，读取归因文件，再重启检查弹窗。

连续两组共 12 次正常退出（其中 4 次已打开临时库）未产生异常归因。另一次在 before-quit 时向两个测试插件宿主发送 SIGTERM，日志确认两条 killed 15，仍未出现归因，下一次启动未显示异常提示。未覆盖用户的全部插件组合、系统关机、Windows 或修复后的正式构建。现有结果不能证明正式版正常退出会复现。
