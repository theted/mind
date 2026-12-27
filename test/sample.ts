import { existsSync } from "node:fs";
import { openDb } from "../src/core/db.ts";
import { MemoryStore } from "../src/core/store.ts";
import type { Kind, MemoryRow } from "../src/core/types.ts";

// Made-up memories for looking at the page, in projects that don't exist:
//   node test/sample.ts /tmp/sample.db [count] && MIND_DB=/tmp/sample.db bin/mind open

const DAY = 86_400_000;

/** The same numbers on every run, so two screenshots can be compared (mulberry32). */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

/** Project and its share of the store. */
const PROJECTS: [string | null, number][] = [
  [null, 14], ["harbor", 13], ["tidepool", 10], ["lantern", 9], ["orchard", 7.5], ["kiln", 6.5], ["ferry", 6], ["almanac", 5],
  ["paperboat", 4.5], ["quarry", 4], ["beacon", 3.5], ["driftwood", 3], ["loom", 2.6], ["pantry", 2.2], ["signalbox", 2], ["marmot", 1.6],
  ["atlas-api", 1.4], ["weathervane", 1.2], ["footbridge", 1], ["cider", 0.8], ["inkwell", 0.7], ["sundial", 0.5], ["moss", 0.4], ["pebble", 0.3],
];

const PARTS = [
  "booking form", "image uploader", "nightly import", "search index", "login page", "PDF export", "webhook receiver", "tide table cache",
  "admin table", "mailer", "map view", "job queue", "CSV parser", "test suite", "build image", "migration runner", "rate limiter",
  "settings page", "audio player", "sync worker", "price calculator", "calendar feed", "backup script", "thumbnail service",
];

const TITLES: Record<Kind, string[]> = {
  gotcha: [
    "The {p} times out after 30 seconds behind the proxy, not the 60 its settings say",
    "Restart the {p} after changing its env file: it reads it once, at start",
    "The {p} stores UTC but shows local time, so late evenings land on the wrong day",
    "Two runs of the {p} at the same time corrupt its lock file",
    "The {p} drops the last row when the input has no final newline",
    "The {p} passes locally and fails in CI, where the locale is C",
  ],
  decision: [
    "The {p} uses SQLite, not Postgres: one writer, and no server to keep running",
    "The {p} asks every minute instead of using webhooks",
    "Keep the {p} in this repo until a second app needs it",
    "The {p} is rendered on the server, with no client framework",
    "The {p} fails loudly instead of retrying: a missed run is easy to see and redo",
  ],
  howto: [
    "Rebuild the {p} from nothing in about two minutes",
    "Test the {p} without a network: use the recorded answers in fixtures/",
    "Roll the {p} back to the release before",
    "Find out why the {p} is slow: the three queries to look at first",
  ],
  fact: [
    "The {p} handles about 40 requests a second on the small server",
    "Only the {p} writes to its table; everything else reads the view",
    "The {p} has its own version number, apart from the app's",
    "The {p} needs 300 MB of memory at its peak, on the first of the month",
    "The {p} came from an older project, which explains its two config files",
  ],
  preference: [
    "Keep the {p} plain: no animation, and no icon without a word",
    "Ask before changing how the {p} looks on a phone",
    "Errors in the {p} say what to do next, not what went wrong inside",
  ],
  episode: [
    "Moved the {p} to the new server; an hour of downtime, nothing lost",
    "An afternoon on the {p}: the bug was a stale build",
    "First version of the {p} shipped, after two false starts",
  ],
};

const KIND_SHARE: [Kind, number][] = [["gotcha", 27], ["decision", 24], ["fact", 22], ["howto", 13], ["preference", 8], ["episode", 6]];

const BODIES = [
  "Found while adding a second instance. The first one kept the old value until it was restarted, and nothing in the log said so.\n\nHow to apply:\n- check `status` before and after\n- change one instance at a time",
  "Why: it was the smallest thing that works, and it can be swapped later without touching the callers.\n\nWhat was tried first: a shared queue. It needed a server of its own and saved nothing.",
  "Measured on the small server with a copy of last month's data:\n1. cold start 2.1 s\n2. warm 80 ms\n3. with the cache off 900 ms\n\nThe numbers hold up to about twice today's size.",
  "The setting is in `config/production.json`. The one in the environment wins when both are there, which is easy to miss.",
  "Said while looking at the first draft, and again a week later. It holds for new pages too.",
];

const pick = <T>(xs: [T, number][], r: number): T => {
  let left = r * xs.reduce((n, [, share]) => n + share, 0);
  return (xs.find(([, share]) => (left -= share) < 0) ?? xs.at(-1)!)[0];
};

