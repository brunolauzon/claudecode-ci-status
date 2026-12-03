import { atom, read, update } from 'claude-code'
import type { Hook, Register } from 'claude-code'

import type { Live, Tone, View } from '../types'

import { describeLive, extractSha, isSafeBranch, parseCompare, parseConfig } from './live'
import type { CompareResult, LiveConfig } from './live'

type Dollar = Parameters<Hook<'session.start'>>[0]

type Run = {
  status: string
  conclusion: string
  workflowName: string
  displayTitle: string
  headBranch: string
  url: string
}

type ApiRun = {
  status: string
  conclusion: string | null
  name: string
  display_title: string
  head_branch: string
  html_url: string
}

type Found = { view: View | null; detail: string; isLive: boolean }

// How often the band re-reads, by source and by whether a run is in progress.
// The REST API allows 60 requests an hour without a sign-in, so it polls slower.
const IDLE_GH_MS = 60_000
const LIVE_GH_MS = 10_000
const IDLE_REST_MS = 180_000
const LIVE_REST_MS = 90_000
const GH_GAP_MS = 15_000
const REST_GAP_MS = 180_000
const AFTER_PUSH_MS = 5_000
const HTTP_TIMEOUT_MS = 15_000
// The live page is the project's own server: ask it at most this often.
const LIVE_GAP_MS = 30_000
const CONFIG_PATH = '.claude/ci-status.json'
const PUSHES = /\bgit\s+push\b|\bgh\s+(pr|workflow|run)\b/
const GITHUB_REMOTE = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\s*$/
const RUN_FIELDS = 'status,conclusion,workflowName,displayTitle,headBranch,url'

const QUEUED = new Set(['queued', 'waiting', 'pending', 'requested'])
const FAILED = new Set(['failure', 'timed_out', 'startup_failure'])

const viewAtom = atom({ plugin: 'ci-status', key: 'view' } as const, null)

// State lives at module level so the top-level helpers can reach it.
let timer: { cancel: () => void } | undefined
let detail = 'CI: not checked yet.'
let lastAt = 0
let isRest = false
let isLive = false
let isBusy = false
let liveFor = ''
let liveAt = 0
let liveCache: Live | null = null

const look = (run: Run): { icon: string; label: string; tone: Tone } => {
  if (run.status !== 'completed') {
    return QUEUED.has(run.status)
      ? { icon: '○', label: 'queued', tone: 'warning' }
      : { icon: '●', label: 'running', tone: 'warning' }
  }

  if (run.conclusion === 'success') return { icon: '✓', label: 'passed', tone: 'success' }
  if (FAILED.has(run.conclusion)) return { icon: '✗', label: 'failed', tone: 'error' }
  if (run.conclusion === 'cancelled') return { icon: '⊘', label: 'cancelled', tone: 'subtle' }
  if (run.conclusion === 'skipped') return { icon: '–', label: 'skipped', tone: 'subtle' }

  return { icon: '?', label: run.conclusion || run.status, tone: 'subtle' }
}

// Preferred source: the gh CLI (handles private repos through its own sign-in).
async function viaGh(
  $: Dollar,
  root: string,
  branch: string | undefined,
): Promise<Run | undefined> {
  const args = ['gh', 'run', 'list', '--limit', '1', '--json', RUN_FIELDS]
  const argv = branch === undefined ? args : [...args, '--branch', branch]
  const ran = await $.process.run(argv, { cwd: root, timeoutMs: HTTP_TIMEOUT_MS })

  if (ran.exitCode !== 0) {
    throw new Error(ran.stderr.trim().split('\n')[0] || 'gh failed')
  }

  return (JSON.parse(ran.stdout) as Run[])[0]
}

// Fallback: GitHub's public REST API (public repos only, 60 requests/hour).
async function viaRest(
  $: Dollar,
  owner: string,
  repo: string,
  branch: string | undefined,
): Promise<Run | undefined> {
  const query = branch === undefined ? '' : `&branch=${encodeURIComponent(branch)}`
  const url = `https://api.github.com/repos/${owner}/${repo}/actions/runs?per_page=1${query}`
  const res = await $.http.fetch(url, {
    headers: { Accept: 'application/vnd.github+json' },
    timeoutMs: HTTP_TIMEOUT_MS,
  })

  if (!res.ok) {
    throw new Error(`GitHub API ${res.status}; install gh and run: gh auth login`)
  }

  const first = (JSON.parse(res.text) as { workflow_runs: ApiRun[] }).workflow_runs[0]

  return first === undefined
    ? undefined
    : {
        status: first.status,
        conclusion: first.conclusion ?? '',
        workflowName: first.name,
        displayTitle: first.display_title,
        headBranch: first.head_branch,
        url: first.html_url,
      }
}

