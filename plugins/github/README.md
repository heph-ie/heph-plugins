# GitHub for Heph Work

Install Git and GitHub CLI on the daemon host. Run `gh auth login` there and open a workspace with a GitHub remote. Use **Open GitHub PRs & Issues** to inspect the active worktree. Refresh after changing branches or signing in.

Push the branch before creating a PR. The plugin passes the current branch to `gh pr create --head` and never pushes. Chat actions attach drafts for review. Failed log excerpts include up to the last 24 KiB per Actions run. Review them for sensitive output before sending. **Queue as task** requires Automations and adds a backlog item with worktree isolation.

## Development

Use Node 22+ and pnpm in this directory. Type checking and manifest validation read the v1 SDK from a sibling `codeg` checkout with its dependencies installed. The shipped plugin uses only the manifest, package metadata, and built assets.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm verify
```
