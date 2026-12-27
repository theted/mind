import type { MemorySummary } from "../core/types.ts";
import { count, day, el } from "./dom.ts";
import { type Bucket, buckets, type Filter, type Unit } from "./layout.ts";

const DAY_MS = 86_400_000;
const PRESETS: [label: string, days: number | null][] = [["7 days", 7], ["30 days", 30], ["All time", null]];
const monthName = new Intl.DateTimeFormat("en-GB", { month: "short" });

/** When memories were written, as bars; dragging over them keeps only that stretch of time. */
export const createTimeline = (root: HTMLElement, change: (range: Filter["range"]) => void) => {
  const bars = el("div", { className: "bars", "aria-hidden": "true" });
  const axis = el("div", { className: "axis", "aria-hidden": "true" });
  const readout = el("p", { className: "readout" });
  const presets = PRESETS.map(([label, days]) =>
    el("button", { type: "button", click: () => change(days === null ? null : [new Date().setHours(0, 0, 0, 0) - (days - 1) * DAY_MS, Number.MAX_SAFE_INTEGER]) }, label),
  );
  root.append(el("div", { className: "time-head" }, readout, el("div", { className: "presets", role: "group", "aria-label": "Written in the last" }, ...presets)), bars, axis);

  let data: Bucket[] = [];
  let unit: Unit = "day";
  let times: number[] = [];
  let range: Filter["range"] = null;
  let drag: number | null = null;

  const say = ([from, to]: [number, number]) => {
    const n = times.filter((t) => t >= from && t < to).length;
    const last = Math.min(to - 1, Math.max(Date.now(), times.at(-1) ?? 0));
    const [a, b] = [day(from), day(last)];
    return `${count(n, "memory", "memories")} written ${a === b ? `on ${a}` : `from ${a} to ${b}`}`;
  };
  const rest = () => {
    readout.textContent = range ? say(range) : times.length ? say([times[0]!, Number.MAX_SAFE_INTEGER]) : "";
  };
  const show = (selected: Filter["range"]) => {
    [...bars.children].forEach((bar, i) => {
      const b = data[i]!;
      bar.classList.toggle("off", selected !== null && (b.start < selected[0] || b.start >= selected[1]));
    });
  };

  const indexAt = (e: PointerEvent) => {
    const r = bars.getBoundingClientRect();
    return Math.min(data.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * data.length)));
  };
  const span = (a: number, b: number): [number, number] => [data[Math.min(a, b)]!.start, data[Math.max(a, b)]!.end];

  bars.addEventListener("pointerdown", (e) => {
    if (!data.length || e.button !== 0) return;
    drag = indexAt(e);
    bars.setPointerCapture(e.pointerId);
    show(span(drag, drag));
  });
  bars.addEventListener("pointermove", (e) => {
    if (!data.length) return;
    const i = indexAt(e);
    const over = span(drag ?? i, i);
    if (drag !== null) show(over);
    readout.textContent = say(over);
  });
  bars.addEventListener("pointerup", (e) => {
    if (drag === null) return;
    const chosen = span(drag, indexAt(e));
    drag = null;
    // Clicking the one chosen bar again lets go of it.
    change(range && range[0] === chosen[0] && range[1] === chosen[1] ? null : chosen);
  });
  bars.addEventListener("pointercancel", () => {
    drag = null;
    show(range);
  });
  bars.addEventListener("pointerleave", () => drag === null && rest());

  const labelled = (b: Bucket, i: number) => {
    const d = new Date(b.start);
    const before = i ? new Date(data[i - 1]!.start) : null;
    if (before?.getMonth() === d.getMonth()) return null;
    return d.getMonth() === 0 || !before ? `${monthName.format(d)} ${d.getFullYear()}` : monthName.format(d);
  };

  return {
    setMemories(memories: MemorySummary[]) {
      times = memories.map((m) => Date.parse(m.created_at)).sort((a, b) => a - b);
      ({ unit, buckets: data } = buckets(times, Date.now()));
      const most = Math.max(1, ...data.map((b) => b.count));
      bars.replaceChildren(
        ...data.map((b) => {
          const fill = el("i");
          fill.style.height = b.count ? `${Math.max(6, (b.count / most) * 100)}%` : "0";
          return el("span", {}, fill);
        }),
      );
      // A label for each month, thinned out until they fit.
      const labels = data.map((b, i) => [i, labelled(b, i)] as const).filter((l): l is [number, string] => l[1] !== null);
      const every = Math.ceil(labels.length / 10);
      axis.replaceChildren(
        ...labels.filter((_, n) => n % every === 0).map(([i, text]) => {
          const mark = el("span", {}, text);
          mark.style.left = `${(i / data.length) * 100}%`;
          return mark;
        }),
      );
      bars.dataset.unit = unit;
      show(range);
      rest();
    },
    setRange(next: Filter["range"]) {
      range = next;
      show(range);
      rest();
      presets.forEach((p, i) => p.setAttribute("aria-pressed", String(PRESETS[i]![1] === null ? range === null : range?.[1] === Number.MAX_SAFE_INTEGER && Math.round((new Date().setHours(0, 0, 0, 0) - range[0]) / DAY_MS) === PRESETS[i]![1]! - 1)));
    },
  };
};
