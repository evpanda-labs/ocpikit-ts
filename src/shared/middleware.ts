// Middleware, logging and authentication: what runs around every request a
// server answers, and every call a client makes. The two never share a
// middleware: a request and a call are two types, and each side has its own
// list. Logging comes first on both sides, then authentication on the server,
// and then your middleware, in the order of its list.
import type * as v221 from "../v221.ts";
import type * as v230 from "../v230.ts";
import { errorText, logError } from "./protocol.ts";
import type { Exchange, OcpiRequest, Party, VersionNumber } from "./types.ts";
import { OcpikitError } from "./types.ts";

/** Each version's module sides. */
export interface ModulesOf {
  "2.2.1": v221.Modules;
  "2.3.0": v230.Modules;
}

/** Each version's objects, by name. */
export interface ObjectsOf {
  "2.2.1": v221.Objects;
  "2.3.0": v230.Objects;
}

/** The operations of a version, by name. */
type OperationsOf<M> = { [K in keyof M]: { [S in keyof M[K]]: keyof M[K][S] }[keyof M[K]] }[keyof M];

/** The operations of versions and credentials, which every server serves itself. */
type BuiltInOperation = "getVersions" | "getVersionDetails" | "getCredentials" | "postCredentials" | "putCredentials" | "deleteCredentials";

/** The modules of both versions. */
export type ModuleName = keyof ModulesOf["2.2.1"] | keyof ModulesOf["2.3.0"] | "versions" | "credentials";

/** The operations of both versions, by name. */
export type OperationName = { [V in VersionNumber]: OperationsOf<ModulesOf[V]> }[VersionNumber] | BuiltInOperation;

/**
 * One request a platform sent you, as server middleware sees it: who sent it,
 * and which operation it is for. Its body has not been read yet, so a request
 * you refuse here costs nothing more.
 */
export interface ServerRequest extends Exchange, Pick<OcpiRequest, "toParty" | "fromParty" | "values"> {
  readonly module: ModuleName;
  readonly operation: OperationName;
}

/**
 * One call you make, as client middleware sees it: the object has been
 * checked, and the token is added after you. A header set on it is sent.
 */
export interface ClientCall extends Exchange {
  readonly module: ModuleName;
  readonly operation: OperationName;
  /** Your party the call is from: the identity the platform is connected to, in the role this operation is for. For a hub of yours, the fromParty option's party, if one was given. */
  readonly fromParty: Party;
  /** The party the call is for. Undefined when a hub is to find it. */
  readonly toParty: Pick<Party, "country_code" | "party_id"> | undefined;
  /** The object that is sent, or undefined. Changing it changes nothing: it is already written as JSON. */
  readonly body: unknown;
}

/** An answer, as middleware sees it on both sides: what next() resolves with. A refusal is an answer too. */
export interface OcpiResponse {
  httpStatus: number;
  /** OCPI's own status_code: 1000 is success. Undefined only on a call whose answer is not OCPI's, such as a proxy's error page. */
  ocpiStatus: number | undefined;
  /** OCPI's status_message, when there is one. */
  message?: string | undefined;
  headers: Headers;
  /** The object or the list, with numbers exact. */
  data: unknown;
}

/** The rest of the way: the next middleware, and at the end the handler or the call. Once for each request or call. */
export type Next = () => Promise<OcpiResponse>;

/**
 * Runs around every request a platform sends you, after logging and
 * authentication. next() always resolves with the answer, also when the
 * handler refused or failed. Throw an OcpiError to refuse the request yourself.
 */
export type ServerMiddleware = (req: ServerRequest, next: Next) => Promise<OcpiResponse>;

/**
 * Runs around every call you make, after logging. next() resolves with the
 * platform's answer, a refusal too, and throws only when no answer can be
 * read: none came, or one larger than maxBodyBytes. A GET that is tried again
 * is one call. The requests a server makes itself (the handshake, a hub's list
 * of parties) do not come here.
 */
export type ClientMiddleware = (call: ClientCall, next: Next) => Promise<OcpiResponse>;

