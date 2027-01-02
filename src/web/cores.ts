import type { Inspection, Kind, MemorySummary } from "../core/types.ts";
import { ago, count, el, KIND_NAMES } from "./dom.ts";
import { byProject, type Cell, cellAt, freshness, layTray, markUnit, projectName, scaleFor, type Tray, type Unit } from "./layout.ts";
import { EASE_OUT, still } from "./motion.ts";

// The store as a core library: one tray per project, its memories laid out oldest to newest like the layers of a drill
// core. It shows what recall weighs: a layer is as wide as it is important and as bright as it is recent. What a newer
// memory replaced has sunk.

const LINE_GAP = 5;
const SUNKEN = 0.36;
/** The far end of a search: found, but past what an agent gets by default. */
const FAINT = 0.42;
/** What a filter leaves out stays visible, so the shape of the store doesn't jump about. */
const DIMMED = 0.14;
const SVG = "http://www.w3.org/2000/svg";

/** Kinds differ by texture as well as colour. style.css draws the same ones for the key and the list. */
const TEXTURES: Partial<Record<Kind, [size: number, draw: (c: CanvasRenderingContext2D) => void]>> = {
  decision: [6, (c) => c.fillRect(0, 4.5, 6, 1.5)],
  howto: [3, (c) => c.fillRect(0, 2, 3, 1)],
  gotcha: [6, (c) => {
    c.lineWidth = 1.5;
    c.beginPath();
    for (const x of [-6, 0, 6]) {
      c.moveTo(x - 1, 7);
      c.lineTo(x + 7, -1);
    }
    c.stroke();
  }],
  preference: [4, (c) => {
    c.beginPath();
    c.arc(2, 2, 0.95, 0, 7);
    c.fill();
  }],
  episode: [4, (c) => {
    c.fillRect(0, 0, 2, 2);
    c.fillRect(2, 2, 2, 2);
  }],
};

export type ThreadKind = "history" | "link" | "near";

/** The threads of an open memory: to its history, to what it links or is linked from, and to its neighbours. */
export const threadsOf = (i: Inspection): Map<number, ThreadKind> =>
  new Map([
    ...i.related.map((m): [number, ThreadKind] => [m.id, "near"]),
    ...[...i.links.map((l) => l.memory), ...i.linkedFrom].filter((m) => m !== null).map((m): [number, ThreadKind] => [m.id, "link"]),
    ...[...i.newer, ...i.older].map((m): [number, ThreadKind] => [m.id, "history"]),
  ]);

interface Handlers {
  open: (id: number) => void;
  project: (name: string) => void;
}

interface Row extends Tray {
  name: string;
  layers: MemorySummary[];
  item: HTMLLIElement;
  label: HTMLButtonElement;
  canvas: HTMLCanvasElement;
}

