import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "./schema.ts";

export const defaultDbPath = () => process.env.MIND_DB ?? join(import.meta.dirname, "../../data/mind.db");

export const openDb = (path = defaultDbPath()): DatabaseSync => {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // busy_timeout first: switching to WAL itself needs a lock when another agent has the file open.
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
};

/**
 * Run fn in a BEGIN IMMEDIATE transaction: the write lock is taken up front, so a read inside fn
 * can't go stale before the write (SQLITE_BUSY_SNAPSHOT, which busy_timeout doesn't retry).
 */
export const immediate = <T>(db: DatabaseSync, fn: () => T): T => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const res = fn();
    db.exec("COMMIT");
    return res;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
};

const userVersion = (db: DatabaseSync) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

const migrate = (db: DatabaseSync) => {
  if (userVersion(db) >= migrations.length) return;
  // IMMEDIATE + re-read inside the lock so two processes opening a fresh DB don't both migrate.
  immediate(db, () => {
    for (let v = userVersion(db); v < migrations.length; v++) {
      db.exec(migrations[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }
  });
};

export const defaultBackupDir = () => process.env.MIND_BACKUP_DIR ?? join(homedir(), ".local/share/mind/backups");

const BACKUP_RE = /^mind-\d{8}-\d{6}(?:-\d+)?\.db$/;

/**
 * Write a consistent, timestamped copy of the database into `dir` with VACUUM INTO (safe while other
 * agents write), then delete all but the newest `keep` copies. Returns the new file and the pruned ones.
 */
export const backupDb = (db: DatabaseSync, dir = defaultBackupDir(), keep = 14, now = new Date()) => {
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  let file = join(dir, `mind-${stamp}.db`);
  for (let n = 1; readdirSync(dir).includes(file.slice(dir.length + 1)); n++) file = join(dir, `mind-${stamp}-${n}.db`);
  const tmp = `${file}.tmp`;
  try {
    rmSync(tmp, { force: true });
    db.prepare("VACUUM INTO ?").run(tmp);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  // Newest first: by timestamp, then by collision suffix numerically (X.db is older than X-1.db).
  const order = (f: string) => {
    const m = /^mind-(\d{8}-\d{6})(?:-(\d+))?\.db$/.exec(f)!;
    return { stamp: m[1]!, n: Number(m[2] ?? 0) };
  };
  const old = readdirSync(dir)
    .filter((f) => BACKUP_RE.test(f))
    .sort((x, y) => {
      const a = order(x), b = order(y);
      return a.stamp === b.stamp ? b.n - a.n : a.stamp < b.stamp ? 1 : -1;
    })
    .slice(Math.max(1, keep));
  for (const f of old) rmSync(join(dir, f), { force: true });
  return { file, pruned: old.map((f) => join(dir, f)) };
};
