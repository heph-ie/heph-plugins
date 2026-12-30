export const platforms = [
  "github",
  "gitlab",
  "gitea",
  "overleaf",
  "generic",
] as const;
export type Platform = (typeof platforms)[number];
export type Account = {
  id: string;
  secretId?: string;
  provider: Platform;
  label: string;
  serverUrl: string;
  host: string;
  username: string;
  isDefault: boolean;
  authMethod: "token" | "gh_cli";
  webUrl?: string;
};
export type Binding = {
  workspaceId: string;
  remoteName: string;
  remoteIdentity: string;
  accountId: string;
};
export type State = { accounts: Account[]; bindings: Binding[] };
export function https(raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw Error("INVALID_URL");
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    /[\s\\?#]/.test(raw)
  )
    throw Error("INVALID_URL");
  return u;
}
export function overleaf(
  raw: string,
  server = "https://git.overleaf.com",
  web = "https://www.overleaf.com",
) {
  const u = https(raw),
    git = https(server),
    site = https(web);
  const id = u.pathname.split("/").filter(Boolean).pop();
  if (
    !id ||
    !/^[-\w]+$/.test(id) ||
    !(
      (u.host === git.host &&
        u.pathname === git.pathname.replace(/\/$/, "") + "/" + id) ||
      ((u.host === site.host ||
        (site.host === "www.overleaf.com" && u.host === "overleaf.com")) &&
        u.pathname.replace(/\/$/, "") ===
          site.pathname.replace(/\/$/, "") + "/project/" + id)
    )
  )
    throw Error("INVALID_PROJECT");
  return {
    url: server.replace(/\/$/, "") + "/" + id,
    webUrl: web.replace(/\/$/, "") + "/project/" + id,
    username: "git",
  };
}
