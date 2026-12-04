# Changelog

## 0.9.9

- Synced the VS Code Marketplace & Open VSX listing with the updated GraphFrontier visual showcase, interactive animations, live browser demo link, and IDE command/settings guide.
- Updated `cross-spawn` to `7.1.2` in the lockfile to resolve upstream security advisories and replaced `ui-sans-serif` with `--font-interface` fallback in canvas annotation styles.

## 0.9.8

- Unified file model with optional non-Markdown vault links (code, config, documents), lazy workspace content indexing, and extension-based group filtering.
- Reworked graph physics with unified `Repel` / `Gravity`, grid-scaled step budgets, soft spring caps, and continuous slider migration from legacy layouts.
- Updated license to Elastic License 2.0 (`Elastic-2.0`), added trademark/logo policy (`TRADEMARKS.md`), and hardened VSIX Marketplace README SVG sanitization.

## 0.9.7

- Synced VS Code & Open VSX (Cursor, Windsurf, VSCodium) release version with the GraphFrontier 0.9.7 monorepo engine.
- Added adaptive P3M short-range cap and FIRE steering to eliminate perpetual-motion trapped nodes in dense graphs, plus batched mid-zoom rendering optimization.
- Raised minimum `repel_strength` to `3`, kept **Grow** and **Wave** always expanded inside **Effects**, temporarily removed **Frame** controls from text labels, and skipped border calculation when `node_border_width` is `0`.
- Completed Marketplace & Open VSX metadata (`repository`, `homepage`, `bugs`, `keywords`, `galleryBanner`, `.vscodeignore`) and pure-Node VSIX packaging/validation.

## 0.1.0

- Initial VS Code extension wrapping GraphFrontier 0.9.6 engine.
- Global graph tab, split subgraph tabs, Activity Bar Local Graph sidebar following active editors, native adjacent editor opening, live file watcher, and Streamable HTTP MCP server.
