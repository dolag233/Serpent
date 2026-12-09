# Developer Docs

For people who want to build Serpent locally or become contributors: setup, architecture, testing, packaging, and how to participate.

Developer documentation is split into two parts.

## Part 1: Software development

For developers working on Serpent itself: architecture, building from source, testing.

- [Setup](setup.md) — dependencies, first build, development environment
- [Build & packaging](build-packaging.md) — package / make / release pipeline / signing
- [Architecture](architecture.md) — process model, directory layout, key design
- [Testing](testing.md) — test layers and how to run them
- [Adding media format support](media-format-support.md) — registry, import, preview, filters, protocols, and acceptance
- [Branches and workflow](workflow.md) — branching strategy and contribution workflow
- [Contributing guide](contributing.en.md) — open source collaboration, Pull Requests, and code gate requirements
- [Glossary](../glossary.md) — core domain terminology
- [Contributors](https://github.com/dolag233/Serpent/blob/main/CONTRIBUTORS.md) — contributions accepted and merged into the project

## Part 2: Extension development

For developers writing plugins, scripts or MCP adapters. **No software-architecture knowledge required** — go straight to the [extension author manual](../manual/README.md):

- [Plugin development guide](../manual/plugins/development.md) + [best practices](../manual/plugins/best-practices.md) + [API reference](../manual/plugins/api-reference.md)
- [Plugin distribution and updates](../manual/plugins/distribution-and-updates.md)
- Official plugin reference implementations:
  - [Serpent-Plugin-Renamer](https://github.com/dolag233/Serpent-Plugin-Renamer) — Unrestricted mode (`unrestricted`), batch asset renaming and real-time diff preview built on standard host dialogs and list controls
  - [Serpent-Plugin-MediaConverter](https://github.com/dolag233/Serpent-Plugin-MediaConverter) — Media transcoding and compression extension demonstrating multi-profile media plans, background job queue lifecycle, and universal package distribution (`any`)
  - [Serpent-Plugin-ImageUpscaler](https://github.com/dolag233/Serpent-Plugin-ImageUpscaler) — Unrestricted mode (`unrestricted`), external AI inference binary orchestration, platform-specific packaging (`darwin-arm64` / `win32-x64`), and chunked content streaming
  - [Serpent-Plugin-SerpentBoard](https://github.com/dolag233/Serpent-Plugin-SerpentBoard) — Unrestricted mode (`unrestricted`), infinite moodboard & annotation plugin demonstrating sidebar views, custom format viewers (`.serpboard`), format filters, and thumbnail providers
- [Script development guide](../manual/scripts/development.md) + [API reference](../manual/scripts/api-reference.md)
- [MCP development guide](../manual/mcp/development.md) + [API reference](../manual/mcp/api-reference.md)

End users: see [Using plugins](../user-guide/plugins.md), [Browser extension](../user-guide/browser-extension.md), and [Automation](../user-guide/automation.md).
