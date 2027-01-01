# Plugin features

Plugins add tools, menus, custom views, format viewers, or workflows to Serpent. They are not ordinary library assets and can be enabled or disabled at any time.

Enabled plugins can extend Serpent with:

- **Custom views & format viewers**: Render interactive UI in the sidebar, workspace tabs, Inspector, asset hover previews, and extension-specific format viewers (with tab keepalive and unsaved-change prompts).
- **Custom format filters**: Contribute format filter options into the workspace Format filter popover.
- **Menus, commands & data**: Register context menu items, toolbar actions, shortcuts, background jobs, and persistent plugin or asset data.

## Install a plugin

Official plugins and verified third-party community plugins can be installed in one click from the built-in Plugin Community:

- **Official plugins**: Developed and maintained directly by the Serpent team, identified with an official badge.
- **Verified plugins**: Built by open-source community developers, audited for security and usability by the Serpent team, and included in the official catalog.

1. Open **Settings → Plugins** and choose **Browse community**.
2. Browse or search. Click a card to see the author, version, repository, permission declarations, and readme; click **Install** and choose **User-wide** or **This library**.
3. After installation, return to the plugin list. Restricted plugins can be enabled immediately; unrestricted plugins require confirming trust before their first run.

A user-wide plugin is available across all libraries on your machine; a library plugin is active only in the current library.

![Plugin community](../assets/ui/serpent-plugin-community.png)

If you have local files or a direct GitHub repository address provided by an author, use **Advanced install**:

1. In **Settings → Plugins**, choose **Advanced install**.
2. Choose **Install ZIP** or **Install folder**, or paste a GitHub repository / Release URL. For example:

   - Batch renamer plugin: `https://github.com/dolag233/Serpent-Plugin-Renamer`
   - Media converter plugin: `https://github.com/dolag233/Serpent-Plugin-MediaConverter`
   - Image upscaler plugin: `https://github.com/dolag233/Serpent-Plugin-ImageUpscaler`
   - Infinite moodboard plugin: `https://github.com/dolag233/Serpent-Plugin-SerpentBoard`

3. Choose **User-wide** or **This library**.

*If you are a plugin author and want your plugin included in the official community catalog for all users, see the [Plugin Distribution and Certification Guide](https://github.com/dolag233/Serpent/blob/main/docs/manual/plugins/distribution-and-updates.md#5-成为官方插件与官方认证插件).*

The plugin appears in the plugin list after installation. Follow the plugin author’s own instructions if it needs additional setup.

## Batch Renamer

The bundled plugin numbers files in the order shown in the browser when you open it. For a sequence, use the **Auto numbering** tab to change the sort order and check the first and last frames in the preview.

![Numbering order and filename preview](../assets/ui/plugin-renamer.png)

Serpent 0.4.3 ships with Batch Renamer 0.1.3. For Serpent 0.2.1 through 0.4.2, use [0.1.2](https://github.com/dolag233/Serpent-Plugin-Renamer/releases/tag/v0.1.2).

## Auto Naming

Install [Auto Naming](https://github.com/dolag233/Serpent-Plugin-AutoNaming) from the plugin community in Serpent 0.4.3 or later in the 0.x series. Rules apply to files newly imported, moved or copied into a managed folder. Existing files keep their names.

**One folder**. Right-click the folder and choose **Set up Auto Naming**. Combine date, original name and number blocks with text. The extension is preserved.

![A folder rule combining the date, original name and number](../assets/ui/plugin-naming.png)

**All folders**. Choose automatic mode in plugin settings to set a default rule. This includes the library root. Each folder counts separately and can override the default.

![Default rule starting at 007](../assets/ui/plugin-settings.png)

## Enable and disable

- Turn on **Enable** on the plugin card.
- The first time you enable a library plugin, Serpent asks whether you trust it. Only approve a source you trust.
- Turn **Enable** off whenever you do not need the plugin.
- Click **Reload** after changing plugin settings; Serpent does not need to restart.

If the same plugin is installed both user-wide and in the library, the plugin list shows which version is active and lets you switch or disable it.

## Update and uninstall

GitHub plugins can check for updates from plugin settings. Automatic updates are off by default; confirm the source before enabling them. Plugins installed from the community do not follow the latest GitHub Release by themselves; update them from the community page after the directory lists a new version.

Uninstalling a plugin does not remove personal settings it may have saved. Reinstall it later if you want to keep those settings; if the plugin provides its own cleanup action, prefer that action.

## If a plugin does not work

Open **Settings → Plugins** and check the plugin’s runtime diagnostics summary on its card (status, runtime mode, declared permissions, and registered contribution/command/menu/hook/event counts), verify it was installed in the intended scope, then reopen plugin settings. If it still does not work, contact the plugin author with your Serpent version, operating system, and plugin name. Never include an API key or other private data in a report.

Developers should read the [plugin developer manual](https://github.com/dolag233/Serpent/blob/main/docs/manual/README.md).

## Bundled official plugins, scope switching, and crash/data safety

- **Bundled official plugins out of the box**: On first launch, Serpent automatically seeds two verified official plugins into your user plugin directory — **Batch Renamer** (`com.dolag.serpent.renamer`) and **MediaConverter** (`com.dolag.serpent.media-converter`) — ready to enable immediately or uninstall anytime. Community plugins such as **SerpentBoard** are also available from the in-app catalog.
- **Global vs. Library scope switching and rich community listings**: Switch installed plugins between **Global** and **Per-Library** activation scopes. Community listings render cover thumbnails, localized descriptions, download size, minimum Serpent version, **Verified** badges, and safe-proxied README images/SVGs, with a one-click **Enable** prompt right after installation.
- **Crash attribution, upgrade permission diffs, and uninstall data cleanup**: If a plugin crashed during the previous session, Serpent surfaces a startup attribution dialog offering one-click disablement, while surface error boundaries and load timeouts isolate custom views from the main window. Plugin upgrades display changelogs, runtime-tier escalations, and **New** permission badges; uninstalling calculates the plugin's stored config/cache footprint with an option to clean up all associated data simultaneously.

![Settings Center bundled official plugins](../assets/ui/settings-plugins-bundled.en.png)
