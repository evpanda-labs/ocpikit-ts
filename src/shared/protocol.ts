// What serving, calling and the handshake share: the contexts of the client
// and of the server (settings, registry, handlers, routes), what is written to
// the console, URLs and role rules, and OCPI's wire format: the response
// envelope, the Authorization token, the routing headers, and reading and
// validating bodies.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { type LookupAddress, lookup } from "node:dns";
// The module itself, so that tests can stand in for its lookup as they do for fetch.
import dns from "node:dns/promises";
import { Agent } from "undici";
import { CiString, DateTime, isRecord, parse, plain } from "../core/types.ts";
import type { Issue, Validator } from "../core/validator.ts";
import type { BodyRule, OperationRule, Side } from "../core/versions.ts";
import { BUILT_IN, readObject, TABLES, validatorFor } from "../core/versions.ts";
import type { Listeners } from "./events.ts";
import type { Hook } from "./hooks.ts";
import type { Authentication, ClientMiddleware, Logging, ServerMiddleware } from "./middleware.ts";
import type { Answered, Endpoint, Identities, Identity, Party, PartyKey, Platform, PlatformRegistry, VersionNumber } from "./types.ts";
import { OcpikitError, PlatformError } from "./types.ts";

// One correlation id for one flow. A flow is a request being served, or a
// handshake of ours: every call made inside it carries its id in
// X-Correlation-ID, so both sides can find the calls of one flow together.
// OCPI asks this of a hub that forwards a request; the rest is ocpikit's.
const flow = new AsyncLocalStorage<string>();

/** Whether a correlation id can be carried on a call: 1 to 255 printable ASCII characters. */
export function carriable(id: unknown): id is string {
  return typeof id === "string" && /^[\x20-\x7E]{1,255}$/.test(id);
}

/** Runs fn as the flow with this correlation id. */
export function withCorrelation<T>(id: string, fn: () => T): T {
  return flow.run(id, fn);
}

/** Runs fn as one flow: the one already running, or a new one with an id of its own. */
export function asOneFlow<T>(fn: () => T): T {
  return flow.getStore() === undefined ? flow.run(randomUUID(), fn) : fn();
}

/** The correlation id of a call made now: the one given, the running flow's, or a new one. */
export function correlationOf(given?: string): string {
  return given ?? flow.getStore() ?? randomUUID();
}

/** The operations that receive an asynchronous result at a response_url this server gave, which carries a ref after the path. */
export const RESULT_CALLBACKS = new Set(["postCommandResult", "postChargingProfileResult"]);

/** OCPI's configuration modules: routing headers are not used with them. */
export const UNROUTED = new Set(["credentials", "versions", "hubclientinfo"]);

// What ocpikit writes to the console: warnings and errors always, and one line
// for each request and call unless logging says otherwise (middleware.ts).

/** What was thrown, as text: anything can be thrown, null and undefined too. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  try {
    return String(err);
  } catch {
    return "something was thrown that has no text";
  }
}

/** Waits, or stops waiting when the signal is aborted. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });
}

/**
 * Runs fn for each item, at most limit at a time, and returns the results in
 * the items' order. For a list whose length a platform decides: all at once
 * would ask the registry for thousands of things in the same moment.
 */
export async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  // The workers share one iterator, so each item is taken once.
  const queue = items.entries();
  const work = async (): Promise<void> => {
    for (const [i, item] of queue) results[i] = await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
  return results;
}

/** A list's issues by the index of their object, read once: a page can hold thousands of each. */
export function issuesByItem(issues: readonly Issue[]): Map<number, Issue[]> {
  const by = new Map<number, Issue[]>();
  for (const issue of issues) {
    if (issue.item === undefined) continue;
    const of = by.get(issue.item);
    if (of) of.push(issue);
    else by.set(issue.item, [issue]);
  }
  return by;
}

/** A warning: something is off, and ocpikit carried on. */
export function logWarning(message: string, ...fields: [Record<string, unknown>?]): void {
  console.warn(`ocpikit: ${message}`, ...fields);
}

/** An error: a request, a registry or a listener failed. */
export function logError(message: string, ...fields: [Record<string, unknown>?]): void {
  console.error(`ocpikit: ${message}`, ...fields);
}

