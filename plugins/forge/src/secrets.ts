import { spawn } from "node:child_process";
import {
  chmodSync,
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export interface SecretStore {
  readonly backendName: "keychain" | "secret-tool" | "file";
  get(id: string): Promise<string | undefined>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
  has(id: string): Promise<boolean>;
}
export function accountKey(id: string) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,90}$/.test(id))
    throw Error("INVALID_ACCOUNT");
  return id;
}
export function run(
  file: string,
  args: string[],
  stdin = "",
  signal?: AbortSignal,
) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(file, args, {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 15000,
      signal,
    });
    const fail = () => reject(Error("SECRET_UNAVAILABLE"));
    let out = "";
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("data", (b) => {
      out += b;
    });
    child.on("close", (code) => (code === 0 ? resolve(out.trim()) : fail()));
    child.stdin.end(stdin);
  });
}
export function nativeStore(mac: boolean, exec = run): SecretStore {
  const file = mac ? "/usr/bin/security" : "secret-tool";
  const args = (id: string) =>
    mac
      ? ["-s", "heph.forge", "-a", accountKey(id)]
      : ["service", "heph.forge", "account", accountKey(id)];
  return {
    backendName: mac ? "keychain" : "secret-tool",
    async get(id) {
      const data = await exec(
        file,
        mac
          ? ["find-generic-password", ...args(id), "-w"]
          : ["lookup", ...args(id)],
      ).catch(() => undefined);
      return data ? Buffer.from(data, "base64").toString() : undefined;
    },
    async set(id, value) {
      const encoded = Buffer.from(value).toString("base64");
      if (mac)
        await exec(
          file,
          ["-i"],
          `add-generic-password -U -s "heph.forge" -a "${accountKey(id)}" -w "${encoded}"\n`,
        );
      else
        await exec(file, ["store", "--label=Heph Forge", ...args(id)], encoded);
      if ((await this.get(id)) !== value) throw Error("SECRET_UNAVAILABLE");
    },
    async delete(id) {
      await exec(file, [
        mac ? "delete-generic-password" : "clear",
        ...args(id),
      ]);
    },
    async has(id) {
      return !!(await this.get(id));
    },
  };
}
export function fileStore(dir: string): SecretStore {
  const path = join(dir, "secrets.json");
  function read(): Map<string, string> {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw Error("UNSAFE_DIRECTORY");
    chmodSync(dir, 0o700);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return new Map();
    if (!stat.isFile()) throw Error("UNSAFE_FILE");
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const s = fstatSync(fd);
      if (!s.isFile() || s.nlink !== 1 || s.mode & 0o077)
        throw Error("UNSAFE_FILE");
      return new Map(Object.entries(JSON.parse(readFileSync(fd, "utf8"))));
    } finally {
      closeSync(fd);
    }
  }
  function save(map: Map<string, string>) {
    const tmp = path + "." + randomUUID();
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(Object.fromEntries(map)));
      renameSync(tmp, path);
    } finally {
      closeSync(fd);
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }
  return {
    backendName: "file",
    async get(id) {
      return read().get(id);
    },
    async has(id) {
      return read().has(id);
    },
    async set(id, value) {
      save(read().set(accountKey(id), value));
    },
    async delete(id) {
      const map = read();
      map.delete(id);
      save(map);
    },
  };
}
export async function secretStore(
  dir: string,
  platform = process.platform,
  env = process.env,
  exec = run,
) {
  if (env.HEPH_FORGE_SECRET_BACKEND !== "file") {
    try {
      if (platform === "darwin") {
        await exec("/usr/bin/security", ["show-keychain-info"]);
        return nativeStore(true, exec);
      }
      if (platform === "linux" && env.DBUS_SESSION_BUS_ADDRESS) {
        await exec("which", ["secret-tool"]);
        // An empty search is not evidence that a service is unavailable.
        await exec("gdbus", [
          "call",
          "--session",
          "--dest",
          "org.freedesktop.secrets",
          "--object-path",
          "/org/freedesktop/secrets",
          "--method",
          "org.freedesktop.DBus.Peer.Ping",
        ]);
        return nativeStore(false, exec);
      }
    } catch {
      /* No unlocked OS store on this daemon. */
    }
  }
  return fileStore(dir);
}