async function fetchRun(
  $: Dollar,
  root: string,
  owner: string,
  repo: string,
  branch: string | undefined,
): Promise<Run | undefined> {
  try {
    const run = await viaGh($, root, branch)
    isRest = false

    return run
  } catch {
    isRest = true

    return viaRest($, owner, repo, branch)
  }
}

// The branch live is compared with: the config's, else origin's default.
async function baseBranch($: Dollar, root: string, config: LiveConfig): Promise<string> {
  if (config.base !== null) return config.base

  const ref = await $.process.run(['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
    cwd: root,
  })
  const name = ref.exitCode === 0 ? ref.stdout.trim().replace(/^origin\//, '') : ''

  return isSafeBranch(name) ? name : 'main'
}

// How far the branch tip is from the commit that is live, by GitHub's compare.
async function compareLive(
  $: Dollar,
  root: string,
  owner: string,
  repo: string,
  sha: string,
  base: string,
): Promise<CompareResult> {
  const path = `repos/${owner}/${repo}/compare/${sha}...${base}`

  if (!isRest) {
    const ran = await $.process
      .run(['gh', 'api', path], { cwd: root, timeoutMs: HTTP_TIMEOUT_MS })
      .catch(() => undefined)

    if (ran?.exitCode === 0) return parseCompare(ran.stdout) ?? 'failed'
    if (ran !== undefined && /404|Not Found/i.test(ran.stderr)) return 'unknown'
  }

  const res = await $.http.fetch(`https://api.github.com/${path}`, {
    headers: { Accept: 'application/vnd.github+json' },
    timeoutMs: HTTP_TIMEOUT_MS,
  })

  if (res.status === 404) return 'unknown'

  return res.ok ? (parseCompare(res.text) ?? 'failed') : 'failed'
}

async function readLive(
  $: Dollar,
  root: string,
  owner: string,
  repo: string,
  config: LiveConfig,
): Promise<Live> {
  try {
    const res = await $.http.fetch(config.url, {
      headers: { Accept: 'application/json, text/plain' },
      timeoutMs: HTTP_TIMEOUT_MS,
    })

    if (!res.ok) return { text: `live: ${config.host} answered ${res.status}`, tone: 'warning' }

    const sha = extractSha(res.text, config.field)

    if (sha === null) return { text: `live: no commit found at ${config.host}`, tone: 'warning' }

    const base = await baseBranch($, root, config)

    return describeLive(sha, base, await compareLive($, root, owner, repo, sha, base))
  } catch {
    return { text: `live: ${config.host} is unreachable`, tone: 'warning' }
  }
}

// The "what is live" row: only for a project that has a .claude/ci-status.json
// with a liveUrl. The server is asked at most every LIVE_GAP_MS.
async function checkLive(
  $: Dollar,
  root: string,
  owner: string,
  repo: string,
): Promise<Live | null> {
  let text: string

  try {
    text = await $.fs.read(`${root}/${CONFIG_PATH}`)
  } catch {
    return null
  }

  const config = parseConfig(text)

  if (config === null) return null
  if ('problem' in config) return { text: `live: ${config.problem}`, tone: 'warning' }

  const now = await $.clock.now()

  if (liveCache !== null && liveFor === root && now - liveAt < LIVE_GAP_MS) return liveCache

  liveFor = root
  liveAt = now
  liveCache = await readLive($, root, owner, repo, config)

  return liveCache
}

async function lookup($: Dollar): Promise<Found> {
  const cwd = await $.session.cwd()
  const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd })

  if (top.exitCode !== 0) {
    return { view: null, detail: 'CI: this folder is not a git project.', isLive: false }
  }

  const root = top.stdout.trim()
  const remote = await $.process.run(['git', 'remote', 'get-url', 'origin'], { cwd: root })
  const parsed = remote.exitCode === 0 ? GITHUB_REMOTE.exec(remote.stdout) : null

  if (parsed === null) {
    return { view: null, detail: 'CI: no GitHub remote named origin.', isLive: false }
  }

  const owner = parsed[1] ?? ''
  const repo = parsed[2] ?? ''
  const workflows = await $.process.run(['ls', '.github/workflows'], { cwd: root })

  if (workflows.exitCode !== 0 || workflows.stdout.trim() === '') {
    return { view: null, detail: 'CI: no workflows in .github/workflows.', isLive: false }
  }

  const head = await $.process.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root })
  const branch = head.exitCode === 0 ? head.stdout.trim() : undefined
  const isBranch = branch !== undefined && branch !== 'HEAD'
  const onBranch = isBranch ? await fetchRun($, root, owner, repo, branch) : undefined
  const run = onBranch ?? (await fetchRun($, root, owner, repo, undefined))
  const live = await checkLive($, root, owner, repo)
  const liveLine = live === null ? [] : [live.text]

  if (run === undefined) {
    return {
      view: {
        icon: '○',
        label: 'no runs yet',
        tone: 'subtle',
        where: `${owner}/${repo}`,
        url: null,
        live,
      },
      detail: ['CI: workflows exist but have not run yet.', ...liveLine].join('\n'),
      isLive: false,
    }
  }

  const shown = look(run)

  return {
    view: {
      ...shown,
      where: `${run.workflowName} · ${run.headBranch}`,
      url: run.url,
      live,
    },
    detail: [
      `CI ${shown.icon} ${shown.label}`,
      `Workflow: ${run.workflowName}`,
      `Branch:   ${run.headBranch}`,
      `Run:      ${run.displayTitle}`,
      `Link:     ${run.url}`,
      ...liveLine,
    ].join('\n'),
    isLive: run.status !== 'completed',
  }
}

