# Desktop Console 脚本 API 参考

本页是当前 Desktop Console 实际注入的 `serpent` API 逐项参考。方法调用均返回 Promise；输入会由 Automation Command Registry 严格校验。参数错误、资源不存在、权限/计划拒绝和并发冲突会以异常方式报告，脚本应使用 `try/catch` 处理并在需要时重新读取状态。

## 通用类型

```ts
interface Page<T> {
  items: readonly T[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

interface Asset {
  id: string;
  name: string;
  currentRevisionId: string;
  rating: number;
  favorite: boolean;
  locationKind: 'managed' | 'linked';
  folderId: string | null;
}

interface SerpentScriptContext {
  readonly trigger: 'manual';
  readonly libraryId: string | null;
  readonly selectedAssetIds: readonly string[];
  readonly desktopState?: DesktopUserState;
}
```

### `serpent.context`

只读的当前执行上下文对象，由宿主在启动隔离沙箱时注入：

- `trigger`：触发来源，目前为 `'manual'`（包括在脚本窗口手动运行，或经用户弹窗批准后由 MCP `serpent_script_run` 触发）。
- `libraryId`：当前绑定的资源库 ID（未绑定时为 `null`）。
- `selectedAssetIds`：触发时传入、查看器当前浏览，或桌面当前选中的资产 ID 列表。
- `desktopState`：可选的当前桌面窗口状态快照（当前资源库、视图/目录、搜索关键词、选中资产摘要及查看器资产，不含本机文件路径）。

> 远程通过 MCP `serpent_script_run` 触发时，宿主会先静态分析代码所需能力并强制弹出桌面审批窗；只有用户明确点击允许后才执行，且不包含任何本机磁盘路径访问权限。

### 错误处理

Host 命令失败会以异常方式进入脚本的 `catch`。错误对象至少包含稳定的 `code` 和安全的 `message`；PublicError 还可能包含 `reason`，版本冲突会包含 `currentEntityVersion`。未知的宿主内部异常统一使用 `INTERNAL_ERROR`，不会把路径、数据库或进程诊断泄露给脚本。

```ts
try {
  await serpent.assets.setRating(assetIds, 4);
} catch (error) {
  if (error.code === 'AUTOMATION_CAPABILITY_DENIED') {
    console.log('当前脚本没有所需权限');
  } else if (error.code === 'ASSET_NOT_FOUND') {
    console.log('资产已经不存在，跳过');
  } else {
    throw error;
  }
}
```

常见 Gateway 错误码包括 `AUTOMATION_INVALID_REQUEST`、`AUTOMATION_CAPABILITY_DENIED`、`AUTOMATION_LIBRARY_NOT_BOUND`、`AUTOMATION_EXECUTION_CANCELLED` 和 `AUTOMATION_EXECUTION_TIMED_OUT`；具体命令也可能返回 `ASSET_NOT_FOUND`、`FOLDER_NOT_FOUND`、`VERSION_CONFLICT`、`CANCELLED` 等 PublicError。脚本应按错误码决定是否提示、重新读取或停止，不要仅按英文文案判断。

分页默认 `limit=50`，最大 `limit=200`；`offset` 从 0 开始。批量数组通常最多 10,000 项，具体以 Registry Schema 为准。`currentRevisionId` 是文件内容修订 token；元数据写入使用 `entityVersion`，两者不可混用。

## `library`

### `library.inspect()`

返回 `{ libraryId: string; displayName: string }`。不返回资源库路径。必须已绑定资源库。

### `library.changeSequence()`

返回 `{ changeSequence: number }`。这是当前资源库的单调变更序号，用于复核并发变化；不是锁、事务或版本回滚点。

### `library.create(input)`

未绑定资源库时可调用；成功后宿主绑定新库。

```ts
serpent.library.create({
  displayName: string,          // 非空，最长 255
  selectedParentPath: string,  // 非空；由用户选择的父目录
  idempotencyKey?: string,     // 非空白，最长 128
}): Promise<{ libraryId: string; displayName: string }>
```

需要本机计划确认。重复调用时，只有同一执行、同一命令、同一 key 和完全相同参数才可复用结果；参数变化会拒绝。脚本只获得结果摘要，不获得父目录或库路径。

