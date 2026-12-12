# Architecture

## Process model

```
Renderer (sandboxed, no Node)
  │ typed commands/events only
  ▼
Preload (minimal bridge, contextIsolation)
  ▼
Main (window + dialogs + process lifecycle)
  ▼
Library Worker (UtilityProcess; filesystem + SQLite owner)
```

```mermaid
flowchart TB
    R[Renderer<br/>Sandboxed React UI] -->|Typed commands/events| P[Preload<br/>Minimal contextBridge]
    P -->|Validated IPC| M[Main<br/>Window, dialogs, lifecycle]
    M -->|Worker protocol| W[Library Worker<br/>SQLite + filesystem owner]
    W --> DB[(library.db)]
    W --> AS[Assets/]
    W --> AR[.serpent/artifacts/]
    M -.-> O[Offscreen window<br/>3D thumbnail rendering]
    O --> AR
```

Invariants:

- The Renderer never gets arbitrary path or SQL capabilities
- Main never opens the library database or scans asset directories
- The Library Worker is the sole owner of the database and file operations
- All cross-process I/O is validated with Zod at runtime

A hidden offscreen window (owned by Main) renders 3D model thumbnails.

After an unexpected Library Worker exit, Main makes bounded restart attempts and reopens previously known libraries. New requests wait behind the recovery gate. A normal shutdown does not trigger recovery; repeated crashes stop retries and report failure. Restoring a library session does not replay interrupted file operations, so callers still need to check their outcomes.

## Tech stack

Electron + TypeScript + SQLite (better-sqlite3, FTS5) + Vite + React. Packaging via electron-forge + Vite multi-entry (main / preload / offscreen / worker / script runtimes).

## Directory layout

```
src/
├── main/          # Electron main: windows, dialogs, lifecycle, custom protocols
├── preload/       # contextBridge
├── renderer/      # React renderer
├── worker/        # Library Worker: SQLite, filesystem, import/search/thumbnail pipelines
├── scripting/     # script runtime and plugin hosts
├── shared/        # cross-process: protocols, types, validation schemas
└── automation/    # automation Gateway / MCP
scripts/           # build, media, packaging, release scripts
resources/         # runtime resources (media binaries, ufbx WASM, icons)
tests/
├── unit/          # pure unit tests (Node ABI)
├── worker/        # worker integration tests (Electron ABI)
└── e2e/           # Playwright E2E (dev and packaged)
docs/              # documentation (this tree, ADRs, specs, QA)
```

## Data layer

