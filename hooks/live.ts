import type { Live } from '../types'

// Pure helpers for the "what is live" row: no engine calls, so tests reach them
// directly.

export type LiveConfig = {
  url: string
  host: string
  field: string | null
  base: string | null
}

export type Problem = { problem: string }

export type Compared = { status: string; ahead: number; behind: number }

export type CompareResult = Compared | 'unknown' | 'failed'

const SHA = /^[0-9a-f]{7,40}$/i
const SHA_IN_TEXT = /\b[0-9a-f]{7,40}\b/i
// Builds often tag the commit: "sha-abc1234", "git:abc1234".
const SHA_PREFIX = /^(?:sha|git|commit|rev)[-_:=]/i
const SHA_KEYS = [
  'commit',
  'sha',
  'git_sha',
  'gitSha',
  'commit_sha',
  'commitSha',
  'revision',
  'rev',
  'version',
]
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,99}$/
const HTTPS = /^https:\/\/([A-Za-z0-9.-]+)(?::\d{1,5})?(?:[/?#]\S*)?$/
// Public names only: a dotted name that ends in letters. No IP literals, no
// bare hostnames, no names a local network answers to.
const HOST = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i
const LOCAL_HOST = /\.(?:local|localhost|internal|lan|home|corp)$/i

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const shortSha = (sha: string): string => sha.slice(0, 7).toLowerCase()

export const isSafeBranch = (name: string): boolean =>
  BRANCH.test(name) && !name.includes('..')

// The project's own `.claude/ci-status.json`. `null`: nothing to check.
export function parseConfig(text: string): LiveConfig | Problem | null {
  let data: unknown

  try {
    data = JSON.parse(text)
  } catch {
    return { problem: 'ci-status.json is not valid JSON' }
  }

  if (!isRecord(data)) return { problem: 'ci-status.json must be an object' }

  const url = data['liveUrl']

  if (url === undefined) return null
  if (typeof url !== 'string') return { problem: 'liveUrl must be a string' }

  const host = HTTPS.exec(url)?.[1]?.toLowerCase()

  if (host === undefined || !HOST.test(host) || LOCAL_HOST.test(host)) {
    return { problem: 'liveUrl must be a public https address' }
  }

  const field = data['liveField']
  const base = data['compareTo']

  if (base !== undefined && (typeof base !== 'string' || !isSafeBranch(base))) {
    return { problem: 'compareTo is not a valid branch name' }
  }

  return {
    url,
    host,
    field: typeof field === 'string' && field !== '' ? field : null,
    base: typeof base === 'string' ? base : null,
  }
}

const asSha = (value: unknown): string | null => {
  if (typeof value !== 'string') return null

  const bare = value.trim().replace(SHA_PREFIX, '')

  return SHA.test(bare) ? bare : null
}

const pick = (data: Record<string, unknown>, path: string): string | null => {
  let at: unknown = data

  for (const key of path.split('.')) {
    if (!isRecord(at)) return null

    at = at[key]
  }

  return asSha(at)
}

const search = (data: Record<string, unknown>): string | null => {
  for (const key of SHA_KEYS) {
    const sha = asSha(data[key])

    if (sha !== null) return sha
  }

  for (const nested of Object.values(data)) {
    if (!isRecord(nested)) continue

    for (const key of SHA_KEYS) {
      const sha = asSha(nested[key])

      if (sha !== null) return sha
    }
  }

  return null
}

// A health page's commit: a JSON field (named by `field`, or a common name,
// at the top or one level down), or the first hex word of a plain-text page.
export function extractSha(text: string, field: string | null): string | null {
  const trimmed = text.trim()
  let data: unknown

  try {
    data = JSON.parse(trimmed)
  } catch {
    data = undefined
  }

  if (isRecord(data)) {
    return field === null ? search(data) : pick(data, field)
  }

  return field === null ? (SHA_IN_TEXT.exec(trimmed)?.[0] ?? null) : null
}

// GitHub's compare answer (`status`, `ahead_by`, `behind_by`).
export function parseCompare(text: string): Compared | null {
  let data: unknown

  try {
    data = JSON.parse(text)
  } catch {
    return null
  }

  if (!isRecord(data)) return null

  const { status, ahead_by: ahead, behind_by: behind } = data

  return typeof status === 'string' &&
    typeof ahead === 'number' &&
    typeof behind === 'number'
    ? { status, ahead, behind }
    : null
}

const commits = (count: number): string => `${count} commit${count === 1 ? '' : 's'}`

// `result` compares live (the base) with the branch tip (the head): `ahead` is
// how far the branch is past live, `behind` how far live is past the branch.
export function describeLive(sha: string, base: string, result: CompareResult): Live {
  const head = `live: ${shortSha(sha)}`

  if (result === 'unknown') {
    return { text: `${head}, not found on GitHub`, tone: 'warning' }
  }

  if (result === 'failed') {
    return { text: `${head}, could not compare with ${base}`, tone: 'subtle' }
  }

  if (result.ahead === 0 && result.behind === 0) {
    return { text: `${head}, in sync with ${base}`, tone: 'success' }
  }

  if (result.behind === 0) {
    return { text: `${head}, ${base} is ${commits(result.ahead)} ahead`, tone: 'warning' }
  }

  if (result.ahead === 0) {
    return {
      text: `${head}, live is ${commits(result.behind)} ahead of ${base}`,
      tone: 'warning',
    }
  }

  return {
    text: `${head}, diverged from ${base} (${base} +${result.ahead}, live +${result.behind})`,
    tone: 'warning',
  }
}