/** One request or one call, once it is over. */
export interface LogLine {
  /** "incoming" for a request a platform sent you, "outgoing" for a call you made: with a client, or one a server makes itself, as in a handshake. */
  direction: "incoming" | "outgoing";
  method: string;
  /** Without its query. A request's is the path; a call's is the whole URL. */
  url: string;
  /** The HTTP status code. Undefined for a call that got no answer that could be read. */
  httpStatus: number | undefined;
  /** How long it took, in whole milliseconds, retries included. */
  durationMs: number;
  /** Undefined when the token or the URL is unknown. */
  platformId?: string | undefined;
  operation?: string | undefined;
  requestId: string;
  correlationId: string;
}

/** What a line says before the request or the call is over. */
export type OpenLine = Omit<LogLine, "httpStatus" | "durationMs">;

/** true writes one line on the console for each, false writes none, and a function gets each line in place of the console. */
export type Logging = boolean | ((line: LogLine) => void);

/**
 * Who is calling: resolves with the platform's id, or with nothing, and the
 * request is answered 401. It gets the token of the Authorization header and
 * every header as it came. A partner that sends its token without encoding it
 * is asked for twice: first with the token decoded, then as it came.
 */
export type Authentication = (request: { token: string | undefined; headers: Headers }) => string | null | undefined | Promise<string | null | undefined>;

/**
 * Runs a request or a call through a list of middleware, in order, and then
 * the last step. settle turns what a step throws into the answer that next()
 * gives the step before it; without it, next() throws.
 */
export function runMiddleware<T>(
  list: readonly ((subject: T, next: Next) => Promise<OcpiResponse>)[],
  subject: T,
  last: Next,
  settle: (step: Next) => Promise<OcpiResponse> = (step) => step(),
): Promise<OcpiResponse> {
  const run = async (i: number): Promise<OcpiResponse> => {
    const middleware = list[i];
    if (!middleware) return last();
    let called = false;
    const next: Next = () => {
      const twice = `middleware[${i}] called next() twice: once for each request or call`;
      const rest = called ? Promise.reject<OcpiResponse>(new OcpikitError("invalid_middleware", twice)) : settle(() => run(i + 1));
      called = true;
      // A middleware may await this late, or never: its failure must not end the process as a rejection nobody handled.
      rest.catch(() => undefined);
      return rest;
    };
    const answer: unknown = await middleware(subject, next);
    if (isAnswer(answer)) return answer;
    throw new OcpikitError("invalid_middleware", `middleware[${i}] must return the answer: what next() resolved with, or one of its own`);
  };
  return settle(() => run(0));
}

function isAnswer(value: unknown): value is OcpiResponse {
  const { httpStatus, headers } = (value ?? {}) as Partial<OcpiResponse>;
  return typeof httpStatus === "number" && headers instanceof Headers;
}

/** Runs a request or a call, and logs it once it is over, however it ended. The line is completed while it runs. */
export async function logged<T>(logging: Logging, line: OpenLine, run: () => Promise<T>, statusOf: (answer: T) => number): Promise<T> {
  const started = performance.now();
  let httpStatus: number | undefined;
  try {
    const answer = await run();
    httpStatus = statusOf(answer);
    return answer;
  } finally {
    writeLine(logging, { ...line, httpStatus, durationMs: Math.round(performance.now() - started) });
  }
}

/**
 * On the console, what happened in one sentence, and nothing else: "received
 * PUT /ocpi/2.2.1/locations/IN/ACM/LOC1, answered 200" for a request, and "sent
 * GET https://cpo.test/ocpi/versions, got 200" or "no answer" for a call. A
 * logger of yours that fails is an error on the console, and never breaks the
 * request.
 */
function writeLine(logging: Logging, line: LogLine): void {
  if (logging === false) return;
  if (logging === true) {
    const { direction, method, url, httpStatus } = line;
    const came = httpStatus === undefined ? "no answer" : `got ${httpStatus}`;
    console.info(direction === "incoming" ? `ocpikit: received ${method} ${url}, answered ${httpStatus}` : `ocpikit: sent ${method} ${url}, ${came}`);
    return;
  }
  const failed = (err: unknown): void => logError("the logging function failed", { error: errorText(err) });
  try {
    const result: unknown = logging(line);
    if (result instanceof Promise) result.catch(failed);
  } catch (err) {
    failed(err);
  }
}
