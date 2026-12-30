# LaTeX & TinyTeX

Use Build LaTeX PDF or open LaTeX & TinyTeX in settings. Enter a workspace-relative .tex path to override root document detection. Only build projects you trust. The compiler runs locally with your filesystem permissions. Workspace latexmk configuration and shell escape are disabled.

Setup downloads the official rstudio/tinytex-releases archive on macOS or Linux, verifies its published SHA-256 digest and checks the extracted tools. Existing installations can receive latexmk through tlmgr. Shell startup files stay unchanged. Enable PDF Preview to view successful builds.

Run pnpm install --frozen-lockfile, then pnpm build, pnpm typecheck, pnpm test and pnpm verify with the codeg checkout alongside this repository.
