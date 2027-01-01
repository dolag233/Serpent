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

## 开发终端中断

用户再次反馈开发版启动提示。上次日志的五个宿主和资源库 Worker 在 6 毫秒内共同退出，Utility 的原因是 killed，退出码为 2。原有 supervisor-shutdown 标记只能处理主进程先收到退出请求的情况。终端会把 SIGINT 发给整个前台进程组，因此不同进程的退出先后没有保证。旧版隔离试验也观察到了多条 killed 2，但当次主进程先处理了关停，没有产生误报。

macOS 和 Linux 的 dev-start 把 Forge 放入独立进程组。终端请求退出时，只向本次启动的 Electron 主进程发送 SIGTERM，交给 app.quit() 处理。编译期间没有主进程时清理本组，退出等待上限 15 秒。before-quit 在提前返回前通知插件停止。未过滤单个插件的崩溃，未清空历史记录。

| 需求 | 实现 | 自动化 | 平台证据 |
| --- | --- | --- | --- |
| 退出信号只交给本次主进程 | scripts/dev-start.mjs:69、scripts/kill-stale-dev.mjs:14 | tests/scripts/kill-stale-dev.test.mjs:32 | macOS 隔离终端进程组，连续两次启动退出后记录和残留进程均为零 |
| 保留异常记录 | src/main/index.ts:625 | tests/unit/plugin-crash-attribution.test.ts、两类 supervisor 测试 | 单独终止测试宿主出现一条异常，下一次启动仍保留一条 |

node --test tests/scripts/kill-stale-dev.test.mjs 通过 3 项。旧 Windows 用例依赖当前操作系统，改为显式指定 win32。node_modules/.bin/vitest run tests/unit/plugin-runtime-supervisor.test.ts tests/unit/plugin-trusted-runtime-supervisor.test.ts tests/unit/plugin-crash-attribution.test.ts 通过 30 项。

隔离探针用独立 userData、隐藏 Electron、两个真实内置插件、本次构建的主进程及开发启动脚本，以临时启动器替代 Forge 编译阶段，向外层前台进程组发 SIGINT。另通过 npm --ignore-scripts start 验证 npm 转发链，主进程退出码 0，无新增异常或残留。未在用户正在工作的实例上强制重启，未验证完整 Forge 热重载、Windows、Linux、正式包。探针和临时环境已清理。