/** One operation this server serves, with the URL pattern that reaches it. */
export interface Route {
  module: string;
  /** Absent for the built-in versions and credentials, which have no sides. */
  side?: Side;
  op: OperationRule;
  pattern: RegExp;
  names: string[];
  /** The public URL of the module this operation belongs to. */
  moduleUrl: string;
  /** The module side it belongs to; absent for the built-in versions and credentials. */
  served?: Served;
}

/** A module side this server serves, and its handler. */
export interface Served {
  module: string;
  side: Side;
  handler: Record<string, unknown>;
  /** ocpikit's own, for hubs only: where a hub pushes its Hub Client Info when you have no handler for it. */
  hubOnly?: boolean;
}

/** The settings a server and a client both have, with every default applied. They are fixed once the server or client is made: config shows them and cannot change them. */
export interface SharedSettings {
  readonly ocpiVersion: VersionNumber;
  readonly timeoutMs: number;
  readonly retry: { readonly attempts: number; readonly delayMs: number };
  readonly maxBodyBytes: number;
  readonly httpsOnly: boolean;
}

/** A client's settings, with every default applied. */
export interface ClientSettings extends SharedSettings {
  readonly blockInvalidRequests: boolean;
}

/** A server's settings, with every default applied. */
export interface ServerSettings extends SharedSettings {
  /** Without the slashes at its end. */
  readonly baseUrl: string;
  readonly blockInvalidRequests: boolean;
  readonly blockInvalidResponses: boolean;
  readonly maxPageSize: number;
}

/** What every call is made with: a client's, and those a server makes itself. */
export interface Context {
  config: SharedSettings;
  /** Your identities as the configuration gives them: a list already checked, or a function. */
  identities: Identities;
  registry: PlatformRegistry;
  middleware: readonly ClientMiddleware[];
  beforeCall: readonly Hook<never>[];
  afterCall: readonly Hook<never>[];
  logging: Logging;
  /** ocpikit's validator with the validators of the configuration. validatorOf says where it is used. */
  validator: Validator;
  listeners: Listeners;
}

/** What a client works with. */
export interface ClientContext extends Context {
  config: ClientSettings;
}

/** What a server works with. Its own middleware and hooks, for requests, are under server. */
export interface ServerContext extends Context {
  config: ServerSettings;
  server: {
    middleware: readonly ServerMiddleware[];
    beforeHandle: readonly Hook<never>[];
    afterHandle: readonly Hook<never>[];
    authentication: Authentication | undefined;
  };
  served: Served[];
  routes: Route[];
}

/**
 * The roles that put a party on a module side, for example ["CPO"] for a
 * Locations sender; with no side, on a built-in module. None means any: OCPI
 * names the payment terminal provider (PTP) for one side of Payments, and has
 * no such role for a party to announce.
 */
export function sideRoles(version: VersionNumber, module: string, side?: Side): string[] {
  const rule = side ? TABLES[version][module]?.[side] : BUILT_IN[version][module];
  return (rule?.roles ?? []).filter((role) => role !== "PTP");
}

/**
 * Whether one of these roles is on a module side. Any is, when OCPI names none
 * that a party can announce. OTHER is on every side: OCPI does not say what a
 * party with that role does, and a payment terminal provider, which has no
 * role to announce, receives Locations and CDRs and sends Commands.
 */
export function onSide(roles: readonly string[], version: VersionNumber, module: string, side?: Side): boolean {
  const named = sideRoles(version, module, side);
  return named.length === 0 || roles.some((role) => role === "OTHER" || named.includes(role));
}

/** An identity as the party of one operation: in its role on the module side, or in its first role when none is. */
export function asParty({ country_code, party_id, roles }: Identity, version: VersionNumber, module: string, side?: Side): Party {
  const named = sideRoles(version, module, side);
  const role = roles.find((r) => named.includes(r)) ?? roles[0] ?? "OTHER";
  return { country_code, party_id, role };
}

/** The country code and party id, when all these parties share one: as a CPO and as an eMSP, for example. */
export function onlyParty(parties: readonly PartyKey[]): PartyKey | undefined {
  const [first, ...others] = parties;
  return first && others.every((p) => sameParty(p, first)) ? codesOf(first) : undefined;
}

/** Whether what your code gives names a company by its codes: a country_code and a party_id, each a text that is not empty. */
export function namedByCodes(value: unknown): value is PartyKey {
  const { country_code, party_id } = (typeof value === "object" && value !== null ? value : {}) as Partial<Record<keyof PartyKey, unknown>>;
  return [country_code, party_id].every((code) => typeof code === "string" && code !== "");
}

