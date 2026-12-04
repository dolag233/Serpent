# Automation

Serpent offers two kinds of automation: scripts for batch organization, and MCP for connecting an external AI tool to Serpent. Normal browsing, importing, and viewing do not require either one.

## Script window & remote script execution

Scripts are useful for repeated batch organizing work, such as adding tags in bulk, changing ratings, or moving assets into a folder.

### Run manually on desktop
1. Open a library.
2. Click **Scripts** in the main menu (or choose **More tools → Script window**).
3. Write or open a `.serpent.js` / `.serpent.ts` script and click **Run**.
4. Expand the output bar to inspect console logs and recent runs, or click **Undo changes** to revert mutations.

### Run remotely from an external Agent over MCP
When connected over MCP, an external AI client can also ask Serpent to run a batch script via `serpent_script_run`:
- Whenever a remote script request arrives, Serpent pops up a desktop approval dialog showing the requesting app, target library, detected permissions, and a code preview.
- Nothing runs unless you click **Allow & Run**; denying or closing the dialog rejects the call safely.

Scripts modify a library only through the operations Serpent provides; they do not run arbitrary programs on your computer. Use scripts from sources you trust and back up important libraries before a large batch.

![Script window](../assets/ui/automation-script.en.png)

## Connect an external AI tool (MCP)

MCP lets an external AI tool read and organize Serpent assets. It works on this computer and does not publish your library to the internet automatically.

### The simplest way to use it

1. Open **Settings → MCP**.
2. Enable the MCP service, and enable **Auto-start** if you want it to start with Serpent.
3. Click **Add client** and choose the format for your client.
4. Click the copy action on the client row (**Copy for Agent**).
5. Paste the **entire clipboard text** directly into your Agent. Do not split out the address or authorization details by hand: the text contains what the Agent needs to connect to and control Serpent, along with short usage notes.

The default address is `http://127.0.0.1:47342/mcp`. Each client connection has its own authorization. Keep the copied connection information private, and revoke the client from MCP settings when you no longer trust it.

After connecting, the Agent receives the basic usage rules in the MCP server instructions and `tools/list`. It can call `serpent_library_list_open` / `serpent_library_list_recent` to obtain a `libraryId`, and `serpent_desktop_selection_get` or `serpent_desktop_state_get` to read your active desktop selection, current folder/view, and viewer asset; if it asks which library to use, let it list the libraries first and choose by ID. Every library-scoped call must include that explicit `libraryId`; critical operations also require the Agent's second-step confirmation.

![MCP settings and client configuration](../assets/ui/MCP-settings.png)

Only enable the connection for a local AI tool you trust. Serpent still asks for confirmation before impactful operations such as deleting or moving assets.

## More information

For complete commands, development guidance, and integration examples, see the [extension author manual](../manual/README.md).
