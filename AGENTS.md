# opencode-claude-usage

OpenCode V2 (2.4.x) **TUI plugin** that shows Claude subscription usage (5-hour and weekly %) in the prompt footer. The whole plugin is `src/tui.tsx`.

## How it runs
- There's no build step. OpenCode loads `src/tui.tsx` directly through the `"./tui"` export in `package.json`, and it provides `@opencode/plugin/tui`, `solid-js` and `@opentui/*` at runtime. The local `node_modules` is only for type-checking.
- It's installed as a local-path entry under `plugins` in `~/.config/opencode/cli.json`, not `opencode.json`. Options set there: `intervalSeconds` (minimum 60), `showReset`, `providers` (default `["claude-agent"]`). If you rename an option, update that entry too.
- To pick up edits, use `/reload` in OpenCode or restart it. Look for load errors in `~/.local/share/opencode/log/opencode.log` (the `role=cli` lines).

## Verify
- `npx tsc -p .` type-checks only (`noEmit`). There are no tests or linter.
- JSX is OpenTUI Solid (`jsxImportSource @opentui/solid`), not React or DOM. Use `<box>`/`<text>` and Solid primitives.
- The plugin API types are in `node_modules/@opencode/plugin/dist/tui/context.d.ts` (slots, `ui.model`, `data.*`, `keymap`, `theme`). Check them there rather than guessing.

## Gotchas
- The usage endpoint `GET https://api.anthropic.com/api/oauth/usage` (header `anthropic-beta: oauth-2025-04-20`) is undocumented and rate limited. Keep the 30-second throttle in `refresh()`, and make no network calls while `isActive()` is false.
- The token is read from the macOS Keychain item `Claude Code-credentials`, falling back to `$CLAUDE_CONFIG_DIR` or `~/.claude/.credentials.json`. Never log it or show it in the UI.
- Footer placement is deliberate: `append: "prompt.footer"` keeps the text at the right edge, so it doesn't shift when the built-in shell or background counts appear. The built-in `opencode.prompt.footer` draws counts, context, cost and the commands hint as one component, so you can't insert anything between them without disabling and reimplementing it. The user rejected that approach.
