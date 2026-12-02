# ci-status

![Illustration of the ci-status band above the prompt, for a passed run, a run in progress and a failed run](docs/band.svg)

*The band above the prompt in each state (illustration).*

A Claude Code mod that keeps the latest GitHub Actions run of the current project in a band above the prompt, for example `✓ CI passed · build · main  open run`. The icon and label are green for passed, red for failed, yellow for running or queued, and dim for cancelled or skipped. The link opens the run on GitHub.

It checks that the session folder is inside a git project, that `origin` points to GitHub, and that `.github/workflows` has workflows. If all three hold, the band reads the latest run (the current branch first, then any branch) and refreshes itself: every 10 seconds while a run is in progress, once a minute otherwise, after every turn, and five seconds after Claude runs `git push` or a `gh pr`, `gh workflow` or `gh run` command. Otherwise the band stays hidden.

Run `/ci` to refresh now and see the workflow, branch, run title and link as text. Collapse the band with ctrl+x ctrl+a.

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

## License

MIT. See [LICENSE](LICENSE).