/** A party's two codes alone, in capitals. */
export function codesOf({ country_code, party_id }: PartyKey): PartyKey {
  return { country_code: country_code.toUpperCase(), party_id: party_id.toUpperCase() };
}

/** Whether two parties have the same codes, whatever their capitals. */
export function sameParty(a: PartyKey, b: PartyKey): boolean {
  return CiString.equals(a.country_code, b.country_code) && CiString.equals(a.party_id, b.party_id);
}

/** A platform's endpoint for a module side. */
export function endpointOf(platform: Platform, module: string, side: Side): Endpoint | undefined {
  return platform.endpoints.find((e) => e.identifier === module && e.role === side.toUpperCase());
}

/** Whether a platform completed registration, and neither side ended it. */
export function registered(platform: Platform | null | undefined): platform is Platform & { status: "REGISTERED" } {
  return platform?.status === "REGISTERED";
}

/** Whether one of these parties has this country code and party id. */
export function hosts(parties: readonly PartyKey[], party: PartyKey): boolean {
  return parties.some((p) => sameParty(p, party));
}

/** The other side of a module: whom an operation of this side is called by. A module with no sides has no other one. */
export function otherSide(side?: Side): Side | undefined {
  return side && (side === "receiver" ? "sender" : "receiver");
}

/** This server's versions URL, which platforms start the handshake with. */
export function versionsUrl(ctx: ServerContext): string {
  return `${ctx.config.baseUrl}/versions`;
}

/** This server's version details URL. */
export function versionUrl(ctx: ServerContext): string {
  return `${ctx.config.baseUrl}/${ctx.config.ocpiVersion}`;
}

/**
 * The public URL where this server serves a module: baseUrl, the version and
 * the module, such as {baseUrl}/2.2.1/locations. Both sides of a module are
 * there: which one a request is for, the roles of the two parties say.
 */
export function moduleUrl(ctx: ServerContext, module: string): string {
  return `${versionUrl(ctx)}/${module}`;
}

/** The routes for the built-in modules and every served side. */
export function buildRoutes(baseUrl: string, version: VersionNumber, served: Served[]): Route[] {
  const routes: Route[] = [];
  const add = (module: string, op: OperationRule, url: string, path: string, served?: Served, rest = false) => {
    const names: string[] = [];
    const pathname = new URL(url).pathname.replace(/\/+$/, "");
    const source =
      escapeRegExp(pathname) +
      escapeRegExp(path).replace(/\\\{([^}]+)\\\}/g, (_m, name: string) => {
        names.push(name);
        return "([^/]+)";
      }) +
      (rest ? "(?:/(.*?))?" : "");
    if (rest) names.push("ref");
    routes.push({ module, side: served?.side, op, pattern: new RegExp(`^${source}/?$`), names, moduleUrl: url, served });
  };
  const at = (module: string): string => `${baseUrl}/${version}/${module}`;
  for (const op of BUILT_IN[version].versions?.operations ?? []) {
    add("versions", op, op.name === "getVersions" ? `${baseUrl}/versions` : `${baseUrl}/${version}`, "");
  }
  for (const op of BUILT_IN[version].credentials?.operations ?? []) add("credentials", op, at("credentials"), "");
  for (const s of served) {
    for (const op of TABLES[version][s.module]?.[s.side]?.operations ?? []) {
      // A command or charging profile result is posted to the response_url
      // this server gave, which carries a ref after the operation's path.
      for (const path of [op.path, ...(op.alsoAt ?? [])]) add(s.module, op, at(s.module), path, s, RESULT_CALLBACKS.has(op.name));
    }
  }
  return routes;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** The owner an object names: its country_code and party_id, when it has both. */
export function ownerOf(object: unknown): PartyKey | undefined {
  if (typeof object !== "object" || object === null) return undefined;
  const { country_code, party_id } = object as Record<string, unknown>;
  return typeof country_code === "string" && typeof party_id === "string" ? { country_code, party_id } : undefined;
}

/**
 * Whose a request is that does not say it in its URL: a CDR's owner, the eMSP
 * a booking request is for, and the eMSP whose token starts or reserves
 * something ("SHALL only use Tokens that are owned by this eMSP").
 */
export function senderOf(op: OperationRule, body: unknown): PartyKey | undefined {
  const owned = OWNED_BY_BODY[op.name];
  return owned && ownerOf(owned(body));
}

