import type { Details, Group, Pr } from '../types'

const FIELDS = `fragment F on PullRequest{
  id number title url isDraft updatedAt mergeable reviewDecision
  author{login} repository{nameWithOwner}
  latestOpinionatedReviews(first:20){nodes{state}}
  commits(last:1){nodes{commit{statusCheckRollup{state}}}}
}`

export const LIST = `query($mine:String!,$review:String!,$direct:String!){
  mine:search(query:$mine,type:ISSUE,first:50){issueCount nodes{...F}}
  review:search(query:$review,type:ISSUE,first:50){issueCount nodes{...F}}
  direct:search(query:$direct,type:ISSUE,first:50){nodes{...on PullRequest{id}}}
}
${FIELDS}`

export const DETAILS = `query($id:ID!){node(id:$id){...on PullRequest{
  additions deletions changedFiles
  reviewThreads(first:100){nodes{isResolved}}
  latestReviews(first:20){nodes{state author{login}}}
  reviewRequests(first:20){nodes{requestedReviewer{__typename ...on User{login} ...on Team{name}}}}
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{
    __typename ...on CheckRun{name conclusion} ...on StatusContext{context state}
  }}}}}}
}}}`

type Nodes<T> = { nodes?: (T | null)[] | null } | null | undefined

export type RawPr = {
  id: string
  number: number
  title: string
  url: string
  isDraft: boolean
  updatedAt: string
  mergeable: string
  reviewDecision: string | null
  author: { login: string } | null
  repository: { nameWithOwner: string }
  latestOpinionatedReviews: Nodes<{ state: string }>
  commits: Nodes<{ commit: { statusCheckRollup: { state: string } | null } }>
}

export type RawList = {
  mine?: { issueCount: number; nodes: (RawPr | null)[] } | null
  review?: { issueCount: number; nodes: (RawPr | null)[] } | null
  direct?: { nodes: ({ id?: string } | null)[] } | null
}

export type RawDetails = {
  node?: {
    additions: number
    deletions: number
    changedFiles: number
    reviewThreads: Nodes<{ isResolved: boolean }>
    latestReviews: Nodes<{ state: string; author: { login: string } | null }>
    reviewRequests: Nodes<{ requestedReviewer: { login?: string; name?: string } | null }>
    commits: Nodes<{
      commit: {
        statusCheckRollup: {
          contexts: Nodes<{ name?: string; conclusion?: string | null; context?: string; state?: string }>
        } | null
      }
    }>
  } | null
}

const list = <T>(from: Nodes<T>): T[] =>
  (from?.nodes ?? []).filter((one): one is NonNullable<typeof one> => one !== null) as T[]

/** One line, without control or direction characters: other people wrote it. */
export const clean = (text: string) =>
  text.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '').trim()

export function searches(filter: string) {
  const base = `is:pr is:open archived:false sort:updated-desc ${filter}`.trim()
  return {
    base,
    mine: `${base} author:@me`,
    review: `${base} draft:false review-requested:@me`,
    direct: `${base} draft:false user-review-requested:@me`,
  }
}

export const MAX_WATCHED = 25

/** A GitHub username, with or without its @; null for anything else. */
export function toLogin(text: string): string | null {
  const login = text.replace(/^@/, '')
  return /^[a-z\d][a-z\d_-]{0,99}$/i.test(login) ? login : null
}

/** One search per person, so a busy one cannot crowd out the rest. */
export function watchQuery(logins: readonly string[], filter: string) {
  const names = logins.map((_, i) => `w${i}`)
  const query = `query(${names.map(name => `$${name}:String!`).join(',')}){
  ${names.map(name => `${name}:search(query:$${name},type:ISSUE,first:20){nodes{...F}}`).join('\n  ')}
}
${FIELDS}`
  const { base } = searches(filter)
  return {
    query,
    variables: Object.fromEntries(logins.map((login, i) => [`w${i}`, `${base} author:${login}`])),
  }
}

export type RawWatched = Record<string, Nodes<RawPr>>

export const toWatched = (raw: RawWatched): RawPr[] => Object.values(raw).flatMap(one => list(one))

