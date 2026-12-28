import { expect, mock, test } from 'claude-code/testing'

import { clean, judge, toPrs } from './github'
import type { RawPr } from './github'

const raw = (id: string, over: Partial<RawPr> & { checks?: string } = {}): RawPr => {
  const { checks, ...rest } = over
  return {
    id, number: 1, title: `Title ${id}`, url: `https://github.com/acme/app/pull/${id}`,
    isDraft: false, updatedAt: '2026-12-01T00:00:00Z', mergeable: 'MERGEABLE',
    reviewDecision: 'REVIEW_REQUIRED', author: { login: 'me' },
    repository: { nameWithOwner: 'acme/app' }, latestOpinionatedReviews: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks } : null } }] },
    ...rest,
  }
}
const out = (data: unknown, exitCode = 0, stderr = '') => ({
  value: {
    exitCode, stderr, stdout: data ? JSON.stringify({ data }) : '',
    isStdoutTruncated: false, isStderrTruncated: false,
  },
})
const lists = (mine: RawPr[], review: RawPr[] = [], direct: string[] = []) => ({
  mine: { issueCount: mine.length, nodes: mine },
  review: { issueCount: review.length, nodes: review },
  direct: { nodes: direct.map(id => ({ id })) },
})
const PANE = {
  plugin: 'prs', component: 'Pane', requestId: 'prs', surface: 'terminal',
  props: {
    title: 'Pull requests', isFocused: true, bodyColumns: 100, placement: 'inline',
    scroll: { offset: 0, bodyRows: 26 }, view: {},
  },
} as const

test('judges whose move it is', () => {
  expect(judge(raw('1')).reason).toBe('waiting for review')
  expect(judge(raw('1', { isDraft: true, checks: 'FAILURE' })).group).toBe('draft')
  expect(judge(raw('1', { checks: 'FAILURE', mergeable: 'CONFLICTING' })).reason).toBe('checks failing, merge conflicts')
  expect(judge(raw('1', { reviewDecision: 'APPROVED', checks: 'SUCCESS' })).group).toBe('you')
  expect(judge(raw('1', { reviewDecision: 'APPROVED', checks: 'PENDING' })).group).toBe('waiting')
  expect(judge(raw('1', { reviewDecision: null, latestOpinionatedReviews: { nodes: [{ state: 'CHANGES_REQUESTED' }] } })).reason).toBe('changes requested')
})

test('puts the longest untouched first and drops control characters', () => {
  const prs = toPrs(lists([raw('new', { updatedAt: '2026-12-09T00:00:00Z' }), raw('old')], [raw('r')], []))
  expect(prs.map(pr => pr.id).join()).toBe('r,old,new')
  expect(prs[0]?.alert).toBe('')
  expect(clean('a\u001b[31m\u202eb\nc')).toBe('a[31mb c')
})