/** Where the body of these operations says whose they are: their URL does not, so the body must. */
export const OWNED_BY_BODY: Readonly<Record<string, (body: unknown) => unknown>> = {
  postCdr: (cdr) => cdr,
  postBooking: (booking) => booking,
  sendStartSession: (command) => (command as { token?: unknown } | undefined)?.token,
  sendReserveNow: (command) => (command as { token?: unknown } | undefined)?.token,
};

/** The first field in which an object differs from the URL it is sent under: its owner, or its id. */
export function unlikeUrl(op: OperationRule, params: Readonly<Record<string, string>>, body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  return Object.entries(op.alsoInUrl ?? {}).find(([field, param]) => {
    const value = (body as Record<string, unknown>)[field];
    return value !== undefined && !(typeof value === "string" && CiString.equals(value, params[param] ?? ""));
  })?.[0];
}

// OCPI's wire format.

/** A platform's HTTP answer, as it came. */
export interface HttpAnswer {
  status: number;
  headers: Headers;
  body: string;
}

/** What an answer's body says: the envelope's status code, message and timestamp, and its data. All absent when it is not an envelope, and json is false when it is not JSON at all. */
interface Envelope {
  json?: false;
  code?: number;
  message?: string;
  timestamp?: string;
  data?: unknown;
}

/** Reads an answer's body as an OCPI response envelope, numbers exact. */
export function readEnvelope(body: string): Envelope {
  let parsed: unknown;
  try {
    parsed = parse(body);
  } catch {
    return { json: false };
  }
  if (!isRecord(parsed)) return {};
  const { status_code, status_message, timestamp, data } = parsed;
  // Null is no data, as OCPI has it for every field.
  return {
    code: typeof status_code === "number" ? status_code : undefined,
    message: typeof status_message === "string" ? status_message : undefined,
    timestamp: typeof timestamp === "string" ? timestamp : undefined,
    data: data ?? undefined,
  };
}

/** OCPI's success codes: 1000, and 1900 to 1999 for custom ones. */
function isSuccess(ocpiStatus: number | undefined): boolean {
  return ocpiStatus !== undefined && ocpiStatus >= 1000 && ocpiStatus < 2000;
}

/** Whether an HTTP status says the request worked. */
export function httpOk(status: number): boolean {
  return status >= 200 && status < 300;
}

/** Whether an answer succeeded, by HTTP's status and OCPI's. */
export function succeeded(httpStatus: number, ocpiStatus: number | undefined): boolean {
  return httpOk(httpStatus) && isSuccess(ocpiStatus);
}

/** The platform's error for an answer that did not succeed. It says the platform's status message, never the body: this text reaches events and logs. */
export function refusedBy(answered: Answered, message: string | undefined): PlatformError {
  const { httpStatus, ocpiStatus } = answered;
  const moved = httpStatus >= 300 && httpStatus < 400;
  const none = moved ? "a redirect is not followed" : ocpiStatus === undefined ? "the response is not an OCPI envelope" : "no status message";
  return new PlatformError(answered, httpStatus, ocpiStatus, message ?? none);
}

/** An OCPI response envelope, written as JSON. */
export function envelope(ocpiStatus: number, message: string | undefined, data?: unknown): string {
  return JSON.stringify({
    ...(data === undefined ? {} : { data }),
    status_code: ocpiStatus,
    ...(message === undefined ? {} : { status_message: message }),
    timestamp: DateTime.now(),
  });
}

/** The Authorization header for a token: Base64-encoded, as OCPI 2.2.1 and 2.3.0 require. */
export function authorization(token: string): string {
  return `Token ${Buffer.from(token, "utf8").toString("base64")}`;
}

/**
 * The tokens an Authorization header may carry. Many implementations send
 * the token raw instead of Base64-encoded, so both readings are returned,
 * the Base64 one first.
 */
export function tokenCandidates(header: string | null): string[] {
  const m = /^Token\s+(\S+)$/i.exec(header ?? "");
  if (!m?.[1]) {
    return [];
  }
  const raw = m[1];
  const out: string[] = [];
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(raw) && raw.length % 4 === 0) {
    // OCPI's own example has a line feed after the token, as a shell's echo adds one.
    const decoded = Buffer.from(raw, "base64").toString("utf8").trim();
    if (/^[\x20-\x7e]+$/.test(decoded)) {
      out.push(decoded);
    }
  }
  out.push(raw);
  return out;
}

