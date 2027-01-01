# Basics

## Create, open, and configure a library

On first launch choose **Create library**, pick a location, and enter a display name. A library contains managed assets, its database, and a `.serpent/` working directory. The display name does not move the library directory.

Use the upper-left **Main menu → Library** to create, open, import, or export libraries (Serpent remembers up to 15 recent libraries). **Library settings** lets you rename the current library, see its location, and edit its ignore configuration. A description field is not implemented yet.

The ignore editor uses Git-style rules, one per line; the UI calls it an “ignore configuration file”. Ignore actions for assets, folders, and extensions in this library are written here too. Saving immediately affects browsing, search, and scanning:

```text
# ignore every .tmp file
*.tmp
# ignore this folder
references/drafts/
# keep one file visible
!references/drafts/keep.png
# hide folders whose names start with "."
.*/
```

The `?` help explains `*`, `?`, `**`, a trailing `/` for directories, a leading `/` for library-root rules, and `!` to un-ignore.

### Open external libraries (Eagle / Billfish)

**Open library** → **Open external library…** → choose **Eagle** or **Billfish**:

1. Pick the source library (an Eagle/Billfish library folder or its archive);
2. choose where Serpent should create the local library;
3. Serpent converts the source and creates a local library at the destination (a large Eagle library can take several minutes on first conversion).

After conversion, browsing, search, tags, AI analysis, and everything else work exactly like a local library, and the original files are left untouched.

![Open external library](../assets/ui/open-external-library.png)

## Import assets

Drop one or more files, folders, or a mixed selection into Serpent, or use **Import files** / **Import folder**. Folder imports are recursive. The browser extension can save web images and videos from the context menu or by drag-and-drop.

The current product registry includes:

- Images: PNG, JPG/JPEG, GIF, TIFF/TIF, WebP, SVG, BMP, ICO, PSD, EXR, TGA
- Camera RAW: DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2
- Video: MP4, MOV, AVI, WMV, WebM, MKV, M4V
- Audio: WAV, MP3, OGG/OGA, M4A, AAC, FLAC, Opus (waveform cover plus playback)
- 3D: FBX, OBJ, GLTF, GLB, STL (FBX is converted to a viewable GLB)
- Documents & fonts: PDF, HTML/HTM, AI, plus TTF, OTF, WOFF, WOFF2, and TTC font previews
- Text: TXT, Markdown (`.md` / `.markdown`), JSON, CSV, XML, YAML, and common source/config formats
- Online assets: Webpage bookmarks (`.serpentweb`) and online videos (`.serpentvideo`)

Serpent copies managed files into the library and assigns a stable asset ID. Name or content duplicates open a conflict dialog. Thumbnails, technical metadata, and eligible AI analysis are generated in the background, so you can keep browsing immediately.

### Online webpages and online videos

Serpent can save external webpage bookmarks and online videos directly inside your library (`.serpentweb` / `.serpentvideo`):

- **Adding links**: Open **More tools → Add online link…** from the workspace toolbar (or use the empty-library button), paste an `http://` or `https://` URL directly, or save from the browser extension. Serpent fetches the title, metadata, and cover automatically. Under **Settings → Assets → When pasting an online link**, choose **Ask every time**, **Detect automatically and add**, **Always save as webpage**, or **Always save as online video**.
- **Webpage browsing & trusted domains**: Unrecognized external sites ask for confirmation before loading (**Open once**, **Trust this site and open**, or **Open in system browser**). Manage your allowlist under **Settings → Network proxy → Webpage access security** (global auto-load is also available, off by default).
- **Cover capture & local video download**: The webpage viewer supports back, forward, reload, and **Capture screenshot as webpage cover**. The online video viewer supports playback, switching between native and embedded players, **Capture frame** (saves a screenshot into the current folder), and **Download local video** (converts to a local video file while keeping tags and collections).

![Add online link dialog](../assets/ui/online-link-dialog.en.png)

#### Sequence-frame import

In **Settings → Assets**, turn **Detect image sequences during import** on or off (on by default). When enabled, dropping or importing consecutively numbered, same-size images (for example `00001.png`…`00150.png`) opens the sequence import dialog, where you can set the FPS. When disabled, the files are imported as ordinary images. A sequence appears as one playable asset in the viewer and can be dissolved back into individual frames. Files added or changed in a folder afterwards are not grouped automatically; select them and create an image sequence manually.