async function refresh($: Dollar, isForced: boolean): Promise<void> {
  const now = await $.clock.now()

  const gap = isRest ? REST_GAP_MS : GH_GAP_MS

  if (isBusy || (!isForced && now - lastAt < gap)) return

  isBusy = true
  lastAt = now

  try {
    const found = await lookup($)
    detail = found.detail
    isLive = found.isLive
    await update($, viewAtom, () => found.view)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    detail = `CI: could not read runs (${reason}).`
    isLive = false
    await update($, viewAtom, () => ({
      icon: '?',
      label: 'unavailable',
      tone: 'warning' as const,
      where: 'run /ci for details',
      url: null,
      live: null,
    }))
  } finally {
    isBusy = false
  }
}

const nextDelay = (): number => {
  if (isLive) return isRest ? LIVE_REST_MS : LIVE_GH_MS

  return isRest ? IDLE_REST_MS : IDLE_GH_MS
}

// One loop: read, then wait as long as the last read says (fast while a run is
// in progress, slow otherwise). Scheduling again replaces the pending wait.
function schedule($: Dollar, ms: number): void {
  timer?.cancel()
  timer = $.clock.after(ms, () => {
    void tick($)
  })
}

async function tick($: Dollar): Promise<void> {
  try {
    await refresh($, true)
  } finally {
    schedule($, nextDelay())
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'ci',
      description: 'Show the latest GitHub Actions run for this project',
    })
    schedule($, 0)

    return next(e)
  })

  // A push or a gh command may start a run: look again in a few seconds.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)

    if (PUSHES.test(e.command)) {
      schedule($, AFTER_PUSH_MS)
    }

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    void refresh($, false)

    return next(e)
  })

  on('command.run', { command: 'ci' }, async $ => {
    liveAt = 0
    await refresh($, true)

    return { text: detail }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const view = await read($, viewAtom)

    if (e.props.hasSurvey || view === null) {
      return next(e)
    }

    const { Box, Link, Text } = $.ui.resolve(e)
    // A view stored by an earlier version has no `live`.
    const live = view.live ?? null

    const row = (
      <Box>
        <Text color={view.tone} weight="bold">
          {`${view.icon} CI ${view.label}`}
        </Text>
        <Text dimColor>{` · ${view.where}  `}</Text>
        {view.url === null ? (
          <Text dimColor> </Text>
        ) : (
          <Link href={view.url} label="open run" />
        )}
      </Box>
    )

    if (live === null) {
      return row
    }

    return (
      <Box flexDirection="column">
        {row}
        <Box>
          <Text color={live.tone}>{live.text}</Text>
        </Box>
      </Box>
    )
  })
}
