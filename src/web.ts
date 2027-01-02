import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { extname, join } from "node:path";
import type { Mind } from "./core/mind.ts";
import { KINDS, type Kind, MindError, RECALL_LIMIT, StaleError } from "./core/types.ts";
import { header, HttpError, readJson, send } from "./http.ts";

/**
 * The page for people: static files at /, and the JSON it reads and writes under /api. Every address is listed here,
 * so nothing else on disk can be asked for. The browser gets the TypeScript sources with the types stripped, at the
 * same relative paths as in src/, so their imports work unchanged.
 */
const FILES: Record<string, string> = {
  "/": "web/index.html",
  "/favicon.svg": "web/favicon.svg",
  "/web/style.css": "web/style.css",
  "/web/fonts/funnel-display-latin-wght-normal.woff2": "web/fonts/funnel-display-latin-wght-normal.woff2",
  "/web/fonts/funnel-sans-latin-wght-normal.woff2": "web/fonts/funnel-sans-latin-wght-normal.woff2",
  "/web/app.ts": "web/app.ts",
  "/web/api.ts": "web/api.ts",
  "/web/cores.ts": "web/cores.ts",
  "/web/dom.ts": "web/dom.ts",
  "/web/layout.ts": "web/layout.ts",
  "/web/motion.ts": "web/motion.ts",
  "/web/reader.ts": "web/reader.ts",
  "/web/text.ts": "web/text.ts",
  "/web/timeline.ts": "web/timeline.ts",
  "/core/links.ts": "core/links.ts",
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".ts": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/**
 * Memories are written by agents and may hold markup. The page only ever sets text, and this policy is the second lock:
 * no inline or foreign code, no framing, and (trusted types) no way to turn a string into HTML at all.
 */
const PAGE_HEADERS = {
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join("; "),
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-cache",
};

/** Node warns once that type stripping as a function is experimental; the same stripping runs every file here. */
const stripTypes = (source: string) => {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    return stripTypeScriptTypes(source);
  } finally {
    process.emitWarning = emitWarning;
  }
};

const load = (file: string) => {
  const bytes = readFileSync(join(import.meta.dirname, file));
  return extname(file) === ".ts" ? stripTypes(bytes.toString("utf8")) : bytes;
};

/**
 * True unless a browser says the request comes from another site or another local app (a different port is another
 * origin). Sec-Fetch-Site is sent over https and to localhost; plain http elsewhere leaves the Origin header.
 */
const fromThisPage = (req: IncomingMessage) => {
  const site = header(req, "sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = header(req, "origin");
  return !origin || (URL.canParse(origin) && new URL(origin).host === req.headers.host);
};

const MAX_QUERY = 1000;
const MAX_RESULTS = 50;

const flag = (v: string | null) => v === "1";

const whole = (v: unknown, name: string) => {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new HttpError(400, `${name} must be an integer`);
  return v;
};

/** The write body. `seen` is required: a person confirms what they read, not what the memory became since. */
const readWrite = async (req: IncomingMessage) => {
  // A form or a "simple" cross-site request can't carry this type, so it takes a preflight that nobody answers.
  if (!/^application\/json\b/i.test(header(req, "content-type") ?? "")) throw new HttpError(415, "send application/json");
  const body = await readJson(req);
  if (typeof body !== "object" || body === null) throw new HttpError(400, "send a JSON object");
  const { seen, importance } = body as Record<string, unknown>;
  if (typeof seen !== "string") throw new HttpError(400, "seen must be the memory's updated_at");
  return { seen, importance };
};

/** Handles the page and its API; answers false for any other path. `authorized` is the bearer token check. */
export const createWeb = (mind: Mind, authorized: (req: IncomingMessage) => boolean) => {
  const cache = new Map<string, string | Buffer>();

  const page = (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "use GET");
    const file = FILES[path]!;
    const body = cache.get(path) ?? load(file);
    cache.set(path, body);
    res.writeHead(200, { ...PAGE_HEADERS, "content-type": TYPES[extname(file)] }).end(req.method === "HEAD" ? undefined : body);
  };

  const recall = async (q: URLSearchParams) => {
    const query = q.get("q")?.trim() ?? "";
    if (!query || query.length > MAX_QUERY) throw new HttpError(400, `q must be 1 to ${MAX_QUERY} characters`);
    const { memories, semantic } = await mind.recall({
      query,
      project: q.get("project") ?? undefined,
      boostProject: q.get("from"),
      kind: (q.get("kind") as Kind | null) ?? undefined,
      limit: MAX_RESULTS,
      includeSuperseded: flag(q.get("superseded")),
      peek: true,
    });
    return { results: memories.map(({ id, score }) => ({ id, score })), usual: RECALL_LIMIT, semantic, embedder: mind.embedder !== null };
  };

  const api = async (req: IncomingMessage, url: URL): Promise<unknown> => {
    const [, , name, idText, action] = url.pathname.split("/");
    const id = idText === undefined ? undefined : /^\d{1,15}$/.test(idText) ? Number(idText) : null;

    if (req.method === "GET") {
      if (name === "memories" && id === undefined) return { kinds: KINDS, memories: mind.store.overview() };
      if (name === "recall" && id === undefined) return recall(url.searchParams);
      if (name === "context" && id === undefined) {
        const { project, global } = mind.store.context(url.searchParams.get("project"));
        return { ids: [...project, ...global].map((m) => m.id) };
      }
      if (name === "memories" && id != null && action === undefined) {
        const found = mind.inspect(id);
        if (!found) throw new HttpError(404, `memory #${id} not found`);
        return found;
      }
    }
    if (req.method === "POST" && name === "memories" && id != null) {
      if (action === "importance") {
        const { seen, importance } = await readWrite(req);
        return { memory: await mind.update(id, { importance: whole(importance, "importance") }, { seen }) };
      }
      if (action === "forget") {
        const { seen } = await readWrite(req);
        if (!mind.store.forget(id, { seen })) throw new HttpError(404, `memory #${id} not found`);
        return { forgotten: id };
      }
    }
    throw new HttpError(404, "not found");
  };

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (Object.hasOwn(FILES, url.pathname)) {
      page(req, res, url.pathname);
      return true;
    }
    if (!url.pathname.startsWith("/api/")) return false;
    if (!fromThisPage(req)) throw new HttpError(403, "only mind's own page can use this");
    if (!authorized(req)) throw new HttpError(401, "unauthorized");
    try {
      send(res, 200, await api(req, url));
    } catch (e) {
      if (e instanceof StaleError) throw new HttpError(409, e.message);
      if (e instanceof MindError) throw new HttpError(400, e.message);
      throw e;
    }
    return true;
  };
};
