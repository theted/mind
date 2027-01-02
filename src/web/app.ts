import type { Kind, MemorySummary } from "../core/types.ts";
import { type Answer, ApiError, getContext, getMemories, getMemory, recall, setToken } from "./api.ts";
import { createCores, threadsOf } from "./cores.ts";
import { byId, count, dayHeading, el, KIND_NAMES, layer } from "./dom.ts";
import { byProject, type Filter, passes } from "./layout.ts";
import { arrive } from "./motion.ts";
import { memoryList, memoryView } from "./reader.ts";
import { createTimeline } from "./timeline.ts";

type Sort = "newest" | "most" | "never" | "start";
const SORTS: Record<Sort, string> = { newest: "Newest first", most: "Most recalled first", never: "Never recalled", start: "Told at session start" };

const NO_FILTER: Filter = { project: null, kind: null, min: 1, range: null, replaced: false };

let memories: MemorySummary[] = [];
let index = new Map<number, MemorySummary>();
let filter: Filter = NO_FILTER;
let query = "";
/** Search in the chosen project and global only, instead of ranking them higher. */
let only = false;
let sort: Sort = "newest";
let opened: number | null = null;
let answer: Answer | null = null;
/** For "Told at session start": what `mind context` puts in front of an agent. */
let told: number[] = [];
let searchError: string | null = null;
let notice: string | null = null;
let listScroll = 0;

const input = byId<HTMLInputElement>("q");
const select = byId<HTMLSelectElement>("project");
const replacedBox = byId<HTMLInputElement>("replaced");
const reader = byId("reader");
const dialog = byId<HTMLDialogElement>("ask");
const phone = matchMedia("(max-width: 860px)");

/** Nothing to draw or filter: no memories yet, no token, no server. */
const setBare = (bare: boolean) => document.body.toggleAttribute("data-bare", bare);

const say = (text: string) => {
  byId("say").textContent = text;
};

// ---- the address holds what is on screen, so a reload, a bookmark and the back button work ----

const writeAddress = (push = false) => {
  const p = new URLSearchParams();
  if (query) p.set("q", query);
  if (filter.project) p.set("project", filter.project);
  if (only) p.set("only", "1");
  if (filter.kind) p.set("kind", filter.kind);
  if (filter.min > 1) p.set("min", String(filter.min));
  if (filter.replaced) p.set("replaced", "1");
  if (filter.range) {
    p.set("from", String(filter.range[0]));
    if (filter.range[1] !== Number.MAX_SAFE_INTEGER) p.set("to", String(filter.range[1]));
  }
  if (opened !== null) p.set("id", String(opened));
  const hash = p.size ? `#${p}` : location.pathname;
  if (push) history.pushState(null, "", hash);
  else history.replaceState(null, "", hash);
};

const readAddress = () => {
  const p = new URLSearchParams(location.hash.slice(1));
  const number = (name: string) => (/^\d{1,16}$/.test(p.get(name) ?? "") ? Number(p.get(name)) : null);
  const kind = p.get("kind");
  const from = number("from");
  query = p.get("q") ?? "";
  only = p.get("only") === "1";
  filter = {
    project: p.get("project"),
    kind: kind !== null && Object.hasOwn(KIND_NAMES, kind) ? (kind as Kind) : null,
    min: Math.min(5, Math.max(1, number("min") ?? 1)),
    range: from === null ? null : [from, number("to") ?? Number.MAX_SAFE_INTEGER],
    replaced: p.get("replaced") === "1",
  };
  opened = number("id");
};

// ---- the parts ----

const cores = createCores(byId("cores"), {
  open: (id) => void open(id),
  project: (name) => setFilter({ project: filter.project === name ? null : name }),
});
const timeline = createTimeline(byId("time"), (range) => setFilter({ range }));

const kindButtons = (Object.keys(KIND_NAMES) as Kind[]).map((kind) => {
  const number = el("span", {});
  const button = el("button", { type: "button", click: () => setFilter({ kind: filter.kind === kind ? null : kind }) }, layer({ kind, importance: 4, superseded_by: null }), KIND_NAMES[kind][1], number);
  return { kind, button, number };
});
byId("kinds").append(...kindButtons.map((k) => k.button));

const weightButtons = [1, 2, 3, 4, 5].map((n) =>
  el("button", { type: "button", "aria-label": n === 1 ? "Any importance" : `Importance ${n}${n < 5 ? " and up" : ""}`, click: () => setFilter({ min: n === filter.min ? 1 : n }) }, layer({ kind: "fact", importance: n, superseded_by: null })),
);
byId("weights").append(...weightButtons);

