import assert from "node:assert/strict";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { openDb } from "../src/core/db.ts";
import { Mind } from "../src/core/mind.ts";
import { MemoryStore } from "../src/core/store.ts";
import type { Inspection, Memory, MemorySummary } from "../src/core/types.ts";
import { pageRuns, pageUrl } from "../src/open.ts";
import { startHttpServer } from "../src/serve.ts";

interface Reply {
  status: number;
  headers: Record<string, string>;
  text: string;
  json: any;
}

let mind: Mind;
let open: Server;
let locked: Server;
const port = (s: Server) => (s.address() as AddressInfo).port;

/** node:http rather than fetch, which won't send a foreign Host or Origin. */
const ask = (path: string, { method = "GET", headers = {}, body, server = open }: { method?: string; headers?: Record<string, string>; body?: unknown; server?: Server } = {}) =>
  new Promise<Reply>((done, fail) => {
    const json = body === undefined ? {} : { "content-type": "application/json" };
    const req = request({ port: port(server), host: "127.0.0.1", path, method, headers: { ...json, ...headers } }, async (res) => {
      const text = (await res.toArray()).join("");
      const parsed = res.headers["content-type"] === "application/json" && text ? JSON.parse(text) : null;
      done({ status: res.statusCode!, headers: res.headers as Record<string, string>, text, json: parsed });
    });
    req.on("error", fail).end(typeof body === "string" ? body : body === undefined ? undefined : JSON.stringify(body));
  });

const add = (title: string, more = {}) => mind.store.remember({ kind: "fact", title, project: "kolla", ...more }).memory;

before(async () => {
  mind = new Mind(new MemoryStore(openDb(":memory:")), null);
  open = await startHttpServer({ port: 0, host: "127.0.0.1", mind, log: () => {} });
  locked = await startHttpServer({ port: 0, host: "127.0.0.1", mind, token: "s3cret", allowedHosts: ["mind.example"], log: () => {} });
});
after(() => [open, locked].forEach((s) => (s.closeAllConnections(), s.close())));

