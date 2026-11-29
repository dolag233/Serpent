# 阶段 1 开发记录：全局「网络」设置与自定义代理底座

- 关联工单：`Serpent-5f2710`（总设计：[设计方案](../implementation/2026-11-29-online-assets-and-network-proxy-design.md)）
- 分支：`dolag_dev`
- 状态：已完成代码与定向测试，待真实应用内人工点验后进入阶段 2

## 已完成行为

1. **共享网络配置模型与规则校验**（[network-settings.ts](../../../src/shared/network-settings.ts)、[network-proxy-protocol.ts](../../../src/shared/network-proxy-protocol.ts)）：
   - 代理模式：`system`（默认跟随系统）/ `direct`（直连）/ `custom`（`HTTP` / `HTTPS` / `SOCKS5` + 主机 + 端口 + 可选认证 + Bypass 绕过列表，默认含 `localhost` / `127.0.0.1` / `::1` / `<local>` / 私有网段）+ `bypassWebdavSync`。
   - 网页访问安全：`allowAnyWebpage`（默认 `false`）+ `trustedDomains` 域名白名单，仅允许 `http://` / `https://`，拒绝非法域名与非网页协议。
2. **纯 Node 代理隧道与 fetch 适配**（[proxy-agent.ts](../../../src/shared/net/proxy-agent.ts)、[proxied-fetch.ts](../../../src/shared/net/proxied-fetch.ts)）：
   - 实现 HTTP / HTTPS `CONNECT` 与 SOCKS5（RFC 1928 / RFC 1929 账号密码）代理隧道，并提供 `createProxiedFetch` 与 `createProxyTunnelAgent`。
3. **Electron Main 配置存储与代理服务**（[network-settings-store.ts](../../../src/main/network-settings-store.ts)、[network-service.ts](../../../src/main/network-service.ts)、[index.ts](../../../src/main/index.ts)）：
   - 代理凭据仅通过 `safeStorage` 加密存储，不支持加密时拒绝明文落盘；错误消息与日志自动脱敏。
   - 代理变更即时下发 `session.defaultSession.setProxy`，注册有界 `app.on('login')` 处理 407 代理认证，并向软件更新、语义模型下载、GitHub 插件下载及 Main 侧 AI 请求提供 `networkService.fetch`（回环地址始终直连）。
   - 向 Worker 下发 `network.proxy.configure` 并响应 `system` 模式下的 `network.resolve-proxy.request`。
4. **Worker 侧 AI 与 WebDAV 路由**（[worker-proxy-runtime.ts](../../../src/worker/net/worker-proxy-runtime.ts)、[ai.ts](../../../src/worker/handlers/ai.ts)、[sync.ts](../../../src/worker/handlers/sync.ts)、[webdav-driver.ts](../../../src/worker/sync/webdav-driver.ts)）：
   - 所有 AI 视觉分析适配器与 `ai.test-connection` 使用代理感知 `fetch`。
   - `WebDAVDriver` 支持自定义代理隧道并尊重 `bypassWebdavSync` 与 Bypass 规则，保留 `allowInsecureTls` 与无传输超时契约。
5. **全局「网络」设置页与 Preload 桥接**（[network.ts](../../../src/preload/bridge/network.ts)、[NetworkSettingsPage.tsx](../../../src/renderer/NetworkSettingsPage.tsx)、[AppSettingsDialog.tsx](../../../src/renderer/AppSettingsDialog.tsx)）：
   - 在全局设置新增「网络」分类，包含代理配置、连接测试、WebDAV 绕过开关，以及网页白名单与「允许直接打开任何网页」开关，补齐中英文国际化文案。

## 同步更新与新增测试

- 更新 [app-settings-sections.test.ts](../../../tests/unit/app-settings-sections.test.ts)：全局设置分类列表新增 `network`。
- 新增 [network-settings.test.ts](../../../tests/unit/network-settings.test.ts)：主机归一化、Bypass 规则、Chromium 代理规则转换与网页信任评估。
- 新增 [network-proxy-tunnel.test.ts](../../../tests/unit/network-proxy-tunnel.test.ts)：本地 HTTP CONNECT 代理（含 407 校验）与 SOCKS5 代理（含 RFC 1929 认证）端到端隧道及 `WebDAVDriver` 测试。
- 新增 [network-service.test.ts](../../../tests/unit/network-service.test.ts)：加密存储、密码保留/清除、降级保护、`handleProxyLogin` 重试上限与连接测试。
- 新增 [network-settings-page.test.tsx](../../../tests/unit/network-settings-page.test.tsx)：`NetworkSettingsPage` 交互与白名单增删单测。

## 验证摘要

- `npx tsc --noEmit`：通过（0 errors）。
- 定向 ESLint（全部改动与新增测试文件，及 `src/main/index.ts`、`src/worker/index.ts`、`src/renderer/App.tsx`、中英文语言目录）：0 errors（`App.tsx` 保留 1 条既有 `useCallback` 依赖 warning）。
- 定向 Vitest：8 文件 44 项测试全部通过；WebDAV 驱动回归结果见最新命令摘要。