const setView = (view: "cores" | "list") => {
  document.body.dataset.view = view;
  for (const b of document.querySelectorAll<HTMLButtonElement>(".views button")) b.setAttribute("aria-pressed", String(b.dataset.view === view));
  if (view === "cores") cores.layOut();
};

// ---- what is shown ----

const found = (): MemorySummary[] => {
  if (query && answer) return answer.results.map((r) => index.get(r.id)).filter((m): m is MemorySummary => !!m && passes(m, filter, { project: false }));
  if (sort === "start") return told.map((id) => index.get(id)).filter((m): m is MemorySummary => !!m && passes(m, { ...filter, project: null }));
  const list = memories.filter((m) => passes(m, filter)).reverse(); // the server sends the oldest first
  if (sort === "most") return list.sort((a, b) => b.access_count - a.access_count);
  return sort === "never" ? list.filter((m) => !m.access_count) : list;
};

const filtered = () => query !== "" || sort === "never" || sort === "start" || filter.kind !== null || filter.min > 1 || filter.range !== null || filter.project !== null;

const clearAll = () => {
  input.value = "";
  sort = "newest";
  answer = null;
  only = false;
  query = "";
  setFilter(NO_FILTER);
};

const nothing = (title: string, ...lines: (Node | string | false)[]) => el("div", { className: "nothing" }, el("h2", {}, title), ...lines.map((l) => l && (typeof l === "string" ? el("p", {}, l) : l)));

const searchHead = (shown: number) => {
  const agent = filter.project && filter.project !== "global" ? `an agent working in ${filter.project}` : "an agent";
  const hidden = answer!.results.length - shown;
  return el(
    "header",
    { className: "list-head" },
    el("h2", {}, `What ${agent} would get`),
    answer!.results.length > 0 && el(
      "p",
      {},
      `${answer!.semantic ? "Ranked by meaning and keywords" : "Ranked by keywords"}, then weighed by project, importance and age.`,
      answer!.embedder && !answer!.semantic ? " The embedding model doesn't answer right now, so memories in other words are missing." : "",
      hidden > 0 ? ` Your filters hide ${hidden}.` : "",
    ),
    !!filter.project &&
      filter.project !== "global" &&
      el(
        "label",
        { className: "check" },
        el("input", {
          type: "checkbox",
          checked: only,
          change: (e: Event) => {
            only = (e.target as HTMLInputElement).checked;
            writeAddress();
            void search();
          },
        }),
        `Only ${filter.project} and global`,
      ),
  );
};

const browseHead = (shown: number) =>
  el(
    "header",
    { className: "list-head" },
    el("h2", {}, filter.project ?? "All projects"),
    el(
      "p",
      {},
      `${count(shown, "memory", "memories")}${filter.kind ? `, ${KIND_NAMES[filter.kind][1].toLowerCase()} only` : ""}${filter.min > 1 ? `, importance ${filter.min}${filter.min < 5 ? " and up" : ""}` : ""}`,
      filtered() && el("button", { type: "button", className: "plain", click: clearAll }, "Show all"),
    ),
    el(
      "select",
      {
        "aria-label": "Order",
        change: (e: Event) => {
          sort = (e.target as HTMLSelectElement).value as Sort;
          listScroll = 0;
          void resort();
        },
      },
      ...Object.entries(SORTS).map(([value, label]) => el("option", { value, selected: value === sort }, label)),
    ),
  );

const headingFor = (): ((m: MemorySummary, i: number) => string) => {
  if (query && answer) {
    const usual = new Set(answer.results.slice(0, answer.usual).map((r) => r.id));
    return (m) => (usual.has(m.id) ? "" : `Further down, for an agent that asks for more than ${answer!.usual}`);
  }
  if (sort === "newest") return (m) => dayHeading(m.created_at);
  return sort === "start" ? (m) => (m.project ?? "global") : () => "";
};

const renderList = () => {
  if (!memories.length)
    return reader.replaceChildren(nothing("Nothing is remembered yet", "Agents save memories with the remember tool. You can add the first one from a terminal:", el("pre", {}, el("code", {}, 'mind remember "What they should know" -k fact'))));
  if (searchError) return reader.replaceChildren(nothing("The search didn't work", searchError, el("button", { type: "button", click: () => void search() }, "Try again")));
  const list = found();
  const noAnswer = query !== "" && answer?.results.length === 0;
  const head = query && answer ? (noAnswer && !filter.project ? "" : searchHead(list.length)) : browseHead(list.length);
  const body = list.length
    ? memoryList(list, { heading: headingFor(), open: (id) => void open(id), point: cores.point })
    : [nothing(noAnswer ? "An agent asking this gets nothing" : "Nothing fits these filters", noAnswer ? "Try fewer or other words, or a part of one with * at its end." : "Widen the time or the importance, or choose another kind.", filtered() && el("button", { type: "button", click: clearAll }, "Show all"))];
  reader.replaceChildren(...(notice ? [el("p", { className: "notice" }, notice)] : []), head, ...body);
  reader.scrollTop = listScroll;
};