![Image sequence import dialog](../assets/ui/import-sequence.png)

In the dialog, adjust the frame range and FPS, then choose whether to import only the current file or the selected frames as a sequence.

## Workspace tabs

Serpent supports multi-tab parallel browsing at the top of the window:

![Workspace tabs](../assets/ui/serpent-tab.png)

- **Create and switch**: Click the `+` button at the right of the tab bar or use shortcuts `⌘T` (macOS) / `Ctrl+T` (Windows) to open a new tab. Each tab independently maintains its browsing position, search and filter criteria, selections, and scroll viewport.
- **Path hint**: Hovering the mouse over a folder tab displays its full relative path within the library (or disk path for linked folders), helping distinguish same-name subdirectories.
- **Context menu**: Right-click a tab to "Reveal in sidebar" (expands and focuses the item in the sidebar tree), "Copy path", "Reveal in Finder / File Explorer", "Close tab", or "Close other tabs".
- **Closing and shortcuts**: Use `⌘W` / `Ctrl+W` or click `×` on the tab to close it. When only one tab remains, the close button and close menu items are automatically disabled.
- **Session restore**: After quitting and reopening the application, all tabs, their order, and the active tab are automatically restored for each library.

## Custom folder and collection appearance (icons and colors)

Customize icons and color accents for managed library folders, linked folder roots, collections, and smart collections:

![Custom folder and collection appearance](../assets/ui/serpent-folder-icon.png)

- **Setting and clearing**: Right-click a target in the sidebar or tab bar, select **Icons and colors...**, and pick from curated emoji, decorative vector icons, and theme-adapted color swatches; click **Restore default** to revert to standard icons.
- **Consistent appearance**: Custom icons and colors synchronize across the sidebar, workspace tabs, and move/add menus.
- **Linked folder indicators**: Linked folder roots retain linked and offline badges even with custom icons; virtual subdirectories within linked folders do not support custom appearance.
- **Data safety**: Appearance is stored purely as internal library metadata and never renames or moves real folders on disk.

## Folder covers

A folder can use a chosen cover, or return to the automatic one. The library root itself cannot take a cover; managed folders and linked folders can.

- **From the library**: Right-click a folder in the sidebar or on the canvas and choose **Style → Choose cover → From library**. The dialog searches library images by name or path. Select one and choose **Use this cover**.
- **From a file**: **From file** in the same menu picks an image on disk. PNG, JPEG, WebP, GIF, BMP, and TIFF are accepted.
- **From the current image**: Right-click an image asset and choose **Settings → Set as folder cover**. Images that sit in the library root, non-image assets, and items in Trash do not offer this command.
- **Restore the default**: When a folder already has a custom cover, the menu includes **Restore default cover**, which returns to the automatic cover.
- The cover is stored in that library and remains after restart. Serpent reports an error when disk space is too low, or when the chosen file is not one of the image types above.

## Quick Access

Drag folders, collections or smart collections to Quick Access, or pin them from the context menu. Hiding Quick Access in Settings keeps your pins. Turn off frequent folders separately to stop recording visits.

## Browse and organize

- **Sidebar**: All assets, Trash, folders, collections, and smart collections. Click or drag to the empty space at the bottom to return to the library root; right-click a managed folder and choose **Create → Create linked folder**.
- **Canvas**: Supports tile and masonry layouts; use the top toolbar to switch views and toggle visible card fields (filename, size, date, resolution, etc.).
- **Card text alignment**: File name, size/date, and resolution can be left, center, or right aligned. Choose this in **Settings → Browse**, or cycle it with the alignment button on the browse toolbar (left → center → right). The choice is remembered. The default is left.
- **Hover scrub**: Hovering over a video or audio card displays a scrub bar to quickly jump and preview playback.
- **Toolbar**: Search, advanced filters, sorting, and view controls.
- **Inspector**: Displays information, tags, rating, favorite status, description, source URL, technical metadata, and AI analysis results for the selected asset.

Supports marquee selection, `⌘`/`Ctrl` click to add, and `Shift` range selection; press `F2` to rename inline. Double-click an asset card's file name to rename it, or its preview to open the viewer. While naming an item, Enter used to confirm an input-method candidate only confirms that candidate; press Enter again to save the name.

