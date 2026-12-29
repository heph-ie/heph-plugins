import { execFile } from "node:child_process";

export type Runner = (
  file: "gh" | "git",
  args: string[],
  cwd: string,
  stdin?: string,
) => Promise<string>;
export const execute: Runner = (file, args, cwd, stdin) =>
  new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      GH_PROMPT_DISABLED: "1",
      GH_PAGER: "cat",
      GIT_TERMINAL_PROMPT: "0",
    };
    delete (env as NodeJS.ProcessEnv).GH_REPO;
    const child = execFile(
      file,
      args,
      {
        cwd,
        env,
        timeout: 30000,
        maxBuffer: 16 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, out, err) => {
        if (!error) return resolve(out);
        reject(
          Object.assign(
            new Error(
              err.trim().slice(-1024) || file + " failed (" + error.code + ")",
            ),
            { code: error.code },
          ),
        );
      },
    );
    if (stdin !== undefined) {
      child.stdin?.on("error", reject);
      child.stdin?.end(stdin);
    }
  });
export type Note = {
  author?: { login: string } | null;
  body: string;
  state?: string;
  path?: string;
  line?: number | null;
  url?: string;
};
type Item = {
  number: number;
  title: string;
  url: string;
  author?: Note["author"];
  updatedAt: string;
};
export type Issue = Item & { labels: { name: string }[] };
export type IssueDetail = Issue & {
  body: string;
  comments: Note[];
  assignees: { login: string }[];
};
type RawCheck = {
  name?: string;
  context?: string;
  status?: string;
  state?: string;
  conclusion?: string;
  detailsUrl?: string;
  targetUrl?: string;
};
function normalize(c: RawCheck) {
  const detailsUrl = c.detailsUrl || c.targetUrl;
  return {
    name: c.name || c.context || "CI",
    status: c.status || c.state || "PENDING",
    conclusion: c.conclusion || c.state || "",
    detailsUrl,
    runId: detailsUrl?.match(/\/actions\/runs\/([1-9]\d*)(?=[/?#]|$)/)?.[1],
  };
}
type RawPR = Item & {
  headRefName: string;
  isDraft: boolean;
  statusCheckRollup: RawCheck[] | null;
};
function normalizePr({ statusCheckRollup, ...pr }: RawPR) {
  return { ...pr, checks: (statusCheckRollup ?? []).map(normalize) };
}
export type PR = ReturnType<typeof normalizePr>;
export type Detail = PR & {
  body: string;
  comments: Note[];
  reviews: Note[];
  reviewComments: Note[];
  additions: number;
  deletions: number;
  changedFiles: number;
  state: string;
};
export type Overview =
  | { status: "missing_cli" | "unauthenticated" | "not_github_repo" }
  | {
      status: "ready";
      repo: { nameWithOwner: string; url: string };
      branch: string;
      linkedPr?: PR;
      prs: PR[];
      issues: Issue[];
    };
export type Create = {
  title: string;
  body: string;
  base?: string;
  draft?: boolean;
};
export function numeric(value: unknown) {
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    !/^([1-9]\d*)$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value))
  )
    throw Error("Expected a positive integer");
  return String(value);
}
const common = "number,title,url,author,updatedAt";
const fields = common + ",headRefName,isDraft,statusCheckRollup";
export function github(cwd: string, run: Runner = execute) {
  const gh = (...args: string[]) => run("gh", args, cwd);
  const json = async <T>(...args: string[]): Promise<T> =>
    JSON.parse(await gh(...args));
  const branchName = async () =>
    (await run("git", ["branch", "--show-current"], cwd)).trim();
  async function repository() {
    const { nameWithOwner, defaultBranchRef } = await json<{
      nameWithOwner: string;
      defaultBranchRef?: { name: string };
    }>("repo", "view", "--json", "nameWithOwner,defaultBranchRef");
    if (!/^[\w.-]+\/[\w.-]+$/.test(nameWithOwner))
      throw Error("Cannot identify GitHub repository");
    return { repo: nameWithOwner, baseBranch: defaultBranchRef?.name };
  }
  const headSha = async () =>
    (await run("git", ["rev-parse", "--verify", "HEAD"], cwd)).trim();
  const stale = () =>
    Error(
      "Stale approval: repository, branch or HEAD changed. Request fresh approval.",
    );
  async function verifyRepo(repo: string) {
    if ((await repository()).repo !== repo) throw stale();
  }
  return {
    async prepareComment() {
      return (await repository()).repo;
    },
    async preparePr(base?: string) {
      const current = await repository();
      const headBranch = await branchName();
      const sha = await headSha();
      const baseBranch = base ?? current.baseBranch;
      if (!headBranch || !sha || !baseBranch)
        throw Error("Cannot determine PR head or base branch.");
      return { repo: current.repo, headBranch, headSha: sha, baseBranch };
    },
    async comment(
      {
        kind,
        number,
        body,
      }: {
        kind: "pr" | "issue";
        number: number;
        body: string;
      },
      repo?: string,
    ) {
      if (
        (kind !== "pr" && kind !== "issue") ||
        typeof number !== "number" ||
        typeof body !== "string" ||
        !body.trim() ||
        body.includes("\0")
      )
        throw Error("Invalid GitHub comment");
      if (repo) await verifyRepo(repo);
      const output = await run(
        "gh",
        [
          kind,
          "comment",
          numeric(number),
          "--body-file",
          "-",
          ...(repo ? ["--repo", repo] : []),
        ],
        cwd,
        body,
      );
      return { url: output.trim() };
    },
    async overview(): Promise<Overview> {
      try {
        await gh("auth", "status");
      } catch (e) {
        return {
          status:
            (e as NodeJS.ErrnoException).code === "ENOENT"
              ? "missing_cli"
              : "unauthenticated",
        };
      }
      let repo;
      try {
        repo = await json<{ nameWithOwner: string; url: string }>(
          "repo",
          "view",
          "--json",
          "nameWithOwner,url",
        );
      } catch {
        return { status: "not_github_repo" };
      }
      const list = ["list", "--state", "open", "--limit", "30", "--json"];
      const [branch, raw, issues] = await Promise.all([
        branchName(),
        json<RawPR[]>("pr", ...list, fields),
        json<Issue[]>("issue", ...list, common + ",labels"),
      ]);
      const prs = raw.map(normalizePr);
      let linkedPr = prs.find((p) => p.headRefName === branch);
      if (branch && !linkedPr) {
        const [match] = await json<RawPR[]>(
          "pr",
          "list",
          "--state",
          "open",
          "--head",
          branch,
          "--limit",
          "1",
          "--json",
          fields,
        );
        if (match) linkedPr = normalizePr(match);
      }
      return { status: "ready", repo, branch, linkedPr, prs, issues };
    },
    async prDetail(number: number): Promise<Detail> {
      const id = numeric(number);
      const [pr, pages] = await Promise.all([
        json<
          RawPR &
            Pick<
              Detail,
              | "body"
              | "reviews"
              | "comments"
              | "state"
              | "additions"
              | "deletions"
              | "changedFiles"
            >
        >(
          "pr",
          "view",
          id,
          "--json",
          fields +
            ",body,reviews,comments,state,additions,deletions,changedFiles",
        ),
        json<(Note & { user: Note["author"]; html_url: string })[][]>(
          "api",
          "--paginate",
          "--slurp",
          "repos/{owner}/{repo}/pulls/" + id + "/comments?per_page=100",
        ),
      ]);
      return {
        ...normalizePr(pr),
        additions: pr.additions,
        deletions: pr.deletions,
        changedFiles: pr.changedFiles,
        body: pr.body,
        state: pr.state,
        reviews: pr.reviews,
        comments: pr.comments,
        reviewComments: pages
          .flat()
          .map(({ body, user, path, line, html_url }) => ({
            body,
            author: user,
            path,
            line,
            url: html_url,
          })),
      };
    },
    async failedChecks(number: number) {
      const pr = await json<Pick<RawPR, "statusCheckRollup">>(
        "pr",
        "view",
        numeric(number),
        "--json",
        "statusCheckRollup",
      );
      const checks = (pr.statusCheckRollup ?? [])
        .map(normalize)
        .filter((c) =>
          [
            "FAILURE",
            "ERROR",
            "TIMED_OUT",
            "ACTION_REQUIRED",
            "STARTUP_FAILURE",
            "CANCELLED",
            "STALE",
          ].includes(c.conclusion),
        );
      const ids = [
        ...new Set(checks.flatMap((c) => (c.runId ? [c.runId] : []))),
      ];
      // Each run contributes at most 24 KiB, even when many jobs failed.
      const runs = await Promise.all(
        ids.slice(0, 3).map(async (runId) => ({
          runId,
          ...(await this.failedCheckLogs(runId)),
        })),
      );
      return { checks, runs, omittedRuns: ids.length - runs.length };
    },
    async failedCheckLogs(runId: string | number) {
      const bytes = Buffer.from(
        await gh("run", "view", numeric(runId), "--log-failed"),
      );
      let start = Math.max(0, bytes.length - 24 * 1024);
      while ((bytes[start] & 192) === 128) start++;
      return { logs: bytes.toString("utf8", start), truncated: start > 0 };
    },
    async createPr(
      { title, body, base, draft }: Create,
      target?: {
        repo: string;
        headBranch: string;
        headSha: string;
        baseBranch: string;
      },
    ) {
      if (target) {
        await verifyRepo(target.repo);
        if (
          (await branchName()) !== target.headBranch ||
          (await headSha()) !== target.headSha
        )
          throw stale();
        base = target.baseBranch;
      }
      const head = target?.headBranch ?? (await branchName());
      if (!head) throw Error("Check out a branch before creating a PR.");
      const output = await gh(
        "pr",
        "create",
        ...(target ? ["--repo", target.repo] : []),
        "--head",
        head,
        "--title",
        title,
        "--body",
        body,
        ...(base ? ["--base", base] : []),
        ...(draft ? ["--draft"] : []),
      );
      const match = output.match(/https:\/\/[^\s]+\/pull\/(\d+)/);
      if (!match)
        throw Error(
          "Could not read the created PR URL. Refresh before retrying.",
        );
      return { url: match[0], number: Number(match[1]) };
    },
    issueDetail: (number: number) =>
      json<IssueDetail>(
        "issue",
        "view",
        numeric(number),
        "--json",
        common + ",body,labels,assignees,comments",
      ),
  };
}
