export type Group = 'review' | 'you' | 'waiting' | 'watched' | 'draft'

export type Pr = {
  id: string
  number: number
  title: string
  url: string
  repo: string
  author: string
  updatedAt: string
  group: Group
  /** Why it sits in its group, in words. */
  reason: string
  /** What an alert is keyed on; empty for a PR that raises none. */
  alert: string
}

export type Details = {
  id: string
  size: string
  failing: string[]
  unresolved: number
  reviews: string[]
  waitingOn: string[]
}

export type Board = {
  prs: Pr[]
  /** True once a list has loaded. */
  isLoaded: boolean
  isLoading: boolean
  error: string
  /** Set when GitHub holds more than was fetched. */
  more: string
}

export type Place = {
  page: number
  /** The PR whose details show. */
  openId: string | null
  /** The PR highlighted in the list. */
  focusId: string | null
  details: Details | null
}

declare module 'claude-code' {
  interface PluginState {
    prs: { board: Shaped<Board>; place: Shaped<Place> }
  }
}