- **Cut, copy, and paste**: Select one or more assets, press `Ctrl+X` or `Ctrl+C` (also supported directly inside the Viewer), open the destination folder, and press `Ctrl+V`. On macOS use `⌘X`, `⌘C`, and `⌘V`. The asset context menu and main menu offer the same actions. Cut assets are dimmed while their selection outlines remain visible; pasting or copying again restores the appearance, and successful copies no longer show an extra info toast. Managed folders also support cut, alone, in batches, or together with assets. Cutting within one library retains folder structure, tags, and asset identities. Pasting a cut selection into its original folder does nothing. Successful cut moves show no import notification; copying creates new assets.
- **Paste files from Windows**: Copy or cut multiple files in File Explorer, then paste in the destination folder in Serpent. Copy retains the source files; cut removes each source after its destination is saved. Skipped files remain in place. A source changed during import is retained with a notification.
- **Rename folders on the canvas**: Select a folder card and press `F2`, or choose **Rename** from its context menu. Edit the name on the card, press `Enter` to save or `Esc` to cancel. The sidebar tree can remain collapsed.
- **Find duplicate assets**: Right-click any managed folder, linked folder, or **Library root** in the sidebar and choose **Find duplicate assets…**. Serpent scans using the same file-size and content-hash matching used during import (files with identical names but different bytes are never flagged). Pick a keep strategy (**Keep newest**, **Keep oldest**, or **Keep most important** based on favorite status, rating, and tag count), toggle per-group checkboxes or inspect compact favorite/rating/tag indicators, and clean up selected extras (managed copies move to Serpent Trash; linked copies move to the OS Trash).
- **Copy file path**: Select an asset and press `Ctrl+Shift+C` (`⌥⌘C` on macOS), or choose **Copy file path** from the context menu. Sidebar folders also support copying their path. The shortcuts can be changed in Settings.
- **Empty canvas context menu**: Right-click an empty area in the browser canvas to create a new folder, paste, import files/folders, or add an online link.
- **Compact reference window & sidebar edge protection**: The window can shrink down to `380 × 280` for floating visual reference alongside other apps. Collapsed sidebars open only when clicking the toolbar **Expand navigation** / **Expand inspector** buttons or using shortcuts — dragging the outer window edges will not accidentally expand or resize a sidebar.
- **Ratings and batch author edits**: Hovering a rating star previews that star and all preceding stars; moving away restores the saved rating. Successful rating saves show no notice; failures and skipped items are still reported. With multiple assets selected, the author is written to all of them only after you type an author value again.

![Library, Inspector, filters, and AI overview](../assets/ui/Serpent-Preview.png)

![Browse settings](../assets/ui/settings-browse.en.png)

*Settings → Browse switches between grid and masonry views and controls card fields, text alignment, and preview badges.*

## Viewer

Double-click an asset preview, or select an asset and press `Enter` / Space, to open the viewer; exiting restores your exact previous browse position:

- **Still images** including HEIC and HEIF can be opened with Space. Press Space again to return to browsing. In video and animated GIF players, Space controls playback.
- **Enter quick view and exact return**: Select an asset and press `Enter` to open the viewer, then press `Enter` again to return to where you came from. When opened by double-click or Space, `Enter` does not close the viewer (press `Esc` to exit).
- **Double-click fullscreen**: Double-clicking a media viewing stage (image, GIF, image sequence, or video) toggles fullscreen; 3D orbit controls, text editors, and documents keep their own double-click behavior.
- **Loading feedback for slower files**: When switching to an asset that takes over a second to appear, the viewer keeps the previous visual until the next item is ready while showing a loading indicator.
- **Navigation**: Use arrow keys `←` / `→` or the arrows at the left and right edges to move through the current list. The arrows appear as the pointer approaches an edge; a side with no previous or next asset is gray.
- **Sidebar toggle**: Right-click the workspace tab strip or empty canvas area to quickly toggle the left, right, or both sidebars.
- **Media playback & transforms**:
  - Videos and audio play automatically on open;
  - Video, GIF, image sequence, and sprite sheet viewers support `D` / `F` frame-stepping (hold to repeat), `X` / `C` playback speed adjustment, and **Previous frame / Next frame** in the viewer right-click **Playback** submenu;
  - Playback defaults to **Repeat one**. The playback mode button cycles through **Stop after current**, **Repeat one**, and **Sequential**, and remembers the choice. Sequential playback follows the current list order, selects the next video or audio in the same folder, skips other files, and stops after the last item.
  - During fullscreen playback, player controls and the cursor hide after one second without mouse movement. Moving the mouse shows them again;
  - In **Settings → Browse → Seek step**, choose time or progress and enter the seconds or percentage per jump. The default is 2 seconds. The video and audio progress-track wheel and playback context menu use this setting. Hold `Ctrl+←` / `Ctrl+→` to keep seeking backward / forward, and release to stop (macOS also uses `Ctrl`);
  - Images and videos can be panned by dragging with the left or middle mouse button;
  - 3D models support mouse drag rotation, zoom, and HDRI lighting switching;
  - The toolbar provides 90° clockwise rotation, horizontal/vertical flip, fit-to-view (numpad `.`), and fullscreen.

