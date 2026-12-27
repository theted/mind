import type { Inspection, Kind, Memory, MemorySummary } from "../core/types.ts";

/** Kept for this tab only, and sent as a header: another site can't make the browser send it along. */
const TOKEN = "mind-token";

export class ApiError extends Error {
  /** The HTTP status, or 0 when the server didn't answer. */
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const setToken = (token: string) => sessionStorage.setItem(TOKEN, token);

const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  const headers = new Headers(init.headers);
  const token = sessionStorage.getItem(TOKEN);
  if (token) headers.set("authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(`api/${path}`, { ...init, headers });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "The mind server doesn't answer. Is it still running?");
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: { message: string } }) | null;
  if (!res.ok || !body) throw new ApiError(res.status, body?.error?.message ?? `The server answered ${res.status}.`);
  return body;
};

const post = <T>(path: string, body: unknown) =>
  request<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export interface Answer {
  results: { id: number; score: number }[];
  /** How many of them an agent gets unless it asks for more. */
  usual: number;
  /** False when only keywords were compared. */
  semantic: boolean;
  /** Whether this server has an embedding model at all. */
  embedder: boolean;
}

export interface Question {
  q: string;
  /** Rank this project's memories higher, as for an agent working in it. */
  from: string | null;
  /** Restrict to `from` and global. */
  only: boolean;
  kind: Kind | null;
  replaced: boolean;
}

export const getMemories = () => request<{ memories: MemorySummary[] }>("memories");
export const getMemory = (id: number) => request<Inspection>(`memories/${id}`);
export const setImportance = (m: Memory, importance: number) =>
  post<{ memory: Memory }>(`memories/${m.id}/importance`, { importance, seen: m.updated_at });
export const forget = (m: Memory) => post<{ forgotten: number }>(`memories/${m.id}/forget`, { seen: m.updated_at });

/** What an agent is told when it starts working in a project, before it asks anything. */
export const getContext = (project: string | null) => request<{ ids: number[] }>(`context?${new URLSearchParams(project ? { project } : {})}`);

export const recall = ({ q, from, only, kind, replaced }: Question, signal: AbortSignal) => {
  const params = new URLSearchParams({ q });
  if (from) params.set(only ? "project" : "from", from);
  if (kind) params.set("kind", kind);
  if (replaced) params.set("superseded", "1");
  return request<Answer>(`recall?${params}`, { signal });
};
