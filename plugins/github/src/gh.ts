import { execFile } from "node:child_process";

export type Runner = (
  file: "gh" | "git",
  args: string[],
  cwd: string,
) => Promise<string>;
export const execute: Runner = (file, args, cwd) =>
  new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      GH_PROMPT_DISABLED: "1",
      GH_PAGER: "cat",
      GIT_TERMINAL_PROMPT: "0",
    };
    delete (env as NodeJS.ProcessEnv).GH_REPO;
    execFile(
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
  return {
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
        json<RawPR & Pick<Detail, "body" | "reviews" | "comments" | "state">>(
          "pr",
          "view",
          id,
          "--json",
          fields + ",body,reviews,comments,state",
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
    async failedCheckLogs(runId: string | number) {
      const bytes = Buffer.from(
        await gh("run", "view", numeric(runId), "--log-failed"),
      );
      let start = Math.max(0, bytes.length - 24 * 1024);
      while ((bytes[start] & 192) === 128) start++;
      return { logs: bytes.toString("utf8", start), truncated: start > 0 };
    },
    async createPr({ title, body, base, draft }: Create) {
      const head = await branchName();
      if (!head) throw Error("Check out a branch before creating a PR.");
      const output = await gh(
        "pr",
        "create",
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