test('reviews get their own section, asked by name before by team', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const sam = { login: 'sam' }
  const data = lists(
    [raw('mine', { checks: 'FAILURE' })],
    [raw('team', { author: sam }), raw('named', { author: sam, updatedAt: '2026-12-09T00:00:00Z' })],
    ['named'],
  )
  expect(toPrs(data).map(pr => pr.id).join()).toBe('named,team,mine')
  on('command.register', () => ({ value: { command: 'prs' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', () => out(data))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /NEEDS YOUR REVIEW \(2\)/ })) !== undefined).toBe(true)
  expect((await ui.find({ type: 'Text', text: /your team, by sam/ })) !== undefined).toBe(true)
  await ui.unmount()
})

test('alerts on a change, shows details, and hands over the link alone', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  const toasts: string[] = []
  const filled: string[] = []
  const opened: string[] = []
  let data: unknown = lists([raw('1')])
  on('command.register', () => ({ value: { command: 'prs' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.toast', (_, e) => { toasts.push(String(e.text)); return { value: undefined } })
  on('prompt.fill', (_, e) => { filled.push(e.text); return { isFilled: true } as never })
  on('process.run', (_, e) => {
    if (e.argv.includes('--web')) {
      opened.push(String(e.argv[3]))
      return out(null)
    }
    return e.argv.some(arg => arg.startsWith('id='))
      ? out({ node: {
          additions: 5, deletions: 2, changedFiles: 1,
          reviewThreads: { nodes: [{ isResolved: false }] }, latestReviews: { nodes: [] },
          reviewRequests: { nodes: [{ requestedReviewer: null }] },
          commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name: 'unit', conclusion: 'FAILURE' }] } } } }] },
        } }, 1)
      : out(data)
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1)
  expect(toasts.length).toBe(0)

  data = lists([raw('1', { checks: 'FAILURE' })])
  await clock.advance(300_000)
  await clock.advance(300_000)
  expect(toasts.length).toBe(1)
  expect(toasts[0]).toMatch(/acme\/app#1 checks failing/)

  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /YOUR PRS, YOUR MOVE \(1\)/ })) !== undefined).toBe(true)
  await ui.press({ key: 'pr-1' })
  await clock.advance(1)
  expect(opened.join()).toBe('https://github.com/acme/app/pull/1')
  await ui.press({ key: 'details' })
  await clock.advance(1)
  expect((await ui.find({ type: 'Text', text: /Failing: unit/ })) !== undefined).toBe(true)
  await ui.press({ key: 'ask' })
  await clock.advance(1)
  expect(filled[0]).toMatch(/pull\/1 with gh/)
  expect(filled[0]?.includes('Title')).toBe(false)
  await ui.unmount()
})

test('a failed refresh says why and keeps the list', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  let isDown = false
  on('command.register', () => ({ value: { command: 'prs' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', () => (isDown ? out(null, 1, 'gh: please run gh auth login') : out(lists([raw('1')]))))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1)
  isDown = true
  await clock.advance(300_000)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /gh auth login/ })) !== undefined).toBe(true)
  expect((await ui.find({ key: 'pr-1' })) !== undefined).toBe(true)
  await ui.unmount()
})

test('watches people by name, in a section that raises no alert', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on, { watched: ['old-friend'] })
  const toasts: string[] = []
  const searched: string[] = []
  const sam = { login: 'sam' }
  on('command.register', () => ({ value: { command: 'prs' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', (_, e) => { toasts.push(String(e.text)); return { value: undefined } })
  on('process.run', (_, e) => {
    const user = e.argv.find(arg => arg.startsWith('users/'))
    if (user) return user === 'users/sam' ? out({}) : out(null, 1, 'gh: Not Found (HTTP 404)')
    const people = e.argv.filter(arg => /^w\d+=/.test(arg))
    if (people.length === 0) return out(lists([raw('mine')]))
    searched.splice(0, searched.length, ...people)
    return out({
      w0: { nodes: [] },
      w1: { nodes: people[1] ? [raw('a', { author: sam }), raw('b', { author: sam, updatedAt: '2026-12-09T00:00:00Z' }), raw('mine')] : [] },
    })
  })
  const say = async (args: string) =>
    (await $.command.run({
      command: 'prs', args, origin: { kind: 'human' },
      presentation: { isFullscreen: false, columns: 100 },
    } as never)).text
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(1)

  expect(await say('watch @sam Old-Friend nobody-here a/b')).toBe(
    'Watching sam.\nAlready watching Old-Friend.\nGitHub has no user called nobody-here.\n"a/b" is not a GitHub username.',
  )
  await clock.advance(1)
  expect(searched[1]).toMatch(/author:sam$/)
  expect(await say('watch')).toBe('Watching: old-friend, sam')
  expect(toasts.length).toBe(0)

  const ui = await $.ui.mount(PANE)
  // The person's own PR is not listed twice.
  expect((await ui.find({ type: 'Text', text: /WATCHING \(2\)/ })) !== undefined).toBe(true)
  expect((await ui.find({ type: 'Text', text: /by sam, waiting for review/ })) !== undefined).toBe(true)

  expect(await say('unwatch SAM')).toBe('Stopped watching SAM.')
  await clock.advance(1)
  expect(await ui.find({ type: 'Text', text: /WATCHING/ })).toBe(undefined)
  await ui.unmount()
})
