# 开发日志：在线网页 / 在线视频双轻资产与浏览器扩展（阶段 2–4）

- **日期**：2026-11-29
- **关联设计**：[2026-11-29-online-assets-and-network-proxy-design.md](./2026-11-29-online-assets-and-network-proxy-design.md)
- **关联工单**：`Serpent-5f2710`、`Serpent-96eec5`、`Serpent-2895a2`、`Serpent-d40935`

## 1. 实现摘要

### 阶段 2：核心数据结构与在线网页（`.serpentweb`）
- 新增轻资产格式注册 `.serpentweb`（`mediaType = 'webpage'`）与 `.serpentvideo`（`mediaType = 'video'`），并支持导入 `.url` / `.webloc` 快捷方式自动转换为标准在线资产描述 JSON。
- 新增 `OnlineMediaService`（Main 进程解析与封面下载/离屏截图）及 `online-media.*` 跨进程 RPC，Worker 侧在断网或抓取失败时通过 `sharp` 生成带域名和标题的 SVG 兜底封面。
- 新增 `OnlineLinkDialog`（画布/菜单入口、工具栏入口、空状态入口及 `Ctrl/Cmd+V` HTTP(S) 链接粘贴唤醒），以及 `WebpageViewerSurface`：默认对未加入可信域名列表且未开启“允许打开任何网页”的站点弹出安全确认（支持“仅本次打开”、“信任此站点并打开”、“在系统浏览器打开”），并使用持久化隔离会话 `persist:serpent-web` 挂载 `<webview>`，断网或目标拒绝内嵌时展示封面兜底卡及网络代理设置入口。
- 变更同步：在筛选器新增在线分组（`在线网页` / `在线视频`），同步更新 `tests/unit/format-filter-presets.test.ts`（此前仅覆盖本地扩展名，现同步纳入 `.serpentweb` / `.serpentvideo`）。

### 阶段 3：在线视频（`.serpentvideo`）与转本地视频
- 内置直链流识别（`.mp4` / `.webm` / `.m4v` / HLS `.m3u8`）与平台适配（Bilibili / YouTube / Vimeo），接入 `hls.js`（作为构建期打包依赖进入 `devDependencies`，避免冗余 `node_modules` 进入 `app.asar`）。
- 新增 `OnlineVideoViewerSurface`：复用 `VideoPlayerControls` 播放直链与 HLS 流，支持过期直链自动刷新、**截帧存图**为当前目录图片资产、`ffmpeg`（携带代理）重封装或直接下载转换**为本地视频文件并原位保留标签/合集/评分**，并支持无直链或流失败时退回受信任的官方内嵌播放器。
- 更新 `src/worker/handlers/ai.ts`，使 `.serpentweb` / `.serpentvideo` 基于缩略图/海报封面安全参与 AI 图像分析，不向 FFmpeg 或 Sharp 直接送入 JSON 文件。

### 阶段 4：浏览器扩展（`POST /save-online`）
- 扩展本地桥接服务新增 `POST /save-online`（严格 origin 与 schema 校验）。
- 浏览器扩展新增**收藏当前网页到 Serpent**与**收藏为在线视频（不下载）**右键菜单与消息接口，并保留原有本地媒体保存行为。

## 2. 本机验证记录

- **类型检查与扩展构建**：
  - `npm run typecheck`（`tsc --noEmit && tsc -p tsconfig.extension.json`）→ exit 0。
  - `npm run extension:verify`（`node scripts/build-extension.mjs`）→ `Verified installable extension`（exit 0）。
- **ESLint**：
  - 对本次新建与改动的 Shared / Main / Worker / Preload / Renderer / Extension / Test 文件分别执行定向 `npx eslint ...` → 均 exit 0（0 errors，仅 `AssetPreviewModal.tsx` 与 `App.tsx` 各自保留 1 条既有 hook 依赖 warning）。
- **单元测试（`npx vitest run`）**：
  - 8 个测试文件全部通过：**26/26 passed**（`network-service.test.ts` 3、`network-settings.test.ts` 4、`network-settings-page.test.tsx` 1、`app-settings-sections.test.ts` 4、`format-filter-presets.test.ts` 7、`online-assets-core.test.ts` 3、`online-ui.test.tsx` 3、`extension-save-online.test.ts` 1）。
- **Worker 集成与可用性底线（`node scripts/run-vitest-with-electron.mjs`）**：
  - 定向 Worker 集成测试 6 个文件通过：**114/114 passed**（`webdav-driver.test.ts` 11、`catalog-read.test.ts` 12、`sync-engine.test.ts` 14、`online-assets.test.ts` 4、`sync-library-integration.test.ts` 16、`extension-save.test.ts` 57）。
  - `npm run test:library-availability`：9 个文件通过，**241 passed | 1 skipped**（套件原有跳过项）。
- **未验证项**：真实桌面窗口手工交互（Electron `<webview>` 在线站内浏览、Windows 打包安装体积及真实外部视频站点在线流解析）与 macOS 双平台 UI 实测尚未在发布前完成，需后续真机验收。
