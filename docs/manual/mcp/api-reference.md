# Serpent MCP API 参考

## 连接

Serpent MCP 是由运行中的 Serpent Desktop 提供的 loopback Streamable HTTP 服务：

```text
POST http://127.0.0.1:<port>/mcp
Authorization: Bearer <token>
```

在“设置 → MCP”开启服务后，点击客户端凭据行的“复制给 Agent”，把剪贴板中的连接信息发送给 Cursor、Claude、Codex 或其他 MCP Agent。连接信息包含 endpoint、`Authorization: Bearer ...`、对应客户端配置和最短使用步骤；客户端不需要安装 Node/npm，也不需要手工填写端口、命令或 token。

面向普通用户时，推荐直接复制剪贴板中的**全部文本**并粘贴到 Agent 对话或连接说明中，不要只复制 endpoint 或 token，也不要手动改写配置。Agent 会读取其中的连接信息和使用提示；连接后先调用 `serpent_library_list_open` 或 `serpent_library_list_recent` 获取 `libraryId`，再把它带入每个资源库相关请求。

服务只绑定 `127.0.0.1`，并校验 Host/Origin。它不是公网或局域网网关。

MCP transport 仍可能有协议层 `Mcp-Session-Id`，但它只用于请求关联、进度、日志、取消和连接生命周期；它不保存当前资源库、权限、默认目标或工具目录。

## 初始化与工具目录

客户端使用 MCP SDK 标准 `initialize`，并提供有限长度的 `clientInfo.name`。服务器提供 `tools` 和 `logging` 能力。

初始化响应会带上简短的服务器使用说明；Agent 不需要猜测调用顺序。推荐先读取这段说明和 `tools/list`，再调用 `serpent_library_list_open` 或 `serpent_library_list_recent` 获得目标 `libraryId`。

核心 Registry 工具目录对所有已认证客户端保持静态，不会因 Desktop 当前显示哪个资源库、重连或工具刷新而变化。插件工具可以随插件贡献变化发送 `tools/list_changed`。

每个库级工具的 `inputSchema` 都要求显式 libraryId。不能省略它，也不能用 `library.use` 设置后续调用的默认库。全局工具可以在没有资源库时执行。

## 资源库工具

| MCP 工具 | 作用 |
| --- | --- |
| `serpent_library_list_open` | 列出当前可访问的资源库；空列表是正常结果，不建立默认资源库。 |
| `serpent_library_list_recent` | 列出最近使用过的资源库（只返回 ID 和名称，不返回路径）。没有资源库时也可调用。 |
| `serpent_library_create` | 根据显式 `displayName` 和 `selectedParentPath` 创建资源库，返回新的 `libraryId`。不打开文件夹选择器。 |
| `serpent_library_open` | 根据显式 `libraryId` 打开已知资源库；没有目标时返回结构化错误，不打开选择器。 |
| `serpent_library_show_in_desktop` | 让 Desktop 显示显式 `libraryId`；只改变可见 UI，不改变任何后续 MCP 调用目标。 |
| `serpent_library_close` / `serpent_library_rename` | 关闭或重命名当前目标资源库。 |
| `serpent_library_export` | 按显式 `destinationPath` 导出 folder/zip；不会打开保存对话框。 |
| `serpent_library_import_folder` / `serpent_library_import_zip` | 从显式路径导入已导出的资源库；导入完成后可用返回的 ID 调用 `library.open`。 |
| `serpent_library_delete_from_disk` | 从磁盘永久删除资源库；仅危险操作确认后执行。链接源目录不删除。 |

创建或打开后，Agent 从结果中取得 `libraryId`，之后每个库级请求都把它放回参数中。多个客户端可以同时操作不同资源库；Desktop 焦点切换不会影响 MCP 请求。

库内结果应包含实际 `libraryId`；资源库变更通过 logging notification 报告 `changeSequence`，通知不是完整快照。

## 搜索

`serpent_asset_search` 的 `query` 接收结构化查询或 `null`；不要直接传工具栏字符串。`null` 表示当前目标资源库的非回收站资产。以完整标签名查询为例：

```json
{
  "libraryId": "<library-id>",
  "query": {
    "clauses": [],
    "expression": {
      "version": 1,
      "root": {
        "kind": "TERM",
        "field": "tags",
        "match": "exact_tag",
        "value": "角色"
      }
    }
  },
  "limit": 50,
  "offset": 0
}
```

