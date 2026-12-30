# Heph Plugins

Official plugin repository and catalog index for **[Heph Work](https://github.com/heph-ie/heph-work)**.

Heph Work reads `heph-catalog.json` from this repository by default under **Settings → Plugins & MCP → Discover**.

## Available Plugins

| Plugin | Kind | Version | Description |
| :--- | :---: | :---: | :--- |
| [`heph.forge`](./plugins/forge) | Hybrid | `1.0.0` | Git accounts, reviews, CI and Overleaf sync. |
| [`heph.latex`](./plugins/latex) | Hybrid | `1.0.0` | TinyTeX setup and PDF builds. |
| [`heph.github-vscode-theme`](./plugins/github-vscode-theme) | Theme | `1.0.0` | GitHub Primer Light Default, Dark Default, and Dark Dimmed color themes with paired automatic light/dark switching and xterm.js terminal palettes. |
| [`heph.pdf-preview`](./plugins/pdf-preview) | UI | `1.0.0` | Workspace PDF document viewer with text selection, zoom, pagination, in-document search, and chat excerpt attachment. |
| [`heph.web-preview`](./plugins/web-preview) | UI | `1.0.0` | Workspace HTML previewer and live web browser inspector with persistent desktop profiles and DOM element picking to chat. |

## Plugin Structure

Each plugin lives under `plugins/<name>/` and ships a versioned `heph-plugin.json` manifest conforming to the [Heph Plugin Manifest v1 Schema](https://raw.githubusercontent.com/heph-ie/heph-work/main/packages/plugin-sdk/schemas/heph-plugin.v1.schema.json).

- **Theme plugins (`kind: "theme"`)** are pure declarative JSON packages with zero JS execution and hot-apply immediately without restarting the Heph Work daemon.
- **UI / Host / MCP / Hybrid plugins** use `@heph/plugin-sdk` and mount cleanly onto Heph Work's host extension seams and browser UI slots.

## Converting a VS Code Theme

You can convert any standard VS Code color theme JSON into a Heph Work theme plugin with the included utility:

```bash
node tools/import-vscode-theme.mjs ./path/to/vscode-theme.json ./plugins/my-theme
```

## License

MIT