- Each library is one SQLite database (`.serpent/library.db`) with versioned schema migrations through `MIGRATIONS`
- Asset files live in `Assets/`; derived data (thumbnails/proxies) in `.serpent/artifacts/`
- **Data-compatibility discipline**: migrations are add-only (no dropping/renaming existing tables, columns, indexes or triggers); new builds must open old libraries (lenient reads — missing columns degrade to defaults, never crash); Desktop does not offer read-only libraries — damage is repaired from backups then Assets rescue. Library availability is the hardest baseline: any library-related change must fully run `npm run test:library-availability`. See [ADR-0028](https://github.com/dolag233/Serpent/blob/dolag_dev/docs/internal/adr/0028-schema-compatibility-read-only-degrade.md) and [0031](https://github.com/dolag233/Serpent/blob/dolag_dev/docs/internal/implementation/0031-schema-compatibility-guarantee.md)

## Media pipeline

- Thumbnails / video proxies / audio proxies: Worker queues → Main/child processes (FFmpeg/OIIO) → written back to artifacts
- FBX: ufbx WASM conversion → GLB (cached) → rendered via GLTFLoader
- 3D thumbnails: Worker queues → Main offscreen window renders → PNG written back

RAW thumbnails and viewer images are separate artifacts: a thumbnail may come from a bounded embedded JPEG, while the viewer image still requires a full decode. RAW viewer images currently use JPEG; consumers must not assume every `viewer_image` is PNG. Verify ARW camera-preview tone matching separately from the default path for other RAW formats. See the [media format guide](media-format-support.en.md).

## Search contract

Toolbar, script, and plugin text queries share `src/shared/search-expression.ts`, with `search` and `tags` contexts. Space is AND, `|` is OR, `-` is NOT, and parentheses group conditions. `tag:` matches substrings, `tag=` matches complete tags, and bare names in the tags context match complete tags. Text parsing allows 512 characters, 32 terms, and 8 nested groups. Invalid UI input retains the last valid results; invalid automation input returns a parameter error.

Cross-process queries use the versioned expression tree in `src/shared/asset-types.ts`: `{ clauses: [], expression: { version: 1, root } }`. Nodes are `TERM` / `AND` / `OR` / `NOT`; `exact_tag` is only valid for the `tags` field. Legacy `clauses` / `groups` retain their meanings but cannot be mixed with `expression`. Optional `expressionSource` preserves editing text and requires an expression. Structured trees have a separate budget of 63 nodes and depth 16.

Tag conditions use a filter with `field: 'tag_expression'` and `exclude: false`. Its tree can only contain tag terms, with exclusion represented by `NOT`. MCP accepts structured queries directly. Main normalizes the string form used by script and plugin `assets.search({ query: string | null })`. All entry points must retain the same schema validation and Worker search execution. See the [MCP API](../manual/mcp/api-reference.md#搜索) and [script API](../manual/scripts/api-reference.md#assetssearchinput) for calls.

## Extension system

Plugins (sandboxed UI + Host API), automation scripts (isolated QuickJS), and MCP (Desktop-embedded loopback Streamable HTTP) — see the [extension author manual](../manual/README.md).

## Key design decisions

- Process isolation and least privilege: no Node in the Renderer, Main never touches the database
- Data compatibility is a release-level gate (Serpent-033e / ADR-0028 / 0031)
- Native-platform builds only (no cross-packaging); the release pipeline carries end-to-end gates

## Modular domain decomposition and 100k-asset fast paths (2026-12)

To keep every source file strictly under 3,000 lines with clear process boundaries, the core runtimes are organized into modular domain packages:

- **Main runtime coordinators (`src/main/runtime/*`)**: Splits window lifecycle, IPC routing, plugin host supervision, and `automation-and-mcp-coordinator.ts` out of `src/main/index.ts`.
- **Worker dispatcher and LibraryService domains (`src/worker/runtime/*` & `src/worker/library-service/{infra,domains}/*`)**: `request-dispatcher.ts` enforces bounded write transaction fences, destructive-operation backups, and the fail-closed read-only automation executor (`automation-readonly-command-executor.ts`, admitting 50 read-only Worker commands). `LibraryService` is decomposed into `service-core.ts`, `service-host.ts`, `infra/*`, and domain modules under `domains/*` (ingestion, navigation/duplicates, sequences, text/ZIP/content-replace, 3D materials, WebDAV sync, operation history).
- **Automation registry & protocol shards (`src/automation/registry/*`, `src/automation/handlers/*`, `src/shared/protocol/{requests,responses}/*`)**: Partitions all 164 commands across Domain A (library/folder/ignore/sync), Domain B1/B2 (asset/media/3D/organization), Domain C (AI/derivatives/semantic/queues/desktop workspace), and `type-declaration-generator.ts`.
- **100k-asset lifecycle fast paths**: Combines `catalog-order-cache`, `import-pipeline-fastpath`, `mutation-fastpath`, `asset-move-projection`, and copy-on-write dense `virtual-browse-layout` projections for low-latency browsing and mutations at 100k-asset scale.

## Single-process multi-window workspace architecture (2026-12)

Multi-window workspaces operate strictly within a single Electron process sharing the active library session owned by the sole `Library Worker`, avoiding multi-writer SQLite contention or cross-library state forks:

- **Window routing & graded lifecycle coordination (`src/main/window-router.ts`, `src/main/runtime/window-coordinator.ts`)**: `WindowRouter` caches numeric `windowId` and `WebContents` bindings at registration time (preventing destroyed-object reads during `closed` teardown) and fans out `library:changed`, `asset:changed`, job progress, and menu commands to every live workspace window. Graded close handling checks per-window unsaved drafts (`MULTI_WINDOW_REQUEST_CLOSE_CHANNEL` / `MULTI_WINDOW_CONFIRM_CLOSE_CHANNEL`) and destroys individual windows when two or more workspace windows are visible; Windows tray minimization triggers exclusively for the last visible window, and closing the `primary` window promotes a surviving sibling via `MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL`.
- **Idempotent bootstrap handshake, session isolation & unplugged-monitor clamping (`src/main/multi-window-session-store.ts`, `src/renderer/workspace-tabs-session.ts`)**: Secondary windows receive a dedicated `windowSessionId`, pull initial scope/transferred-tab/layout state idempotently via `MULTI_WINDOW_GET_BOOTSTRAP_CHANNEL`, and emit `MULTI_WINDOW_ACK_BOOTSTRAP_CHANNEL` before enabling layout persistence so startup geometry never overwrites transferred state. Tab sessions partition under `serpent.workspace-tabs.v1.<libraryId>[.win.<windowSessionId>]`, while compact (`<= 680px`) or `alwaysOnTop` windows skip global 3-column layout writes. Full app quit persists all surviving windows to `multi-window-session.json` and clamps off-screen bounds back into the primary display's `workArea` when an external monitor is disconnected.
- **Authoritative DIP tab tear-off/docking & cross-window asset DnD (`src/main/runtime/multi-window-ipc.ts`, `src/renderer/use-multi-window-workspace.ts`, `src/renderer/cross-window-asset-dnd.ts`)**: Main computes authoritative DIP screen coordinates from `senderWindow.getContentBounds()` + renderer `clientX/clientY` to hit-test top tab strips (`48px` strip height with hysteresis, library identity validation, and 50-tab cap checks), supporting multi-tab tear-off, single-tab window relocation, and lossless cross-window tab merging (including active `AssetPreviewModal` playback timestamp and `displayTransform` snapshots). Cross-window asset card drags broadcast `ProcessAssetDragBroadcast` (`sourceFolderId` + asset facts) across renderers with `buttons === 0` pointer-release cleanup and mandatory `resolveManagedAssetDrop` verification on native OS `Files` drops so external Finder/Explorer imports are never hijacked.