- `TERM` 的 `field` 可为 `filename`、`tags`、`description`、`source_url`、`author`、`folder_path`、`metadata_text` 或 `null`（全部可搜索字段）。`match: 'contains'` 是包含匹配；`exact_tag` 只可用于 `tags`。
- `AND` / `OR` 使用 `children` 数组，至少两个子节点；`NOT` 使用一个 `child`。树最多 63 个节点、深度 16。空 `root: null` 表示没有文本条件。
- 使用 `expression` 时，`clauses` 必须为 `[]`，不能同时提交 `groups`。旧 `clauses` / `groups` 查询仍受支持并保留原语义。可选 `expressionSource` 只保留编辑文字，必须与 `expression` 同时存在，不代替表达式树。
- 标签组合过滤使用 `filters` 中的 `{ field: 'tag_expression', exclude: false, expression }`，树内仅允许标签词项，排除写成 `NOT`。可选 `includeAi` 控制是否把 AI 标签纳入匹配。

搜索继续服从 `scope`、`filters` 和 `sort`；分页 `limit` 最大 200。每个参数的完整字段以连接后的 `tools/list` Schema 为准。桌面字符串写法及示例见[搜索与过滤](../../user-guide/search-and-filters.md)；脚本和插件的 `assets.search` 字符串由宿主解析后再进入同一搜索执行。

## 撤回与重做

撤回/重做由资源库 Worker 持有，Desktop、脚本、MCP 和插件共享同一条每库线性历史。MCP 不保存自己的 session 撤回栈，也不把文件 `operationId` 当作可执行的恢复凭据。

`serpent_history_undo` 和 `serpent_history_redo` 需要 `library.read` 与受控的 `history.write` capability；只读 credential 不能绕过这项能力检查，也不会把请求送入 Worker。读写/Auto 按普通受控写入策略执行，Full Access 只改变 MCP 档位授权，不绕过历史前置条件。

| MCP 工具 | 作用 |
| --- | --- |
| `serpent_history_status` | 返回当前库的 `undoTop`、`redoTop`、`staleTop` 和 `transitionInProgress`；不返回路径或内部 recipe。 |
| `serpent_history_undo` | 用 `libraryId` 和从 `history.status` 读到的 `expectedHistoryEntryId` 撤回当前栈顶。 |
| `serpent_history_redo` | 用 `libraryId` 和当前 `redoTop.historyEntryId` 重做当前栈顶。 |

调用必须显式带预期条目 ID；条目不是当前栈顶、已经 stale、被新的写入截断或存在并发转换时，服务器拒绝请求，不会跳过中间操作。新的正向写入会清除 redo 分支。永久删除等不可逆操作是 history barrier，不会因为开启 Full access 就变得可撤回。

推荐流程：先调用 `serpent_history_status`，确认目标条目的 label/state，再调用 undo/redo；成功后使用返回的新 status 刷新显示。`staleTop` 只说明被阻塞的历史摘要，不能让 Agent 绕过前置条件强行恢复。

## 路径与导入

Agent 工作流始终传显式路径，不调用原生文件选择器：

```json
{
  "libraryId": "<uuid>",
  "sourceKind": "files",
  "sourcePaths": ["/absolute/path/one.png", "/absolute/path/two.png"]
}
```

`serpent_library_create` 使用 `selectedParentPath`。Main/Worker 会进行路径规范化、存在性、类型、权限和 Serpent 边界校验；路径错误直接作为 MCP 错误返回。客户端不能提交 Worker 命令、SQL、计划证明或任意内部字段。

Windows 路径必须按 Windows 语义传递：盘符、反斜杠、UNC、长路径、大小写不敏感、保留名和 junction/reparse point 均由 Main/Worker 校验。

## 权限模式

权限绑定 MCP credential，跨 transport 重连、Serpent 重启和多个客户端连接保持一致。设置页里每个凭据有：复制 Agent 连接信息、权限档选择、删除按钮；主界面可以添加新客户端。两种权限档：

- **自动（Auto）**：普通读取、写标签、创建文件夹/合集、导入、可恢复整理等日常操作直接执行，不弹出人类权限窗口；危险操作仍需 Agent 二阶段确认。默认档。
- **完全（Full Access）**：受信任客户端可直接执行所有普通和可恢复操作；开启时设置页会弹出红色危险提示，用户确认后生效。危险操作仍需 Agent 二阶段确认，Serpent 始终保留路径、目标、版本和 Worker 安全校验。

权限档不能由 MCP 参数、环境变量或配置文件覆盖。撤销 credential 或停止服务会立即阻断后续调用。