// Tokens go to the platform and to your registry, and nowhere else: not to a
// handler or middleware, an event, an error or the console. So nothing your
// code logs can hold one.

/** What stands for a token in a text that your code sees or that is printed. */
export const HIDDEN = "[token]";

/** A platform as your code sees it: without its two tokens. */
export function withoutTokens(platform: Platform): Platform {
  const { incomingToken: _theirs, outgoingToken: _ours, ...rest } = platform;
  return rest;
}

/** A copy of a request's headers without the Authorization header. */
export function withoutAuthorization(headers: Headers): Headers {
  const copy = new Headers(headers);
  copy.delete("Authorization");
  return copy;
}

/**
 * A text with these tokens hidden, for one that could repeat them: a
 * platform's message, a database's error. As they are, as JSON writes them (a
 * quote or a backslash in a token is escaped there), as the Authorization
 * header and a URL carry them, and each with the slashes escaped, as some
 * write JSON.
 */
export function hideTokens(text: string, ...tokens: (string | undefined)[]): string {
  return tokenHider(...tokens)(text);
}

/** hideTokens for many texts: the ways these tokens can be written are worked out once. */
export function tokenHider(...tokens: (string | undefined)[]): (text: string) => string {
  const forms = tokens
    .flatMap((token) => (token ? [token] : []))
    .flatMap((token) => [
      JSON.stringify(token).slice(1, -1),
      token,
      Buffer.from(token, "utf8").toString("base64").replace(/=+$/, ""),
      new URLSearchParams({ t: token }).toString().slice(2),
      encodeURIComponent(token),
    ])
    .flatMap((form) => [form, form.replaceAll("/", "\\/")]);
  const each = [...new Set(forms)];
  return (text) => each.reduce((t, form) => t.replaceAll(form, HIDDEN), text);
}

/**
 * An issue with the tokens hidden in its value. A value that was cut can end
 * in the start of a token, which hide cannot see: that start is hidden too.
 */
export function valueHidden(issue: Issue, hide: (text: string) => string, tokens: (string | undefined)[]): Issue {
  if (typeof issue.value !== "string") return issue;
  let value = hide(issue.value);
  if (value.endsWith("…")) {
    const kept = value.slice(0, -1);
    for (const token of tokens) {
      for (let n = Math.min((token ?? "").length - 1, kept.length); n >= 4; n--) {
        if (kept.endsWith((token ?? "").slice(0, n))) {
          value = `${kept.slice(0, -n)}${HIDDEN}…`;
          break;
        }
      }
    }
  }
  return value === issue.value ? issue : { ...issue, value };
}

/**
 * JSON that was read, with every text in it hidden as hide does. It is read
 * first, because JSON can write any character of a token as an escape. The
 * very same value comes back when there was nothing to hide.
 */
export function hideIn(value: unknown, hide: (text: string) => string): unknown {
  if (typeof value === "string") return hide(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => hideIn(item, hide));
    return items.some((item, i) => item !== value[i]) ? items : value;
  }
  if (!isRecord(value)) return value;
  const fields = Object.entries(value);
  const hidden = fields.map(([name, field]): [string, unknown] => [hide(name), hideIn(field, hide)]);
  return hidden.some(([name, field], i) => name !== fields[i]?.[0] || field !== fields[i]?.[1]) ? Object.fromEntries(hidden) : value;
}

/**
 * What was thrown, without these tokens. An error that holds one, in its
 * message, a field or its cause, is replaced by one that says the same with
 * the token hidden: its name, message, stack, the fields that are text or
 * numbers, and its cause, hidden the same way. Any other is thrown as it is.
 */
export function withoutTokensIn(err: unknown, tokens: (string | undefined)[]): unknown {
  return withoutHidden(err, tokenHider(...tokens));
}

/** How many values of an error are looked at for a token. One with more is replaced as if it held one. */
const LOOKED_AT = 10_000;

/** How many causes of an error are copied: a chain of causes can be long, or lead back to where it began. */
const CAUSES_KEPT = 10;

/** withoutTokensIn, with the hiding function of the tokens. */
export function withoutHidden(err: unknown, hide: (text: string) => string, causes = 0): unknown {
  if (!holds(err, hide)) return err;
  const clean = new Error(hide(errorText(err)));
  if (typeof err !== "object" || err === null) return clean;
  for (const [field, value] of Object.entries(err)) {
    if (typeof value === "string") Object.assign(clean, { [field]: hide(value) });
    else if (typeof value === "number") Object.assign(clean, { [field]: value });
  }
  if (err instanceof Error) {
    clean.name = err.name;
    if (err.stack) clean.stack = hide(err.stack);
    if (err.cause !== undefined) {
      clean.cause = causes < CAUSES_KEPT ? withoutHidden(err.cause, hide, causes + 1) : new Error(`more than ${CAUSES_KEPT} causes: the rest was left out`);
    }
  }
  return clean;
}