### Sprite sheets

- Right-click an image in the browser or viewer and choose **Set as sprite sheet** (Serpent auto-detects rows, columns, and frame count; you can refine rows, columns, frames, and FPS in the Inspector or the viewer settings popover).
- Toggle between **Animated** playback and **Original sheet** (with gridlines), pause/play with `Space`, change speed with `X`/`C`, and step frames with `D`/`F`. Turn off the **Sprite sheet** switch in the Inspector or context menu when no longer needed.

### 3D models

The toolbar's **Double-sided** control shows the back of a single-sided mesh, including flat and wireframe modes. The choice persists when the viewer is reopened. The info button shows or hides model statistics; it starts off and also remembers the choice. Transparent regions in textures with an alpha channel show through, and model previews on browse cards follow the same rule.

![3D viewer and Inspector](../assets/ui/3D-inspector.png)

### RAW images

The viewer displays a full-resolution decoded RAW image, with an existing thumbnail available while it loads. The first generation may take time; later views reuse the generated preview. For ARW files, brightness is guided by the camera's embedded preview when it can be read. Other RAW formats use the decoder's default display rendering. Viewing does not change the RAW source file.

### Text editing

Edit supported text directly in the viewer, then click Save or press `Ctrl+S` / `⌘S`. Closing the viewer also saves pending edits. Markdown can switch between source and rendered preview. Text in a linked folder is saved back to its original source file, without a separate managed copy; confirm that the source is safe to overwrite before editing.

## Tags, collections, and smart collections

- **Tags**: Add from the Inspector or context menu, with batch tagging across multiple assets; filter by tags in the search box or filter panel.
- **Collections**: Curate assets across folders (an asset can belong to multiple collections); removing an asset from a collection or deleting a collection never deletes the underlying file. Opening a parent collection lets you toggle whether to include descendant assets.
- **Smart collections**: Save custom search queries and structured filter criteria, automatically displaying matching assets whenever opened; right-click to edit rules.

### Organize assets with a tag tree

The sidebar shows **Tags** and hides **Smart collections** by default. Change either option in **Settings → Browse**. Hiding a section keeps its contents.

Enter `Cities/Shanghai` to create Shanghai under Cities. Select Cities to see assets tagged with Cities or any of its descendants. Turn off **Include subtags** beside the browse title to see only assets tagged directly with Cities.

- **Tag multiple assets** by dragging them onto a sidebar tag. Existing tags and file locations stay intact.
- **Move a branch** by dragging a tag onto another tag in the sidebar or Tag management. Drop it on the sidebar’s Tags heading to return it to the top level. Use Shift for a range or ⌘ / Ctrl for individual selections.
- **Create empty tags** with the + beside Tags. These remain available even when empty. Tags created while tagging assets disappear when their last asset is removed.

### Tags in the Inspector

- **Select and copy**: Click a tag to select it, Shift-click to select a range, or drag a marquee. Choose **Copy selected tags**, or press `Ctrl+C` / `⌘C` with focus in the tag section, to copy plain text with one tag name per line.
- **Paste**: Select the destination assets and choose **Paste tags**, or focus the tag section and press `Ctrl+V` / `⌘V`. You can paste copied tags or text with one name per line. Blank lines and duplicate names are ignored. For multiple assets, tags are added to the entire selection.
- **Browse by tag**: Ctrl-click a tag (⌘-click on macOS), or choose **Apply tag filter** from its context menu. The condition appears in the filter bar; use its `×` to remove it.
- **Rename**: Double-click a tag name, press `F2` with the tag focused, or use its context menu. Renaming changes the library tag wherever it is used. If the name already exists, choose another name.
- **Remove and cancel**: Choose **Edit tags**, remove tags with their `×` buttons, then choose **Finish editing tags** to save the removals. Cancel restores those pending removals. Outside edit mode, **Remove this tag** in the context menu immediately removes the association from the selected assets.
- **Multiple assets**: The Inspector shows only tags shared by the selection. Batch removal affects only the selected assets.

