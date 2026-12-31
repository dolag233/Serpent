# 右键菜单与社区插件选版

| 需求 | 实现 | 自动化 | 人工和平台证据 |
| --- | --- | --- | --- |
| 右键菜单默认隐藏组名，外观设置可恢复，保留无障碍名称 | src/renderer/context-menu.tsx:879，src/renderer/AppSettingsPages.tsx:624 | tests/e2e/context-menu.test.ts:167、183 | macOS 隔离窗口截图检查，待用户确认 |
| 单选不显示数量，资产设置包含封面、精灵图和色彩空间，压缩保留外层 | src/renderer/AssetContextMenu.tsx:2853 | tests/e2e/context-menu.test.ts:160、171、695 | 图片设置子菜单截图已看，根目录图片没有父文件夹封面入口，压缩插件未实测 |
| 文件夹、合集和智能合集归并打开操作 | src/renderer/AssetContextMenu.tsx:1220、1359、1730 | tests/e2e/folder-context-menu.test.ts:707，tests/e2e/folder-batch-actions.test.ts:270 | 已看样式截图。Computer Use 右键智能合集确认打开和快捷访问操作 |
| 有可用内容才显示粘贴 | src/main/clipboard-paste-availability.ts:6，src/main/runtime/app-update-and-shell-ipc.ts:747 | tests/unit/clipboard-paste-availability.test.ts:4 | 模拟剪贴板格式，未做跨应用实测 |
| 社区目录、说明、更新预览和安装按宿主与平台选择兼容版本 | src/plugins/plugin-community-catalog.ts:99，src/main/plugin-community-catalog-store.ts:129，src/main/plugin-package-ipc.ts:1217 | tests/unit/plugin-community-catalog.test.ts:59，tests/unit/plugin-package-ipc.test.ts:507 | 模拟不同版本和平台到安装调用边界，未下载或安装线上包 |

## 检查

- 隔离构建后后台执行 Playwright 的 context-menu、folder-context-menu、folder-batch-actions 三个文件，筛选表达式为 `folder menu groups|context menu closes on outside|multi-asset menu shows|multi-selected folder cards trash`。4 项通过。首轮外观搜索后 Escape 未关闭设置，且颜色选择器有内外两层同名组，已改为点击关闭按钮并定位具体选择器。实机开发窗口在热更新后白屏，重新加载并恢复原浏览范围后可操作。热更新异常原因未确认。
- 使用 `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts` 执行 clipboard-paste-availability，8 项通过。plugin-community-catalog 和 plugin-package-ipc 筛选 `community|catalog|locale README`，14 项通过。定向 TypeScript 检查 20 个文件无错误。插件池 `npm run catalog:check` 通过，旧目录条目与之前一致。
- Luna 复核后补齐 PNG 及 HTML 图片识别、封面操作文案与目录生成器版本格式。官方批量重命名的中英文命令均仅在多选菜单展示。复用 ContextMenuSection、ContextMenuSubmenu 和原有分隔线，剪贴板只返回可用性。
- 旧客户端仅使用顶层版本。批量重命名保留 0.1.2，0.1.1 和 0.1.0 支持范围相同，不重复收录。新版排序和自动命名设置依赖 0.4.2 之后的能力，正式发包时需同步插件清单与目录的最低宿主版本，自动命名需引用插件池同名图标。未提交、未发布。Windows、打包版未执行。

## 兼容范围变更与自动命名图标

| 需求 | 实现 | 自动化 | 人工和平台证据 |
| --- | --- | --- | --- |
| 支持范围或平台变化时保留上个范围最后一版 | 插件池 scripts/compatibility.mjs:18 | 插件池 scripts/compatibility.test.mjs:11、31、69 | 连续五次模拟发布，旧入口保留首段末版，真实旧客户端未执行 |
| 介绍页标出历史版本、推荐版本与支持上下限 | src/main/plugin-package-ipc.ts:559，src/renderer/PluginCommunityDetailPage.tsx:192、212 | tests/unit/plugin-community-detail.test.tsx:22，tests/unit/plugin-package-ipc.test.ts:507 | 渲染测试，未发布真实多版本插件 |
| 自动命名图标 | 自动命名 icon.svg:1、插件池 icons/com.dolag.serpent.autonaming.svg:1 | cmp 比较通过 | 正向文件夹、编号与星光方案经用户确认 |

插件池执行 `npm test` 和 `npm run catalog:check`。Serpent 定向 Vitest 执行 plugin-community-detail、plugin-community-catalog、plugin-package-ipc，筛选 `community|catalog|locale README|historical release|single-release descriptions`，16 项通过。相关 8 个文件 TypeScript 与 ESLint 通过。Luna 复核了选版、自动归档与详情页。随后针对旧版真实清单的检查发现两处兼容边界，见下文。

## 旧版目录与插件兼容性复核

| 需求 | 实现 | 自动化 | 实机和平台 |
| --- | --- | --- | --- |
| 严格 V1 不引入扩展字段，早期 V2 读取顶层包 | 插件池 scripts/generate-catalog.mjs:55、scripts/compatibility.mjs:46 | 插件池 scripts/compatibility.test.mjs:31、102、113、124 | 使用 27 个 Git 标签的解析代码，没有逐一启动旧客户端 |
| 新版排序与自动命名设置要求 Serpent 0.4.3 | 两个插件的 serpent-plugin.json:21 | 批量重命名 tests/plugin.test.js:248、自动命名 tests/naming.test.js:190 | 以 0.4.2 和 0.4.3 作为兼容性边界，未发布安装包 |
| 旧版画板入口 | 插件池 plugins/com.dolag.serpentboard.json:8、25，画板 serpent-plugin.json:21 | 插件池 scripts/compatibility.test.mjs:113 | 已验证 0.3.12 清单解析与历史包摘要，未实测画板读写 |

- 通过 curl 下载线上两份目录与摘要、四个插件的五个当前 ZIP 和一个画板历史 ZIP，逐项与目录 SHA-256 对比，包内身份与版本一致。没有运行下载包代码。
- 以 git show 读取 0.2.0 至 0.4.2 的 27 个现存发布标签，使用 TypeScript 转译各版目录、安装包选择及清单校验模块。逐版检查本地生成目录、摘要、符合声明范围的清单与两种平台文件选择。连同当前代码模拟 0.4.3，共 176 项平台匹配。模拟加入新包后，0.4.1 和 0.4.2 仍选批量重命名 0.1.2，新版选 0.1.3。
- Serpent 0.2.0 无法解析菜单 icon，批量重命名 0.1.2 分发范围修正为 0.2.1 至 0.4.2。0.3.12 无法解析画板设置 titleLocales，V1 为 0.3.12 至 0.4.0 提供画板 0.1.0，V2 保留 0.1.2。早期客户端不能按宿主自动切换，仍可能显示不兼容插件。已发布 ZIP 不变，目录上限不限制用户手动导入旧 ZIP。
- 插件池 npm test 7 项及 npm run catalog:check 通过。批量重命名与自动命名通过 node --test --test-name-pattern 分别验证了版本声明。下一次分发须先发布批量重命名 0.1.3、自动命名 1.0.0 并更新目录，再同步 Serpent 0.4.3 内置批量重命名及其摘要。当前未发布。
