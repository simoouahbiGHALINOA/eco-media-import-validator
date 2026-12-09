import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_CSV_BYTES, ValidationInputError, validateCsv, type ImportKind } from "./validator.js";

const port = Number(process.env.PORT ?? 4173);

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readCsv(request: IncomingMessage): Promise<string> {
  let text = "";
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_CSV_BYTES) throw new ValidationInputError(`CSV exceeds ${MAX_CSV_BYTES} bytes`, 413);
    text += buffer.toString("utf8");
  }
  return text;
}

export function createAppServer() {
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") {
        return send(response, 200, {
          status: "ok",
          service: "eco-media-import-validator",
          maxCsvBytes: MAX_CSV_BYTES,
          maxDataRows: 5_000,
          formats: ["schedules", "assets", "releases"],
        });
      }
      const match = /^\/validate\/(schedules|assets|releases)$/.exec(url.pathname);
      if (request.method === "POST" && match) {
        const kind = match[1] as ImportKind;
        const contentType = request.headers["content-type"]?.split(";")[0]?.trim();
        if (contentType !== "text/csv") throw new ValidationInputError("content-type must be text/csv", 415);
        const result = validateCsv(kind, await readCsv(request));
        return send(response, 200, result);
      }
      return send(response, 404, { error: "not found" });
    } catch (error) {
      const status = error instanceof ValidationInputError ? error.statusCode : 500;
      const message = error instanceof Error ? error.message : "internal server error";
      return send(response, status, { error: message });
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  createAppServer().listen(port, "127.0.0.1", () => {
    console.log(`eco-media-import-validator listening on http://127.0.0.1:${port}`);
  });
}