## `files`

### `files.import(input)`

```ts
serpent.files.import({
  sourceKind: 'files' | 'folder',
  sourcePaths: readonly string[], // 由用户/调用者提供的路径；结果不回显路径
  targetFolderId?: string,
  imageSequenceFps?: number,      // 整数 1..240
  expandImageSequences?: boolean, // 默认 false
  idempotencyKey?: string,        // 非空白，最长 128
}): Promise<ImportResult>
```

`sourcePaths` 至少 1 项，最多 1,000 项。需要本机计划确认；同名/疑似重复可能先返回冲突计划，成功结果区分文件数、资产数、跳过和替换。

```ts
type ImportResult =
  | { status: 'conflicts'; plan: {
      importId: string; fileCount: number; totalBytes: number;
      suspectedDuplicateCount: number; libraryDuplicateCount: number;
      nameConflictCount: number;
    } }
  | { status: 'completed'; completion: {
      importedCount: number; fileCount: number; assetCount: number;
      skippedCount: number; replacedCount: number;
      assets: readonly Asset[];
    } };
```

长导入超时后先查询执行/库状态；不要改用新 key 重提同一导入。

## `folders` 与 `linkedFolders`

### `folders.list(input?)`

```ts
serpent.folders.list({ limit?: number; offset?: number }): Promise<Page<{
  id: string; parentId: string | null; name: string;
}>>
```

只返回资源库文件夹的 ID/父子关系/名称。

### `folders.create(name, parentFolderId?)`

```ts
serpent.folders.create(
  name: string,
  parentFolderId?: string | null,
): Promise<{ id: string; parentId: string | null; name: string }>
```

创建空文件夹；需要执行级授权。它不会把已有资产分类到该文件夹。

### `linkedFolders.list(input?)`

返回 `Page<{ id: string; name: string; status: 'available' | 'offline'; assetCount: number }>`。不返回链接文件夹的绝对根路径。

## `assets`：查询

### `assets.search(input)`

```ts
serpent.assets.search({
  query: string | null,
  limit?: number,
  offset?: number,
}): Promise<Page<Asset> & { snippets?: readonly { assetId: string; text: string }[] }>
```

脚本最稳定的用法是工具栏同款字符串，例如 `(tag=角色 | tag=生物) name:"英雄概念" -tag=草稿`。支持空格 AND、`|` OR、`-` 排除、引号短语、括号分组和字段别名（`name`/`filename`、`tag`/`tags`、`desc`/`description`、`source`/`url`/`link`/`source_url`、`author`、`path`/`folder`/`folder_path`、`meta`/`metadata`/`metadata_text`）。`name:` 会归一为 `filename`；`tag:` 是包含匹配，`tag=` 或 `tags=` 匹配完整标签名。其他字段只支持冒号包含匹配。

