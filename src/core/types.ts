export const KINDS = ["fact", "decision", "preference", "gotcha", "howto", "episode"] as const;
export type Kind = (typeof KINDS)[number];

export class MindError extends Error {}
/** The memory changed after the caller read it. */
export class StaleError extends MindError {}

export interface Memory {
  id: number;
  project: string | null;
  kind: Kind;
  title: string;
  body: string;
  tags: string[];
  files: string[];
  source: string | null;
  importance: number;
  created_at: string;
  updated_at: string;
  last_accessed_at: string | null;
  access_count: number;
  superseded_by: number | null;
  /** Recall ranking score, or cosine similarity for near-duplicate hints. */
  score?: number;
}

/** A memory without its text: enough to draw and list a whole store. */
export type MemorySummary = Omit<Memory, "body" | "tags" | "files" | "source">;

/** A memory with everything around it. */
export interface Inspection {
  memory: Memory;
  /** What replaced it, nearest first; the last one is current. */
  newer: MemorySummary[];
  /** What it replaced, nearest first. */
  older: MemorySummary[];
  /** The references in its body, null where nothing matches. */
  links: { target: number | string; memory: MemorySummary | null }[];
  linkedFrom: MemorySummary[];
  /** Its nearest neighbours in the whole store that are none of the above, with a score. */
  related: MemorySummary[];
  /** How they were found: by stored vectors, or by shared words when it has none. */
  relatedBy: "meaning" | "words";
}

export interface RememberInput {
  kind: Kind;
  title: string;
  body?: string;
  tags?: string[];
  files?: string[];
  project?: string | null;
  source?: string | null;
  importance?: number;
  /** ids of older memories this one replaces */
  supersedes?: number[];
}

export type UpdateInput = Partial<Pick<RememberInput, "kind" | "title" | "body" | "tags" | "files" | "project" | "importance">>;

/** How many memories recall returns when the caller doesn't say. */
export const RECALL_LIMIT = 10;

export interface RecallInput {
  query: string;
  /** Restrict results to this project + global. Omit to search everything. */
  project?: string | null;
  /** Project to rank higher when not restricting (usually the caller's cwd). */
  boostProject?: string | null;
  kind?: Kind;
  limit?: number;
  includeSuperseded?: boolean;
  /** Don't count the results as recalled: a person is looking, not an agent. */
  peek?: boolean;
}

export interface ListInput {
  project?: string | null;
  kind?: Kind;
  limit?: number;
  includeSuperseded?: boolean;
}

export interface WriteOptions {
  now?: number;
  /** The `updated_at` the caller last saw; the write throws StaleError when the memory has changed since. */
  seen?: string;
}

/** An embedded query: the vector plus the model it belongs to (vectors from other models are never compared). */
export interface SemanticQuery {
  model: string;
  vector: Float32Array;
  /** Cosine similarity below which a memory doesn't count as a semantic match. */
  minSimilarity: number;
}

// A type alias, not an interface, so node:sqlite's untyped rows (Record<string, SQLOutputValue>) can be cast to it.
export type MemoryRow = {
  id: number;
  project: string | null;
  kind: Kind;
  title: string;
  body: string;
  tags: string;
  files: string;
  source: string | null;
  importance: number;
  content_hash: string;
  created_at: number;
  updated_at: number;
  last_accessed_at: number | null;
  access_count: number;
  superseded_by: number | null;
  deleted_at: number | null;
};
