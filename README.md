# ci-status

![Illustration of the ci-status band above the prompt, for a passed run, a run in progress, a failed run, and a passed run whose commit is not yet live](docs/band.svg)

*The band above the prompt in each state (illustration).*

A Claude Code mod that keeps the latest GitHub Actions run of the current project in a band above the prompt, for example `✓ CI passed · build · main  open run`. The icon and label are green for passed, red for failed, yellow for running or queued, and dim for cancelled or skipped. The link opens the run on GitHub.

It checks that the session folder is inside a git project, that `origin` points to GitHub, and that `.github/workflows` has workflows. If all three hold, the band reads the latest run (the current branch first, then any branch) and refreshes itself: every 10 seconds while a run is in progress, once a minute otherwise, after every turn, and five seconds after Claude runs `git push` or a `gh pr`, `gh workflow` or `gh run` command. Otherwise the band stays hidden.

Run `/ci` to refresh now and see the workflow, branch, run title and link as text. Collapse the band with ctrl+x ctrl+a.

## What is live

A green run is not a deploy. If your site has a health page that returns the commit it is running, the band can compare that commit with your branch and show a second row, for example `live: abc1234, main is 3 commits ahead`.

Add `.claude/ci-status.json` to the project:

```json
{
  "liveUrl": "https://example.com/health"
}
```

The page can return JSON or plain text. The mod looks for a commit in a field named `commit`, `sha`, `git_sha`, `commit_sha`, `revision`, `rev` or `version`, at the top or one level down. A prefix such as `sha-`, `git-`, `commit-` or `rev-` (followed by `-`, `_`, `:` or `=`) is ignored, so `"version": "sha-abc12345"` reads as `abc12345`. For a different field, name it with a dot path:

```json
{
  "liveUrl": "https://example.com/health",
  "liveField": "build.sha",
  "compareTo": "main"
}
```

| Row | Meaning |
| --- | --- |
| `live: abc1234, in sync with main` | green: what is live is the tip of `main` |
| `live: abc1234, main is 3 commits ahead` | yellow: `main` has commits that are not live yet |
| `live: abc1234, live is 2 commits ahead of main` | yellow: live was deployed from somewhere other than `main` |
| `live: abc1234, not found on GitHub` | yellow: the commit is not in this repository |
| `live: example.com is unreachable` | yellow: the health page did not answer |

`compareTo` defaults to the repository's default branch. The health page is asked at most every 30 seconds, and `/ci` asks right away.

The address must be a public `https` URL. IP addresses, `localhost` and local network names are refused. That blocks the obvious ways a repository you clone could point the mod at your own machine or network, but it is a name check only: a public name that someone has pointed at a private address is not caught. Only add `.claude/ci-status.json` to projects you trust.

## Install

At the prompt of a terminal session:

```
/plugin install ci-status --marketplace brunolauzon/claudecode-ci-status
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```bash
claude plugin install ci-status --marketplace brunolauzon/claudecode-ci-status
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `brunolauzon/claudecode-ci-status`, then Add plugin.

## Setup for private repositories

Install the GitHub CLI and sign in:

```bash
brew install gh && gh auth login
```

Without `gh`, the mod falls back to GitHub's public API. That works for public repositories only, and it refreshes every 90 seconds while a run is in progress and every three minutes otherwise, to stay under GitHub's 60 requests an hour limit.

## Develop

```bash
claude plugin validate .
claude plugin test .
```

GitHub Actions runs both on every push to `main` and on every pull request (`.github/workflows/test.yml`).

## License

MIT. See [LICENSE](LICENSE).