字符串最多 512 字符、32 个词项、8 层括号；无效语法会返回参数错误，脚本应修正查询后再调用。引号内用 `\"` 和 `\\` 表示双引号和反斜杠。`null` 搜索当前资源库的非回收站资产。完整语法见[搜索与过滤](../../user-guide/search-and-filters.md)。Registry 还接受结构化查询以及 `filters`/`scope`/`sort`，其 JSON Schema 由 Registry 生成；结构化表达式见[MCP 搜索参考](../mcp/api-reference.md#搜索)，不要将表达式树与旧 `clauses` / `groups` 混用。

### `assets.list(input?)`

```ts
serpent.assets.list({
  folderId?: string,
  recursive?: boolean, // 默认 false
  assetIds?: readonly string[], // 最多 200，按 ID 查询，跳过 folder/recursive 范围
  limit?: number,
  offset?: number,
}): Promise<Page<Asset>>
```

省略 `recursive` 时只返回库根资产。已知 ID 时用 `assetIds`，不要为找几个资产去递归扫全库。摘要含库内 `relativeFilePath`（POSIX 相对路径），不含绝对路径。

### `assets.getMetadata(assetId)`

返回：

```ts
{
  assetId: string;
  description: string | null;
  rating: number;
  favorite: boolean;
  palette: string | null;
  automaticPalette: readonly { hex: string; ratio: number }[];
  effectivePalette: readonly string[];
  paletteSource: 'manual' | 'automatic' | null;
  sourcePageUrl: string | null;
  author: string | null;
  tags: readonly { id: string; name: string; source: 'user' | 'ai' }[];
  entityVersion: number;
  updatedAt: string;
}
```

### `assets.getAiContent(assetId)`

返回 `{ assetId, description: string | null, tags: readonly string[], rating: number | null, modelVersion: string | null }`。这是 AI 内容层，不会覆盖人工 metadata。

### `assets.getExtractedMetadata(assetId)`

返回格式专属提取元数据；当前 Registry 结果是 `unknown`，调用者必须按实际资产格式和返回值做防御性处理，不要把它当成稳定跨格式对象。

## `assets`：元数据与评分

### `assets.setMetadata(input)`

```ts
serpent.assets.setMetadata({
  assetId: string,
  expectedVersion: number,
  description?: string | null,  // 最长 10,000
  rating?: 0 | 1 | 2 | 3 | 4 | 5,
  favorite?: boolean,
  sourcePageUrl?: string | null,
  author?: string | null,
}): Promise<AssetMetadata>
```

先读取 `getMetadata()` 的 `entityVersion`，再作为 `expectedVersion` 写入。版本冲突应重新读取后决定是否重试。它不是文件内容 revision。

### `assets.setRating(assetIds, rating)`

批量设置 0..5 星，返回 `{ updatedCount: number; skipped: readonly unknown[] }`。需要执行级授权；检查 `skipped`，不能只看成功 Promise。

## `assets`：文件内容与位置

### `assets.readContent(assetId, options?)`

```ts
serpent.assets.readContent(assetId, { maxBytes?: number }): Promise<{
  assetId: string; revisionId: string; byteSize: number;
  dataBase64: string; truncated: boolean; mimeType: string | null;
}>
```

这是受限的 Base64 读取，不是任意 filesystem 读取；默认/最大字节预算由内容 Registry 常量限制，`truncated` 为 true 时不能当作完整文件。

### `assets.replaceContent(assetId, dataBase64, options?)`

```ts
serpent.assets.replaceContent(assetId, dataBase64, {
  expectedRevisionId?: string,
  mimeHint?: string,
}): Promise<{ assetId: string; revisionId: string; byteSize: number }>
```

需要文件计划确认。`expectedRevisionId` 用于防止覆盖读取之后已变化的内容；大内容应使用 staging，而不是拼接超大的单次调用。

### `assets.stageContent(assetId, dataBase64, options?)`

```ts
serpent.assets.stageContent(assetId, dataBase64, {
  stagingToken?: string,
  complete?: boolean, // 默认 false
}): Promise<{ stagingToken: string; assetId: string; byteSize: number; complete: boolean }>
```

分块暂存本身不提交最终替换；拿到 `stagingToken` 后再用 `replaceContentBatch` 提交。不要把 staging token 当作文件路径或长期凭据。

### `assets.replaceContentBatch(items)`

每项必须是 `{ assetId, dataBase64, expectedRevisionId }` 或 `{ assetId, stagingToken, expectedRevisionId }`；asset ID 不得重复。返回 `{ operationId, items: { assetId, revisionId, byteSize }[] }`，需要文件计划确认。

### `assets.moveToFolder(assetIds, targetFolderId, options?)`

```ts
serpent.assets.moveToFolder(assetIds, targetFolderId, {
  conflictStrategy?: 'keep-both' | 'replace' | 'skip',
}): Promise<{
  movedCount: number; skippedCount: number;
  operationId: string | null; assets: readonly Asset[];
}>
```

需要计划确认。`targetFolderId` 可为 `null` 表示资源库根范围。移动保留资产 ID 与元数据；应检查跳过项和 `operationId`。

### `assets.renameFile(assetId, newBaseName, options?)`

重命名单项，返回当前资产摘要；`newBaseName` 非空、最长 255。需要计划确认。默认保留当前扩展名。传入 `options.fileName`（完整文件名，例如 `clip.webm`）时可改变扩展名，用于转码后仍保留同一资产及其标签。不要把绝对路径传入。

### `assets.renameFiles(items)`

`items` 为不重复的 `{ assetId, newBaseName }[]`，最多 10,000 项。返回 `{ renamedCount, skipped, assets }`；`skipped.reason` 可能是 `asset_not_found`、`asset_unavailable`、`name_conflict` 或 `invalid_name`。需要一份批量计划确认；局部冲突不会自动回滚已成功项。

### `assets.copyFilePaths(assetIds)`

返回 `{ copiedCount: number }`。Main 将路径写入系统剪贴板，脚本、Console 返回值和日志不包含这些路径；这是唯一面向外部系统的受控效果。需要执行级授权。

### `assets.moveToTrash(assetIds)`

返回 `{ trashedCount: number; operationId: string }`。需要计划确认；这是移入 Serpent 回收站，不是永久删除。命令提交后，Console 宿主会同时收到 Worker 生成的 `historyEntryId`，撤回/重做走资源库统一操作历史；`operationId` 只是文件转换恢复日志引用，脚本正文不能拿它重放操作。

## `trash`

### `trash.list(input?)`

返回 `Page<Asset>`，列出回收站资产。

### `trash.restoreIfOriginalVacant(assetIds)`

需要计划确认。返回稳定结果包含 `restoredCount`、`skippedCount`、`skipped` 和 `assets`；跳过原因包括 `original_folder_missing`、`name_conflict`、`trash_file_missing`。只在原位置可用时恢复。

## `tags`

- `tags.list({ limit?, offset? })` → `Page<{ id: string; name: string; assetCount: number }>`。
- `tags.create(name)` → 新建标签对象（至少包含 `id`、`name`）；执行级授权。
- `tags.assign(assetIds, tagIds)` → `{ assignedCount, skipped }`；执行级授权。
- `tags.remove(assetIds, tagIds)` → `{ removedCount, skipped }`；执行级授权。

批量 ID 至少一项；创建标签不会自动给资产打标签。

## `collections` 与 `smartCollections`

- `collections.list({ limit?, offset? })` → `Page<{ id; parentId; name; description; assetCount; childCollectionCount }>`。
- `collections.create(name, parentId?)` → 新合集对象；执行级授权。
- `collections.getMemberships(assetIds, { limit?, offset? })` → `Page<{ assetId: string; collectionId: string }>`。
- `collections.addAssets(collectionId, assetIds)` → `{ collectionId }`；执行级授权。
- `collections.removeAssets(collectionId, assetIds)` → `{ collectionId }`；执行级授权。
- `smartCollections.list({ limit?, offset? })` → `Page<{ id; name; queryDefinition; assetCount }>`，只读。

当前公共脚本 API 不提供智能合集创建/修改，也不提供任意合集查询表达式执行。

## `palettes`

### `palettes.mostFrequent(input?)`

```ts
serpent.palettes.mostFrequent({ days?: number; limit?: number }): Promise<{
  days: number; assetCount: number; paletteAssetCount: number;
  colors: readonly { hex: string; weight: number; assetCount: number }[];
}>
```

`days` 默认 2、范围 1..3650；`limit` 默认 12、最大 24。只汇总已有本地自动色卡，不会触发 AI。

## `desktop`

读取桌面端当前实时用户状态与选区（无需绑定 `libraryId`，不包含本机文件路径）。

### `desktop.getState()`

```ts
serpent.desktop.getState(): Promise<DesktopUserState>
```

返回桌面窗口当前的实时状态，包括 `hasOpenLibrary`、`libraryId`、`libraryName`、`view`（当前视图模式）、`activeFolder`、`activeCollection`、`searchQuery`、`includeSubfolders`、`showIgnored`、`selectedAssetIds`、`selectedAssets`（最多 100 条安全摘要）、`selectedFolderIds` 以及 `viewer: { open, asset }`。

### `desktop.getSelection()`

```ts
serpent.desktop.getSelection(): Promise<DesktopUserSelection>
```

返回桌面当前选区与当前视图范围，包括 `selectedCount`、`selectedAssetIds`、`selectedAssets`、`selectedFolderIds`、`viewerOpen`、`viewedAsset` 和 `activeScope`。

## `ui`

### `ui.notify(input)`

```ts
serpent.ui.notify({
  severity: 'info' | 'warning' | 'error',
  message: string, // 1..500
  mode?: 'toast' | 'dialog', // 默认 toast
  title?: string, // 1..120
}): Promise<{ shown: true; mode; severity }>
```

可在无绑定资源库的执行中调用。`dialog` 是 Desktop 提示，不是脚本获得的任意 UI 控制。

## 错误、取消和执行限制

运行时失败码包括 `SOURCE_NOT_ALLOWED`、`SOURCE_TOO_LARGE`、`CPU_TIMEOUT`、`WALL_TIMEOUT`、`CANCELLED`、`MEMORY_LIMIT`、`OUTPUT_LIMIT`、`HOST_CALL_LIMIT`、`PROMISE_LIMIT`、`RUNTIME_ERROR`。Gateway 错误以公开错误消息呈现，内部路径/授权细节会脱敏。

默认宿主预算：CPU 10 秒、墙钟 60 秒、内存 64 MiB、输出 1 MiB、最多 4 个并发命令、最多 128 个未完成 Promise。停止按钮、关闭 Console 或 Renderer 销毁会取消执行；取消不会把未完成命令伪装成成功。

文件计划确认只在 Desktop/Main 完成。脚本正文不能消费内部 plan hash、state token、recipe 或文件恢复引用；Console 宿主会在一次 execution 的第一次可撤回 mutation 前请求 Worker 开启 history group，后续 mutation 追加到同一 Worker-owned group，execution 结束时由宿主完成 group。宿主只保留一个 `historyEntryId`，一次 `history.undo` / `history.redo` 覆盖整组；Main 不保存 inverse payload，也不逐 entry 重放。遇到栈顶变化或前置条件冲突时会安全停止并返回 stale 错误。

## Console 宿主控制 API（不是脚本正文 API）

Desktop Console 自己还通过 typed Host bridge 管理脚本文件和执行生命周期。这组方法供 Console/宿主 UI 使用，**不会注入脚本正文**；脚本正文不能调用 `open()`、`start()` 或 `command()` 来绕过当前运行授权。

```ts
interface SerpentAutomationScriptApi {
  open(): Promise<AutomationScriptFileResult>;
  save(input: { source: string }): Promise<AutomationScriptFileResult>;
  recentList(): Promise<AutomationRecentScriptsListResult>;
  openRecent(input: { handle: string }): Promise<AutomationScriptFileResult>;
  start(input: { libraryId: string | null; source: string; scriptId?: string }): Promise<AutomationScriptStartResult>;
  execute(input: { executionId: string }): Promise<AutomationScriptExecuteResult>;
  command(input: { executionId: string; commandId: SerpentAutomationCommandId; input: unknown }): Promise<AutomationScriptCommandResult>;
  complete(input: { executionId: string; succeeded: boolean; cancelled?: boolean }): Promise<void>;
  cancel(input: { executionId: string }): Promise<void>;
  history(input: { libraryId: string; limit?: number }): Promise<AutomationScriptHistoryResult>;
  undo(input: { executionId: string; undoGroupId?: string }): Promise<AutomationScriptUndoResult>;
}
```

`scriptId`、`handle` 和 `executionId` 都是由 Main 签发的 opaque ID，不是路径、授权凭据或可自行生成的替代值。`undoGroupId` 仅为旧版本执行记录保留的兼容参数；新执行不把 Main JSON Undo Group 当作恢复权威，统一使用资源库 Worker 的 `historyEntryId`。文件 API 只处理 `.serpent.js` / `.serpent.ts`，源文本上限 64 KiB；结果中的文件名和错误码可供 UI 展示，但绝对路径不会返回给 Renderer 或脚本正文。

## 不是当前脚本 API 的东西

`serpent.jobs`、`execution.status`、MCP 的 `serpent_execution_status`、资源库变更通知、MCP resource URI、`serpent_desktop_*` 工具以及插件的 `setup`/events/hooks/providers/jobs/input/storage 都不是当前 Desktop Console 脚本公共 API。Registry 或 `automation-api.d.ts` 出现某个命令，不等于 guest API 已投影该命令；新增命令必须同时更新 Registry、Gateway、guest 投影、类型声明、测试和文档。


## 新增 23 命名空间完整增量 API 参考（2026-12）

| 命名空间 | 新增方法 | 说明 |
| --- | --- | --- |
| `serpent.assets` | `semanticSearch`, `findSimilar`, `readDerivative` | 自然语言语义/混合检索、相似资产检索、读取已渲染缩略图/预览图/视频九宫格 Base64 |
| `serpent.assets` | `setAiContent`, `clearAiContent`, `setMetadataMany`, `getExtractedMetadataMany` | 写入或清理独立 AI 内容层、批量原子更新元数据（含 `spriteSheet`）、批量读取技术元数据 |
| `serpent.assets` | `createSequence`, `dissolveSequence`, `dissolveSequenceBatch`, `setSequenceFps`, `listSequenceFrames` | 图像序列编组、解组、FPS 修改与有序成员帧分页读取 |
| `serpent.assets` | `readText`, `saveText`, `listZipEntries`, `readZipEntry`, `importFromUrl`, `setColorSpace` | 多编码文本读写、ZIP 免解压目录与条目读取、URL 直链去重入库、色彩空间持久化覆盖 |
| `serpent.assets` | `relink`, `previewRelinkBatch`, `applyRelinkBatch`, `copy(..., { dryRun })`, `moveToFolder(..., { dryRun })`, `renameFiles(..., { dryRun })` | 单项/批量缺失重连及文件变更只读冲突预检 |
| `serpent.models` | `resolveCompanions`, `convertFbx`, `getMaterials`, `setMaterials`, `resetMaterials` | 3D 贴图依赖检查、FBX 转 GLB 预热、3D PBR 材质工作流/贴图/标量覆盖与缩略图重生成 |
| `serpent.online` | `create`, `read`, `update`, `refresh`, `downloadVideo`, `saveFrame` | 在线网页/视频资产（`.serpentweb` / `.serpentvideo`）全生命周期与视频截帧/转本地 |
| `serpent.folders` / `appearance` | `findDuplicates`, `trash`, `listTrashed`, `restoreTrashed`, `clone`, `setCoverAsset`, `clearCover`, `appearance.set` | SHA-256 精确查重、非空目录回收/恢复/克隆、自定义封面及目录/集合图标颜色外观 |
| `serpent.ignore` | `list`, `set`, `getRules`, `previewRules`, `setRules` | 显式忽略项与 `.serpentignore` 规则读写、变更影响预览；列表/搜索支持 `showIgnored: true` |
| `serpent.collections` / `smartCollections` | `update`, `reorder`, `delete`, `listAssets`, `reorderAssets`; `create`, `update`, `delete`, `execute` | 普通集合与智能集合全套增删改查、排序与动态规则求值 |
| `serpent.tags` | `rename`, `delete`, `deleteMany`, `merge(sourceTagIds, name)`, `cooccurrence`, `remove(..., { layer })` | 标签重命名、批量删除、合并（支持保留原名）、共现图查询与按 `user/ai/all` 层移除 |
| `serpent.linkedFolders` / `sync` | `relink`, `previewRelinkBatch`, `applyRelinkBatch`; `sync.{probe,preview,run,assetStatus}` | 离线外链目录批量重连；已绑定 WebDAV 同步库的零凭据探测、差异预览与增量同步 |
| `serpent.jobs` / `library` | `jobs.media.*`, `jobs.ai.*`, `jobs.semantic.*`, `library.navigationSummary`, `library.cancelExport` | 媒体/AI/语义队列暂停、恢复、重试、取消、单资产重生成及侧边栏全局健康统计 |
| `serpent.desktop` / `clipboard` | `desktop.{getState,navigate,setSelection,openViewer}`, `clipboard.writeAssetImage` | 读取打开标签页/筛选/排序状态、导航新标签页、高亮选区、打开查看器、复制图像像素到系统剪贴板 |
