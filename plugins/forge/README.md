# Forge

Open Forge & Accounts to add a Git server and token or clone a project. For GitHub.com you can also sign in with `gh auth login` on the daemon. Explicit accounts and workspace bindings take precedence. A missing secret blocks authenticated operations. Server URLs are immutable for an existing account.

For self-hosted Overleaf, specify the Git base URL and the web base URL separately. Fetch before comparing tracking counts. Pull is fast-forward only. If the histories diverge or tracking branches differ, merge or push manually. Install PDF Preview for previews and LaTeX for local builds.

The OS store is selected at activation. Headless hosts use a private, unencrypted file under plugin storage. Set HEPH_FORGE_SECRET_BACKEND=file for isolated tests. Switching stores requires re-enrollment.

Run pnpm install --frozen-lockfile, then pnpm build, pnpm typecheck, pnpm test and pnpm verify with the codeg checkout alongside this repository.