![Collection with tags in the Inspector](../assets/ui/collections-inspector.en.png)

*With a collection open, the Inspector shows the selected asset's tags, rating, and description.*

![Tag management](../assets/ui/tag-management.en.png)

*Tag management lists, filters, and creates tags, with a usage count for each one.*

## Trash and deletion

Normal `Delete` / macOS `⌘⌫` moves a managed asset or folder to Trash. Windows `Shift+Delete` and macOS `⌥⌘Delete` delete from disk after a confirmation. The same permanent-delete shortcut can delete a linked asset's original file, bypassing Serpent Trash. The undo icon in the notification can reverse the most recent undoable file operation and refreshes the current view.

## Linked folders

**Import linked folder** in the **File** menu references a real folder outside the library (such as a project or material directory). Assets are not copied into the library; they are referenced in place in their original folder. You can later copy a linked folder into the library (making it managed), relink it, or set rules for it.

## WebDAV cloud sync

Serpent can sync a library across machines over WebDAV: configure servers globally, bind each library, set auto-sync and the poll interval, and open remote synced libraries. See [Sync and external libraries](sync.en.md).

## Appearance: New UI

Adjust the interface in **Settings → Appearance**. The switch on the theme row is labeled **New UI**.

- **New UI and the legacy layout**: The switch is on by default and uses the New UI. Turning it off selects the legacy layout. The choice is remembered and still applies on the next launch.
- **Themes**: Use a built-in theme, or edit colors and **Save as new theme**. Light and dark variants are edited separately. Deleting the custom theme that is in use returns the interface to the built-in theme it was based on.
- **Background and opacity**: **App background** sets a background image and adjusts background opacity and panel opacity.
- The same page also has font size, elevation, corner radius, and related appearance controls. They belong to the New UI appearance settings and are not separate features.

![Appearance settings](../assets/ui/settings-appearance.en.png)

*Settings → Appearance holds the New UI switch, light/dark/system mode, built-in themes, accent colors, and custom themes.*

## Launch at login

**Launch at login** in **Settings → General** opens the installed Serpent after you sign in to this computer.

- Installed macOS and Windows builds register Serpent with the system login items.
- If macOS has not allowed it yet, the switch stays on and Settings asks you to enable Serpent under Login Items in System Settings.
- If registration fails, Settings asks you to check Login Items or Startup Apps in system settings, then try again.
- Linux does not offer this yet. Settings shows "This system does not provide launch at login" and does not show a switch.
- An unpackaged development run only remembers the switch. It does not register the current program as a login item.

## Network proxy and offline release notes

- **Network proxy**: **Settings → Network proxy** supports **Follow system proxy**, **Direct (no proxy)**, and **Custom proxy** (with optional authentication, bypass list, and connection test) for update checks, AI APIs, model/plugin downloads, and online assets. Enable **Bypass global proxy for WebDAV sync** when syncing with a LAN NAS directly.
- **Offline release notes**: After upgrading, Serpent opens the release notes dialog automatically; you can revisit the latest four releases offline anytime from **About → View release notes**.

![Network proxy settings](../assets/ui/settings-network.en.png)

## Shortcuts

| Action | macOS | Windows |
| --- | --- | --- |
| Toggle fullscreen | ⌃⌘F | F11 |
| New window | ⌘N | Ctrl+N |
| Always on top (pin window) | ⌃⌘T | Ctrl+Alt+T |
| New workspace tab | ⌘T | Ctrl+T |
| Close current tab | ⌘W | Ctrl+W |
| Reopen closed tab | ⌘⇧T | Ctrl+Shift+T |
| Quick view (`Enter` opens & closes back to browse; Space opens and closes image previews) | Enter / Space | Enter / Space |
| Exit viewer to browse | Esc | Esc |
| Open in external app | ⌘O | Ctrl+O |
| Reveal in file manager | ⌘⇧S | Ctrl+Shift+S |
| Copy file path | ⌥⌘C | Ctrl+Shift+C |
| Focus search | ⌘F | Ctrl+F |
| Rename | F2 | F2 |
| Move to Trash | ⌘⌫ | Delete |
| Delete from disk | ⌥⌘Delete | Shift+Delete |
| Cut / Copy / Paste | ⌘X / ⌘C / ⌘V | Ctrl+X / Ctrl+C / Ctrl+V |
| Fit viewer | Numpad `.` | Numpad `.` |
| Seek video / audio backward, forward (hold to repeat) | Ctrl+← / Ctrl+→ | Ctrl+← / Ctrl+→ |