/** Whichever answer comes last to a click is not always for the last click. */
let ticket = 0;

const renderMemory = async (id: number, { focus = true } = {}) => {
  const mine = ++ticket;
  try {
    const inspection = await getMemory(id);
    if (mine !== ticket || opened !== id) return;
    cores.setOpened(id, threadsOf(inspection));
    const view = memoryView(inspection, {
      open: (to) => void open(to),
      point: cores.point,
      back: close,
      backLabel: query ? "Back to the results" : "Back to the list",
      dialog,
      changed: (said, gone) => void afterChange(said, gone),
    });
    reader.replaceChildren(...(notice ? [el("p", { className: "notice" }, notice)] : []), view);
    reader.scrollTop = 0;
    if (focus) view.querySelector("h2")!.focus({ preventScroll: true });
  } catch (e) {
    if (mine !== ticket) return;
    if (handledAuth(e)) return;
    cores.setOpened(null);
    const missing = e instanceof ApiError && e.status === 404;
    reader.replaceChildren(
      nothing(
        missing ? `There is no memory #${id}` : "The memory didn't load",
        missing ? "It was forgotten, or the address is wrong." : (e as Error).message,
        el("button", { type: "button", click: close }, "Back to the list"),
      ),
    );
  }
};

const renderReader = () => {
  if (opened !== null) return void renderMemory(opened, { focus: false });
  ticket++;
  cores.setOpened(null);
  renderList();
};

const renderControls = () => {
  if (input.value !== query) input.value = query;
  select.value = filter.project ?? "";
  replacedBox.checked = filter.replaced;
  for (const { kind, button } of kindButtons) button.setAttribute("aria-pressed", String(filter.kind === kind));
  weightButtons.forEach((b, i) => {
    b.setAttribute("aria-pressed", String(i + 1 === filter.min));
    b.classList.toggle("off", i + 1 < filter.min);
  });
  timeline.setRange(filter.range);
};

const renderCores = () => {
  const ids = found().map((m) => m.id);
  const usual = new Set(query && answer ? answer.results.slice(0, answer.usual).map((r) => r.id) : ids);
  cores.setLit(filtered() ? new Set(ids) : null, { far: new Set(ids.filter((id) => !usual.has(id))), project: filter.project, replaced: filter.replaced });
};

const render = () => {
  renderControls();
  renderCores();
  renderReader();
};

// ---- what people do ----

const open = async (id: number) => {
  if (opened === null) listScroll = reader.scrollTop;
  notice = null;
  opened = id;
  writeAddress(true);
  if (phone.matches) setView("list");
  await renderMemory(id);
  const view = reader.querySelector(".memory");
  if (opened !== id || !view) return; // another was asked for meanwhile
  cores.trace();
  arrive(view.children, { x: 16 });
};

const close = () => {
  if (opened === null) return;
  const was = opened;
  opened = null;
  notice = null;
  writeAddress(true);
  renderReader();
  arrive(reader.children, { x: -16 });
  // Back to the line it was opened from.
  const at = found().findIndex((m) => m.id === was);
  reader.querySelectorAll<HTMLElement>(".line")[at]?.focus({ preventScroll: true });
};

const setFilter = (change: Partial<Filter>) => {
  const asksAgain = query !== "" && ("project" in change || "kind" in change || "replaced" in change);
  filter = { ...filter, ...change };
  if (!filter.project) only = false;
  opened = null;
  notice = null;
  listScroll = 0;
  writeAddress();
  if ("replaced" in change) showTimes();
  if (asksAgain) {
    renderControls();
    void search();
  } else void resort();
};

/** Render, once the server has said what an agent is told at the start if that is what's asked for. */
const resort = async () => {
  if (sort === "start" && !query) {
    try {
      told = (await getContext(filter.project)).ids;
    } catch (e) {
      return failed(e);
    }
  }
  render();
};

const showTimes = () => timeline.setMemories(filter.replaced ? memories : memories.filter((m) => m.superseded_by === null));

let asking: AbortController | null = null;