危险工具包括 `serpent_asset_delete_permanent` 和 `serpent_library_delete_from_disk`：**Auto 和 Full Access 都采用 Agent 二阶段确认**。第一次调用绝不执行，只返回绑定本次精确调用的完整风险计划（challengeId、非空 planHash、影响对象、数量、可恢复性、资源库 revision、过期时间）。首次调用即提供非空 `idempotencyKey`；Agent 评估后以**同一工具**再次调用并原样回传 `challengeId`、非空 `planHash`、`acknowledged: true` 和同一个 `idempotencyKey`，只有命令、完整规范化参数、目标、library、revision 和幂等键完全匹配且未过期、未消费过的 challenge 才会执行，且只执行一次。单独提交 `acknowledged: true`、缺失字段、篡改参数、跨客户端复用、重放、状态变化都会拒绝并签发新风险报告。`tools/list` 会明确标注 `risk=critical`、`approval=agent-challenge` 和 `requiresCriticalConfirmation=true`。

## 读取桌面实时状态（Selection / View / Viewer）

已连接的 MCP Agent 可直接读取桌面端的当前状态（无需写权限或二次确认，也不暴露本机文件系统路径或凭据）：

- **`serpent_desktop_state_get`**：读取当前桌面窗口打开的资源库（`hasOpenLibrary`、`libraryId`、`libraryName`）、当前视图模式（`view`：`all-assets` / `library-root` / `folder` / `linked-folder` / `collection` / `smart-collection` / `trash` / `tag-management` / `plugin-view`）、当前目录（`activeFolder`）、合集/智能合集（`activeCollection`）、搜索词（`searchQuery`）、包含子文件夹/显示忽略开关、当前选中的资产 ID 与摘要（`selectedAssetIds` / `selectedAssets`）、选中文件夹 ID（`selectedFolderIds`）以及查看器状态（`viewer: { open, asset }`）。
- **`serpent_desktop_selection_get`**：精简返回当前选区（`selectedCount`、`selectedAssetIds`、`selectedAssets`、`selectedFolderIds`、查看器资产 `viewedAsset` 与当前浏览范围 `activeScope`）。适合用户说“帮我处理现在选中的这些图”时第一时间定位目标资产。

## Desktop 信息投影

Desktop 是 Agent 工作的非阻塞投影。需要向用户解释阶段、目标或进度时，Agent 可以调用 `serpent_ui_notify`；它只显示非阻塞 info/progress/success/warning toast（不接受 `dialog` 模式），不承担批准，也不阻塞 Agent 调用。

资源库变化通过标准 logging notification：

```json
{
  "level": "info",
  "logger": "serpent.library",
  "data": {
    "type": "library.changed",
    "libraryId": "<stable-id>",
    "changeSequence": 42
  }
}
```

## 错误与重试

工具失败返回 `isError: true`，内容包含稳定 `code` 和可行动的 `message`，例如：

```json
{
  "ok": false,
  "code": "MCP_LIBRARY_TARGET_REQUIRED",
  "message": "This tool requires an explicit libraryId."
}
```

常见错误包括：

- `MCP_CLIENT_UNAUTHORIZED`、`MCP_CLIENT_REVOKED`、`MCP_SESSION_NOT_FOUND`；
- `MCP_LIBRARY_TARGET_REQUIRED`、`AUTOMATION_LIBRARY_NOT_OPEN`；
- `AUTOMATION_INVALID_REQUEST`、`AUTOMATION_CAPABILITY_DENIED`；
- `AUTOMATION_PLAN_STALE`、`AUTOMATION_OUTPUT_LIMIT_EXCEEDED`；
- `AUTOMATION_EXECUTION_CANCELLED`、`AUTOMATION_EXECUTION_TIMED_OUT`。

超时后不要盲目重复文件操作。对支持幂等的命令复用原 `idempotencyKey`，并先查询状态、资源库变更序号和目标状态。

文件导入遇到一次 `VERSION_CONFLICT` 时，Gateway 会自动重新生成一次新计划并重试；第二次仍失败会原样返回可诊断错误，不会无限重试或重复导入。

## 远程执行脚本（`serpent_script_run`）

当需要在本地一次完成批量遍历或条件整理时，已连接 MCP 的 Agent 可调用 `serpent_script_run` 在受控 JS/TS 沙盒中执行脚本：

```json
{
  "libraryId": "<library-id>",
  "description": "为指定资产批量添加标签",
  "selectedAssetIds": ["<asset-id>"],
  "source": "const ids = serpent.context?.selectedAssetIds ?? []; return { count: ids.length };"
}
```