/** One story with a history and links, to open and read. */
const story = (now: number): Partial<MemoryRow>[] => [
  { project: "harbor", kind: "decision", importance: 3, created_at: now - 83 * DAY, superseded_by: 2, title: "Harbor keeps sessions in memory", body: "Good enough for one instance." },
  { project: "harbor", kind: "decision", importance: 4, created_at: now - 51 * DAY, superseded_by: 3, title: "Harbor keeps sessions in Redis", body: "Sessions were lost at every deploy, because they lived in memory." },
  {
    project: "harbor",
    kind: "decision",
    importance: 5,
    created_at: now - 9 * DAY,
    access_count: 23,
    last_accessed_at: now - 0.2 * DAY,
    files: JSON.stringify(["server/session.ts", "compose.yaml"]),
    tags: "auth sessions cookies deploy",
    title: "Harbor keeps sessions in a signed cookie; Redis is gone",
    body: "Why: Redis held nothing but sessions, and it was the one container that ever ran out of memory.\n\nHow it works:\n- the cookie holds the user id and an expiry, signed with `SESSION_KEY`\n- signing out everywhere means changing the key, see [[Rotate a signing key without signing everyone out]]\n- the cookie must stay under 4 KB, so **no cart in the session**\n\nIt builds on memory #5. The form that signs people in posts to the same origin only:\n\n```html\n<form method=\"post\" action=\"/login\">\n```",
  },
  { project: null, kind: "howto", importance: 4, created_at: now - 40 * DAY, access_count: 8, last_accessed_at: now - 2 * DAY, title: "Rotate a signing key without signing everyone out", body: "Accept two keys for a while:\n1. add the new key first in the list\n2. deploy, and wait for the longest session to end\n3. remove the old key", tags: "auth keys" },
  { project: "harbor", kind: "gotcha", importance: 4, created_at: now - 30 * DAY, access_count: 11, last_accessed_at: now - 3 * DAY, title: "The proxy in front of harbor drops cookies over 4 KB without a word", body: "The page then looks signed out. Nothing is logged on either side.", tags: "cookies proxy" },
  { project: "ferry", kind: "decision", importance: 3, created_at: now - 6 * DAY, title: "Ferry signs its session cookie the way harbor does", body: "Copied on purpose, see [[Harbor keeps sessions in a signed cookie; Redis is gone]].", tags: "auth cookies" },
];

export const sampleRows = ({ count = 640, now = Date.now(), seed = 7 } = {}): MemoryRow[] => {
  const next = random(seed);
  const span = count > 1500 ? 600 : 86;
  const rows: MemoryRow[] = [];
  const add = (row: Partial<MemoryRow>) => {
    const created_at = row.created_at ?? now;
    rows.push({
      id: rows.length + 1, project: null, kind: "fact", title: "", body: "", tags: "", files: "[]", source: "sample", importance: 3, content_hash: "",
      updated_at: created_at, last_accessed_at: null, access_count: 0, superseded_by: null, deleted_at: null, ...row, created_at,
    });
  };
  story(now).forEach(add);
  // Work comes in bursts: each project has a few busy days, later ones a little busier.
  const bursts = new Map(PROJECTS.map(([p]) => [p, Array.from({ length: 5 }, () => next() ** 1.3 * span)]));
  const used = new Set<string>();
  const latest = new Map<string, number>();
  while (rows.length < count) {
    const project = pick(PROJECTS, next());
    const kind = pick(KIND_SHARE, next());
    const title = TITLES[kind][Math.floor(next() * TITLES[kind].length)]!.replace("{p}", PARTS[Math.floor(next() * PARTS.length)]!);
    const key = `${project}/${title}`;
    const again = used.has(key);
    if (again && count < 3000) continue;
    used.add(key);
    const created_at = Math.round(now - (bursts.get(project)![Math.floor(next() * 5)]! + next() * 2.5) * DAY);
    const access_count = Math.floor(next() ** 3 * 18);
    add({
      project, kind, created_at, access_count,
      title: again ? `${title} (${rows.length})` : title,
      body: BODIES[Math.floor(next() * BODIES.length)]!,
      importance: pick([[1, 6], [2, 16], [3, 44], [4, 25], [5, 9]], next()),
      last_accessed_at: access_count ? Math.round(now - next() * (now - created_at)) : null,
    });
    // Now and then a memory replaces an earlier one of its kind.
    const before = latest.get(`${project}/${kind}`);
    const row = rows.at(-1)!;
    if (before !== undefined && next() < 0.16) {
      const [older, newer] = rows[before]!.created_at < row.created_at ? [rows[before]!, row] : [row, rows[before]!];
      if (older.superseded_by === null && newer.superseded_by === null) older.superseded_by = newer.id;
    }
    latest.set(`${project}/${kind}`, rows.length - 1);
  }
  return rows;
};

if (import.meta.main) {
  const [path, count] = process.argv.slice(2);
  if (!path) throw new Error("usage: node test/sample.ts <new-file.db> [count]");
  if (existsSync(path)) throw new Error(`${path} exists already; samples only go into a new file`);
  console.log(new MemoryStore(openDb(path)).importRows(sampleRows({ count: Number(count ?? 640) })));
}
