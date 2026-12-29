# opencode-claude-usage

OpenCode V2 (2.4.x) **TUI plugin** that shows Claude subscription usage (5-hour and weekly %) in the prompt footer. The whole plugin is `src/tui.tsx`.

## How it runs
- There's no build step; the raw `.tsx` is what gets published. OpenCode loads `src/tui.tsx` directly through the `"./tui"` export in `package.json`, and it provides `@opencode/plugin/tui`, `solid-js` and `@opentui/*` at runtime. The local `node_modules` is only for type-checking.
- Published to npm as `@itzfaisal/opencode-claude-usage`. The user's `~/.config/opencode/cli.json` (not `opencode.json`) has one `plugins` entry whose `package` is either this folder's absolute path (local testing; edits reload automatically) or the npm name (edits have no effect until published). Check which before testing. OpenCode caches npm plugins under `~/.cache/opencode/npm/`.
- Options set in that entry: `intervalSeconds` (minimum 60), `showReset`, `hideCost` (default `true`), `providers` (default `["claude-agent"]`). If you rename an option, update that entry and the README.
- `cli.json` changes reload plugins automatically; otherwise use `/reload`. Look for load errors in `~/.local/share/opencode/log/opencode.log` (the `role=cli` lines, "plugin reconciliation completed ... plugins=N").

## Release
- `npx tsc -p .`, then `npm version patch|minor|major` (commits and tags), then `npm publish`, then `git push --follow-tags`. `publishConfig.access` is already `public`.
- Publishing requires 2FA: the user runs `npm publish --otp=<code>` or uses a granular token with 2FA bypass. Don't try to work around it.
- `"files"` limits the tarball to `src`, `README.md` and `LICENSE`. Check with `npm pack --dry-run`.

## Verify
- `npx tsc -p .` type-checks only (`noEmit`). There are no tests or linter.
- JSX is OpenTUI Solid (`jsxImportSource @opentui/solid`), not React or DOM. Use `<box>`/`<text>` and Solid primitives.
- The plugin API types are in `node_modules/@opencode/plugin/dist/tui/context.d.ts` (slots, `ui.model`, `data.*`, `keymap`, `theme`). Check them there rather than guessing.

## Gotchas
- The usage endpoint `GET https://api.anthropic.com/api/oauth/usage` (header `anthropic-beta: oauth-2025-04-20`) is undocumented and rate limited, and returns 429 with `retry-after: 0`. `refresh()` coordinates all OpenCode windows through `~/.cache/opencode-claude-usage/usage.json`: at most one request per minute in total, and an exponential backoff after 429 (5 to 30 minutes). Don't bypass these. Make no network calls while `isActive()` is false. Don't spoof Claude Code's User-Agent to dodge the 429; the user decided against it on Terms of Service grounds.
- Testing with `curl` against the endpoint uses up the same rate limit as the plugin. Don't do it casually.
- The token is read from the macOS Keychain item `Claude Code-credentials`, falling back to `$CLAUDE_CONFIG_DIR` or `~/.claude/.credentials.json`. Never log it or show it in the UI.
- Footer placement is deliberate: `append: "prompt.footer"` keeps the text at the right edge, so it doesn't shift when the built-in shell or background counts appear. The built-in `opencode.prompt.footer` draws counts, context, cost and the commands hint as one component, so you can't insert anything between them without disabling and reimplementing it. The user rejected that approach.
- `hideCost` wraps the host's shared `context.data.session.cost()` so it returns 0 while `isActive()`; the built-in footer then omits both dollar amounts. Don't replace the `prompt.footer` slot to hide them: that also removes the spinner, interrupt hint, counts, shortcut hints and other plugins' items. The claude, codex and token-pass usage plugins all wrap the same function, so cleanup must switch the wrapper off as well as unwrap it.