describe("the page", () => {
  test("every file it imports is served as a script with its types stripped, and nothing else is", async () => {
    const page = await ask("/");
    assert.equal(page.status, 200);
    const seen = new Set<string>();
    const visit = async (path: string): Promise<void> => {
      if (seen.has(path)) return;
      seen.add(path);
      const { status, headers, text } = await ask(path);
      assert.equal(status, 200, path);
      assert.equal(headers["x-content-type-options"], "nosniff");
      if (!path.endsWith(".ts")) return;
      assert.match(headers["content-type"]!, /^text\/javascript/);
      assert.doesNotMatch(text, /\binterface \w+ \{|import type/);
      for (const m of text.matchAll(/from "(\.[^"]+)"/g)) await visit(new URL(m[1]!, `http://x${path}`).pathname);
    };
    for (const m of page.text.matchAll(/(?:href|src)="([^":#]+)"/g)) await visit(`/${m[1]}`);
    assert.ok(seen.size > 8);
    for (const m of (await ask("/web/style.css")).text.matchAll(/url\((fonts\/[^)]+)\)/g)) await visit(`/web/${m[1]}`);
    for (const path of ["/web/", "/web/tsconfig.json", "/web/../serve.ts", "/serve.ts", "/core/store.ts", "/web/%2e%2e/cli.ts", "/constructor", "/api", "/api/"])
      assert.equal((await ask(path)).status, 404, path);
    assert.equal((await ask("/", { method: "POST", body: {} })).status, 405);
  });

  test("the policy allows no inline or foreign code, no framing and no HTML from strings", async () => {
    const { headers, text } = await ask("/");
    const policy = headers["content-security-policy"]!;
    for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'"])
      assert.ok(policy.split("; ").includes(part), part);
    assert.doesNotMatch(policy, /unsafe|\*|https?:/);
    assert.doesNotMatch(text, /<style|style="|<script>|\son\w+=/);
    assert.equal(headers["x-frame-options"], "DENY");
  });
});

describe("the page's API", () => {
  test("lists, inspects and recalls without counting as an agent", async () => {
    const old = add("Sessions live in memory");
    const now = add("Sessions live in <b>Redis</b>", { body: "See memory #" + old.id, supersedes: [old.id] });
    const { memories } = (await ask("/api/memories")).json as { memories: MemorySummary[] };
    assert.deepEqual(memories.map((m) => [m.id, m.superseded_by]), [[old.id, now.id], [now.id, null]]);
    const seen = (await ask(`/api/memories/${now.id}`)).json as Inspection;
    assert.equal(seen.memory.title, "Sessions live in <b>Redis</b>"); // as written; the page shows it as text
    assert.deepEqual(seen.older.map((m) => m.id), [old.id]);
    const found = (await ask("/api/recall?q=where+do+sessions+live%3F&from=kolla")).json;
    assert.deepEqual(found.results.map((r: { id: number }) => r.id), [now.id]);
    assert.deepEqual([found.usual, found.semantic, found.embedder], [10, false, false]);
    assert.equal((await ask("/api/recall?q=sessions&superseded=1&project=kolla&kind=fact")).json.results.length, 2);
    assert.equal(mind.store.get(now.id)!.access_count, 0);
    assert.deepEqual((await ask("/api/context?project=kolla")).json.ids, [now.id]);
  });

  test("answers mistakes with a reason", async () => {
    for (const [path, status] of [
      ["/api/recall?q=", 400], [`/api/recall?q=${"x".repeat(1001)}`, 400], ["/api/recall?q=a&kind=nope", 400],
      ["/api/memories/999", 404], ["/api/memories/1e3", 404], ["/api/memories/-1", 404], ["/api/nope", 404],
    ] as const) {
      const { status: got, json } = await ask(path);
      assert.equal(got, status, path);
      assert.ok(json.error.message);
    }
    assert.equal((await ask("//")).status, 400);
  });

  test("changes importance and forgets, but only the version that was read", async () => {
    const m = add("Ports are claimed in a file");
    const path = `/api/memories/${m.id}`;
    const post = (action: string, body: unknown) => ask(`${path}/${action}`, { method: "POST", body });
    assert.equal((await post("importance", { importance: 5 })).status, 400); // didn't say what it saw
    for (const importance of [0, 6, 2.5, "5", null]) assert.equal((await post("importance", { importance, seen: m.updated_at })).status, 400);
    const changed = (await post("importance", { importance: 5, seen: m.updated_at })).json.memory as Memory;
    assert.equal(changed.importance, 5);
    mind.store.update(m.id, { body: "an agent added this" }, { now: Date.parse(changed.updated_at) + 5 });
    assert.equal((await post("forget", { seen: changed.updated_at })).status, 409);
    assert.ok(mind.store.get(m.id));
    assert.equal((await post("forget", { seen: mind.store.get(m.id)!.updated_at })).status, 200);
    assert.equal(mind.store.get(m.id), null);
    assert.equal((await post("forget", { seen: changed.updated_at })).status, 404);
    assert.equal((await ask(`${path}/forget`)).status, 404); // a GET never writes
  });

  test("refuses other sites, other local apps and other host names", async () => {
    const m = add("Stays where it is");
    const forget = (headers: Record<string, string>) => ask(`/api/memories/${m.id}/forget`, { method: "POST", body: { seen: m.updated_at }, headers });
    const own = `localhost:${port(open)}`;
    const refused: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" }, // localhost on another port
      { origin: "http://localhost:3000", host: own },
      { origin: "null" },
      { origin: "https://evil.example" },
      { host: "evil.example" },
      { host: `evil.example:${port(open)}`, origin: `http://evil.example:${port(open)}`, "sec-fetch-site": "same-origin" }, // a rebound name
    ];
    for (const headers of refused) {
      assert.equal((await forget(headers)).status, 403, JSON.stringify(headers));
      assert.equal((await ask("/api/memories", { headers })).status, 403, JSON.stringify(headers));
    }
    assert.equal((await forget({ "content-type": "text/plain" })).status, 415);
    assert.equal((await forget({ "content-type": "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await ask(`/api/memories/${m.id}/forget`, { method: "OPTIONS" })).headers["access-control-allow-origin"], undefined);
    assert.ok(mind.store.get(m.id));
    assert.equal((await forget({ origin: `http://${own}`, host: own, "sec-fetch-site": "same-origin" })).status, 200);
  });

  test("wants the token when the server has one, on every address that reads or writes", async () => {
    const m = add("Behind a token");
    const paths = ["/api/memories", `/api/memories/${m.id}`, "/api/recall?q=token", "/api/context", "/api/nope"];
    for (const path of paths) {
      assert.equal((await ask(path, { server: locked })).status, 401, path);
      assert.equal((await ask(path, { server: locked, headers: { authorization: "Bearer wrong" } })).status, 401, path);
    }
    const write = { method: "POST", body: { seen: m.updated_at }, server: locked };
    assert.equal((await ask(`/api/memories/${m.id}/forget`, write)).status, 401);
    assert.equal((await ask("/", { server: locked })).status, 200); // the page itself holds no memories; it asks for the token
    const headers = { authorization: "Bearer s3cret", host: "mind.example", origin: "https://mind.example" };
    assert.equal((await ask(`/api/memories/${m.id}/forget`, { ...write, headers })).status, 200);
  });
});

describe("mind open", () => {
  test("finds a running page, and knows when there is none", async () => {
    assert.equal(pageUrl("0.0.0.0", 7077), "http://localhost:7077/");
    assert.equal(pageUrl("mind.example", 80), "http://mind.example:80/");
    assert.equal(await pageRuns(pageUrl("127.0.0.1", port(open))), true);
    const gone = await startHttpServer({ port: 0, host: "127.0.0.1", mind, log: () => {} });
    const url = pageUrl("127.0.0.1", port(gone));
    await assert.rejects(startHttpServer({ port: port(gone), host: "127.0.0.1", mind, log: () => {} }), /already in use/);
    gone.closeAllConnections();
    await new Promise((done) => gone.close(done));
    assert.equal(await pageRuns(url), false);
  });
});
