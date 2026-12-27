/**
 * References to other memories in a memory's text: [[12]], [[its title]], "memory #12" and "memories #12, #13 and #14".
 * A bare #12 is not one: agents write pull requests that way. The page runs this module in the browser too.
 */
export interface Ref {
  /** Where the reference stands in the text. */
  start: number;
  end: number;
  /** The id it names, or else the title. */
  target: number | string;
}

const BRACKETS = /\[\[([^[\]\n]{1,200})\]\]/g;
const NUMBERED = /\bmemor(?:y|ies)\s+#\d+(?:(?:\s*,\s*|\s*,?\s+(?:and|or)\s+)#\d+)*/gi;

export const refsIn = (text: string): Ref[] => {
  const bracketed = [...text.matchAll(BRACKETS)].map((m): Ref => {
    const inner = m[1]!.trim();
    return { start: m.index, end: m.index + m[0].length, target: /^#?\d{1,15}$/.test(inner) ? Number(inner.replace("#", "")) : inner };
  });
  const numbered = [...text.matchAll(NUMBERED)].flatMap((m) =>
    [...m[0].matchAll(/#(\d{1,15})/g)].map((n): Ref => ({ start: m.index + n.index, end: m.index + n.index + n[0].length, target: Number(n[1]) })),
  );
  return [...bracketed, ...numbered].sort((a, b) => a.start - b.start);
};

/** Titles compare by their words, so [[ec2-deploy-needs-compose]] finds "EC2 deploy needs `compose`". */
export const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
