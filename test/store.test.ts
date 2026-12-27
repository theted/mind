import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { backupDb, openDb } from "../src/core/db.ts";
import { projectRoots, resolveProject } from "../src/core/project.ts";
import { MemoryStore, toFtsQuery } from "../src/core/store.ts";
import { migrations } from "../src/core/schema.ts";
import { duplicateNote } from "../src/format.ts";

let dir: string;
let store: MemoryStore;
const dbPath = () => join(dir, "mind.db");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mind-test-"));
  store = new MemoryStore(openDb(dbPath()));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("schema", () => {
  test("migrates to latest version, idempotently", () => {
    const db = openDb(dbPath());
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, migrations.length);
    assert.equal((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  });
});

describe("remember / recall", () => {
  test("round-trips and ranks by relevance", () => {
    store.remember({ kind: "gotcha", title: "EC2 deploy needs docker compose v2", body: "Use `docker compose`, not docker-compose", project: "snippets" });
    store.remember({ kind: "fact", title: "Kolla indexes videos with ffprobe", project: "kolla" });
    const res = store.recall({ query: "docker deploy" });
    assert.equal(res.length, 1);
    assert.match(res[0]!.title, /EC2/);
    assert.ok(res[0]!.score! > 0);
  });

  test("stemming and prefix matching", () => {
    store.remember({ kind: "howto", title: "Deploying the frontend to S3" });
    assert.equal(store.recall({ query: "deploy" }).length, 1);
    assert.equal(store.recall({ query: "front*" }).length, 1);
  });

  test("ignores stop words unless the query has nothing else", () => {
    store.remember({ kind: "fact", title: "Prefer arrow functions for callbacks" });
    const deploy = store.remember({ kind: "howto", title: "Deploy with the release script" }).memory;
    assert.deepEqual(store.recall({ query: "how do we deploy" }).map((m) => m.id), [deploy.id]);
    assert.deepEqual(store.recall({ query: "recipe for banana bread" }), []);
    assert.equal(toFtsQuery("the"), '"the"');
    assert.equal(toFtsQuery("how* to"), '"how"*');
    assert.equal(toFtsQuery("what is docker for?"), '"docker"');
    assert.equal(toFtsQuery("(why) are cookies used, if at all?"), '"cookies" OR "used," OR "all?"');
  });

  test("hostile query syntax does not throw", () => {
    store.remember({ kind: "fact", title: "quote test" });
    for (const q of [`"unbalanced`, "AND OR NOT", "a:b", "(x", "NEAR(", "*", "-foo", "nul\0byte", "\0"]) assert.doesNotThrow(() => store.recall({ query: q }));
    assert.equal(toFtsQuery('  "  '), null);
  });

  test("boosts current project, then global, over other projects", () => {
    const other = store.remember({ kind: "fact", title: "tailwind config lives in root", project: "guitar" }).memory;
    const global = store.remember({ kind: "fact", title: "tailwind config prefers css variables", project: "global" }).memory;
    const mine = store.remember({ kind: "fact", title: "tailwind config uses glass tokens", project: "kolla" }).memory;
    const ids = store.recall({ query: "tailwind config", boostProject: "kolla" }).map((m) => m.id);
    assert.deepEqual(ids, [mine.id, global.id, other.id]);
  });

  test("project filter restricts to project + global", () => {
    store.remember({ kind: "fact", title: "nginx proxy setup", project: "kolla" });
    store.remember({ kind: "fact", title: "nginx global defaults", project: null });
    store.remember({ kind: "fact", title: "nginx on notes", project: "notes" });
    const projects = store.recall({ query: "nginx", project: "kolla" }).map((m) => m.project);
    assert.deepEqual(projects.sort(), ["kolla", null].sort());
    assert.deepEqual(store.recall({ query: "nginx", project: "global" }).map((m) => m.project), [null]);
  });

  test("tracks access", () => {
    const { memory } = store.remember({ kind: "fact", title: "access counting works" });
    store.recall({ query: "access" });
    store.recall({ query: "counting" });
    assert.equal(store.get(memory.id)!.access_count, 2);
  });
});

describe("dedupe, update, supersede, forget", () => {
  test("rejects duplicates within a project (whitespace/case-insensitive title)", () => {
    const a = store.remember({ kind: "fact", title: "Same thing", body: "x", project: "kolla" });
    const b = store.remember({ kind: "fact", title: "  same   THING ", body: "x ", project: "kolla" });
    assert.equal(b.duplicate, true);
    assert.equal(b.memory.id, a.memory.id);
    assert.equal(store.remember({ kind: "fact", title: "Same thing", body: "x", project: "notes" }).duplicate, false);
  });

  test("a duplicate still supersedes what it is told to", () => {
    const old = store.remember({ kind: "decision", title: "auth via sessions" }).memory;
    const neu = store.remember({ kind: "decision", title: "auth via JWT" }).memory;
    const again = store.remember({ kind: "decision", title: "auth via JWT", supersedes: [old.id, neu.id] });
    assert.deepEqual([again.duplicate, again.memory.id], [true, neu.id]);
    assert.equal(store.get(old.id)!.superseded_by, neu.id);
    assert.equal(store.get(neu.id)!.superseded_by, null);
  });

  test("going back to a superseded memory makes it current again", () => {
    const a = store.remember({ kind: "decision", title: "auth via sessions" }).memory;
    const b = store.remember({ kind: "decision", title: "auth via JWT", supersedes: [a.id] }).memory;
    const c = store.remember({ kind: "decision", title: "auth via passkeys", supersedes: [b.id] }).memory;
    const stale = store.remember({ kind: "decision", title: "auth via sessions" }).memory;
    assert.match(duplicateNote(stale), new RegExp(`#${b.id} replaced`)); // on its own it stays hidden, and says so
    const back = store.remember({ kind: "decision", title: "auth via sessions", supersedes: [c.id] }).memory;
    assert.equal(back.id, a.id);
    assert.deepEqual(store.recall({ query: "auth" }).map((m) => m.id), [a.id]);
    assert.throws(() => store.remember({ kind: "decision", title: "auth via sessions", supersedes: [999] }), /not found/);
  });

  test("update keeps FTS in sync", () => {
    const { memory } = store.remember({ kind: "fact", title: "uses postgres" });
    store.update(memory.id, { title: "uses sqlite" });
    assert.equal(store.recall({ query: "postgres" }).length, 0);
    assert.equal(store.recall({ query: "sqlite" }).length, 1);
  });

  test("superseded memories are hidden unless asked for", () => {
    const old = store.remember({ kind: "decision", title: "auth via sessions" }).memory;
    const neu = store.remember({ kind: "decision", title: "auth via JWT", body: "sessions dropped", supersedes: [old.id] }).memory;
    assert.deepEqual(store.recall({ query: "auth" }).map((m) => m.id), [neu.id]);
    assert.equal(store.recall({ query: "auth", includeSuperseded: true }).length, 2);
    assert.equal(store.get(old.id)!.superseded_by, neu.id);
  });

  test("forget soft-deletes and allows re-adding", () => {
    const { memory } = store.remember({ kind: "fact", title: "temporary" });
    assert.equal(store.forget(memory.id), true);
    assert.equal(store.get(memory.id), null);
    assert.equal(store.recall({ query: "temporary" }).length, 0);
    assert.equal(store.remember({ kind: "fact", title: "temporary" }).duplicate, false);
    assert.equal(store.forget(memory.id), false);
  });

  test("forgetting a replacement makes what it superseded visible again (MND-01)", () => {
    const old = store.remember({ kind: "decision", title: "auth via sessions" }).memory;
    const gone = store.remember({ kind: "decision", title: "auth via cookies" }).memory;
    const neu = store.remember({ kind: "decision", title: "auth via JWT", supersedes: [old.id, gone.id] }).memory;
    store.forget(gone.id);
    store.forget(neu.id);
    assert.deepEqual(store.recall({ query: "auth" }).map((m) => m.id), [old.id]);
    assert.equal(store.get(old.id)!.superseded_by, null);
    assert.equal(store.get(gone.id), null); // forgotten itself: stays hidden
  });

  test("forgetting the head of a chain makes the previous version live again (MND-01)", () => {
    const a = store.remember({ kind: "decision", title: "chain alpha" }).memory;
    const b = store.remember({ kind: "decision", title: "chain beta", supersedes: [a.id] }).memory;
    const c = store.remember({ kind: "decision", title: "chain gamma", supersedes: [b.id] }).memory;
    store.forget(c.id);
    assert.equal(store.get(b.id)!.superseded_by, null);
    assert.equal(store.get(a.id)!.superseded_by, b.id);
    assert.deepEqual(store.recall({ query: "chain" }).map((m) => m.id), [b.id]);
  });

  test("forgetting a middle node keeps older versions hidden and re-points them (MND-01)", () => {
    const a = store.remember({ kind: "decision", title: "chain alpha" }).memory;
    const b = store.remember({ kind: "decision", title: "chain beta", supersedes: [a.id] }).memory;
    const c = store.remember({ kind: "decision", title: "chain gamma", supersedes: [b.id] }).memory;
    store.forget(b.id);
    assert.equal(store.get(a.id)!.superseded_by, c.id);
    assert.deepEqual(store.recall({ query: "chain" }).map((m) => m.id), [c.id]);
  });

  test("recall still returns results when the DB is write-locked (MND-03)", () => {
    store.remember({ kind: "fact", title: "locked recall works" });
    const other = openDb(dbPath());
    other.exec("BEGIN IMMEDIATE");
    try {
      assert.equal(store.recall({ query: "locked" }).length, 1);
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
  });

  test("update reads inside its write transaction (MND-04)", () => {
    const { memory } = store.remember({ kind: "fact", title: "to be edited" });
    const other = new MemoryStore(openDb(dbPath()));
    other.update(memory.id, { body: "first" });
    assert.equal(store.update(memory.id, { title: "edited" }).body, "first"); // sees the other writer's change
    other.forget(memory.id);
    assert.throws(() => store.update(memory.id, { title: "again" }), /not found/);
  });

  test("validates input", () => {
    assert.throws(() => store.remember({ kind: "nope" as never, title: "x" }), /invalid kind/);
    assert.throws(() => store.remember({ kind: "fact", title: "  " }), /title/);
    assert.throws(() => store.remember({ kind: "fact", title: "x", importance: 9 }), /importance/);
  });

  test("a failed write rolls back and leaves the store usable", () => {
    const a = store.remember({ kind: "fact", title: "kept" }).memory;
    assert.throws(() => store.remember({ kind: "fact", title: "dangling", supersedes: [9999] }), /not found/);
    assert.equal(store.recall({ query: "dangling" }).length, 0);
    assert.equal(store.get(a.id)!.title, "kept");
    assert.equal(store.remember({ kind: "fact", title: "after rollback" }).duplicate, false);
  });
});

describe("context, export/import", () => {
  test("context ranks by importance and includes global preferences", () => {
    store.remember({ kind: "fact", title: "minor", project: "kolla", importance: 1 });
    store.remember({ kind: "gotcha", title: "critical", project: "kolla", importance: 5 });
    store.remember({ kind: "preference", title: "concise commits", project: "global" });
    store.remember({ kind: "fact", title: "unimportant global", project: "global", importance: 2 });
    const ctx = store.context("kolla");
    assert.deepEqual(ctx.project.map((m) => m.title), ["critical", "minor"]);
    assert.deepEqual(ctx.global.map((m) => m.title), ["concise commits"]);
  });

  test("export -> import into a fresh DB preserves supersede links and skips dupes", () => {
    const a = store.remember({ kind: "fact", title: "v1" }).memory;
    store.remember({ kind: "fact", title: "v2", supersedes: [a.id] });
    const rows = [...store.exportRows()];
    const fresh = new MemoryStore(openDb(join(dir, "other.db")));
    assert.deepEqual(fresh.importRows(rows), { imported: 2, skipped: 0 });
    assert.deepEqual(fresh.importRows(rows), { imported: 0, skipped: 2 });
    const byTitle = Object.fromEntries(fresh.list({ includeSuperseded: true }).map((m) => [m.title, m]));
    const [v1, v2] = [byTitle.v1, byTitle.v2];
    assert.equal(v1!.superseded_by, v2!.id);
  });
});

describe("importing into a store that has some of it", () => {
  test("an old version stays hidden when its replacement was already there", () => {
    const v1 = store.remember({ kind: "fact", title: "v1" }).memory;
    store.remember({ kind: "fact", title: "v2", supersedes: [v1.id] });
    const other = new MemoryStore(openDb(join(dir, "other.db")));
    other.remember({ kind: "fact", title: "unrelated" });
    const v2 = other.remember({ kind: "fact", title: "v2" }).memory;
    assert.deepEqual(other.importRows([...store.exportRows()]), { imported: 1, skipped: 1 });
    assert.deepEqual(other.recall({ query: "v1 v2" }).map((m) => m.id), [v2.id]);
  });

  test("forgotten memories are not imported twice", () => {
    store.forget(store.remember({ kind: "fact", title: "wrong" }).memory.id);
    const rows = [...store.exportRows()];
    const other = new MemoryStore(openDb(join(dir, "other.db")));
    assert.deepEqual(other.importRows(rows), { imported: 1, skipped: 0 });
    assert.deepEqual(other.importRows(rows), { imported: 0, skipped: 1 });
    assert.equal(other.stats().deleted, 1);
  });
});

describe("project resolution", () => {
  const withRoot = (value: string, fn: () => void) => {
    const prev = process.env.MIND_ROOT;
    process.env.MIND_ROOT = value;
    try {
      fn();
    } finally {
      if (prev === undefined) delete process.env.MIND_ROOT;
      else process.env.MIND_ROOT = prev;
    }
  };

  test("maps nested paths, worktrees and the root", () => {
    const root = join(dir, "Playground");
    mkdirSync(join(root, "kolla/client/src"), { recursive: true });
    mkdirSync(join(root, "kolla-feature"), { recursive: true });
    writeFileSync(join(root, "kolla-feature/.git"), `gitdir: ${root}/kolla/.git/worktrees/kolla-feature\n`);
    withRoot(root, () => {
      assert.equal(resolveProject(join(root, "kolla/client/src")), "kolla");
      assert.equal(resolveProject(join(root, "kolla-feature")), "kolla");
      assert.equal(resolveProject(root), null);
    });
  });

  test("supports several roots, preferring the most specific", () => {
    const [play, work] = [join(dir, "Playground"), join(dir, "work")];
    const nested = join(work, "clients");
    for (const d of [join(play, "kolla"), join(work, "api/src"), join(nested, "acme/web")]) mkdirSync(d, { recursive: true });
    withRoot([play, work, nested].join(delimiter), () => {
      assert.equal(resolveProject(join(play, "kolla")), "kolla");
      assert.equal(resolveProject(join(work, "api/src")), "api");
      assert.equal(resolveProject(join(nested, "acme/web")), "acme");
      assert.equal(resolveProject(nested), null);
    });
  });

  test("parses MIND_ROOT like PATH", () => {
    withRoot(["~/code", "", " /srv/repos ", "~/code"].join(delimiter), () => {
      assert.deepEqual(projectRoots(), [join(homedir(), "code"), resolve("/srv/repos")]);
    });
    withRoot("", () => assert.deepEqual(projectRoots(), []));
  });

  test("outside every root, a non-git directory is global", () => {
    const loose = join(dir, "loose");
    mkdirSync(loose);
    withRoot("", () => assert.equal(resolveProject(loose), null));
  });
});

describe("backup", () => {
  test("writes timestamped copies, readable, and keeps only the newest N (MND-02)", () => {
    store.remember({ kind: "fact", title: "back me up" });
    const db = openDb(dbPath());
    const out = join(dir, "backups");
    for (let i = 0; i < 4; i++) backupDb(db, out, 2, new Date(Date.UTC(2026, 0, 1, 0, 0, i)));
    const same = backupDb(db, out, 3, new Date(Date.UTC(2026, 0, 1, 0, 0, 3))); // same second: no overwrite
    assert.equal(readdirSync(out).length, 3);
    assert.match(same.file, /mind-20260101-000003-1\.db$/);
    const copy = new MemoryStore(openDb(same.file));
    assert.equal(copy.recall({ query: "back" }).length, 1);
  });

  test("same-second collisions: --keep 1 keeps the file just written, no tmp left behind (MND-02)", () => {
    store.remember({ kind: "fact", title: "back me up" });
    const db = openDb(dbPath());
    const out = join(dir, "backups2");
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));
    backupDb(db, out, 5, at);
    backupDb(db, out, 5, at);
    const last = backupDb(db, out, 1, at);
    assert.match(last.file, /mind-20260101-000000-2\.db$/);
    assert.deepEqual(readdirSync(out), ["mind-20260101-000000-2.db"]);
  });
});

describe("concurrency", () => {
  test("parallel writer processes don't hit 'database is locked'", { timeout: 60_000 }, async () => {
    const script = join(import.meta.dirname, "../src/cli.ts");
    const env = { ...process.env, MIND_DB: dbPath(), MIND_EMBED_URL: "" };
    const codes = await Promise.all(
      Array.from(
        { length: 6 },
        (_, w) =>
          new Promise<number | null>((done) =>
            spawn(
              "bash",
              ["-c", `for i in $(seq 1 5); do "${process.execPath}" "${script}" remember "worker ${w} note $i" -k fact -p global >/dev/null || exit 1; done`],
              { env, stdio: "ignore" },
            ).on("close", done),
          ),
      ),
    );
    assert.ok(codes.every((c) => c === 0));
    assert.equal(store.stats().memories, 30);
  });
});
