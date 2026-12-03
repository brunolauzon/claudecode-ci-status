import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'ci-status',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 9 },
    view: {},
  },
} as const

const PASSED = {
  icon: '✓',
  label: 'passed',
  tone: 'success',
  where: 'build · main',
  url: 'https://github.com/o/r/actions/runs/1',
  live: null,
}

test('the band shows the stored run, on every surface', async ($, on) => {
  on('state.get', () => ({ value: { value: PASSED, version: 1 } }))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.find({ type: 'Text', text: /CI passed/ }))?.text).toBe('✓ CI passed')
    expect((await ui.find({ type: 'Text', text: /build · main/ }))?.text).toContain('main')
    await ui.unmount()
  }
})

test('the band adds a row for what is live, on every surface', async ($, on) => {
  const live = { text: 'live: abc1234, main is 3 commits ahead', tone: 'warning' }
  on('state.get', () => ({ value: { value: { ...PASSED, live }, version: 1 } }))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.find({ type: 'Text', text: /CI passed/ }))?.text).toBe('✓ CI passed')
    expect((await ui.find({ type: 'Text', text: /live: abc1234/ }))?.text).toBe(live.text)
    await ui.unmount()
  }
})

test('a view stored before the live row existed still draws', async ($, on) => {
  const { live: _live, ...old } = PASSED
  on('state.get', () => ({ value: { value: old, version: 1 } }))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: /CI passed/ }))?.text).toBe('✓ CI passed')
  expect(await ui.find({ type: 'Text', text: /live:/ })).toBeUndefined()
  await ui.unmount()
})

test('the band draws nothing before a run is known', async ($, on) => {
  on('state.get', () => ({ value: { value: null, version: 1 } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect(await ui.find({ type: 'Text', text: /CI/ })).toBeUndefined()
  await ui.unmount()
})
