import type { Inspection, Memory, MemorySummary } from "../core/types.ts";
import { ApiError, forget, setImportance } from "./api.ts";
import { ago, byId, count, day, el, KIND_NAMES, layer, where } from "./dom.ts";
import { projectName } from "./layout.ts";
import { type Inline, parseBody } from "./text.ts";

/** Lines added at a time: a store of thousands doesn't need them all before someone scrolls. */
const PAGE = 100;

interface ListOptions {
  /** The heading a line belongs under; a new one is written where it changes. */
  heading: (m: MemorySummary, index: number) => string;
  open: (id: number) => void;
  point: (id: number | null) => void;
}

export const memoryLine = (m: MemorySummary, note: string, { open, point }: Omit<ListOptions, "heading">) =>
  el(
    "button",
    { type: "button", className: "line", click: () => open(m.id), pointerenter: () => point(m.id), pointerleave: () => point(null), focus: () => point(m.id), blur: () => point(null) },
    layer(m),
    el("span", { className: "line-title" }, m.title),
    el("span", { className: "line-note" }, `${projectName(m)}, ${note}${m.superseded_by === null ? "" : ", replaced"}`),
  );

export const memoryList = (memories: MemorySummary[], { heading: headingOf, ...handlers }: ListOptions) => {
  const list = el("ol", { className: "lines" });
  let shown = 0;
  let heading = "";
  const more = el("button", { type: "button", className: "more", click: () => add() });
  const add = () => {
    const next = memories.slice(shown, shown + PAGE);
    list.append(
      ...next.flatMap((m, i) => {
        const item = el("li", {}, memoryLine(m, ago(m.created_at), handlers));
        const h = headingOf(m, shown + i);
        if (h === heading) return [item];
        heading = h;
        return [el("li", { className: "day" }, el("h3", {}, h)), item];
      }),
    );
    shown += next.length;
    more.hidden = shown >= memories.length;
    more.textContent = `Show ${Math.min(PAGE, memories.length - shown)} more`;
  };
  add();
  new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && !more.hidden && add(), { root: byId("reader"), rootMargin: "600px" }).observe(more);
  return [list, more];
};

/** Take over a click on a link, but leave the ones that ask for a new tab to the browser. */
const plainClick = (e: MouseEvent) => {
  if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return false;
  e.preventDefault();
  return true;
};

const inline = (parts: Inline[], links: Map<number | string, MemorySummary>, open: (id: number) => void) =>
  parts.map((p): Node | string => {
    if (p.type === "code") return el("code", {}, p.text);
    if (p.type === "strong") return el("strong", {}, p.text);
    // The address itself is the text, so a link can't claim to lead elsewhere.
    if (p.type === "url") return el("a", { href: p.text, target: "_blank", rel: "noopener noreferrer" }, p.text);
    if (p.type === "text") return p.text;
    const m = links.get(p.target);
    return m
      ? el("a", { className: "ref", href: `#id=${m.id}`, title: m.title, click: (e: MouseEvent) => plainClick(e) && open(m.id) }, p.text)
      : el("span", { className: "ref-none", title: "No memory by this name or number" }, p.text);
  });

const bodyOf = ({ memory, links }: Inspection, open: (id: number) => void) => {
  const found = new Map(links.flatMap((l) => (l.memory ? [[l.target, l.memory] as const] : [])));
  return parseBody(memory.body).map((b): Node => {
    if (b.type === "code") return el("pre", { tabIndex: 0 }, el("code", {}, b.text));
    if (b.type === "list")
      return el(
        "ul",
        {},
        ...b.items.map((i) => el("li", { className: i.depth ? "deeper" : "", "data-n": i.number === null ? undefined : `${i.number}.` }, ...inline(i.inline, found, open))),
      );
    return el(b.type === "heading" ? "h3" : "p", {}, ...inline(b.inline, found, open));
  });
};

/** Recall's own arithmetic (core/rank.ts), so the page can say what a change does. */
const weight = (importance: number) => (0.6 + 0.2 * importance).toFixed(1);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface MemoryOptions {
  open: (id: number) => void;
  point: (id: number | null) => void;
  back: () => void;
  backLabel: string;
  /** The store changed; `said` is for the reader, and `gone` when this memory no longer exists. */
  changed: (said: string, gone: boolean) => void;
  dialog: HTMLDialogElement;
}

/** Ask before a memory goes, naming what follows from it. */
const askForget = ({ memory, older, newer }: Inspection, { dialog, changed }: MemoryOptions) => {
  const direct = older.filter((m) => m.superseded_by === memory.id);
  const consequence = !direct.length
    ? null
    : newer.length
      ? `What it replaced stays hidden behind “${newer[0]!.title}”.`
      : direct.length === 1
        ? `It replaced “${direct[0]!.title}”. That one becomes current again, and agents will get it instead.`
        : `It replaced ${direct.length} memories. They become current again, and agents will get them instead.`;
  const error = el("p", { className: "error", role: "alert", hidden: true });
  const confirm = el("button", { type: "button", className: "danger" }, "Forget it");
  const keep = el("button", { type: "button", click: () => dialog.close() }, "Keep it");
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      await forget(memory);
      dialog.close();
      changed(`Forgot “${memory.title}”.`, true);
    } catch (e) {
      const stale = e instanceof ApiError && e.status === 409;
      if (stale) {
        dialog.close();
        changed("An agent changed this memory while you were reading. Here is the new version; nothing was forgotten.", false);
      } else {
        confirm.disabled = false;
        error.hidden = false;
        error.textContent = message(e);
      }
    }
  });
  dialog.replaceChildren(
    el("h2", { id: "ask-title" }, "Forget this memory?"),
    el("p", { className: "quoted" }, layer(memory), el("span", {}, memory.title)),
    el("p", {}, "No agent will find it again, in any project. This page can't bring it back. The row stays in the database, marked as deleted."),
    ...(consequence ? [el("p", {}, consequence)] : []),
    error,
    el("div", { className: "answers" }, confirm, keep),
  );
  dialog.setAttribute("aria-labelledby", "ask-title");
  dialog.showModal();
  keep.focus();
};

