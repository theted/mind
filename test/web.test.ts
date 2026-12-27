import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { MemorySummary } from "../src/core/types.ts";
import { buckets, byProject, cellAt, type Filter, freshness, layTray, markLabel, markUnit, passes, scaleFor, startOf } from "../src/web/layout.ts";
import { parseBody, parseInline } from "../src/web/text.ts";

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const memory = (id: number, more: Partial<MemorySummary> = {}): MemorySummary => ({
  id,
  project: "kolla",
  kind: "fact",
  title: `memory ${id}`,
  importance: 3,
  created_at: new Date(at(2026, 11, id)).toISOString(),
  updated_at: new Date(at(2026, 11, id)).toISOString(),
  last_accessed_at: null,
  access_count: 0,
  superseded_by: null,
  ...more,
});

describe("body text", () => {
  test("paragraphs, lists, headings and code", () => {
    const blocks = parseBody("# Why\nfirst line\nsecond line\n\n- one\n  goes on\n  - deeper\n\n2. two\n```sh\n# not a heading\n```\nend");
    assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "list", "code", "paragraph"]);
    assert.deepEqual(blocks[1], { type: "paragraph", inline: [{ type: "text", text: "first line\nsecond line" }] });
    const list = blocks[2]!;
    assert.ok(list.type === "list");
    assert.deepEqual(list.items.map((i) => [i.depth, i.number, i.inline.map((x) => x.text).join("")]), [[0, null, "one\ngoes on"], [1, null, "deeper"], [0, 2, "two"]]);
    assert.deepEqual(blocks[3], { type: "code", text: "# not a heading" });
    assert.deepEqual(parseBody("```\nnever closed").at(-1), { type: "code", text: "never closed" });
    assert.deepEqual(parseBody(""), []);
  });

  test("code, bold, addresses and references; markup and script addresses stay text", () => {
    assert.deepEqual(parseInline("Run `a **b** [[1]]`, see **this** (https://example.org/x?a=1). Also memory #12 and [[Old way]]."), [
      { type: "text", text: "Run " },
      { type: "code", text: "a **b** [[1]]" },
      { type: "text", text: ", see " },
      { type: "strong", text: "this" },
      { type: "text", text: " (" },
      { type: "url", text: "https://example.org/x?a=1" },
      { type: "text", text: "). Also memory " },
      { type: "ref", text: "#12", target: 12 },
      { type: "text", text: " and " },
      { type: "ref", text: "Old way", target: "Old way" },
      { type: "text", text: "." },
    ]);
    for (const hostile of ["<img src=x onerror=alert(1)>", "[x](javascript:alert(1))", "javascript:alert(1)", "https://", "http://..."])
      assert.deepEqual(parseInline(hostile), [{ type: "text", text: hostile }]);
  });
});

