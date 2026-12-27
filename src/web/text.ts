import { refsIn } from "../core/links.ts";

/**
 * The little markdown agents write (paragraphs, lists, headings, code, bold, addresses, references to memories), read
 * into plain data. reader.ts turns it into elements by setting text, so whatever a memory holds stays text.
 */
export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; text: string }
  | { type: "url"; text: string }
  | { type: "ref"; text: string; target: number | string };

export type Block =
  | { type: "paragraph" | "heading"; inline: Inline[] }
  | { type: "list"; items: { depth: number; /** null for a bullet */ number: number | null; inline: Inline[] }[] }
  | { type: "code"; text: string };

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const ITEM = /^(\s*)(?:[-*•]|(\d{1,3})[.)])\s+(.*)$/;
// Code first: nothing inside it means anything. An address ends before the punctuation of the sentence around it.
const SPAN = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}*])/g;

const refsAndText = (text: string): Inline[] => {
  const out: Inline[] = [];
  let at = 0;
  for (const r of refsIn(text)) {
    if (r.start < at) continue;
    if (r.start > at) out.push({ type: "text", text: text.slice(at, r.start) });
    out.push({ type: "ref", text: text.slice(r.start, r.end).replace(/^\[\[|\]\]$/g, ""), target: r.target });
    at = r.end;
  }
  if (at < text.length) out.push({ type: "text", text: text.slice(at) });
  return out;
};

export const parseInline = (text: string): Inline[] => {
  const out: Inline[] = [];
  let at = 0;
  for (const m of text.matchAll(SPAN)) {
    out.push(...refsAndText(text.slice(at, m.index)));
    if (m[1] !== undefined) out.push({ type: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ type: "strong", text: m[2] });
    else out.push({ type: "url", text: m[3]! });
    at = m.index + m[0].length;
  }
  return [...out, ...refsAndText(text.slice(at))];
};

export const parseBody = (body: string): Block[] => {
  const out: Block[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length) out.push({ type: "paragraph", inline: parseInline(lines.join("\n")) });
    lines = [];
  };
  const all = body.split(/\r?\n/);
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!;
    const fence = FENCE.exec(line)?.[1];
    if (fence) {
      flush();
      const from = ++i;
      while (i < all.length && !all[i]!.trimStart().startsWith(fence)) i++;
      out.push({ type: "code", text: all.slice(from, i).join("\n") });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      flush();
      const last = out.at(-1);
      const number = item[2] === undefined ? null : Number(item[2]);
      const entry = { depth: item[1]!.length >= 2 ? 1 : 0, number, inline: parseInline(item[3]!) };
      if (last?.type === "list") last.items.push(entry);
      else out.push({ type: "list", items: [entry] });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      out.push({ type: "heading", inline: parseInline(heading[1]!) });
      continue;
    }
    const last = out.at(-1);
    if (!line.trim()) flush();
    else if (!lines.length && last?.type === "list" && /^\s{2,}\S/.test(line) && all[i - 1]?.trim()) {
      last.items.at(-1)!.inline.push(...parseInline(`\n${line.trim()}`)); // a wrapped item
    } else lines.push(line.trimEnd());
  }
  flush();
  return out;
};