export const createCores = (root: HTMLElement, { open, project }: Handlers) => {
  const list = el("ol", { className: "trays" });
  const overlay = document.createElementNS(SVG, "svg");
  overlay.setAttribute("class", "overlay");
  overlay.setAttribute("aria-hidden", "true");
  const tip = el("div", { className: "tip", hidden: true });
  const cursorText = el("p", { className: "sr-only", "aria-live": "polite" });
  const field = el(
    "div",
    { className: "field", tabIndex: 0, role: "application", "aria-label": "Memories by project, oldest to newest. Arrow keys move from memory to memory, Enter opens one." },
    list, overlay, tip,
  );
  root.append(field, cursorText);

  let memories: MemorySummary[] = [];
  let byIdMap = new Map<number, MemorySummary>();
  let rows: Row[] = [];
  let lit: Set<number> | null = null;
  let faint = new Set<number>();
  let withReplaced = false;
  let focused: string | null = null;
  let opened: number | null = null;
  let threads = new Map<number, ThreadKind>();
  let hovered: number | null = null;
  let height = 20;
  let width = 0;

  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const colors = Object.fromEntries(Object.keys(KIND_NAMES).map((k) => [k, token(`--${k}`)])) as Record<Kind, string>;
  const font = "'Funnel Sans', system-ui, sans-serif";
  const measure = document.createElement("canvas").getContext("2d")!;
  const labelWidth = (label: string) => {
    measure.font = `500 11px ${font}`;
    return measure.measureText(label).width;
  };

  let patterns: Partial<Record<Kind, CanvasPattern>> = {};
  let patternRatio = 0;
  const makePatterns = (ratio: number) => {
    if (ratio === patternRatio) return;
    patternRatio = ratio;
    patterns = Object.fromEntries(
      Object.entries(TEXTURES).map(([kind, [size, draw]]) => {
        const scale = Math.max(1, Math.round(ratio)) * 2; // whole pixels, or the tiles would show seams
        const tile = el("canvas", { width: size * scale, height: size * scale });
        const c = tile.getContext("2d")!;
        c.scale(scale, scale);
        c.fillStyle = c.strokeStyle = token("--texture");
        draw(c);
        const pattern = c.createPattern(tile, "repeat")!;
        pattern.setTransform(new DOMMatrix().scale(1 / scale));
        return [kind, pattern];
      }),
    );
  };

  const counted = (row: Row) => (withReplaced ? row.layers.length : row.layers.filter((m) => m.superseded_by === null).length);

  const top = (line: number) => line * (height + LINE_GAP);

  const fit = (c: CanvasRenderingContext2D, text: string, room: number) => {
    if (c.measureText(text).width <= room) return text;
    let [lo, hi] = [0, text.length];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c.measureText(`${text.slice(0, mid).trimEnd()}…`).width <= room) lo = mid;
      else hi = mid - 1;
    }
    return `${text.slice(0, lo).trimEnd()}…`;
  };

  const paint = (row: Row, now: number) => {
    // An open memory stands out with what it is tied to; otherwise a search or a filter decides.
    const shown = opened === null ? lit : new Set([opened, ...threads.keys()]);
    const ratio = Math.min(3, devicePixelRatio || 1);
    makePatterns(ratio);
    const h = top(row.lines) - LINE_GAP;
    row.canvas.width = Math.round(width * ratio);
    row.canvas.height = Math.round(h * ratio);
    row.canvas.style.height = `${h}px`;
    const c = row.canvas.getContext("2d")!;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.textBaseline = "middle";

    c.font = `500 11px ${font}`;
    c.fillStyle = token("--subtle");
    for (const m of row.marks) c.fillText(m.label, m.x + 7, top(m.line) + height / 2 + 0.5);

    row.cells.forEach((cell, i) => {
      const m = row.layers[i]!;
      const on = !shown || shown.has(m.id);
      const sunken = m.superseded_by !== null;
      const cellHeight = sunken ? Math.round(height * SUNKEN) : height;
      const y = top(cell.line) + height - cellHeight;
      const far = on && opened === null && faint.has(m.id);
      c.globalAlpha = far ? FAINT : on ? (sunken ? 0.55 : 0.25 + 0.75 * freshness(m.updated_at, now) ** 1.6) : DIMMED;
      c.fillStyle = colors[m.kind];
      c.beginPath();
      c.roundRect(cell.x, y, cell.w, cellHeight, 1.5);
      c.fill();
      const pattern = patterns[m.kind];
      if (pattern && on && !far && !sunken) {
        c.fillStyle = pattern;
        c.fill();
      }
    });
    c.globalAlpha = 1;

    // The space after a core says what was learned last, or how much of the project a search or filter leaves.
    const room = width - row.end - 16;
    const found = lit ? row.layers.filter((m) => lit!.has(m.id)).length : 0;
    const latest = row.layers.findLast((m) => m.superseded_by === null);
    const note = opened !== null ? "" : !lit ? (latest?.title ?? "") : found ? `${found} of ${counted(row)}` : "";
    if (note && room > (lit ? 60 : 150)) {
      c.font = `400 13px ${font}`;
      c.fillStyle = token(lit ? "--text" : "--subtle");
      c.fillText(fit(c, note, room), row.end + 14, top(row.lines - 1) + height / 2 + 0.5);
    }
  };

  /** Where a memory's layer is, relative to the field. */
  const boxes = new Map<number, { row: Row; index: number }>();
  const box = (id: number) => {
    const at = boxes.get(id);
    if (!at) return null;
    const cell = at.row.cells[at.index]!;
    const sunken = at.row.layers[at.index]!.superseded_by !== null;
    const h = sunken ? Math.round(height * SUNKEN) : height;
    const canvas = at.row.canvas;
    return {
      x: canvas.offsetLeft + cell.x,
      y: canvas.offsetTop + top(cell.line) + height - h,
      w: cell.w,
      h,
    };
  };

  const shape = (name: "rect" | "path", attributes: Record<string, string | number>) => {
    const node = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, String(v));
    return node;
  };

  const outline = (id: number, className: string) => {
    const b = box(id);
    return b ? [shape("rect", { class: className, x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4, rx: 3 })] : [];
  };

  const thread = (to: number, kind: ThreadKind) => {
    const [a, b] = [box(opened!), box(to)];
    if (!a || !b) return [];
    const [x1, x2] = [a.x + a.w / 2, b.x + b.w / 2];
    // Along one line it arches over the layers; between lines it leaves from the facing edges.
    if (Math.abs(a.y - b.y) < height) {
      const lift = Math.min(26, 8 + Math.abs(x1 - x2) / 8);
      return [shape("path", { class: `thread ${kind}`, d: `M${x1} ${a.y}C${x1} ${a.y - lift} ${x2} ${b.y - lift} ${x2} ${b.y}` })];
    }
    const down = b.y > a.y;
    const [y1, y2] = down ? [a.y + a.h, b.y] : [a.y, b.y + b.h];
    const bend = Math.max(14, Math.abs(y2 - y1) / 2) * (down ? 1 : -1);
    return [shape("path", { class: `thread ${kind}`, d: `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}` })];
  };

  /** Apart from the rest of the overlay: the pointer must not swap out threads that are still drawing. */
  const drawHover = () => {
    overlay.querySelector(".hovered")?.remove();
    if (hovered !== null && hovered !== opened) overlay.append(...outline(hovered, "hovered"));
  };

  const drawOverlay = () => {
    overlay.replaceChildren(
      ...(opened === null ? [] : [...threads].flatMap(([id, kind]) => [...thread(id, kind), ...outline(id, `end ${kind}`)])),
      ...(opened === null ? [] : outline(opened, "opened")),
    );
    drawHover();
  };

  const showTip = () => {
    const m = hovered === null ? undefined : byIdMap.get(hovered);
    const b = m && box(m.id);
    tip.hidden = !b;
    if (!m || !b) return;
    tip.replaceChildren(
      el("strong", {}, m.title),
      el("span", {}, `${KIND_NAMES[m.kind][0]} from ${ago(m.created_at)}${m.superseded_by === null ? "" : ", replaced since"}`),
    );
    const left = Math.max(0, Math.min(b.x - 12, field.clientWidth - tip.offsetWidth));
    const below = b.y + b.h + 10;
    const scroller = field.closest(".scroll");
    const bottom = scroller ? scroller.getBoundingClientRect().bottom - field.getBoundingClientRect().top : Number.POSITIVE_INFINITY;
    tip.style.left = `${left}px`;
    tip.style.top = `${below + tip.offsetHeight > bottom ? b.y - tip.offsetHeight - 10 : below}px`;
  };

  const hover = (id: number | null, tipToo = true) => {
    if (id === hovered) return;
    hovered = id;
    drawHover();
    if (tipToo) showTip();
    else tip.hidden = true;
  };

  const repaint = () => {
    const now = Date.now();
    if (width) for (const row of rows) paint(row, now);
  };

  const layOut = () => {
    if (!rows.length) return;
    width = rows[0]!.canvas.clientWidth;
    if (!width) return; // hidden behind the list on a phone
    const now = Date.now();
    const scale = scaleFor(memories.length);
    height = Math.round(Math.min(22, 13 + 8 * Math.min(1, scale)));
    const unit: Unit = markUnit(Date.parse(memories[0]!.created_at), now);
    boxes.clear();
    for (const row of rows) {
      Object.assign(row, layTray(row.layers, { width, scale, unit, labelWidth }));
      row.cells.forEach((cell, index) => boxes.set(cell.id, { row, index }));
      paint(row, now);
    }
    overlay.setAttribute("width", String(field.clientWidth));
    overlay.setAttribute("height", String(list.offsetHeight));
    drawOverlay();
  };

  const labels = () => {
    for (const row of rows) {
      const n = counted(row);
      row.label.setAttribute("aria-pressed", String(row.name === focused));
      row.label.setAttribute("aria-label", `${row.name}, ${count(n, "memory", "memories")}`);
      row.label.lastElementChild!.textContent = n.toLocaleString("en-GB");
      row.item.classList.toggle("off", lit !== null && !row.layers.some((m) => lit!.has(m.id)));
    }
  };

  const at = (e: PointerEvent | MouseEvent): Cell | null => {
    const row = rows.find((r) => r.canvas === e.target);
    if (!row) return null;
    const r = row.canvas.getBoundingClientRect();
    const slack = "pointerType" in e && e.pointerType === "touch" ? 14 : 5;
    return cellAt(row.cells, e.clientX - r.left, Math.floor((e.clientY - r.top) / (height + LINE_GAP)), slack);
  };

  list.addEventListener("pointermove", (e) => e.pointerType !== "touch" && hover(at(e)?.id ?? null));
  list.addEventListener("pointerleave", () => hover(null));
  list.addEventListener("click", (e) => {
    const cell = at(e);
    if (cell) open(cell.id);
  });

  /** Arrow keys: along a core, and to the nearest layer in the line above or below, which may be another project's. */
  const step = (key: string) => {
    const from = boxes.get(hovered ?? opened ?? -1);
    if (!from) return rows[0]?.cells.at(-1)?.id ?? null;
    const { row, index } = from;
    const cell = row.cells[index]!;
    if (key === "ArrowLeft") return row.cells[index - 1]?.id ?? cell.id;
    if (key === "ArrowRight") return row.cells[index + 1]?.id ?? cell.id;
    const down = key === "ArrowDown" ? 1 : -1;
    let [r, line] = [rows.indexOf(row), cell.line + down];
    if (line < 0) line = (rows[--r]?.lines ?? 0) - 1;
    else if (line >= row.lines) [r, line] = [r + 1, 0];
    const target = rows[r];
    return (target && cellAt(target.cells, cell.x + cell.w / 2, line, Number.POSITIVE_INFINITY)?.id) ?? cell.id;
  };
  field.addEventListener("keydown", (e) => {
    if (e.target !== field || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      hover(step(e.key));
      const m = byIdMap.get(hovered ?? -1);
      if (m) cursorText.textContent = `${projectName(m)}, ${KIND_NAMES[m.kind][0]}: ${m.title}`;
      overlay.querySelector(".hovered, .opened")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && hovered !== null) open(hovered);
  });
  field.addEventListener("blur", () => hover(null));

  new ResizeObserver(() => rows[0] && rows[0].canvas.clientWidth !== width && layOut()).observe(field);
  document.fonts.addEventListener("loadingdone", layOut);

  return {
    /** New data: rebuilds the trays. */
    setMemories(all: MemorySummary[]) {
      memories = all;
      byIdMap = new Map(all.map((m) => [m.id, m]));
      hovered = null;
      tip.hidden = true;
      rows = byProject(all).map(({ name, layers }) => {
        const canvas = el("canvas", { "aria-hidden": "true" });
        const label = el("button", { type: "button", className: "tray-name", title: name, click: () => project(name) }, el("b", {}, name), el("span"));
        return { name, layers, canvas, label, item: el("li", {}, label, canvas), cells: [], marks: [], lines: 1, end: 0 };
      });
      list.replaceChildren(...rows.map((r) => r.item));
      labels();
      layOut();
    },
    /** Which memories stand out (null for all of them), which of those less, and the project in focus. */
    setLit(ids: Set<number> | null, { far = new Set<number>(), project, replaced }: { far?: Set<number>; project: string | null; replaced: boolean }) {
      lit = ids;
      faint = far;
      focused = project;
      withReplaced = replaced;
      labels();
      repaint();
    },
    setOpened(id: number | null, to: Map<number, ThreadKind> = new Map()) {
      if (id === null && opened === null) return;
      opened = id;
      threads = to;
      repaint();
      drawOverlay();
      if (width) overlay.querySelector(".opened")?.scrollIntoView({ block: "nearest" }); // opened from the list, it may be far down
    },
    /** Outline a layer from outside, as when the pointer is on its line in the list. */
    point: (id: number | null) => hover(id, false),
    layOut,
    /** Draws the threads out from the open memory and closes a ring on it, after someone opened it. */
    trace() {
      if (still()) return;
      const draw = { duration: 360, easing: EASE_OUT };
      for (const line of overlay.querySelectorAll(".thread")) {
        // A dotted thread keeps its dots, so it fades in where the others are drawn.
        if (line.classList.contains("near")) line.animate({ opacity: [0, 1] }, { ...draw, delay: 160, fill: "backwards" });
        else {
          line.setAttribute("pathLength", "1");
          line.animate({ strokeDasharray: ["1", "1"], strokeDashoffset: [1, 0] }, draw);
        }
      }
      for (const end of overlay.querySelectorAll(".end")) end.animate({ opacity: [0, 1] }, { ...draw, delay: 240, fill: "backwards" });
      overlay.querySelector(".opened")?.animate({ scale: [2.4, 1], opacity: [0, 1] }, draw);
    },
  };
};