describe("drill cores", () => {
  const labelWidth = (label: string) => label.length * 6;

  test("layers run oldest to newest, wider when they matter more, with a mark at each new month", () => {
    const layers = [memory(1, { created_at: new Date(at(2026, 10, 30)).toISOString(), importance: 1 }), memory(2, { importance: 5 }), memory(3)];
    const tray = layTray(layers, { width: 400, scale: 1, unit: "month", labelWidth });
    assert.deepEqual(tray.marks.map((m) => m.label), ["Oct", "Nov"]);
    assert.deepEqual(tray.cells.map((c) => c.w), [3, 17, 8]);
    assert.ok(tray.cells[1]!.x >= tray.marks[1]!.x + tray.marks[1]!.w);
    assert.equal(tray.lines, 1);
  });

  test("wraps inside the width without overlaps, and a mark moves down with its layer", () => {
    const layers = Array.from({ length: 400 }, (_, i) => memory(i, { importance: (i % 5) + 1, created_at: new Date(at(2025, 1, 1) + i * 86_400_000).toISOString() }));
    const { cells, marks, lines } = layTray(layers, { width: 300, scale: 1, unit: "month", labelWidth });
    assert.ok(lines > 5);
    for (const [i, c] of cells.entries()) {
      assert.ok(c.x >= 0 && c.x + c.w <= 300);
      const next = cells[i + 1];
      if (next?.line === c.line) assert.ok(next.x > c.x + c.w);
    }
    for (const m of marks) assert.ok(cells.some((c) => c.line === m.line && c.x === m.x + m.w), `${m.label} ends a line`);
  });

  test("a click finds the nearest thin layer, and nothing in the open", () => {
    const { cells, end } = layTray([memory(1, { importance: 1 }), memory(2, { importance: 1 })], { width: 300, scale: 1, unit: "month", labelWidth });
    assert.equal(cellAt(cells, cells[1]!.x + 1, 0)!.id, 2);
    assert.equal(cellAt(cells, end + 3, 0)!.id, 2);
    assert.equal(cellAt(cells, end + 30, 0), null);
    assert.equal(cellAt(cells, cells[0]!.x, 1), null);
  });

  test("scale, age and marks follow the store", () => {
    assert.ok(scaleFor(50) > scaleFor(1500) && scaleFor(1500) > scaleFor(100_000));
    const now = at(2026, 12, 28);
    assert.equal(freshness(new Date(now - 120 * 86_400_000).toISOString(), now), 0.5);
    assert.equal(freshness(new Date(now + 1000).toISOString(), now), 1);
    assert.deepEqual([markUnit(at(2026, 10, 1), now), markUnit(at(2025, 1, 1), now), markUnit(at(2020, 1, 1), now)], ["month", "quarter", "year"]);
    assert.deepEqual([markLabel(at(2026, 1, 1), "month"), markLabel(at(2026, 4, 1), "quarter"), markLabel(at(2026, 1, 1), "year")], ["Jan 26", "Apr 26", "2026"]);
  });
});

describe("time and filters", () => {
  test("buckets cover every period up to now and lose nothing", () => {
    const now = at(2026, 12, 28);
    const days = buckets([at(2026, 12, 20), at(2026, 12, 20, 23), at(2026, 12, 25, 0)], now);
    assert.deepEqual([days.unit, days.buckets.map((b) => b.count)], ["day", [2, 0, 0, 0, 0, 1, 0, 0, 0]]);
    const times = Array.from({ length: 500 }, (_, i) => now - i * 86_400_000);
    const weeks = buckets(times, now);
    assert.equal(weeks.unit, "week");
    assert.equal(weeks.buckets.reduce((n, b) => n + b.count, 0), 500);
    assert.ok(weeks.buckets.every((b) => new Date(b.start).getDay() === 1 && new Date(b.start).getHours() === 0)); // across clock changes
    assert.equal(buckets([now + 5 * 86_400_000], now).buckets.at(-1)!.count, 1); // written by a clock that was ahead
    assert.deepEqual(buckets([], now).buckets, []);
    assert.equal(startOf(at(2026, 12, 27), "week"), at(2026, 12, 21, 0));
  });

  test("filters combine; the project is optional for recall results", () => {
    const all: Filter = { project: null, kind: null, min: 1, range: null, replaced: true };
    const m = memory(1, { superseded_by: 2 });
    assert.ok(passes(m, all));
    assert.ok(!passes(m, { ...all, replaced: false }));
    assert.ok(!passes(m, { ...all, min: 4 }));
    assert.ok(!passes(m, { ...all, kind: "gotcha" }));
    assert.ok(!passes(m, { ...all, project: "global" }));
    assert.ok(passes(m, { ...all, project: "global" }, { project: false }));
    assert.ok(passes(memory(1), { ...all, range: [at(2026, 11, 1, 0), at(2026, 11, 2, 0)] }));
    assert.ok(!passes(memory(2), { ...all, range: [at(2026, 11, 1, 0), at(2026, 11, 2, 0)] }));
  });

  test("global comes first, then the largest project", () => {
    const list = [memory(1, { project: "notes" }), memory(2), memory(3), memory(4, { project: null })];
    assert.deepEqual(byProject(list).map((p) => [p.name, p.layers.length]), [["global", 1], ["kolla", 2], ["notes", 1]]);
  });
});
