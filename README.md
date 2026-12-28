# claude-prs

Stop losing track of pull requests. `/prs` opens a pane in Claude Code listing your open GitHub PRs by whose move it is, with the longest untouched first, and alerts you when one newly needs you. It never changes anything on GitHub.

## Install

At the prompt of a terminal session:

```
/plugin install prs --marketplace adnankarimdev/claude-prs
```

From a shell:

```
claude plugin install prs --marketplace adnankarimdev/claude-prs
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `adnankarimdev/claude-prs`, then Add plugin.

## Set up

Install the [GitHub CLI](https://cli.github.com) and sign in with `gh auth login`. The mod uses that sign-in and stores no token of its own. If your organization uses single sign-on, authorize `gh` for it, or its PRs may be missing.

Optional settings, offered at install and in `/config`:

- **GitHub host**: for GitHub Enterprise, such as `github.example.com`.
- **Search filter**: extra GitHub search terms, such as `org:acme` or `-repo:acme/legacy`.

## What it shows

- **Needs your review**: PRs where you, or a GitHub team you are in, are a requested reviewer. Requests to you by name come first.
- **Your PRs, your move**: your own PRs with requested changes, failing checks, merge conflicts, or approval to merge.
- **Your PRs, waiting on others**: waiting for review or with checks running.
- **Watching**: open PRs by people you choose, latest first. These raise no alert and are not in the count.
- **Your drafts**: your draft PRs.

It checks every 5 minutes while a session is open and puts a count in the status line. Requests to your team are listed but raise no alert. Each list holds up to 50 PRs.

## Watch other people

```
/prs watch sam priya
/prs unwatch sam
/prs watch
```

Use GitHub usernames; the last line lists who you watch. The list is kept on your computer, across sessions. You see up to 20 PRs per person, for up to 25 people, in repositories you can access. Set the search filter to `org:acme` to leave out their work elsewhere.

## Keys

| Key | Does |
| --- | --- |
| Enter | Opens the highlighted PR in your browser |
| `d` | Shows failing checks, unresolved threads and who it is waiting on |
| `a` | Puts a request about the PR in your prompt, to edit or send |
| `r` | Refreshes |
| `n` / `p` | Change pages |
| Esc | Closes the pane |

## Privacy

PR data goes from GitHub to your screen and is not added to the conversation. `a` puts only the PR's link in your prompt.

## Develop

```
claude plugin validate .
claude plugin test .
```
