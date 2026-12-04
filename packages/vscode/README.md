![GraphFrontier interactive graph hero animation](https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/graphfrontier-hero.gif)

<p align="center">
  <a href="https://pikiby.github.io/GraphFrontier/demo/">
    <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/try-live-demo.png" alt="Open Live Interactive Graph — Try it in your browser" width="490">
  </a>
</p>

# GraphFrontier for VS Code, Cursor & IDEs

**A visual workspace for all your files — source code, configs, documents, assets, and Markdown notes — automatic like a graph, structured like a diagram.**

Hand-drawn boards go out of date as soon as a workspace grows, while ordinary link graphs shift around so nothing stays in the same place twice. GraphFrontier builds a connected map automatically across all files in your workspace, arranges related modules, topics, and notes into clear regions on its own, and keeps the layout you shape — giving you a stable visual hub for everyday navigation.

- **Every file type and cross-format link on one map.** Automatically discovers connections across Markdown notes, source code imports, configuration files, web pages, and documents, while also supporting custom layout links without modifying files on disk. Choose which file types appear, which formats extract internal links, and which cross-type bridges connect them — or open attached web URLs and local folders from notes in one click.
- **Structure that scales without busywork.** Group and separate areas by file type, folder, tag, or property so new files land where they belong automatically, lock key hubs in place, tuck dense areas into separate sub-views, and switch between saved layouts for different tasks.
- **Shareable in a single HTML file.** Export any view into a self-contained interactive page with file and note previews that anyone can explore in a browser ([open sample graph](https://pikiby.github.io/GraphFrontier/demo/)).
- **Controllable by AI agents.** Connect an AI assistant through the built-in local MCP server to search files, organize clusters, style connections, and build layouts on request.

## Automatic Organization

Instead of dragging every note into place by hand, set **gravity centers** with query rules (`tag:`, `path:`, `name:`, `line:`, `[property]:`, or custom `list:` groups). Matching free nodes naturally stream into clean regions, while optional **Repulsion** pushes unmatched topics away into open space — and fixed pins stay locked while still interacting with the free nodes around them.

To keep linked clusters cohesive as your graph grows — without rewriting note links — dial up **Strong pull** (`0–20`) on key hubs or entire groups, then tune **Repel strength**, **Link distance**, or **Physics speed** (`1–5`). New notes automatically settle where they belong, and once equilibrium is reached, the simulation goes completely idle with zero jitter.

<table width="100%" style="border-collapse: collapse; width: 100%; table-layout: fixed;">
  <tr style="background-color: transparent;">
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-gravity.gif" alt="Gravity centers attract matching groups while repelling unmatched nodes" width="100%">
      <br>
      <sub><em>Gravity centers: attract matches &amp; repel others</em></sub>
    </td>
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-strong-pull.gif" alt="Strong pull hubs automatically organizing newly added linked notes into clean connected clusters" width="100%">
      <br>
      <sub><em>Strong pull hubs: linked notes self-organize as the graph grows</em></sub>
    </td>
  </tr>
</table>

## All File Types & Automatic Links

GraphFrontier brings source code, configs, web files, documents, assets, and Markdown notes together on one interactive map. Alongside Markdown and wiki links, it automatically reads static imports and dependencies across codebases (`JS/TS`, `Python`, `Go`, `Rust`, `C/C++`, `Java/Kotlin`, `C#`, `PHP`, `Ruby`, `Shell`, `SQL`), web assets (`HTML`, `CSS/SCSS/LESS`), configs (`JSON`, `YAML`, `TOML`), and text formats (`TXT`, `RST`, `ADOC`), resolving project aliases from manifests such as `tsconfig.json`, `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, and `composer.json` — plus custom layout links without touching files on disk.

In the **Files** tab, pick exactly which extensions appear on the canvas (**File types**), toggle same-format link extraction (**File links**), and define **Cross-type link groups** to bridge different file types — such as linking Markdown specs to Python modules and SQL schemas — using the eye toggle or `Alt + click` to solo a layer in place. You can also filter or style formats in queries with `file-type:`, and every saved layout keeps its own file-type and link selection.

<table width="100%" style="border-collapse: collapse; width: 100%; table-layout: fixed;">
  <tr style="background-color: transparent;">
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-file-types.gif" alt="Toggling file extensions in File types so Python and SQL nodes appear with automatic links" width="100%">
      <br>
      <sub><em>File types: toggle extensions on &amp; off with automatic code links</em></sub>
    </td>
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-link-groups.gif" alt="Using Cross-type link groups to toggle and solo links between Markdown, Python, SQL, and codebase files" width="100%">
      <br>
      <sub><em>Cross-type link groups: toggle or Alt + click bridges between formats</em></sub>
    </td>
  </tr>
</table>

## Saved Layouts, Groups & Filtering

One workspace rarely needs just one map. Save any view as a named **Layout**, drag rows to keep your main maps on top, and switch between completely different views of the same workspace in one click — each layout preserves its own visible slice, group colors, positions, pins, physics rules, and camera state.

Use **Groups** (`tag:`, `path:`, `name:`, `line:`, `[property]:`, or custom `list:` groups) and **Filters** (`Exclude` / `Include only`) to carve out the exact slice of files you want on screen — hiding noisy folders, soloing a single group with `Alt + click`, or keeping only grouped files visible without touching a single file on disk.

<table width="100%" style="border-collapse: collapse; width: 100%; table-layout: fixed;">
  <tr style="background-color: transparent;">
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-layouts.gif" alt="Switching between saved named layouts in one click, restoring groups, positions, grid, and settings" width="100%">
      <br>
      <sub><em>Saved layouts: switch complete workspace maps in one click</em></sub>
    </td>
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-group-filtering.gif" alt="Soloing a group with Alt+click in Exclude mode and restoring all groups" width="100%">
      <br>
      <sub><em>Groups &amp; filtering: solo any topic with Alt + click</em></sub>
    </td>
  </tr>
</table>

## Manual Structure & Layout Control

Lock down the parts of your map that should never drift. Select and drag groups of files together, fix individual anchors at exact coordinates, or snap an entire selection onto the background grid in one step — pinned nodes stay where you put them while still guiding the free nodes around them.

For hub-and-spoke topics, arrange every neighbor of a node at once: pull linked files into a clean orbital ring that moves together with its center, or briefly release them so physics untangles connections in a new spot before pinning the result back to the grid. Every manual move and pin step supports **Undo / Redo** (`Ctrl/Cmd+Z`).

<table width="100%" style="border-collapse: collapse; width: 100%; table-layout: fixed;">
  <tr style="background-color: transparent;">
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-manual-grid.gif" alt="Batch selection, group move, and snapping pinned nodes to the grid" width="100%">
      <br>
      <sub><em>Batch move &amp; grid snapping</em></sub>
    </td>
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-manual-orbit.gif" alt="Pinning linked nodes to orbit, releasing them with physics, and snapping to grid" width="100%">
      <br>
      <sub><em>Orbit rings, unpinning &amp; linked grid arrangement</em></sub>
    </td>
  </tr>
</table>

## Multi-Scale Focus: Subgraphs, Local Graph & Search

Fold dense clusters into hollow **Subgraph** containers (**Combine into subgraph** or **Combine linked**), then double-click or choose **Open subgraph in pane** to work inside independent split views with their own coordinates, physics, and camera without rearranging the main map — or keep **Local GraphFrontier** beside your editor to automatically track the immediate neighborhood of whichever active note you open.

Trace connections on the spot directly on the main canvas using `Alt + click` or search queries (`name:`, `tag:`, `path:`, `line:`, `[property]:`, or `list:`) together with **Show connections**. Use **Find** to spotlight matches and neighbors while preserving spatial context, or switch to **Filter** to temporarily isolate only that branch and its links without modifying layout filters.

<table width="100%" style="border-collapse: collapse; width: 100%; table-layout: fixed;">
  <tr style="background-color: transparent;">
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-focus-subgraphs-local.gif" alt="Folding nodes into a Subgraph, opening its split pane, and Local Graph following the active note" width="100%">
      <br>
      <sub><em>Subgraphs (fold &amp; open in pane) &amp; Local Graph following the active note</em></sub>
    </td>
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-focus-search.gif" alt="Find and Filter modes with Alt+click and Show connections isolating branches on the canvas" width="100%">
      <br>
      <sub><em>Search + Show connections: Find in context &amp; Filter to isolate</em></sub>
    </td>
  </tr>
</table>

## Visual Styling & Customization

Every visual choice in GraphFrontier follows a clear three-level cascade — **Global Display defaults → Group rules → Individual or multi-node overrides** — so you never have to style nodes one by one unless you want to. Set a baseline theme once in the **Display** tab, override sections by file type, folder, tag, or query rule in **Groups**, and fine-tune standout hubs or selected batches from the context menu (with one-click reset back to inherited defaults); every visual setting stays saved per layout without touching files on disk.

- **Canvas, background & grid (global):** enable **Custom background** with a live **Background color** picker, toggle the background grid (**Show grid**), and adjust **Grid step** (`5–50`), **Grid color**, **Grid opacity**, and **Grid thickness** (`0.1–2`).
- **Focus & hover behavior (global, group & node):** optionally **Dim low-degree nodes**, set **Hover color** globally, and control **Hover dimming** (`0–100%`) per layout, group, or individual node.
- **Nodes, shapes & auras (global, group & node):** configure **Node color**, **Node size** (`0.1–2`), 7 **Shapes** (`Circle`, `Triangle`, `Square`, `Pentagon`, `Hexagon`, `Heptagon`, `Octagon`), and global auto-contrast **Node border** (`0–2`), plus **Color aura** radius and **Aura brightness** per group, individual node, or multi-node selection.
- **Labels (global, group & node):** control how far labels remain readable when zooming out (**Text zoom**) and base label size (**Text size**, `5–20`).
- **Links & directional arrows (global, group & node):** customize **Link color**, **Link opacity**, pixel-crisp **Link width** (`0.1–5`), **Link style** (`Solid`, `Dashed`, `Dotted`), **Show arrows**, 8 **Arrow styles** (chevron, filled/outline triangles, diamonds, circles, or bar), **Arrow size** (`0.5–3`), **Scale arrows with nodes**, and **Reverse arrows**, or clear overrides anytime with **Reset visual settings**.

<table width="100%" style="border-collapse: collapse; width: 100%; table-layout: fixed;">
  <tr style="background-color: transparent;">
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-visual-global.gif" alt="Global Display styling: grid, dashed links and arrow markers, and custom background color" width="100%">
      <br>
      <sub><em>Global canvas: grid, link patterns &amp; arrows, and custom background</em></sub>
    </td>
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-visual-hierarchy.gif" alt="Three-level styling: group visual overrides, individual node shape/color, and per-node link styling" width="100%">
      <br>
      <sub><em>Groups &amp; overrides: style groups, single nodes, and their links</em></sub>
    </td>
  </tr>
</table>

## AI-Agent Control via Local MCP

GraphFrontier includes a built-in local Streamable HTTP MCP server (`127.0.0.1`, 38 tools) so AI assistants and external scripts can inspect and orchestrate your graph programmatically. Agents never modify or delete your source code, configs, or Markdown files on disk — instead, they create and manage graph layouts, backups, custom node lists, canvas annotations, custom bridges, and standalone interactive HTML exports alongside your own file tools.

One of the strongest workflows is driving appearance and layout from **Custom node lists** (`list:<id>`). Lists are stored separately from files and shared across layouts: bind a group rule once (`color`, `shape`, `aura`, link styles, `Strong pull`, or a matching **Gravity center**), then let an agent or script add, remove, or move files between lists such as `list:mcp-critical` or `list:mcp-review` as code analysis or tasks evolve — transforming the map into a live architectural dashboard with zero noisy edits to your repository.

- **Build & manage graph artifacts:** create, load, save, and delete named layouts, take or restore backups before experiments, add canvas annotations and custom links, and export full or filtered views as self-contained interactive HTML pages.
- **Inspect codebases & configure everything:** paginate nodes and links, query matching files (`file-type:`, `tag:`, `path:`, `list:`, `[property]:`), inspect lazy code/config dependency graphs and symbols, and update global settings (`Display`, `Physics`, `File types`, `File links`, `Cross-type link groups`) or per-node visual overrides with strict schema validation.
- **Arrange, focus & isolate:** pin nodes (exact, grid, or orbit), create or move gravity centers, fold branches into split subgraphs, focus selection/camera, and switch filters with state-token concurrency protection (strictly local to `127.0.0.1` with a generated secret URL; see [setup & full MCP reference](https://github.com/pikiby/GraphFrontier/blob/main/docs/mcp.md#tools-and-internal-api)).

<table width="100%" style="border-collapse: collapse; width: 100%; table-layout: fixed;">
  <tr style="background-color: transparent;">
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-mcp-build.gif" alt="AI agent styling project layers, adding gravity centers, highlights, annotations, and saving a new layout via MCP" width="100%">
      <br>
      <sub><em>Agent-built map: groups, gravity, annotations, custom link &amp; saved layout</em></sub>
    </td>
    <td width="50%" valign="top" align="center" style="background-color: transparent; border: none;">
      <img src="https://raw.githubusercontent.com/pikiby/GraphFrontier/main/docs/media/demo-mcp-lists.gif" alt="MCP custom lists acting as live visual layers, reclassifying nodes on the canvas, isolating groups, and exporting HTML" width="100%">
      <br>
      <sub><em>Custom lists as live layers: reassign modules, isolate &amp; export HTML</em></sub>
    </td>
  </tr>
</table>

## More Features & Utilities

- **Copy names, paths & neighbor lists:** copy node titles, workspace-relative paths, or full system root paths for one node or a multi-node selection (`Ctrl/Cmd+C` copies selected names), or copy sorted **linked names** and **linked paths** ready to paste into AI prompts or docs.
- **Open files, web URLs & external folders:** open files in the same tab, a new window, the OS default application, or the system file manager; attach one or more `url` and `path` frontmatter properties (with readable aliases and quick **Add URL or path** editing) to launch websites, local directories, or other workspaces in one click.
- **Canvas annotations:** place, drag, resize, and recolor free-standing text labels directly on the canvas to title regions or annotate flows without touching your source files.
- **Standalone HTML export & previews:** export the whole view or a chosen subset into a single self-contained interactive HTML file with built-in note/code previews and configurable physics, settings, layout switching, and browser-side layout saving.
- **Presentation effects (`Grow` & `Wave`):** animate maps unfolding outward over `1–60` seconds with **Grow**, or pulse visual ripples and physical waves across neighbors with configurable depth, speed, brightness, ring size, and inward/outward direction via **Wave**.
- **Backups, hotkeys & touch gestures:** automatic and manual layout backups with safe restore to the existing or a new layout, 25+ cursor-targeted commands and custom in-graph hotkeys with **Undo / Redo**, plus mobile pinch-zoom, long-press creation, and dedicated mobile export paths.

## VS Code, Cursor & IDE Usage

### Installation

- Install **GraphFrontier** from the **Visual Studio Code Marketplace** or **Open VSX Registry** (for **Cursor**, **Windsurf**, **VSCodium**, and compatible editors).
- Or download the latest `.vsix` package from [GitHub Releases](https://github.com/pikiby/GraphFrontier/releases/latest) and run **Extensions: Install from VSIX...**.
- Also available for Obsidian vaults via the [Obsidian Community directory](https://community.obsidian.md/plugins/graphfrontier).

### Commands

- **GraphFrontier: Open GraphFrontier** — open the full interactive workspace graph tab.
- **GraphFrontier: Open GraphFrontier to the Side** — open the graph in an adjacent editor column.
- **GraphFrontier: Open Local Graph** — focus the docked Activity Bar **Local GraphFrontier** sidebar following your active file.
- **GraphFrontier: Refresh Workspace Index** — re-scan workspace files and code/config links on demand.
- **GraphFrontier: Import Saves from Obsidian (.obsidian)** — copy existing layouts and lists from an Obsidian vault into VS Code storage.
- **GraphFrontier: Copy MCP Server URL** — copy the local `127.0.0.1` Streamable HTTP MCP endpoint for AI assistants.

### Extension Settings

- `graphfrontier.storageMode`: `vscode` (isolated editor storage, default), `workspace` (`.vscode/graphfrontier/`), `obsidian` (`.obsidian/plugins/graphfrontier/`), or `readOnly`.
- `graphfrontier.preferObsidianTheme`: apply the workspace's `.obsidian` CSS theme instead of adapting automatically to your active IDE color theme.
- `graphfrontier.mcpEnabled`: run the built-in localhost Streamable HTTP MCP server for AI agents.

## Compatibility And Privacy

- Works in Visual Studio Code (`1.85+`), Cursor, Windsurf, VSCodium, and compatible VS Code editors with no separate external runtime setup required inside the IDE.
- Reads source code, config files, and Markdown notes inside the active workspace locally to build links and previews; `vscode` storage mode keeps layouts and node lists isolated from project files unless `workspace` or `obsidian` storage is chosen.
- Copy actions write to the system clipboard; when enabled, the built-in MCP server listens strictly on `127.0.0.1` (`localhost`) with a generated secret URL, and HTML exports stay local in your chosen destination (inspect exports before sharing).
- Large-graph performance depends on graph size, enabled effects, and hardware.

## Documentation

- **Getting started:** [Installation](https://github.com/pikiby/GraphFrontier/blob/main/docs/installation.md), [Usage](https://github.com/pikiby/GraphFrontier/blob/main/docs/usage.md), [Settings](https://github.com/pikiby/GraphFrontier/blob/main/docs/settings.md).
- **Advanced:** [Hotkeys and commands](https://github.com/pikiby/GraphFrontier/blob/main/docs/hotkeys.md), [Physics model](https://github.com/pikiby/GraphFrontier/blob/main/docs/physics.md), [Local API and embedded MCP](https://github.com/pikiby/GraphFrontier/blob/main/docs/mcp.md), [Development and project structure](https://github.com/pikiby/GraphFrontier/blob/main/docs/development.md).
- **Help:** [Troubleshooting](https://github.com/pikiby/GraphFrontier/blob/main/docs/troubleshooting.md), [Current release notes](https://github.com/pikiby/GraphFrontier/blob/main/docs/releases/0.9.9.md), [release history](https://github.com/pikiby/GraphFrontier/tree/main/docs/releases).

## Support

I would be grateful for your support, ideas and bug reports.

<a href="https://buymeacoffee.com/pikiby" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 60px !important;width: 217px !important;" ></a>

[Share an idea](https://github.com/pikiby/GraphFrontier/discussions) · [Report a bug](https://github.com/pikiby/GraphFrontier/issues)

## License

Elastic License 2.0 (`Elastic-2.0`). See [LICENSE](https://github.com/pikiby/GraphFrontier/blob/main/LICENSE). The GraphFrontier name, logos, banners, and icons are reserved; see [TRADEMARKS.md](https://github.com/pikiby/GraphFrontier/blob/main/TRADEMARKS.md).
