import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Group, Place } from '../types'
import { age, clean, DETAILS, fresh, LIST, searches, toDetails, toPrs } from './github'
import type { RawDetails, RawList } from './github'

const PANE = 'prs'
const CHECK_MS = 5 * 60_000
const EMPTY: Board = { prs: [], isLoaded: false, isLoading: false, error: '', more: '' }
const TOP: Place = { page: 0, openId: null, focusId: null, details: null }
const board = atom({ plugin: 'prs', key: 'board' } as const, EMPTY, { shape: 'board-1' })
const place = atom({ plugin: 'prs', key: 'place' } as const, TOP, { shape: 'place-2' })

const needsYou = (pr: { group: Group }) => pr.group === 'review' || pr.group === 'you'

const HEADING: Record<Group, string> = {
  review: 'NEEDS YOUR REVIEW',
  you: 'YOUR PRS, YOUR MOVE',
  waiting: 'YOUR PRS, WAITING ON OTHERS',
  draft: 'YOUR DRAFTS',
}

/** Runs slow work outside the key press, which must answer within 10 s. */
const later = ($: EngineInterface, work: () => Promise<unknown>) => {
  $.clock.after(0, () => void work())
}

async function graphql<T>(
  $: EngineInterface,
  host: string,
  query: string,
  variables: Record<string, string>,
): Promise<{ data: T } | { error: string }> {
  const argv = ['gh', 'api', 'graphql', ...(host ? ['--hostname', host] : []), '-f', `query=${query}`]
  for (const [name, value] of Object.entries(variables)) argv.push('-f', `${name}=${value}`)
  let ran
  try {
    ran = await $.process.run(argv, { timeoutMs: 45_000, env: { GH_PROMPT_DISABLED: '1' } })
  } catch (error) {
    const why = clean(error instanceof Error ? error.message : String(error))
    return {
      error: /ENOENT|not found/i.test(why)
        ? 'GitHub CLI (gh) is not installed: see cli.github.com, then run gh auth login.'
        : why,
    }
  }
  // GitHub can answer in part: gh then exits 1 with the data still printed.
  try {
    const { data } = JSON.parse(ran.stdout) as { data?: T | null }
    if (data) return { data }
  } catch {
    // Not JSON: the reason is on stderr.
  }
  return { error: clean(ran.stderr).slice(0, 400) || 'GitHub sent no answer.' }
}

type Config = { host: string; filter: string }

async function refresh($: EngineInterface, { host, filter }: Config) {
  await update($, board, (b): Board => ({ ...b, isLoading: true }))
  const answer = await graphql<RawList>($, host, LIST, searches(filter))
  if ('error' in answer || !answer.data.mine || !answer.data.review) {
    const error = 'error' in answer ? answer.error : 'GitHub sent only part of the list.'
    await update($, board, (b): Board => ({ ...b, isLoading: false, error }))
    return
  }
  const { mine, review } = answer.data
  const before = await read($, board)
  const prs = toPrs(answer.data)
  const total = mine.issueCount + review.issueCount
  const got = mine.nodes.length + review.nodes.length
  await update($, board, (): Board => ({
    prs,
    isLoaded: true,
    isLoading: false,
    error: '',
    more: total > got ? `showing ${got} of ${total}` : '',
  }))

  const count = prs.filter(needsYou).length
  $.ui.status(count > 0 ? `PRs: ${count} need you` : undefined)

  const news = before.isLoaded ? fresh(before.prs, prs) : []
  const first = news[0]
  if (!first) return
  $.ui.toast(
    news.length === 1
      ? `${first.repo}#${first.number} ${first.alert}: ${first.title.slice(0, 80)}  (/prs)`
      : `${news.length} PRs now need you  (/prs)`,
    { timeoutMs: 10_000 },
  )
}

async function open($: EngineInterface, { host }: Config, id: string) {
  await update($, place, (p): Place => ({ ...p, openId: id, details: null }))
  const answer = await graphql<RawDetails>($, host, DETAILS, { id })
  const details = 'data' in answer ? toDetails(id, answer.data) : null
  await update($, place, (p): Place =>
    p.openId === id
      ? {
          ...p,
          details: details ?? {
            id, size: 'Could not load the details.', failing: [], unresolved: 0, reviews: [], waitingOn: [],
          },
        }
      : p,
  )
}

async function browse($: EngineInterface, url: string) {
  try {
    const ran = await $.process.run(['gh', 'pr', 'view', url, '--web'])
    if (ran.exitCode !== 0) $.ui.toast(`Could not open the browser. ${url}`)
  } catch {
    $.ui.toast(`Could not open the browser. ${url}`)
  }
}

// The link alone goes in the prompt: titles are other people's words.
async function hand($: EngineInterface, url: string) {
  await $.ui.close({ id: PANE })
  const { isFilled } = await $.prompt.fill({
    text: `Look at ${url} with gh and tell me what I need to do next. Don't change anything yet.`,
    mode: 'insert',
  })
  if (!isFilled) $.ui.toast(`Could not fill the prompt. ${url}`)
}

