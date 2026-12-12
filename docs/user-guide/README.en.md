# User Guide

A Serpent usage guide for end users. For Chinese, switch the site language; in the repository see `README.md`.

- [Install](installation.md) — macOS / Windows / Linux, upgrades
- [Basics](basics.md) — libraries, importing, workspace tabs, folder covers, the New UI, launch at login, browsing layouts, tags, collections, and the viewer
- [Search and filters](search-and-filters.md) — advanced query syntax, filter dimensions, experimental semantic search, and Shift multi-select
- [WebDAV cloud sync](sync.md) — server configuration, library binding, auto-sync, opening remote synced libraries
- [AI analysis](ai.md) — supported assets, automatic/manual analysis, jobs, and privacy
- [Browser extension](browser-extension.md) — save web images/videos from Chrome / Edge / Firefox
- [Using plugins](plugins.md) — install, enable, update, and uninstall plugins
- [Automation](automation.md) — automation scripts and MCP client connections
- [Troubleshooting](troubleshooting.md) — common problems and fixes

## Quick start

1. Install Serpent (see [Install](installation.md))
2. Launch the app and create a local library
3. Drag images, videos, audio, 3D models, or text into the window, or click Import
4. Assets appear on the canvas. Double-click to open the viewer; right-click for more actions. Thumbnails, metadata, and AI analysis complete progressively in the background

Data stays in your local library directory; for syncing across machines, use WebDAV cloud sync (see [Sync](sync.md)).

## Interface at a glance

A typical workspace has library navigation on the left, the asset canvas in the center, and the Inspector on the right. On Windows and Linux, the upper-left Main menu contains File, Edit, Library, Window, About, and Settings (where you can view diagnostic logs, check for updates, or open offline release notes under About); macOS provides equivalent commands in the native system menu. Import, online link capture, search, filtering, and sorting stay in the top and workspace toolbars.

![Serpent library overview](../assets/ui/Serpent-Preview.png)

See [Basics](basics.md) for the complete workflow.

```mermaid
flowchart LR
    A[Create library] --> B[Import files or folders]
    B --> C[Browse masonry canvas]
    C --> D{Organize}
    D --> E[Tags and collections]
    D --> F[Folders and metadata]
    C --> G[Search and filter]
    C --> H[Open viewer]
    H --> I[Inspect or edit metadata]
    C --> J[Trash and restore]
    C --> K[AI analysis]
```

## Documentation status

This directory describes the current user-facing product. Screens and available features can change between releases; follow the latest installer and release notes.

## December 2026 highlights

- **3D inspection & PBR material editor**: 3D viewer Material Overrides panel (dual-workflow PBR texture overrides), library texture picker, and automatic offscreen thumbnail regeneration (see [Basics](basics.en.md)).
- **Size & Date range filters**: Standalone Size presets, Added/Modified date range popovers, and canvas filename prefix jump (see [Search & Filters](search-and-filters.en.md)).
- **3-surface extensibility & bundled official plugins**: 164 unified MCP / Script / Plugin commands plus out-of-the-box Batch Renamer and MediaConverter official plugins (see [Automation](automation.en.md) and [Plugins](plugins.en.md)).
