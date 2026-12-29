---
title: Get Started
description: Get up and running with GraphCall in seconds.
---

Get up and running with GraphCall in seconds.

## 1. Install the CLI

No Node.js required — one command grabs the right build for your OS:

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/hossein-webdev/graphcall/main/install.sh | sh

# Windows (PowerShell)
irm https://raw.githubusercontent.com/hossein-webdev/graphcall/main/install.ps1 | iex
```

Already have Node? `npm i -g graphcall` works on any version. GraphCall bundles its own runtime — nothing to compile, no native build, works the same everywhere. The installer puts `graphcall` on your `PATH` but doesn't change your current shell — open a new terminal before the next step.

## 2. Wire up your agent(s)

```bash
graphcall install
```

Auto-detects and configures Claude Code, Cursor, Codex CLI, opencode, Hermes Agent, Gemini CLI, Antigravity IDE, Kiro, GitHub Copilot (VS Code, Copilot CLI, JetBrains IDEs), IBM Bob, Factory Droid, Windsurf, Qwen Code, DeepSeek Harness, Grok Build, Kimi Code, Qoder CLI, and Pi — wiring the GraphCall MCP server into each. This step connects your agents only; it does **not** index any code. (Shortcut: `npx graphcall` downloads and runs the installer in one go.)

## 3. Initialize each project

```bash
cd your-project
graphcall init
```

`graphcall init` creates the local `.graphcall/` directory and builds the full graph in the same step — one command, done. Your agent will use GraphCall tools automatically when a `.graphcall/` directory exists.

Next: build [Your First Graph](/graphcall/getting-started/your-first-graph/), or see the full [Installation](/graphcall/getting-started/installation/) options.