- **自动继承桌面选区与上下文**：如果目标 `libraryId` 正好在桌面端打开且调用未显式传入 `selectedAssetIds`，宿主会自动将桌面当前正在查看的资产（若查看器已打开）或桌面当前选中的资产 ID 列表注入到 `serpent.context.selectedAssetIds`，同时将完整桌面状态注入 `serpent.context.desktopState`；脚本内也可直接调用 `await serpent.desktop.getState()` / `await serpent.desktop.getSelection()` 读取实时桌面状态。
- **强制桌面审批弹窗**：每次调用都会由主进程先静态识别脚本所需权限，再在桌面弹出确认窗口展示发起方、目标资源库、请求权限与代码预览。只有桌面用户点击「允许运行」后才会执行；拒绝、关闭窗口或超时会返回 `MCP_SCRIPT_APPROVAL_DENIED`。
- **源码与权限边界**：`source` 最长 64 KiB，运行时同样遵守受限脚本能力白名单（无磁盘路径、Node、网络或永久删除库权限），执行后的变更支持历史撤销。

## 配置、停止与撤销

配置流程只有：开启服务 → 可选开启自动启动 → 复制 Agent 连接信息 → 在客户端粘贴一次。设置页可以停止/启动服务、修改端口、切换 Auto / Full Access 和撤销 credential。

当前没有 stdio MCP、`npm run mcp`、独立 headless Host、Desktop attached proxy、公网监听或通用 Shell/Node/SQL/文件系统执行器。

## 新增 MCP 工具分类速查（第一批 + 第二批 + 3D PBR 材质）

| 领域 | 工具名称 | 核心用途 |
| --- | --- | --- |
| 语义与视觉衍生图 | `serpent_asset_semantic_search`, `serpent_asset_find_similar`, `serpent_asset_derivative_read` | 自然语言语义/混合搜图、以图搜相似、返回原生 MCP `image` 图像块（缩略图/高清预览/EXR 通道/视频九宫格） |
| AI 专属图层 | `serpent_asset_ai_content_set`, `serpent_asset_ai_content_clear`, `serpent_ai_clear_library_content` | 向独立 AI 图层写回描述/标签/评分（不覆盖人工内容）、按资产或全库二阶段挑战清理 AI 层 |
| 序列、精灵图与批量元数据 | `serpent_asset_sequence_{create,dissolve,dissolve_batch,set_fps,frames}`, `serpent_asset_metadata_{set,set_many}`, `serpent_asset_extracted_metadata_get_many` | 图像序列编组/解组/改帧率/读成员帧、读写 `spriteSheet` 精灵图网格、批量读取技术元数据 |
| 在线资产与 URL 入库 | `serpent_online_asset_{create,read,update,refresh,download_video,save_frame}`, `serpent_asset_import_from_url` | 创建与维护在线网页/视频资产、视频截帧入库、转存本地视频、远程图片/媒体 URL 去重下载入库 |
| 3D 模型与色彩空间 | `serpent_model_{resolve_companions,convert_fbx}`, `serpent_asset_model_materials_{get,set,reset}`, `serpent_asset_color_space_set` | 3D 缺失贴图诊断、FBX 缓存预热、3D PBR 材质槽工作流/贴图/标量覆盖与重置、持久化色彩空间（如 `ACEScg`） |
| 文本与压缩包 | `serpent_asset_text_{read,save}`, `serpent_asset_zip_{list,read_entry}` | 自动编码识别文本读写（UTF-8/GBK/Shift-JIS 等）、ZIP 免解压文件列表与单条目读取 |
| 目录治理、查重与忽略规则 | `serpent_folder_{find_duplicates,trash,list_trashed,restore_trashed,clone}`, `serpent_folder_cover_{set_asset,clear}`, `serpent_appearance_set`, `serpent_ignore_{list,set}`, `serpent_ignore_rules_{get,preview,set}` | SHA-256 精确查重、非空目录回收/恢复/克隆、封面与图标颜色外观、`.serpentignore` 预览与更新 |
| 健康诊断、批量重连与同步 | `serpent_library_navigation_summary`, `serpent_linked_folder_relink_batch_{preview,apply}`, `serpent_asset_relink_batch_{preview,apply}`, `serpent_sync_{probe,preview,run,asset_card_status}` | 全局资产健康计数、离线目录/缺失资产批量重连预览与应用、已绑定 WebDAV 零凭据探测/预览/同步 |
| 后台队列与预检 | `serpent_media_jobs_{pause,resume,cancel,retry}`, `serpent_media_retry_artifact`, `serpent_ai_jobs_{pause,resume,cancel,retry}`, `serpent_semantic_index_{status,pause,rebuild}`, `serpent_library_export_cancel` | 媒体/AI/语义/导出后台队列全局控制；`import`/`copy`/`move`/`rename_files`/`restore` 均支持 `dryRun: true` |
| 桌面工作区与剪贴板 | `serpent_desktop_{state_get,selection_get,navigate,selection_set,open_viewer}`, `serpent_clipboard_write_asset_image` | 读取多标签页与筛选/排序状态、新建/切换标签页展示结果、批量高亮选区、打开查看器、复制图像像素至剪贴板 |
