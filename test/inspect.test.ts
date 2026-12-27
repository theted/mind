import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { openDb } from "../src/core/db.ts";
import { refsIn } from "../src/core/links.ts";
import { Mind } from "../src/core/mind.ts";
import { MemoryStore } from "../src/core/store.ts";
import { type RememberInput, StaleError } from "../src/core/types.ts";
import { fakeEmbedder } from "./helpers.ts";

let store: MemoryStore;
const add = (title: string, more: Partial<RememberInput> = {}, now?: number) => store.remember({ kind: "fact", title, ...more }, now).memory;
const ids = (ms: ({ id: number } | null)[]) => ms.map((m) => m?.id);

beforeEach(() => {
  store = new MemoryStore(openDb(":memory:"));
});

describe("references in a body", () => {
  test("reads [[id]], [[title]] and memory #id, but not a bare #id", () => {
    const text = "See [[12]], [[#13]] and [[Deploy with compose]]. Memories #14, #15 and #16 agree; so does memory #17. Fixed in PR #18.";
    const refs = refsIn(text);
    assert.deepEqual(refs.map((r) => r.target), [12, 13, "Deploy with compose", 14, 15, 16, 17]);
    assert.deepEqual(refs.slice(-2).map((r) => text.slice(r.start, r.end)), ["#16", "#17"]);
    assert.deepEqual(refsIn("[[]] [[ a ] memory 12 [[two\nlines]]"), []);
  });
});

describe("looking at one memory", () => {
  test("lineage goes both ways, nearest first, and survives a loop", () => {
    const [a, b] = [add("a", {}, 1), add("b", {}, 2)];
    const c = add("c", { supersedes: [b.id, a.id] }, 3);
    const d = add("d", { supersedes: [c.id] }, 4);
    assert.deepEqual(ids(store.lineage(c.id).newer), [d.id]);
    assert.deepEqual(ids(store.lineage(d.id).older), [c.id, b.id, a.id]);
    assert.deepEqual(ids(store.lineage(a.id).newer), [c.id, d.id]);
    store.supersede(d.id, a.id); // no caller does this, but a merged import could
    assert.deepEqual(ids(store.lineage(a.id).newer), [c.id, d.id]);
  });

  test("links resolve by id and title, the same project first, and are found from the other end", () => {
    const elsewhere = add("Use Compose v2", { project: "kolla" });
    const target = add("Use `compose` v2", { project: "notes" });
    const from = add("Deploys", { project: "notes", body: `See [[use compose v2]], memory #${elsewhere.id} and [[nothing here]].` });
    assert.deepEqual(store.links(from.id).links.map((l) => [l.target, l.memory?.id]), [
      ["use compose v2", target.id],
      [elsewhere.id, elsewhere.id],
      ["nothing here", undefined],
    ]);
    assert.deepEqual(ids(store.links(elsewhere.id).linkedFrom), [from.id]);
    store.forget(elsewhere.id);
    assert.equal(store.links(from.id).links[1]!.memory, null);
  });

  test("neighbours come from vectors when there are any, else from shared words", async () => {
    const [auth, login] = [add("Auth uses JWT", { project: "kolla" }), add("Login tokens expire after a day", { project: "notes" })];
    add("Bananas are yellow");
    const words = new Mind(store, null).inspect(auth.id)!;
    assert.deepEqual([words.relatedBy, ids(words.related)], ["words", []]);
    const mind = new Mind(store, fakeEmbedder());
    await mind.sync();
    const meaning = mind.inspect(auth.id)!;
    assert.deepEqual([meaning.relatedBy, ids(meaning.related)], ["meaning", [login.id]]);
    assert.equal(mind.inspect(999), null);
  });
});

describe("a person at the store", () => {
  test("peeking doesn't count as a recall", () => {
    const { id } = add("counted");
    assert.equal(store.recall({ query: "counted", peek: true }).length, 1);
    assert.equal(store.get(id)!.access_count, 0);
  });

  test("the overview has superseded memories but no forgotten ones, and no bodies", () => {
    const old = add("old", { body: "text" }, 1);
    add("new", { supersedes: [old.id] }, 2);
    store.forget(add("wrong").id);
    assert.deepEqual(store.overview().map((m) => [m.title, "body" in m]), [["old", false], ["new", false]]);
  });

  test("a write on a memory that changed meanwhile is refused", () => {
    const read = add("seen", {}, 1000);
    store.update(read.id, { body: "another agent was here" }, { now: 2000 });
    assert.throws(() => store.update(read.id, { importance: 5 }, { seen: read.updated_at }), StaleError);
    assert.throws(() => store.forget(read.id, { seen: read.updated_at }), StaleError);
    assert.equal(store.forget(read.id, { seen: store.get(read.id)!.updated_at }), true);
  });
});
