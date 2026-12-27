import type { Kind, MemorySummary } from "../core/types.ts";
import { projectName } from "./layout.ts";

type Child = Node | string | false | null | undefined;

/**
 * An element with properties, attributes (dashed names, role, for) and listeners (functions). Children are appended as
 * nodes or text, never parsed: nothing on this page turns a string into HTML.
 */
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "function") node.addEventListener(name, value as EventListener);
    else if (name in node && !name.includes("-")) (node as unknown as Record<string, unknown>)[name] = value;
    else node.setAttribute(name, String(value));
  }
  node.append(...children.filter((c): c is Node | string => c !== false && c !== null && c !== undefined));
  return node;
};

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** What a kind is called, one and many. The order is the order of the key. */
export const KIND_NAMES: Record<Kind, [one: string, many: string]> = {
  gotcha: ["Gotcha", "Gotchas"],
  decision: ["Decision", "Decisions"],
  fact: ["Fact", "Facts"],
  howto: ["How-to", "How-tos"],
  preference: ["Preference", "Preferences"],
  episode: ["Episode", "Episodes"],
};

/** The memory as it looks in its core: kind by colour and texture, importance by width, replaced ones sunken. */
export const layer = (m: Pick<MemorySummary, "kind" | "importance" | "superseded_by">) =>
  el("i", { className: `layer ${m.kind} w${m.importance}${m.superseded_by === null ? "" : " sunken"}`, "aria-hidden": "true" });

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
const dayYearFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long" });

/** "9 December", with the year when it isn't this one. */
export const day = (t: number | string, now = Date.now()) => {
  const d = new Date(t);
  return (d.getFullYear() === new Date(now).getFullYear() ? dayFormat : dayYearFormat).format(d);
};

/** "Today", "Yesterday", "Tuesday 22 December". */
export const dayHeading = (t: string, now = Date.now()) => {
  const d = new Date(t);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : `${weekdayFormat.format(d)} ${day(t, now)}`;
};

const UNITS: [ms: number, unit: string, from?: number][] = [
  [31_557_600_000, "year", 2],
  [2_629_800_000, "month", 2],
  [604_800_000, "week"],
  [86_400_000, "day"],
  [3_600_000, "hour"],
  [60_000, "minute"],
];

/** "3 weeks ago". Seven weeks stay weeks: "1 month ago" would hide half of them. */
export const ago = (t: string, now = Date.now()) => {
  const ms = now - Date.parse(t);
  const unit = UNITS.find(([n, , from = 1]) => ms >= n * from);
  return unit ? `${count(Math.floor(ms / unit[0]), unit[1])} ago` : "just now";
};

export const where = (m: MemorySummary) => `${KIND_NAMES[m.kind][0]} in ${projectName(m)}`;