![Shortcut settings](../assets/ui/settings-shortcuts.en.png)

*Settings → Shortcuts lets you search actions or keys, rebind them, and review modified or conflicting entries.*

See [Search and filters](search-and-filters.en.md) for query examples and [AI analysis](ai.en.md) for AI setup and jobs.

## 3D viewer Material Overrides panel and media inspection enhancements

- **3D Material Overrides panel**: In the 3D model viewer, click the **Materials** icon button in the top viewer toolbar (marked with an indicator dot whenever any material override is active) to open the **Material Overrides** panel on the right side of the viewport:
  - **Material Slot and dual PBR workflows**: Select any material on the model from the **Material Slot** dropdown, and switch the **Workflow** dropdown between **Metallic / Roughness** (**Base Color**, **Normal**, **Metallic**, and **Roughness** texture slots) and **Specular / Glossiness** (**Diffuse**, **Normal**, **Specular**, and **Glossiness** texture slots).
  - **In-library texture picker, external files, and missing-texture indicators**: Each slot displays a live thumbnail and assignment status (**Embedded texture**, **No texture assigned**, the bound filename, or a **Missing** badge). Click **Library** to open the **Select Texture from Library** dialog (with folder tree navigation, keyword search, sort controls, and texture extension filters), click **File...** to bind an external disk texture into the library's texture cache, or click the `×` (**Clear texture**) button to clear an assignment. Missing textures trigger a warning banner at the top of the panel, list exact missing filenames in the right-hand Inspector, and render the affected slot in unlit magenta in the viewport.
  - **One-click reset and offscreen thumbnail regeneration**: Use **Reset Material** or **Reset All** at the bottom of the panel to revert changes. All overrides are persisted per library without modifying source model files, and automatically regenerate the 3D asset's canvas thumbnail offscreen.
- **3D geometry counts, trackpad gesture lock, and Sprite Sheet inspector**: Two-finger trackpad pan and zoom in the viewer lock onto gesture intent to prevent accidental drift. Selecting a 3D model displays on-demand **Triangles**, **Vertices**, **Materials**, and **Textures** counts in the right-hand Inspector; selecting an image lets you configure **Sprite Sheet** grid parameters (**Rows**, **Cols**, **Frame Count**, **FPS**) for live animated playback.
- **Flattened time / frame readout toggle**: In the Video, GIF, Image Sequence, and Sprite Sheet playback bar, click the borderless position readout directly to toggle both current position and total length between clock time (`0:01 / 0:10`) and frame numbers (`12 / 120`).

![3D viewer Material Overrides panel](../assets/ui/model-material-editor.en.png)

## Import space preflight, external migration, and offline linked-folder recovery

- **Fixed import target, one-click Undo, and disk-space preflight**: Imports always land in the currently active folder (or library root when none is selected), and the completion toast offers a one-click **Undo** action. When destination disk space is insufficient, a preflight dialog lets you import the first N fitting files or cancel. Deleting assets or undoing an import automatically cancels queued or running AI analysis jobs for those items.
- **Eagle / Billfish migration and offline library relink**: External library flows use unified **Migrate** terminology and offer a **Place imported items in a dedicated source subfolder** option when importing into an open library. Offline entries in Recent Libraries show an **Offline** badge with a one-click **Relink path** action.
- **Offline linked-folder banner and batch relink**: When a drive letter or mount path changes, an offline banner at the top of the canvas offers Read-only browsing, Recheck, and Relink actions, including a batch relink dialog that remaps multiple offline linked folders under a new parent directory in one step. Linked folders can also be converted to managed folders from their context menu.
- **Settings search, unsaved-changes guard, and unified jobs banner**: Settings Center includes an instant **Search settings…** box at the top-left and guards against losing unsaved edits before switching tabs or closing. The workspace unified jobs banner automatically folds 2+ concurrent tasks, separates **Collapse** from **Stop task**, and opens the 5-tab task dialog (**All / Import / AI / Sync / Plugin**).