export const register: Register = (on, options) => {
  const config: Config = {
    host: String(options.host ?? '').trim(),
    filter: String(options.filter ?? '').trim(),
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'prs',
      description: 'Your open pull requests, by whose move it is',
    })
    $.clock.after(0, () => void refresh($, config))
    $.clock.every(CHECK_MS, () => void refresh($, config))

    return next(e)
  })

  on('command.run', { command: 'prs' }, async $ => {
    await update($, place, () => TOP)
    await $.ui.open({ id: PANE, title: 'Pull requests', focus: true, closeOnEscape: true, rows: 30 })
    later($, () => refresh($, config))

    return { text: 'Pull requests opened.', isTextDisplayOnly: true }
  })

  // Remembers the highlighted PR, for the keys that act on it.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const key = e.element
    if (key?.startsWith('pr-')) {
      await update($, place, (q): Place => ({ ...q, focusId: key.slice(3) }))
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const b = await read($, board)
    const p = await read($, place)
    const now = await $.clock.now()
    const width = Math.max(30, e.props.bodyColumns - 2)
    const rows = Math.max(12, e.props.scroll.bodyRows)

    const pr = b.prs.find(one => one.id === p.openId)
    if (pr) {
      const d = p.details
      return (
        <Box flexDirection="column">
          <Text bold wrap="truncate-end">{pr.title}</Text>
          <Text dimColor wrap="truncate-end">
            {`${pr.repo}#${pr.number} by ${pr.author}, last touched ${age(pr.updatedAt, now)} ago`}
          </Text>
          <Text color={needsYou(pr) ? 'warning' : 'subtle'}>
            {pr.group === 'review' ? `review requested from ${pr.reason}` : pr.reason}
          </Text>
          <Box marginTop={1} flexDirection="column">
            {!d && <Text dimColor>Loading details...</Text>}
            {d && <Text>{d.size}</Text>}
            {d && d.failing.length > 0 && (
              <Text color="error" maxLines={4}>{`Failing: ${d.failing.join(', ')}`}</Text>
            )}
            {d && d.unresolved > 0 && <Text>{`Unresolved comment threads: ${d.unresolved}`}</Text>}
            {d && d.reviews.length > 0 && <Text maxLines={3}>{`Reviews: ${d.reviews.join(', ')}`}</Text>}
            {d && d.waitingOn.length > 0 && (
              <Text maxLines={3}>{`Waiting on: ${d.waitingOn.join(', ')}`}</Text>
            )}
          </Box>
          <Box marginTop={1} gap={2}>
            <Button key="web" plain label="open in browser" hotkey="o" autoFocus onPress={() => later($, () => browse($, pr.url))} />
            <Button key="ask" plain label="ask Claude" hotkey="a" onPress={() => later($, () => hand($, pr.url))} />
            <Button key="back" plain label="back" hotkey="b" onPress={() => update($, place, (q): Place => ({ ...q, openId: null, details: null }))} />
          </Box>
        </Box>
      )
    }

    const size = Math.max(3, rows - 12)
    const pages = Math.max(1, Math.ceil(b.prs.length / size))
    const page = Math.min(p.page, pages - 1)
    const shown = b.prs.slice(page * size, (page + 1) * size)
    const target = shown.find(one => one.id === p.focusId) ?? shown[0]
    const turn = (to: number) => update($, place, (q): Place => ({ ...q, page: to, focusId: null }))
    const note = b.isLoading ? 'checking...' : b.more

    return (
      <Box flexDirection="column">
        <Text bold>
          {'Pull requests'}
          {note !== '' && <Text dimColor>{`  ${note}`}</Text>}
        </Text>
        {b.error !== '' && <Text color="error" maxLines={3}>{b.error}</Text>}
        {b.isLoaded && b.prs.length === 0 && <Text dimColor>No open pull requests need tracking.</Text>}
        {(['review', 'you', 'waiting', 'draft'] as const).map(group => {
          const some = shown.filter(one => one.group === group)
          if (some.length === 0) return null
          const all = b.prs.filter(one => one.group === group).length
          return (
            <Box key={`group-${group}`} marginTop={1} flexDirection="column">
              <Text bold color={needsYou({ group }) ? 'warning' : 'subtle'}>{`${HEADING[group]} (${all})`}</Text>
              {some.map(one => {
                const tail = `  ${one.reason}`
                const name = `${one.repo.split('/').pop() ?? one.repo}#${one.number}`
                const head = `${age(one.updatedAt, now).padStart(4)}  ${name}  `
                const room = Math.max(8, width - head.length - tail.length)
                const chars = Array.from(one.title)
                const title = chars.length > room ? `${chars.slice(0, room - 1).join('')}…` : one.title
                return (
                  <Button
                    key={`pr-${one.id}`}
                    plain
                    {...(one === shown[0] ? { autoFocus: true as const } : {})}
                    onPress={() => later($, () => browse($, one.url))}
                  >
                    <Text dimColor>{head}</Text>
                    <Text>{title}</Text>
                    <Text dimColor>{tail}</Text>
                  </Button>
                )
              })}
            </Box>
          )
        })}
        <Box marginTop={1} gap={2}>
          <Button key="refresh" plain label="refresh" hotkey="r" onPress={() => later($, () => refresh($, config))} />
          {page < pages - 1 && <Button key="next" plain label="next page" hotkey="n" onPress={() => turn(page + 1)} />}
          {page > 0 && <Button key="prev" plain label="previous page" hotkey="p" onPress={() => turn(page - 1)} />}
          {target && <Button key="details" plain label="details" hotkey="d" onPress={() => later($, () => open($, config, target.id))} />}
          {target && <Button key="ask" plain label="ask Claude" hotkey="a" onPress={() => later($, () => hand($, target.url))} />}
          <Text dimColor>enter opens, esc closes</Text>
        </Box>
      </Box>
    )
  })
}