/** Five widths to choose from. Choosing one asks first, and says what it does to recall. */
const importanceControl = (memory: Memory, { changed }: MemoryOptions) => {
  const ask = el("div", { className: "confirm", hidden: true, role: "group", "aria-label": "Confirm the change" });
  const buttons = [1, 2, 3, 4, 5].map((n) =>
    el("button", { type: "button", "aria-pressed": String(n === memory.importance), "aria-label": `Importance ${n}`, click: () => choose(n) }, layer({ ...memory, importance: n, superseded_by: null }), String(n)),
  );
  const mark = (n: number) => buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i + 1 === n)));
  const choose = (n: number) => {
    mark(n);
    ask.hidden = n === memory.importance;
    if (ask.hidden) return;
    const save = el("button", { type: "button", className: "primary" }, `Change to ${n}`);
    const error = el("p", { className: "error", role: "alert", hidden: true });
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        await setImportance(memory, n);
        changed(`Importance is now ${n}.`, false);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) return changed("An agent changed this memory while you were reading. Here is the new version; its importance was not changed.", false);
        save.disabled = false;
        error.hidden = false;
        error.textContent = message(e);
      }
    });
    ask.replaceChildren(
      el("p", {}, `From ${memory.importance} to ${n}: its weight in recall goes ${n > memory.importance ? "up" : "down"} from ${weight(memory.importance)} to ${weight(n)}, for every agent.`),
      el("div", { className: "answers" }, save, el("button", { type: "button", click: () => choose(memory.importance) }, `Keep ${memory.importance}`)),
      error,
    );
    save.focus();
  };
  return el("div", { className: "importance" }, el("div", { className: "weights", role: "group", "aria-label": "Importance" }, el("span", {}, "Importance"), ...buttons), ask);
};

const section = (title: string, memories: MemorySummary[], o: MemoryOptions, note = (m: MemorySummary) => ago(m.created_at)) =>
  memories.length > 0 && el("section", {}, el("h3", {}, title), el("ol", { className: "lines" }, ...memories.map((m) => el("li", {}, memoryLine(m, note(m), o)))));

/** One memory in full: what it says, what it replaced or was replaced by, what is near it, and the two things a person can change. */
export const memoryView = (i: Inspection, o: MemoryOptions) => {
  const { memory: m, newer, older, linkedFrom, related, relatedBy } = i;
  const current = newer.at(-1);
  const shownLinks = new Map(i.links.flatMap((l) => (l.memory ? [[l.memory.id, l.memory] as const] : [])));
  const written = `Written by ${m.source ?? "an unknown agent"} on ${day(m.created_at)}${m.updated_at.slice(0, 16) === m.created_at.slice(0, 16) ? "" : `, changed ${ago(m.updated_at)}`}.`;
  const recalled = m.access_count ? ` Recalled ${count(m.access_count, "time")}${m.last_accessed_at ? `, last ${ago(m.last_accessed_at)}` : ""}.` : " No agent has recalled it yet.";
  return el(
    "article",
    { className: "memory" },
    el("button", { type: "button", className: "back", click: o.back, "aria-keyshortcuts": "Escape" }, o.backLabel),
    el("p", { className: "where" }, layer(m), `${where(m)}`, el("span", {}, `#${m.id}`)),
    el("h2", { tabIndex: -1 }, m.title),
    current &&
      el(
        "div",
        { className: "replaced-by" },
        el("p", {}, "Replaced, so recall leaves it out. What holds now:"),
        memoryLine(current, ago(current.created_at), o),
      ),
    el("div", { className: "body" }, ...bodyOf(i, o.open)),
    m.files.length > 0 && el("ul", { className: "files", "aria-label": "Files" }, ...m.files.map((f) => el("li", {}, el("code", {}, f)))),
    m.tags.length > 0 && el("p", { className: "tags" }, `Tagged ${m.tags.join(", ")}`),
    el("p", { className: "life" }, written + recalled),
    section(newer.length > 1 ? "Replaced by, in turn" : "Replaced by", newer.length > 1 ? newer : [], o),
    section("Replaces", older, o),
    section("Links to", [...shownLinks.values()], o),
    section("Linked from", linkedFrom, o),
    section(relatedBy === "meaning" ? "Close in meaning" : "Shares words with", related, o, (r) => (relatedBy === "meaning" ? `${Math.round(r.score! * 100)}% alike` : ago(r.created_at))),
    el("section", { className: "edit" }, importanceControl(m, o), el("button", { type: "button", className: "forget", click: () => askForget(i, o) }, "Forget this memory…")),
  );
};