![Settings Center instant search](../assets/ui/settings-search.en.png)

## Multi-window workspace and cross-window drag-and-drop

All workspace windows run inside a single application process and share the currently opened library, making side-by-side browsing, dual-monitor comparison, and cross-window filing seamless:

![Multi-window workspace and cross-window asset drag-and-drop](../assets/ui/multi-window-workspace.en.png)

- **New Window and “Open in New Window” context action**:
  - Open **Main menu → Window → New Window** (or the macOS **Window → New Window** menu / Dock icon menu, Windows Taskbar JumpList, or `Ctrl+N` / `⌘N`) to open a cascaded window (`+24px, +24px` within the active display work area) sharing the current library on **All assets**.
  - Right-click **Library root**, any folder, collection, smart collection, or tag in the left sidebar (or inside **Tag management**), or right-click a folder card on the center canvas and choose **Open in New Window** to launch a dedicated window scoped to that target with **All assets** preserved in its top-left **Back** button history.
- **Tab tear-off, single-tab relocation, and cross-window docking**:
  - **Tear-off with `36px` anti-jitter threshold**: In a multi-tab window, dragging a top-bar tab less than `36px` outside the tab strip keeps normal horizontal tab reordering. Dragging `36px` or farther outside the strip displays a floating preview card (moving back into the source tab bar resumes reordering, and pressing `Esc` cancels cleanly); releasing over empty screen space opens a new window aligned to the cursor. If a window has only one tab, dropping on empty screen space relocates that window directly without duplicating it.
  - **Cross-window docking & lossless context transfer**: Dragging a tab from Window A over Window B's top tab bar opens a dashed highlighted insertion slot; dropping merges and activates the tab in Window B (automatically closing Window A if it had only one clean tab). The transferred tab preserves its browse scope, search draft, active filters, sort order, canvas scroll offset, selected assets, and open viewer state (playback timestamp, pause state, zoom, and rotation). Hovering within `32px` of an overflowing tab strip's left or right edge auto-scrolls the strip.
- **Cross-window asset card drag-and-drop**:
  - Drag single or multi-selected asset cards from Window A's center canvas onto Window B's center canvas (into an open folder, collection, or Trash) or onto folders, linked folders, collections, and Trash in Window B's left sidebar (with automatic vertical edge scrolling and `500ms` spring-loaded auto-expand on collapsed parent folders).
  - A live cursor badge previews the exact outcome (**Move to…**, hold `Ctrl` on Windows/Linux or `Option` on macOS for **Copy to…**, **Add to collection…**, **Move to Trash**, or a non-droppable warning).
- **Live multi-window sync, open-viewer protection, and shared Undo**:
  - Edits to assets, folders, tags, or collections broadcast live to every open window while preserving scroll offset and remaining valid selections.
  - If an asset currently open in a window's viewer is moved to Trash or another folder from a sibling window, the viewer stays open without flashing closed and displays a non-intrusive top status banner offering **Restore Now** and **Next Item**.
  - Top-left `<` / `>` navigation history and `Ctrl+Shift+T` (`⌘⇧T`) closed-tab stacks remain independent per window, while `Ctrl+Z` (`⌘Z`) asset Undo is shared across the process and works from whichever window is focused.
- **Always-on-Top pin, compact top-bar drag grip, and graded window close**:
  - Click the pin button (**Always on Top**) in the top-right toolbar (just left of the right-inspector toggle), use **Window → Always on Top**, or press `Ctrl+Alt+T` (`⌃⌘T` on macOS) to float a reference window above other apps. Even when shrunk to the minimum `380 × 280` bounds, the pin toggle stays visible and at least `36 × 28px` of unobstructed window-drag space is preserved to the right of the `+` new-tab button.
  - Each window persists its own tab session and geometry across full application restarts (compact `<= 680px` or pinned reference windows do not overwrite your main 3-column layout, and windows on unplugged external monitors automatically clamp back onto the primary display). OS window titles dynamically reflect the active tab, tab count, and library name.
  - When two or more windows are open, clicking `×` closes and destroys only that window (prompting first if that window holds unsaved text or plugin drafts); on Windows, minimizing to the system tray occurs only when closing the last visible window.

![Pinned compact floating reference window](../assets/ui/multi-window-pin-compact.en.png)
