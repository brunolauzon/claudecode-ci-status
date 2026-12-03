import { expect, test } from 'claude-code/testing'

import {
  describeLive,
  extractSha,
  isSafeBranch,
  parseCompare,
  parseConfig,
  shortSha,
} from './hooks/live'

const SHA = 'abc1234def5678abc1234def5678abc1234def56'

test('a commit is found in common JSON fields', () => {
  expect(extractSha(JSON.stringify({ commit: SHA }), null)).toBe(SHA)
  expect(extractSha(JSON.stringify({ sha: SHA }), null)).toBe(SHA)
  expect(extractSha(JSON.stringify({ git_sha: 'abc1234' }), null)).toBe('abc1234')
})

test('a commit is found one level down, or by the named field', () => {
  expect(extractSha(JSON.stringify({ build: { revision: SHA } }), null)).toBe(SHA)
  expect(extractSha(JSON.stringify({ app: { release: SHA } }), 'app.release')).toBe(SHA)
  expect(extractSha(JSON.stringify({ commit: SHA, app: { release: 'abc1234' } }), 'app.release')).toBe(
    'abc1234',
  )
})

test('a commit behind a prefix such as sha- is found, with or without a field', () => {
  const page = JSON.stringify({ status: 'ok', version: 'sha-abc12345' })

  expect(extractSha(page, null)).toBe('abc12345')
  expect(extractSha(page, 'version')).toBe('abc12345')
  expect(extractSha(JSON.stringify({ commit: 'git-abc1234' }), null)).toBe('abc1234')
  expect(extractSha(JSON.stringify({ commit: 'commit:abc1234' }), null)).toBe('abc1234')
  expect(extractSha(JSON.stringify({ rev: 'SHA_ABC1234' }), null)).toBe('ABC1234')
})

test('a version number is not taken for a commit', () => {
  expect(extractSha(JSON.stringify({ version: '1.2.3' }), null)).toBeNull()
  expect(extractSha(JSON.stringify({ version: 'sha-xyz' }), null)).toBeNull()
  expect(extractSha(JSON.stringify({ version: 'v1-abc1234' }), null)).toBeNull()
})

test('a commit is found in a plain-text page', () => {
  expect(extractSha(`${SHA}\n`, null)).toBe(SHA)
  expect(extractSha('ok build abc1234 healthy', null)).toBe('abc1234')
})

test('a page with no commit gives none', () => {
  expect(extractSha('ok', null)).toBeNull()
  expect(extractSha(JSON.stringify({ status: 'ok', uptime: 12 }), null)).toBeNull()
  expect(extractSha(JSON.stringify({ commit: 'not-a-sha' }), null)).toBeNull()
  expect(extractSha(JSON.stringify({ commit: SHA }), 'missing.field')).toBeNull()
})

test('a config needs a public https liveUrl', () => {
  const ok = parseConfig('{ "liveUrl": "https://example.com/health" }')
  expect(ok).toEqual({
    url: 'https://example.com/health',
    host: 'example.com',
    field: null,
    base: null,
  })

  for (const url of [
    'http://example.com/health',
    'https://localhost/health',
    'https://127.0.0.1/health',
    'https://192.168.1.5/health',
    'https://printer.local/health',
    'https://user:pw@example.com/health',
    'https://2130706433/health',
    'ftp://example.com',
  ]) {
    expect(parseConfig(JSON.stringify({ liveUrl: url }))).toEqual({
      problem: 'liveUrl must be a public https address',
    })
  }
})

test('a config can name the field and the branch', () => {
  const config = parseConfig(
    '{ "liveUrl": "https://example.com/health", "liveField": "app.release", "compareTo": "release/1.x" }',
  )
  expect(config).toEqual({
    url: 'https://example.com/health',
    host: 'example.com',
    field: 'app.release',
    base: 'release/1.x',
  })
})

test('a config without liveUrl, or a broken one, is told apart', () => {
  expect(parseConfig('{}')).toBeNull()
  expect(parseConfig('not json')).toEqual({ problem: 'ci-status.json is not valid JSON' })
  expect(parseConfig('[]')).toEqual({ problem: 'ci-status.json must be an object' })
  expect(parseConfig('{ "liveUrl": 5 }')).toEqual({ problem: 'liveUrl must be a string' })
  expect(parseConfig('{ "liveUrl": "https://example.com", "compareTo": "--exec" }')).toEqual({
    problem: 'compareTo is not a valid branch name',
  })
})

test('branch names that could change a request are refused', () => {
  expect(isSafeBranch('main')).toBe(true)
  expect(isSafeBranch('feature/login-2')).toBe(true)
  expect(isSafeBranch('-x')).toBe(false)
  expect(isSafeBranch('a..b')).toBe(false)
  expect(isSafeBranch('a b')).toBe(false)
  expect(isSafeBranch('')).toBe(false)
})

test('a compare answer is read, and a bad one is not', () => {
  expect(parseCompare('{ "status": "ahead", "ahead_by": 3, "behind_by": 0 }')).toEqual({
    status: 'ahead',
    ahead: 3,
    behind: 0,
  })
  expect(parseCompare('{ "message": "Not Found" }')).toBeNull()
  expect(parseCompare('nope')).toBeNull()
})

test('the live row says how far the branch is from what is live', () => {
  const at = (ahead: number, behind: number) =>
    describeLive(SHA, 'main', { status: 'x', ahead, behind })

  expect(shortSha(SHA)).toBe('abc1234')
  expect(at(0, 0)).toEqual({ text: 'live: abc1234, in sync with main', tone: 'success' })
  expect(at(3, 0)).toEqual({ text: 'live: abc1234, main is 3 commits ahead', tone: 'warning' })
  expect(at(1, 0).text).toBe('live: abc1234, main is 1 commit ahead')
  expect(at(0, 2).text).toBe('live: abc1234, live is 2 commits ahead of main')
  expect(at(4, 2).text).toBe('live: abc1234, diverged from main (main +4, live +2)')
})

test('the live row says so when the commit is unknown or the compare failed', () => {
  expect(describeLive(SHA, 'main', 'unknown')).toEqual({
    text: 'live: abc1234, not found on GitHub',
    tone: 'warning',
  })
  expect(describeLive(SHA, 'main', 'failed')).toEqual({
    text: 'live: abc1234, could not compare with main',
    tone: 'subtle',
  })
})