/** Whose move it is on a PR of the person's own. */
export function judge(pr: RawPr): { group: Group; reason: string } {
  if (pr.isDraft) return { group: 'draft', reason: 'draft' }
  const checks = list(pr.commits)[0]?.commit.statusCheckRollup?.state ?? null
  const reviews = list(pr.latestOpinionatedReviews).map(one => one.state)
  const decision =
    pr.reviewDecision ??
    (reviews.includes('CHANGES_REQUESTED')
      ? 'CHANGES_REQUESTED'
      : reviews.includes('APPROVED')
        ? 'APPROVED'
        : null)
  const isRunning = checks === 'PENDING' || checks === 'EXPECTED'

  const todo: string[] = []
  if (decision === 'CHANGES_REQUESTED') todo.push('changes requested')
  if (checks === 'FAILURE' || checks === 'ERROR') todo.push('checks failing')
  if (pr.mergeable === 'CONFLICTING') todo.push('merge conflicts')
  if (todo.length > 0) return { group: 'you', reason: todo.join(', ') }

  if (decision === 'APPROVED') {
    return isRunning
      ? { group: 'waiting', reason: 'approved, checks running' }
      : { group: 'you', reason: 'approved, ready to merge' }
  }
  return { group: 'waiting', reason: isRunning ? 'checks running' : 'waiting for review' }
}

const RANK: Record<Group, number> = { review: 0, you: 1, waiting: 2, watched: 3, draft: 4 }

export function toPrs(raw: RawList, watched: readonly RawPr[] = []): Pr[] {
  const direct = new Set((raw.direct?.nodes ?? []).map(one => one?.id))
  const shape = (pr: RawPr, group: Group, reason: string, alert: string): Pr => ({
    id: pr.id,
    number: pr.number,
    title: clean(pr.title) || '(no title)',
    url: pr.url,
    repo: clean(pr.repository.nameWithOwner),
    author: clean(pr.author?.login ?? 'ghost'),
    updatedAt: pr.updatedAt,
    group,
    reason,
    alert,
  })
  const review = list(raw.review).map(pr =>
    direct.has(pr.id)
      ? shape(pr, 'review', `you, by ${clean(pr.author?.login ?? 'ghost')}`, 'review requested')
      : shape(pr, 'review', `your team, by ${clean(pr.author?.login ?? 'ghost')}`, ''),
  )
  const mine = list(raw.mine).map(pr => {
    const { group, reason } = judge(pr)
    return shape(pr, group, reason, group === 'you' ? reason : '')
  })
  const others = watched.map(pr =>
    shape(pr, 'watched', `by ${clean(pr.author?.login ?? 'ghost')}, ${judge(pr).reason}`, ''),
  )
  const seen = new Set<string>()
  // Reviews asked of the person by name lead their team's. Then the longest
  // untouched come first: those are the ones that get lost. Watched PRs are
  // there for news, so the latest leads.
  const isTeam = (pr: Pr) => Number(pr.group === 'review' && pr.alert === '')
  return [...review, ...mine, ...others]
    .filter(pr => !seen.has(pr.id) && seen.add(pr.id))
    .sort(
      (a, b) =>
        RANK[a.group] - RANK[b.group] ||
        isTeam(a) - isTeam(b) ||
        a.updatedAt.localeCompare(b.updatedAt) * (a.group === 'watched' ? -1 : 1),
    )
}

/** PRs that newly need the person, or need them for a new reason. */
export function fresh(before: readonly Pr[], after: readonly Pr[]): Pr[] {
  const old = new Map(before.map(pr => [pr.id, pr.alert]))
  return after.filter(pr => pr.alert !== '' && old.get(pr.id) !== pr.alert)
}

const BAD = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const VERDICT: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'requested changes',
  COMMENTED: 'commented',
}

export function toDetails(id: string, raw: RawDetails): Details | null {
  const pr = raw.node
  if (!pr) return null
  const checks = list(list(pr.commits)[0]?.commit.statusCheckRollup?.contexts)
  return {
    id,
    size: `+${pr.additions} -${pr.deletions} in ${pr.changedFiles} files`,
    failing: checks
      .filter(one => BAD.has(one.conclusion ?? one.state ?? ''))
      .map(one => clean(one.name ?? one.context ?? 'check')),
    unresolved: list(pr.reviewThreads).filter(one => !one.isResolved).length,
    reviews: list(pr.latestReviews)
      .filter(one => VERDICT[one.state])
      .map(one => `${clean(one.author?.login ?? 'ghost')} ${VERDICT[one.state]}`),
    waitingOn: list(pr.reviewRequests)
      .map(one => clean(one.requestedReviewer?.login ?? one.requestedReviewer?.name ?? ''))
      .filter(Boolean),
  }
}

/** How long since a PR was touched: `4h`, `12d`. */
export function age(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000))
  if (Number.isNaN(minutes)) return ''
  if (minutes < 60) return `${minutes}m`
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / 1440)}d`
}
