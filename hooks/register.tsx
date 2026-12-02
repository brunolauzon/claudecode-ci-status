import { atom, read, update } from 'claude-code'
import type { Hook, Register } from 'claude-code'

import type { Tone, View } from '../types'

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

  if (run === undefined) {
    return {
      view: { icon: '○', label: 'no runs yet', tone: 'subtle', where: `${owner}/${repo}`, url: null },
      detail: 'CI: workflows exist but have not run yet.',
      isLive: false,
    }
  }

  const shown = look(run)

  return {
    view: {
      ...shown,
      where: `${run.workflowName} · ${run.headBranch}`,
      url: run.url,
    },
    detail: [
      `CI ${shown.icon} ${shown.label}`,
      `Workflow: ${run.workflowName}`,
      `Branch:   ${run.headBranch}`,
      `Run:      ${run.displayTitle}`,
      `Link:     ${run.url}`,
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
    await refresh($, true)

    return { text: detail }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const view = await read($, viewAtom)

    if (e.props.hasSurvey || view === null) {
      return next(e)
    }

    const { Box, Link, Text } = $.ui.resolve(e)

    return (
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
  })
}
