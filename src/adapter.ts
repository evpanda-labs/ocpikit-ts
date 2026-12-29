// Node-style servers: node:http, Express, Connect, NestJS on Express. Turns the
// server's web-standard fetch handler into a Node request listener.
import type { IncomingMessage, ServerResponse } from "node:http";
import { ReadableStream } from "node:stream/web";
import { errorText, logError } from "./shared/protocol.ts";

interface Fetcher {
  readonly config: { baseUrl: string };
  fetch(request: Request): Promise<Response>;
}

type NodeRequest = IncomingMessage & { originalUrl?: string; body?: unknown };

/**
 * A Node request listener for the server.
 *
 *   http.createServer(toNodeHandler(server))
 *   expressApp.use("/ocpi", toNodeHandler(server))   // mount before express.json()
 *
 * The body must reach the server unread: a JSON parser that ran first has
 * already turned 18.000 into 18, so the request is refused with a message
 * saying where to mount the handler. The body is streamed to the server,
 * which reads it only after the token is checked, up to maxBodyBytes.
 */
export function toNodeHandler(server: Fetcher): (req: IncomingMessage, res: ServerResponse) => void {
  const origin = new URL(server.config.baseUrl).origin;
  return (req, res) => {
    void handle(server, origin, req, res);
  };
}

async function handle(server: Fetcher, origin: string, req: NodeRequest, res: ServerResponse): Promise<void> {
  try {
    if (req.body !== undefined || req.readableEnded) {
      res
        .writeHead(500, { "Content-Type": "text/plain" })
        .end("ocpikit: the request body was already read by another middleware (a JSON parser?). Mount the OCPI handler before body parsers.");
      return;
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      // HTTP/2 has the method and the path among its headers.
      if (k.startsWith(":")) continue;
      if (Array.isArray(v)) for (const x of v) headers.append(k, x);
      else if (v !== undefined) headers.set(k, v);
    }
    const method = req.method ?? "GET";
    // A web Request cannot carry these methods, and OCPI has no use for them.
    if (/^(CONNECT|TRACE|TRACK)$/i.test(method)) {
      res.writeHead(405, { "Content-Type": "text/plain" }).end(`ocpikit: ${method} is not allowed`);
      return;
    }
    // Express strips its mount path from req.url; originalUrl keeps it.
    const url = requestUrl(req.originalUrl ?? req.url ?? "/", origin);
    if (!url) {
      res.writeHead(400, { "Content-Type": "text/plain" }).end("ocpikit: the request target is not a URL");
      return;
    }
    // The server may answer before it has read the whole body (an unknown
    // token, a body too large). The request then stays open, for the answer to
    // go out, and what is left of it is read and dropped: otherwise the next
    // request on the connection is never seen.
    const streamed = method !== "GET" && method !== "HEAD";
    const body = streamed ? ReadableStream.from(req.iterator({ destroyOnReturn: false })) : undefined;
    const response = await server.fetch(new Request(url, { method, headers, body, duplex: "half" }));
    res.once("finish", () => req.resume());
    res.statusCode = response.status;
    for (const [k, v] of response.headers) res.setHeader(k, v);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    logError("a request could not be served", { error: errorText(err) });
    // Never the error's own text in the answer: it can carry internal details.
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("ocpikit: internal error");
  }
}

/**
 * The URL of a request target on our origin. A path is kept as sent: read
 * against a base, //a/b would name the host a. A target that is a whole URL
 * (a proxy's form) gives its path and query.
 */
function requestUrl(target: string, origin: string): URL | undefined {
  try {
    if (target.startsWith("/")) return new URL(origin + target);
    const whole = new URL(target);
    return new URL(origin + whole.pathname + whole.search);
  } catch {
    return undefined;
  }
}
