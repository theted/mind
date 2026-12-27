import { spawn } from "node:child_process";
import { MindError } from "./core/types.ts";

const OPENERS: Partial<Record<NodeJS.Platform, [command: string, ...args: string[]]>> = {
  darwin: ["open"],
  win32: ["cmd", "/c", "start", ""],
};

/** The address a browser on this machine uses for a server bound to `host`. */
export const pageUrl = (host: string, port: number) =>
  `http://${["127.0.0.1", "0.0.0.0", "::", "::1"].includes(host) ? "localhost" : host}:${port}/`;

/** True when a mind server with the page answers at `url`, false when nothing does. Throws when something else has the port. */
export const pageRuns = async (url: string): Promise<boolean> => {
  const get = (path: string) => fetch(new URL(path, url), { signal: AbortSignal.timeout(3_000) });
  let health: Response;
  try {
    health = await get("health");
  } catch {
    return false;
  }
  if (health.status === 403) throw new MindError(`the server at ${url} doesn't accept that host name; add it to MIND_ALLOWED_HOSTS`);
  const body = (await health.json().catch(() => null)) as { ok?: boolean; semantic?: unknown } | null;
  if (!body?.ok || !("semantic" in body)) throw new MindError(`something else answers at ${url}; pick another port with --port or MIND_PORT`);
  const page = await get("/");
  if (!page.headers.get("content-type")?.startsWith("text/html")) throw new MindError(`the mind server at ${url} is an older version without the page; restart it`);
  return true;
};

/** Hand an address to the desktop's browser. Without one (over ssh, say) the printed address has to do. */
export const openBrowser = (url: string) => {
  const [command, ...args] = OPENERS[process.platform] ?? ["xdg-open"];
  spawn(command, [...args, url], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
};