const search = async () => {
  asking?.abort();
  searchError = null;
  if (!query) {
    answer = null;
    reader.removeAttribute("aria-busy");
    return render();
  }
  const mine = (asking = new AbortController());
  reader.setAttribute("aria-busy", "true");
  try {
    answer = await recall({ q: query, from: filter.project, only, kind: filter.kind, replaced: filter.replaced }, mine.signal);
    if (answer.results.some((r) => !index.has(r.id))) await load(); // written since the page was opened
    say(`${count(found().length, "result")}`);
  } catch (e) {
    if (mine.signal.aborted || handledAuth(e)) return;
    answer = null;
    searchError = (e as Error).message;
  }
  if (mine.signal.aborted) return;
  reader.removeAttribute("aria-busy");
  render();
};

const load = async () => {
  ({ memories } = await getMemories());
  index = new Map(memories.map((m) => [m.id, m]));
  setBare(!memories.length);
  const live = memories.filter((m) => m.superseded_by === null);
  const projects = byProject(memories);
  if (filter.project && !projects.some((p) => p.name === filter.project)) filter = { ...filter, project: null };
  select.replaceChildren(el("option", { value: "" }, `All ${projects.length}`), ...projects.map((p) => el("option", { value: p.name }, p.name)));
  for (const { kind, number } of kindButtons) number.textContent = live.filter((m) => m.kind === kind).length.toLocaleString("en-GB");
  cores.setMemories(memories);
  showTimes();
};

/** Asks for the token when the server wants one. */
const handledAuth = (e: unknown) => {
  if (!(e instanceof ApiError) || e.status !== 401) return false;
  const field = el("input", { type: "password", id: "token", autocomplete: "off", required: true });
  const refused = sessionStorage.getItem("mind-token") !== null;
  const form = el(
    "form",
    {
      submit: (ev: Event) => {
        ev.preventDefault();
        setToken(field.value.trim());
        void start();
      },
    },
    el("label", { htmlFor: "token" }, "Token"),
    field,
    el("button", { type: "submit", className: "primary" }, "Open the store"),
  );
  reader.replaceChildren(nothing("This server asks for its token", refused ? "That token was not accepted. It is the MIND_TOKEN the server was started with." : "It is the MIND_TOKEN the server was started with. It is kept until you close this tab.", form));
  setBare(true);
  field.focus();
  return true;
};

const failed = (e: unknown) => {
  if (handledAuth(e)) return;
  setBare(true);
  reader.replaceChildren(nothing("The store didn't load", (e as Error).message, el("button", { type: "button", className: "primary", click: () => void start() }, "Try again")));
};

const afterChange = async (said: string, gone: boolean) => {
  notice = said;
  say(said);
  if (gone) {
    opened = null;
    writeAddress();
  }
  try {
    await load();
  } catch (e) {
    return failed(e);
  }
  if (query) await search();
  else await resort();
};

const start = async () => {
  reader.replaceChildren(el("p", { className: "loading" }, "Reading the store"));
  try {
    readAddress();
    await load();
  } catch (e) {
    return failed(e);
  }
  if (phone.matches && (opened !== null || query)) setView("list");
  renderControls();
  if (query) await search();
  else render();
};

// ---- controls ----

let typing: ReturnType<typeof setTimeout> | undefined;
const ask = async () => {
  clearTimeout(typing);
  const next = input.value.trim();
  if (next === query) return;
  query = next;
  opened = null;
  notice = null;
  listScroll = 0;
  writeAddress();
  if (phone.matches && query) setView("list");
  await search();
  if (next && next === query) arrive([...reader.querySelectorAll(".lines > li, .nothing")].slice(0, 12), { y: 8 });
};
input.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => void ask(), 220);
});
input.form!.addEventListener("submit", (e) => {
  e.preventDefault();
  void ask();
});
select.addEventListener("change", () => setFilter({ project: select.value || null }));
replacedBox.addEventListener("change", () => setFilter({ replaced: replacedBox.checked }));
for (const b of document.querySelectorAll<HTMLButtonElement>(".views button")) b.addEventListener("click", () => setView(b.dataset.view as "cores" | "list"));

addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || dialog.open) return;
  const typingNow = e.target instanceof HTMLInputElement && e.target.type !== "checkbox";
  if (e.key === "/" && !typingNow) {
    e.preventDefault();
    input.focus();
    input.select();
  } else if (e.key === "Escape" && opened !== null && !typingNow) close();
});

addEventListener("popstate", () => {
  readAddress();
  notice = null;
  void search(); // renders at once when nothing is asked
});

// Agents keep writing. Coming back to the tab reads the store again, unless something is being read or decided.
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || opened !== null || !memories.length) return;
  const before = memories.length;
  try {
    await load();
  } catch {
    return; // the next click says what is wrong
  }
  if (memories.length !== before && !query) {
    listScroll = reader.scrollTop;
    renderList();
  }
  renderCores();
});

void start();