/**
 * Whether something thrown holds a text that hide changes, anywhere in it: its
 * fields, the items of its lists, its cause, however deep or long. What has
 * more values than can be looked at counts as holding one.
 */
function holds(thrown: unknown, hide: (text: string) => string): boolean {
  const seen = new Set<object>();
  const waiting: unknown[] = [thrown];
  for (let looked = 0; waiting.length > 0; looked++) {
    if (looked >= LOOKED_AT) return true;
    const value = waiting.pop();
    if (typeof value === "string") {
      if (hide(value) !== value) return true;
      continue;
    }
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    // An error's message, stack and cause are not enumerable, nor the errors of an AggregateError (one for each address of a host).
    if (value instanceof Error) waiting.push(value.message, value.stack, value.cause);
    if (value instanceof AggregateError) waiting.push(...value.errors);
    for (const [name, field] of Object.entries(value)) waiting.push(name, field);
  }
  return false;
}

/**
 * The registry, with the tokens it is given hidden in the errors it throws: some
 * database clients write a query's values into the error.
 */
export function quietRegistry(registry: PlatformRegistry): PlatformRegistry {
  const quiet = async <T>(tokens: (string | undefined)[], run: () => T | Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      throw withoutTokensIn(err, tokens);
    }
  };
  return {
    getPlatformById: (id) => registry.getPlatformById(id),
    getPlatformByToken: (token) => quiet([token], () => registry.getPlatformByToken(token)),
    getPlatformByParty: (party, identity) => registry.getPlatformByParty(party, identity),
    savePlatform: (platform) => quiet([platform.incomingToken, platform.outgoingToken], () => registry.savePlatform(platform)),
    listParties: (platformId) => registry.listParties(platformId),
    saveParties: (platformId, parties) => registry.saveParties(platformId, parties),
  };
}

/** The party in a pair of routing headers (from or to), if both are present. */
export function routingParty(headers: Headers, direction: "from" | "to"): PartyKey | undefined {
  const country = headers.get(`OCPI-${direction}-country-code`);
  const party = headers.get(`OCPI-${direction}-party-id`);
  return country && party ? { country_code: country.toUpperCase(), party_id: party.toUpperCase() } : undefined;
}

/** Fills in the routing headers for the parties that are known. One that is there already stays: middleware may set its own on an answer. */
export function setRouting(headers: Headers, from: PartyKey | undefined, to: PartyKey | undefined): void {
  const fill = (name: string, value: string | undefined): void => {
    if (value !== undefined && !headers.has(name)) headers.set(name, value);
  };
  fill("OCPI-from-country-code", from?.country_code);
  fill("OCPI-from-party-id", from?.party_id);
  fill("OCPI-to-country-code", to?.country_code);
  fill("OCPI-to-party-id", to?.party_id);
}

/** The validator of a module's objects: the configuration's, but ocpikit's own for the modules that say who a platform and its parties are. */
export function validatorOf(ctx: Context, module: string): Validator {
  return UNROUTED.has(module) ? validatorFor(ctx.config.ocpiVersion) : ctx.validator;
}

/**
 * Reads a body as its rule says, an object or a list of them, and validates
 * it: the value with numbers exact, and its issues. Without a named object it
 * is plain JSON, and has none.
 */
export function readBody(version: VersionNumber, validator: Validator, rule: BodyRule, raw: unknown): { value: unknown; issues: Issue[] } {
  const object = choose(validator, rule, raw);
  const read = (item: unknown): unknown => (object ? readObject(version, object, item) : plain(item));
  const value = rule.list ? (Array.isArray(raw) ? raw.map(read) : plain(raw)) : read(raw);
  return { value, issues: validateBody(validator, object ? { ...rule, object } : rule, raw) };
}

