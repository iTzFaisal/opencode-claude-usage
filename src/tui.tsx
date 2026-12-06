/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createSignal } from "solid-js"
import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

type Window = { utilization: number | null; resets_at: string | null }
type Usage = { five_hour?: Window | null; seven_day?: Window | null }

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage"

// Reads the Claude subscription OAuth token that Claude Code / the Claude Agent SDK stores.
// macOS: login keychain item "Claude Code-credentials". Linux/Windows: ~/.claude/.credentials.json.
async function readToken(): Promise<string | undefined> {
  const parse = (raw: string) => {
    try {
      return JSON.parse(raw)?.claudeAiOauth?.accessToken as string | undefined
    } catch {
      return undefined
    }
  }
  if (process.platform === "darwin") {
    const raw = await new Promise<string>((resolve) =>
      execFile("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"], (err, out) =>
        resolve(err ? "" : out.trim()),
      ),
    )
    const token = parse(raw)
    if (token) return token
  }
  const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")
  return readFile(join(dir, ".credentials.json"), "utf8").then(parse, () => undefined)
}

async function fetchUsage(): Promise<Usage> {
  const token = await readToken()
  if (!token) throw new Error("no Claude login found")
  const res = await fetch(USAGE_URL, {
    headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as Usage
}

function untilReset(iso: string | null | undefined): string {
  if (!iso) return ""
  const ms = new Date(iso).getTime() - Date.now()
  if (!(ms > 0)) return ""
  const m = Math.round(ms / 60000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h${m % 60 ? `${m % 60}m` : ""}`
  return `${Math.floor(h / 24)}d${h % 24 ? `${h % 24}h` : ""}`
}

export default Plugin.define({
  id: "claude-usage",
  setup(context) {
    const opts = context.options ?? {}
    const intervalMs = Math.max(60, Number(opts.intervalSeconds ?? 180)) * 1000
    const showReset = opts.showReset !== false

    const [usage, setUsage] = createSignal<Usage>()
    const [error, setError] = createSignal<string>()
    let last = 0
    let inflight = false

    const refresh = async (force = false) => {
      // The endpoint is rate limited: never hit it more than once every 30s.
      if (inflight || (!force && Date.now() - last < 30_000)) return
      inflight = true
      last = Date.now()
      try {
        setUsage(await fetchUsage())
        setError(undefined)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        inflight = false
      }
    }

    refresh(true)
    const timer = setInterval(() => refresh(true), intervalMs)
    const stopEvents = context.data.on("session.execution.succeeded", () => refresh())

    const color = (pct: number | null | undefined) =>
      pct == null
        ? context.theme.text.muted
        : pct >= 90
          ? context.theme.text.feedback.error.base
          : pct >= 70
            ? context.theme.text.feedback.warning.base
            : context.theme.text.muted

    const Part = (props: { label: string; win: () => Window | null | undefined }) => {
      const pct = () => props.win()?.utilization
      const reset = () => (showReset ? untilReset(props.win()?.resets_at) : "")
      return (
        <text fg={color(pct())}>
          {props.label} {pct() == null ? "–" : `${Math.round(pct()!)}%`}
          {reset() ? ` (${reset()})` : ""}
        </text>
      )
    }

    const Status = () => (
      <box flexDirection="row" gap={1}>
        {error() && !usage() ? (
          <text fg={context.theme.text.muted}>Claude usage: {error()}</text>
        ) : (
          <>
            <Part label="5h" win={() => usage()?.five_hour} />
            <Part label="wk" win={() => usage()?.seven_day} />
          </>
        )}
      </box>
    )

    const slot = context.ui.slot({ append: "prompt.footer.status", render: () => <Status /> })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "claude-usage.refresh",
          title: "Refresh Claude usage",
          group: "Claude usage",
          palette: true,
          slash: { name: "usage" },
          run: async () => {
            await refresh(true)
            const u = usage()
            context.ui.toast.show({
              title: "Claude usage",
              message: error()
                ? `Error: ${error()}`
                : `5h: ${u?.five_hour?.utilization ?? "–"}% · week: ${u?.seven_day?.utilization ?? "–"}%`,
            })
          },
        },
      ],
    }))

    return () => {
      clearInterval(timer)
      stopEvents()
      if (typeof slot === "function") slot()
    }
  },
})
