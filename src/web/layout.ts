import type { Kind, MemorySummary } from "../core/types.ts";

// The arithmetic behind the drawing, free of the DOM so the tests can run it in Node.

const DAY_MS = 86_400_000;

/** A layer's width by importance (1 to 5), before scaling. */
const WIDTHS = [3, 5, 8, 12, 17];
const GAP = 1;
const MARK_PADDING = 7;

/** Small stores get roomy layers; at a few thousand memories they shrink until a layer is just wide enough to hit. */
export const scaleFor = (count: number) => Math.min(1.25, Math.max(0.55, Math.sqrt(600 / Math.max(count, 1))));

export const layerWidth = (importance: number, scale: number) => Math.max(2.5, WIDTHS[importance - 1]! * scale);

/** How strongly recall weighs a memory's age (see core/rank.ts: half of the boost is gone after 120 days). */
export const freshness = (updated: string, now: number) => Math.min(1, 0.5 ** ((now - Date.parse(updated)) / DAY_MS / 120));

export type Unit = "day" | "week" | "month" | "quarter" | "year";

/** The start of the period `t` falls in, in local time. */
export const startOf = (t: number, unit: Unit) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  if (unit === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  else if (unit === "month") d.setDate(1);
  else if (unit === "quarter") d.setMonth(d.getMonth() - (d.getMonth() % 3), 1);
  else if (unit === "year") d.setMonth(0, 1);
  return d.getTime();
};

/** The start of the next period. Goes through the calendar, so days with a clock change keep their length. */
const nextStart = (start: number, unit: Unit) => {
  const d = new Date(start);
  if (unit === "day") d.setDate(d.getDate() + 1);
  else if (unit === "week") d.setDate(d.getDate() + 7);
  else if (unit === "year") d.setFullYear(d.getFullYear() + 1);
  else d.setMonth(d.getMonth() + (unit === "month" ? 1 : 3));
  return d.getTime();
};

const month = new Intl.DateTimeFormat("en-GB", { month: "short" });

/** "Nov", with the year on a January and on a quarter: those are where a reader loses count. */
export const markLabel = (start: number, unit: Unit) => {
  const d = new Date(start);
  if (unit === "year") return String(d.getFullYear());
  const name = month.format(d);
  return unit === "quarter" || d.getMonth() === 0 ? `${name} ${String(d.getFullYear() % 100).padStart(2, "0")}` : name;
};

/** The unit that marks a core without cutting it to pieces. */
export const markUnit = (first: number, now: number): Unit => {
  const months = (now - first) / DAY_MS / 30.4;
  return months <= 10 ? "month" : months <= 36 ? "quarter" : "year";
};

export interface Cell {
  id: number;
  x: number;
  line: number;
  w: number;
}
export interface Mark {
  label: string;
  x: number;
  line: number;
  w: number;
}
export interface Tray {
  cells: Cell[];
  marks: Mark[];
  lines: number;
  /** Where the last line ends. */
  end: number;
}

/**
 * Lay a project's memories out like a drill core in its box: oldest first, broken onto a new line at the edge, with a
 * marker wherever a new period begins. A marker never ends a line: it moves down with the layer it announces.
 */
export const layTray = (
  layers: Pick<MemorySummary, "id" | "importance" | "created_at">[],
  { width, scale, unit, labelWidth }: { width: number; scale: number; unit: Unit; labelWidth: (label: string) => number },
): Tray => {
  const cells: Cell[] = [];
  const marks: Mark[] = [];
  let [x, line, period] = [0, 0, Number.NaN];
  for (const { id, importance, created_at } of layers) {
    const w = layerWidth(importance, scale);
    const start = startOf(Date.parse(created_at), unit);
    const label = start === period ? null : markLabel(start, unit);
    const markW = label === null ? 0 : labelWidth(label) + MARK_PADDING * 2;
    if (x > 0 && x + markW + w > width) {
      x = 0;
      line++;
    }
    if (label !== null) {
      marks.push({ label, x, line, w: markW });
      x += markW;
      period = start;
    }
    cells.push({ id, x, line, w });
    x += w + GAP;
  }
  return { cells, marks, lines: line + 1, end: x };
};

/** The cell at a point, or the nearest on its line within a few pixels: the thinnest layers are thinner than a finger. */
export const cellAt = (cells: Cell[], x: number, line: number, slack = 5): Cell | null => {
  const distance = (c: Cell) => Math.max(c.x - x, x - (c.x + c.w), 0);
  const near = cells.filter((c) => c.line === line).reduce<Cell | null>((best, c) => (best && distance(best) <= distance(c) ? best : c), null);
  return near && distance(near) <= slack ? near : null;
};

export interface Bucket {
  start: number;
  /** Exclusive. */
  end: number;
  count: number;
}

/** Memories written per day, week or month, from the first one until now, empty periods included. */
export const buckets = (times: number[], now: number): { unit: Unit; buckets: Bucket[] } => {
  if (!times.length) return { unit: "day", buckets: [] };
  const first = Math.min(...minMax(times));
  const days = (now - first) / DAY_MS;
  const unit: Unit = days <= 100 ? "day" : days <= 700 ? "week" : "month";
  const out: Bucket[] = [];
  const last = Math.max(now, ...minMax(times)); // a clock that was ahead must not lose memories
  for (let start = startOf(first, unit); start <= last; start = nextStart(start, unit)) out.push({ start, end: nextStart(start, unit), count: 0 });
  const index = new Map(out.map((b, i) => [b.start, i]));
  for (const t of times) out[index.get(startOf(t, unit))!]!.count++;
  return { unit, buckets: out };
};

/** Without spreading thousands of arguments. */
const minMax = (times: number[]) => times.reduce(([lo, hi], t) => [Math.min(lo!, t), Math.max(hi!, t)], [times[0]!, times[0]!]);

export interface Filter {
  /** A project's name, "global", or null for all. */
  project: string | null;
  kind: Kind | null;
  /** Lowest importance shown. */
  min: number;
  /** Created in [from, to). */
  range: [from: number, to: number] | null;
  /** Show memories that a newer one replaced. */
  replaced: boolean;
}

export const projectName = (m: Pick<MemorySummary, "project">) => m.project ?? "global";

/** `project` is left out for recall results: there it changes the ranking, and what recall returns is the answer. */
export const passes = (m: MemorySummary, f: Filter, { project = true } = {}) =>
  (!project || f.project === null || projectName(m) === f.project) &&
  (f.kind === null || m.kind === f.kind) &&
  m.importance >= f.min &&
  (f.replaced || m.superseded_by === null) &&
  (f.range === null || (Date.parse(m.created_at) >= f.range[0] && Date.parse(m.created_at) < f.range[1]));

/** Projects with their memories: global first (it applies everywhere), then the largest. */
export const byProject = (memories: MemorySummary[]): { name: string; layers: MemorySummary[] }[] =>
  [...Map.groupBy(memories, projectName)]
    .map(([name, layers]) => ({ name, layers }))
    .sort((a, b) => Number(b.name === "global") - Number(a.name === "global") || b.layers.length - a.layers.length || a.name.localeCompare(b.name));