/** The object a body holds: the rule's own, or the one of its oneOf the value has the fewest issues as. */
function choose(validator: Validator, rule: BodyRule, value: unknown): string | undefined {
  if (rule.object || !rule.oneOf) return rule.object;
  let best: { object: string; issueCount: number } | undefined;
  for (const object of rule.oneOf) {
    const issueCount = validateBody(validator, { ...rule, object }, value).length;
    if (!best || issueCount < best.issueCount) best = { object, issueCount };
    if (issueCount === 0) break;
  }
  return best?.object;
}

/** The issues of a body: of its object, or of each object in its list, with the place in the list in the path. */
export function validateBody(validator: Validator, rule: BodyRule, value: unknown): Issue[] {
  const object = choose(validator, rule, value);
  if (!object) return [];
  if (!rule.list) return validator.validate(object, value);
  if (!Array.isArray(value)) return [{ path: "", rule: "type", message: "must be a list" }];
  return value.flatMap((item: unknown, i) => inList(i, validator.validate(object, item)));
}

/** Issues of an item of a list, with its place in the list in front of each path. */
export function inList(index: number, issues: readonly Issue[]): Issue[] {
  return issues.map((issue) => ({ ...issue, path: issue.path ? `[${index}].${issue.path}` : `[${index}]` }));
}

/** Fills a path template: /{location_id}/{evse_uid} with the given parameters. who is what an error names first: the operation. */
export function fillPath(template: string, params: Readonly<Record<string, string>>, who: string): string {
  return template.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    const v = params[name];
    if (v === undefined || v === "") {
      throw new OcpikitError("missing_param", `${who}: the path parameter ${name} is missing or empty`);
    }
    // A URL drops these two segments, encoded or not, so the request would reach another object.
    if (v === "." || v === "..") {
      throw new OcpikitError("invalid_param", `${who}: the path parameter ${name} cannot be ${v}: a URL cannot carry it`);
    }
    return encodeURIComponent(v);
  });
}

/** A query parameter's text. */
export function paramText(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return JSON.stringify(v) ?? "";
}

/**
 * The most values a body may hold. JSON of nothing but zeros is five million
 * values in 10 MB, which take seconds and gigabytes to read; 10 MB of real
 * objects are fewer than this.
 */
const VALUE_LIMIT = 1_000_000;

/**
 * The most pages of one list that are read, so that a list always ends: a
 * platform that links one more page forever cannot keep a loop over page.next,
 * or the read of a hub's parties, going. With 100 objects a page, ten million.
 */
export const MAX_PAGES = 100_000;

/** The most empty chunks a body may have. A network sends none; a stream made in code can send them forever. */
const EMPTY_CHUNKS = 1_000;

/** How deep a body may nest: OCPI's own objects stay under ten, and thousands of levels are more than the call stack holds. */
const DEPTH_LIMIT = 100;

/**
 * Reads a body as text, up to limit bytes, VALUE_LIMIT values and DEPTH_LIMIT
 * levels. over says what is too much in it: of one larger than limit, the rest
 * is not read. The signal ends the read, with its reason thrown: a body that
 * stops coming is not waited for.
 */
export async function readLimited(body: ReadableStream<Uint8Array> | null, limit: number, signal?: AbortSignal): Promise<{ text: string; over?: string }> {
  if (!body) return { text: "" };
  signal?.throwIfAborted();
  const reader = body.getReader();
  // A read that waits is ended by cancelling the stream: it then says that it is done.
  const stop = (): void => {
    reader.cancel(signal?.reason).catch(() => undefined);
  };
  signal?.addEventListener("abort", stop, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  let empty = 0;
  try {
    // Each read adds a byte or an empty chunk, so it ends at limit bytes or EMPTY_CHUNKS, if not at the end or when the signal aborts.
    for (let reads = 0; reads <= limit + EMPTY_CHUNKS; reads++) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (value.byteLength === 0) empty += 1;
      // A stream that hands over empty chunks at once never lets a timer run: the signal alone would not end it.
      const over = size > limit ? `is larger than ${limit} bytes` : empty > EMPTY_CHUNKS ? `has more than ${EMPTY_CHUNKS} empty chunks` : undefined;
      if (over) {
        await reader.cancel();
        return { text: "", over };
      }
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  // Not Buffer's toString: JSON has no byte order mark, some writers begin with one, and this leaves it out.
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  const over = tooMuchIn(text);
  return over ? { text: "", over } : { text };
}

/** What a JSON text has more of than ocpikit reads, found before it is parsed. Every value but the first comes after a comma, or opens an array or an object. */
function tooMuchIn(text: string): string | undefined {
  let values = 1;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      // A backslash and what follows it are one character of the string.
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "]" || c === "}") depth--;
    else if (c === "," || c === "[" || c === "{") {
      if (++values > VALUE_LIMIT) return `holds more than ${VALUE_LIMIT} values`;
      if (c !== "," && ++depth > DEPTH_LIMIT) return `nests more than ${DEPTH_LIMIT} levels deep`;
    }
  }
  return undefined;
}

