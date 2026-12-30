# opencode-claude-usage

An [OpenCode](https://opencode.ai) V2 TUI plugin that shows your Claude subscription usage in the prompt footer:

```
… 42.1K (21%)  ctrl+x p commands  5h 37% (2h14m) wk 12% (4d3h)
```

- **5h**: utilization of the rolling 5-hour window, with the time until it resets.
- **wk**: utilization of the 7-day window, with the time until it resets.
- **No dollar amounts**: Your Claude plan is a subscription, so while a matching provider is selected the session cost and the subagent `sub` cost are hidden. The rest of OpenCode's footer is unchanged. OpenCode uses the same number elsewhere, so the cost in the session sidebar and next to subagents is hidden too. The amounts return when you select another provider. Set `hideCost` to `false` to always show them.
- The text is muted normally, turns to the warning colour at 70% or more, and to the error colour at 90% or more.
- It only appears when the selected model comes from the Claude Agent provider (`claude-agent`). With any other provider it is hidden and makes no network calls.

## Requirements

- OpenCode V2 (2.4.x).
- Logged in to a Claude subscription through Claude Code or the Claude Agent SDK. The plugin reuses that login:
  - macOS: the Keychain item `Claude Code-credentials`.
  - Otherwise: `$CLAUDE_CONFIG_DIR/.credentials.json`, or `~/.claude/.credentials.json` if that variable isn't set.

## Install

Plugins are configured in `~/.config/opencode/cli.json` (the TUI config, not `opencode.json`). OpenCode reloads plugins when that file changes. If it doesn't, run `/reload` or restart OpenCode.

### Option 1: from npm (recommended)

Add the package to `plugins`. OpenCode installs it from npm for you:

```json
{
  "plugins": ["@itzfaisal/opencode-claude-usage"]
}
```

To set options, use the object form:

```json
{
  "plugins": [
    {
      "package": "@itzfaisal/opencode-claude-usage",
      "options": { "intervalSeconds": 180, "showReset": true, "hideCost": true, "providers": ["claude-agent"] }
    }
  ]
}
```

Package page: <https://www.npmjs.com/package/@itzfaisal/opencode-claude-usage>

### Option 2: from source

1. Clone the repository somewhere permanent:

   ```sh
   git clone https://github.com/iTzFaisal/opencode-claude-usage.git
   ```

2. Add the absolute path of the clone to `plugins`:

   ```json
   {
     "plugins": [
       {
         "package": "/absolute/path/to/opencode-claude-usage",
         "options": { "intervalSeconds": 180, "showReset": true, "hideCost": true, "providers": ["claude-agent"] }
       }
     ]
   }
   ```

There's no build step. OpenCode loads `src/tui.tsx` directly through the `./tui` export in `package.json`. If you move the folder, update the path in `cli.json`.

### Uninstall

Remove the entry from `plugins` in `cli.json`.

## Options

| Option            | Default            | Description                                                       |
| ----------------- | ------------------ | ----------------------------------------------------------------- |
| `intervalSeconds` | `180`              | How often usage is refreshed while active. The minimum is 60.     |
| `showReset`       | `true`             | Show the time until each window resets.                           |
| `hideCost`        | `true`             | Hide OpenCode's dollar amounts while active.                      |
| `providers`       | `["claude-agent"]` | The provider IDs that make the footer visible.                    |

## Refreshing

The usage endpoint is rate limited, so the plugin is conservative:

- **One request for all windows.** The last result is shared through `~/.cache/opencode-claude-usage/usage.json` (or `$XDG_CACHE_HOME/opencode-claude-usage/`). Every OpenCode window shows it, and only one of them makes a request when it's due. The file holds usage numbers only, never your token.
- **When it refreshes:** when a matching provider's model is selected and the shared result is older than `intervalSeconds`, every `intervalSeconds` while it stays selected, and after each completed session run if the result is more than a minute old.
- **At most one request per minute**, across all windows. That includes `/claude-usage`.
- **Backs off after a 429.** It waits 5 minutes, then doubles the wait after each further 429, up to 30 minutes. A successful request resets this. The last numbers stay visible, marked `(stale)`.
- **`/claude-usage`** (also in the command palette as "Refresh Claude usage") refreshes if allowed and shows a toast with the current numbers, or with how long until it may retry.

## How it works

The plugin calls `GET https://api.anthropic.com/api/oauth/usage` with your OAuth access token and the header `anthropic-beta: oauth-2025-04-20`. It reads `five_hour` and `seven_day` from the response. **This endpoint is undocumented and may change or stop working without notice.** The token stays on your machine and is only sent to `api.anthropic.com`.

## Troubleshooting

- **Nothing shows:** check that the selected model's provider is listed in `providers`. Run `/plugins` to confirm the plugin loaded.
- **`Claude usage: no Claude login found`:** log in with Claude Code (`claude`, then `/login`).
- **`Claude usage: HTTP 401`:** the token has expired. Run Claude Code once to refresh it.
- **`Claude usage: rate limited, retry in 5m`** or **`(stale)`**: Anthropic is rate-limiting the usage endpoint. The plugin waits and retries on its own. Other tools that poll the same endpoint, such as status lines, share the limit. If it keeps happening, raise `intervalSeconds`.
- **Load errors:** look at the `role=cli` lines in `~/.local/share/opencode/log/opencode.log`.

## Development

```sh
npm install      # only needed for types
npx tsc -p .     # type-check (noEmit)
```

After editing `src/tui.tsx`, run `/reload` in OpenCode. The UI uses OpenTUI Solid JSX (`<box>`, `<text>`), not React.

To release a new version:

```sh
npx tsc -p .
npm version patch   # or minor / major; commits and tags
npm publish
git push --follow-tags
```

## License

MIT
