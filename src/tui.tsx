/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { Show, createEffect, createSignal } from "solid-js"
import { execFile } from "node:child_process"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

type Window = { utilization: number | null; resets_at: string | null }
type Usage = { five_hour?: Window | null; seven_day?: Window | null }

// Shared by every OpenCode window, so only one of them calls the endpoint per interval.
// Never contains the token.
type Cache = {
  usage?: Usage
  fetchedAt?: number // last successful fetch
  attemptAt?: number // last attempt (or claim to be fetching), success or not
  error?: string // error from the last attempt, cleared on success
  blockedUntil?: number // no requests before this time (after a 429)
  backoffMs?: number // current 429 backoff
}

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
const MIN_GAP_MS = 60_000 // never more than one request per minute across all windows
const BACKOFF_MIN_MS = 5 * 60_000
const BACKOFF_MAX_MS = 30 * 60_000
const CACHE_FILE = join(
  process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"),
  "opencode-claude-usage",
  "usage.json",
)

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number,
  ) {
    super(status === 429 ? "rate limited" : `HTTP ${status}`)
  }
}

async function readCache(): Promise<Cache> {
  try {
    return JSON.parse(await readFile(CACHE_FILE, "utf8")) as Cache
  } catch {
    return {}
  }
}

async function writeCache(cache: Cache) {
  try {
    await mkdir(join(CACHE_FILE, ".."), { recursive: true })
    const tmp = `${CACHE_FILE}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(cache))
    await rename(tmp, CACHE_FILE)
  } catch {
    // Cache is an optimisation; ignore write failures.
  }
}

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
  if (!res.ok) {
    const retryAfter = Number(res.headers.get("retry-after"))
    throw new HttpError(res.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0)
  }
  return (await res.json()) as Usage
}

function untilReset(iso: string | null | undefined, now: number): string {
  if (!iso) return ""
  return duration(new Date(iso).getTime() - now)
}

function duration(ms: number): string {
  if (!(ms > 0)) return ""
  const m = Math.max(1, Math.round(ms / 60000))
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
    const hideCost = opts.hideCost !== false
    const providers: string[] = Array.isArray(opts.providers) ? opts.providers.map(String) : ["claude-agent"]

    // Only active while the prompt's selected model comes from a Claude Agent provider. Reactive.
    const isActive = () => {
      const id = context.ui.model.current()?.providerID
      return id !== undefined && providers.includes(id)
    }

    // OpenCode has no setting to hide the dollar amounts in its built-in footer. Both of them (session
    // cost and subagent "sub" cost) come from `data.session.cost()` and are omitted when it returns 0,
    // so report 0 while active and leave the rest of the footer untouched. `isActive()` is reactive, so
    // the amounts come back when another provider is selected. This wraps an object shared with the
    // host, which is not a documented extension point: if it stops working, the amounts just reappear.
    const session = context.data.session as { cost: (sessionID: string) => number }
    const originalCost = session.cost
    let masking = hideCost
    const maskedCost = (sessionID: string) => (masking && isActive() ? 0 : originalCost(sessionID))
    if (hideCost) {
      try {
        session.cost = maskedCost
      } catch {
        // Read-only in this OpenCode version: keep showing the amounts.
      }
    }

    const [usage, setUsage] = createSignal<Usage>()
    const [error, setError] = createSignal<string>()
    const [blockedUntil, setBlockedUntil] = createSignal(0)
    const [now, setNow] = createSignal(Date.now()) // ticks every minute so countdowns update
    let inflight = false

    const adopt = (c: Cache) => {
      if (c.usage) setUsage(c.usage)
      setError(c.error)
      setBlockedUntil(c.blockedUntil ?? 0)
      setNow(Date.now())
    }

    // Reads the shared cache and only calls the endpoint when the cached result is older than
    // `maxAgeMs`, no other window has tried within the last minute, and we are not backing off
    // after a 429. Returns false if it was skipped because of a 429 backoff.
    const refresh = async (maxAgeMs: number): Promise<boolean> => {
      if (inflight) return true
      inflight = true
      try {
        const t = Date.now()
        const cache = await readCache()
        adopt(cache)
        if ((cache.blockedUntil ?? 0) > t) return false
        if (t - (cache.fetchedAt ?? 0) < maxAgeMs) return true
        if (t - (cache.attemptAt ?? 0) < MIN_GAP_MS) return true

        // Claim the slot before fetching so other windows don't fetch at the same time.
        await writeCache({ ...cache, attemptAt: t })
        try {
          const fresh = await fetchUsage()
          const next: Cache = { usage: fresh, fetchedAt: Date.now(), attemptAt: t }
          await writeCache(next)
          adopt(next)
        } catch (e) {
          const next: Cache = { ...cache, attemptAt: t, error: e instanceof Error ? e.message : String(e) }
          if (e instanceof HttpError && e.status === 429) {
            const backoff = Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, (cache.backoffMs ?? 0) * 2))
            next.backoffMs = backoff
            next.blockedUntil = Date.now() + Math.max(backoff, e.retryAfterMs)
          }
          await writeCache(next)
          adopt(next)
        }
        return true
      } finally {
        inflight = false
      }
    }

    // Show the last known numbers right away (from any window), without a request.
    void readCache().then(adopt)

    // No network calls at all while another provider is selected. Ticking every minute lets
    // this window pick up results fetched by other windows; requests still happen at most
    // once per `intervalMs`.
    const timer = setInterval(() => {
      setNow(Date.now())
      if (isActive()) refresh(intervalMs)
    }, MIN_GAP_MS)
    const stopEvents = context.data.on("session.execution.succeeded", () => isActive() && refresh(MIN_GAP_MS))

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
      const reset = () => (showReset ? untilReset(props.win()?.resets_at, now()) : "")
      return (
        <text fg={color(pct())}>
          {props.label} {pct() == null ? "–" : `${Math.round(pct()!)}%`}
          {reset() ? ` (${reset()})` : ""}
        </text>
      )
    }

    const errorText = () => {
      const wait = duration(blockedUntil() - now())
      return error() === "rate limited" && wait ? `rate limited, retry in ${wait}` : error()
    }

    const Status = () => {
      // Fetch as soon as a Claude Agent model gets selected (subject to the shared limits).
      createEffect(() => {
        if (isActive()) refresh(intervalMs)
      })
      return (
        <Show when={isActive()}>
          <box flexDirection="row" gap={1} flexShrink={0}>
            {error() && !usage() ? (
              <text fg={context.theme.text.muted}>Claude usage: {errorText()}</text>
            ) : (
              <>
                <Part label="5h" win={() => usage()?.five_hour} />
                <Part label="wk" win={() => usage()?.seven_day} />
                {/* Last request failed: the numbers shown are from an earlier fetch. */}
                <Show when={error()}>
                  <text fg={context.theme.text.muted}>(stale)</text>
                </Show>
              </>
            )}
          </box>
        </Show>
      )
    }

    // Appended to "prompt.footer" (not ".status") so it is the last item on the footer row:
    // the built-in scripts/subagents/shells counts and context info render to its left,
    // and this text stays anchored at the right edge instead of shifting as they appear.
    const slot = context.ui.slot({ append: "prompt.footer", render: () => <Status /> })

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "claude-usage.refresh",
          title: "Refresh Claude usage",
          group: "Claude usage",
          palette: true,
          slash: { name: "claude-usage" },
          run: async () => {
            // Manual refresh still honours the shared one-per-minute limit and any 429 backoff.
            const ran = await refresh(MIN_GAP_MS)
            const u = usage()
            const numbers = `5h: ${u?.five_hour?.utilization ?? "–"}% · week: ${u?.seven_day?.utilization ?? "–"}%`
            context.ui.toast.show({
              title: "Claude usage",
              message: !ran
                ? `Rate limited, retrying in ${duration(blockedUntil() - Date.now()) || "a moment"}. Last: ${numbers}`
                : error()
                  ? `Error: ${errorText()}${u ? `. Last: ${numbers}` : ""}`
                  : numbers,
            })
          },
        },
      ],
    }))

    return () => {
      clearInterval(timer)
      stopEvents()
      if (typeof slot === "function") slot()
      // Another plugin may have wrapped our function since, so switch it off even if we can't unwrap it.
      masking = false
      if (session.cost === maskedCost) session.cost = originalCost
    }
  },
})