/**
 * Why a URL is not safe to call, or undefined when it is: it must be https,
 * without a user name or password, and its host must not be localhost or a
 * private, loopback, link-local or reserved address. What a host name
 * resolves to is unsafeHost's to look up.
 */
export function unsafeUrl(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "it is not a URL";
  }
  if (u.protocol !== "https:") return "it is not https";
  if (u.username || u.password) return "it carries a user name or a password";
  // A host name may end in a dot, and means the same.
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return "its host is localhost";
  return reservedV6(host) || reservedV4(host) ? "its address is private or reserved" : undefined;
}

/** How long what a host name resolves to is kept, and for how many names at most. */
const LOOKUP_MS = 60_000;
const LOOKUPS_KEPT = 1000;
const lookups = new Map<string, { unsafe: string | undefined; until: number }>();

/**
 * unsafeUrl, and for a host name, the addresses it resolves to: one of them
 * private or reserved makes the URL unsafe. What a name resolves to is kept for
 * a minute. This is the early check, with its own error; checkedDispatcher
 * checks again in the lookup that the request connects with.
 */
export async function unsafeHost(url: string): Promise<string | undefined> {
  const unsafe = unsafeUrl(url);
  if (unsafe !== undefined) return unsafe;
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || /^[0-9]+(\.[0-9]+){3}$/.test(host)) return undefined;
  const now = Date.now();
  const kept = lookups.get(host);
  if (kept && kept.until > now) return kept.unsafe;
  // A name that cannot be looked up is left to fetch, which then says the platform could not be reached.
  const addresses = await dns.lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (addresses.length === 0) return undefined;
  const found = addresses.find(isReserved);
  const verdict = found ? `its host name resolves to ${found.address}, a private or reserved address` : undefined;
  if (lookups.size >= LOOKUPS_KEPT) lookups.clear();
  lookups.set(host, { unsafe: verdict, until: now + LOOKUP_MS });
  return verdict;
}

/**
 * What fetch connects with when httpsOnly is on: a lookup that refuses a
 * private or reserved address, in the same step as the connection, so that a
 * host name cannot point somewhere else between a check and the request (DNS
 * rebinding). The request then ends before anything is sent: fetch fails, with
 * this reason as its cause. It has the type fetch takes: undici's own types and
 * Node's copy of them (undici-types) describe one Dispatcher, but differ in
 * detail, so neither is assignable to the other.
 */
export const checkedDispatcher = new Agent({
  connect: {
    lookup: (host, options, done) => {
      lookup(host, { ...options, all: true, verbatim: true }, (err, addresses) => {
        if (err) return done(err, []);
        const found = addresses.find(isReserved);
        if (found) return done(new Error(`${host} resolves to ${found.address}, a private or reserved address`), []);
        if (options.all) return done(null, addresses);
        const [first] = addresses;
        if (first === undefined) return done(Object.assign(new Error(`${host} has no address`), { code: "ENOTFOUND" }), []);
        done(null, first.address, first.family);
      });
    },
  },
}) as unknown as NonNullable<RequestInit["dispatcher"]>;

/** An address that a lookup found that is not public. */
function isReserved({ address, family }: LookupAddress): boolean {
  return family === 6 ? reservedV6(`[${address.toLowerCase()}]`) : reservedV4(address);
}

/** An IPv6 address that is not public: those are 2000::/3, but for 2002::/16, which carries an IPv4 address of any kind. */
function reservedV6(host: string): boolean {
  return host.startsWith("[") && (!/^\[[23][0-9a-f]{3}:/.test(host) || host.startsWith("[2002:"));
}

/** An IPv4 address, which a URL always holds as four numbers, that is not public. */
function reservedV4(host: string): boolean {
  if (!/^[0-9]+(\.[0-9]+){3}$/.test(host)) return false;
  const [a = 0, b = 0, c = 0] = host.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** COUNTRY-PARTY for a log line, or nothing. */
export function partyText(p: PartyKey | undefined): string | undefined {
  return p ? `${p.country_code}-${p.party_id}` : undefined;
}
