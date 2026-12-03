import { expect, test } from 'claude-code/testing'

const SHA = 'abc1234def5678abc1234def5678abc1234def56'

const RUN = [
  {
    status: 'completed',
    conclusion: 'success',
    workflowName: 'test',
    displayTitle: 'Add a thing',
    headBranch: 'main',
    url: 'https://github.com/o/r/actions/runs/1',
  },
]

const done = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

// Stands in for the host: the project is a GitHub repo with workflows, and the
// answers below are what git and gh would print.
const host = (
  on: Parameters<Parameters<typeof test>[1]>[1],
  config: string | null,
  health: string,
  compare: string,
  fetched = { count: 0 },
) => {
  on('session.cwd', () => ({ value: '/proj' }))
  on('clock.now', () => ({ value: 1_000_000 }))
  on('fs.read', () => (config === null ? { deny: 'missing' } : { value: config }))
  on('http.fetch', () => {
    fetched.count += 1

    return { value: { status: 200, ok: true, headers: {}, text: health } }
  })
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')

    if (line === 'git rev-parse --show-toplevel') return done('/proj\n')
    if (line === 'git remote get-url origin') return done('https://github.com/o/r.git\n')
    if (line === 'ls .github/workflows') return done('test.yml\n')
    if (line === 'git rev-parse --abbrev-ref HEAD') return done('main\n')
    if (line === 'git symbolic-ref --short refs/remotes/origin/HEAD') return done('origin/main\n')
    if (line.startsWith('gh run list')) return done(JSON.stringify(RUN))
    if (line === `gh api repos/o/r/compare/${SHA}...main`) return done(compare)

    return done('', 1)
  })
}

test('/ci shows what is live next to the latest run', async ($, on) => {
  host(
    on,
    '{ "liveUrl": "https://example.com/health" }',
    JSON.stringify({ commit: SHA }),
    JSON.stringify({ status: 'ahead', ahead_by: 3, behind_by: 0 }),
  )

  const { text } = await $.command.run({ command: 'ci' })

  expect(text).toContain('CI ✓ passed')
  expect(text).toContain('live: abc1234, main is 3 commits ahead')
})

test('/ci says in sync when live is the tip of the branch', async ($, on) => {
  host(
    on,
    '{ "liveUrl": "https://example.com/health", "liveField": "build.sha" }',
    JSON.stringify({ build: { sha: SHA } }),
    JSON.stringify({ status: 'identical', ahead_by: 0, behind_by: 0 }),
  )

  const { text } = await $.command.run({ command: 'ci' })

  expect(text).toContain('live: abc1234, in sync with main')
})

test('/ci has no live line without a config file', async ($, on) => {
  host(on, null, '', '')

  const { text } = await $.command.run({ command: 'ci' })

  expect(text).toContain('CI ✓ passed')
  expect(text).not.toContain('live:')
})

test('/ci tells a bad config instead of calling the server', async ($, on) => {
  const fetched = { count: 0 }
  host(on, '{ "liveUrl": "http://localhost:3000/health" }', '', '', fetched)

  const { text } = await $.command.run({ command: 'ci' })

  expect(text).toContain('live: liveUrl must be a public https address')
  expect(fetched.count).toBe(0)
})
