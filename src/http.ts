import type { IncomingMessage, ServerResponse } from "node:http";

// What the MCP endpoint (serve.ts) and the page (web.ts) share.

const MAX_BODY_BYTES = 4 * 1024 * 1024;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const header = (req: IncomingMessage, name: string) => [req.headers[name]].flat()[0]?.trim() || undefined;

export const send = (res: ServerResponse, status: number, body: unknown) =>
  res
    .writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" })
    .end(JSON.stringify(body));

export const readJson = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    if ((size += chunk.length) > MAX_BODY_BYTES) throw new HttpError(413, "request body too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") as unknown;
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
};
