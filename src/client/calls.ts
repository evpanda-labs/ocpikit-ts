// Everything outgoing: each operation as a call to a party, with your hooks
// before and after it, one page of a list, and the one HTTP request behind
// them, with its retries.
import { randomUUID } from "node:crypto";
import { isRecord, plain } from "../core/types.ts";
import type { Decoded, Method, OperationRule, Side } from "../core/versions.ts";
import { TABLES } from "../core/versions.ts";
import { emit } from "../shared/events.ts";
import { runHooks } from "../shared/hooks.ts";
import type { ClientCall, OcpiResponse, OpenLine } from "../shared/middleware.ts";
import { logged, runMiddleware } from "../shared/middleware.ts";
import { identityOf, notTheirs, theirParties } from "../shared/parties.ts";
import type { ClientContext, Context, HttpAnswer } from "../shared/protocol.ts";
import {
  asParty,
  authorization,
  carriable,
  codesOf,
  correlationOf,
  endpointOf,
  errorText,
  fillPath,
  hideIn,
  hideTokens,
  hosts,
  inList,
  logWarning,
  otherSide,
  ownerOf,
  paramText,
  partyText,
  RESULT_CALLBACKS,
  readBody,
  readEnvelope,
  readLimited,
  refusedBy,
  registered,
  sameParty,
  senderOf,
  setRouting,
  sideRoles,
  sleep,
  succeeded,
  tokenHider,
  UNROUTED,
  unlikeUrl,
  unsafeUrl,
  validateBody,
  validatorOf,
  withoutTokens,
} from "../shared/protocol.ts";
import { LONGEST_WAIT } from "../shared/settings.ts";
import type { Answered, Called, CallOptions, Identity, List, Party, PartyKey, Platform, Role } from "../shared/types.ts";
import { invalidAnswer, invalidObject, OcpikitError, PlatformError, PUT_IDS, ROLES, wrongAnswer } from "../shared/types.ts";

/** A registered platform and the identity it is connected to: what a call to it needs. */
interface Peer {
  platform: Platform;
  identity: Identity;
}

/** A platform that can be called, or an error saying why not. */
export async function peerOf(ctx: Context, platform: Platform): Promise<Peer> {
  if (!registered(platform) || !platform.outgoingToken) {
    throw new OcpikitError("not_registered", `platform ${platform.id} is not registered: it is ${platform.status}`);
  }
  if (platform.version !== ctx.config.ocpiVersion) {
    throw new OcpikitError(
      "version_mismatch",
      `platform ${platform.id} is registered for OCPI ${platform.version} and this client speaks ${ctx.config.ocpiVersion}; updateCredentials moves it over`,
    );
  }
  return { platform, identity: await identityOf(ctx, platform.identity) };
}

/** The operation of a platform a call is to, the party it is for, and its options. */
export interface Target {
  module: string;
  side: Side;
  op: OperationRule;
  /** Undefined when a hub is to find the party. */
  party: PartyKey | undefined;
  options: CallOptions;
}

type Params = Record<string, unknown>;
type Call = (...args: unknown[]) => Promise<unknown>;

/** A party as a call names it: its codes, and its role when it is given. */
export type CalledParty = PartyKey & { role?: Role | undefined };

/** Every operation of every module as a call to one party, from one of your identities. */
export function partyCalls(ctx: ClientContext, them: CalledParty, from: PartyKey): Record<string, Record<string, Call>> {
  const modules = Object.entries(TABLES[ctx.config.ocpiVersion]).map(([module, sides]) => {
    const calls: Record<string, Call> = {};
    // One operation on both sides (getLocation) is one call, so the second is passed over. Only a hub calls Hub Client Info's receiver.
    for (const [side, rule] of Object.entries(sides)) {
      if (module === "hubclientinfo" && side === "receiver") continue;
      for (const op of rule.operations) calls[op.name] ??= async (...args) => call(ctx, them, from, module, op, args);
    }
    return [module, calls];
  });
  return Object.fromEntries(modules);
}

/** One call: finds the platform the party is on, and sends the operation to it. */
async function call(ctx: ClientContext, named: CalledParty, from: PartyKey, module: string, rule: OperationRule, args: unknown[]): Promise<unknown> {
  const { url: given, params, body, options } = readArguments(rule, args);
  const { them, platform } = await calledParty(ctx, named, from, module, rule.name);
  const peer = await peerOf(ctx, platform);
  const { side, op } = calledSide(ctx, peer, them, module, rule.name);
  const target: Target = { module, side, op, party: await addressee(ctx, platform, them, op, options.toParty), options };
  if (op.paginated) return listPage(ctx, peer, target, params);
  if (given !== undefined) {
    checkBody(ctx, platform, target, body);
    return finished(ctx, peer, target, await exchange(ctx, peer, target, { url: givenUrl(platform, target, given), body }));
  }
  const { url, path } = operationTo(ctx, peer, target, params, body);
  return finished(ctx, peer, target, await exchange(ctx, peer, target, { url, body, params: path }));
}

/**
 * The party a call goes to, in its role, and the platform it is on. A role
 * given is the one looked for. Without one, every role the operation can go
 * to is: those on its side (any, where OCPI names none), OTHER, and HUB, for a
 * hub itself. The party must be found on one platform, and for a GET on both
 * sides of a module in one role: otherwise the role has to be given.
 */
async function calledParty(ctx: Context, named: CalledParty, from: PartyKey, module: string, name: string): Promise<{ them: Party; platform: Platform }> {
  const version = ctx.config.ocpiVersion;
  const sides = SIDES.filter((side) => TABLES[version][module]?.[side]?.operations.some((o) => o.name === name));
  const possible = sides.flatMap((side) => {
    const roles = sideRoles(version, module, side);
    return roles.length > 0 ? roles : ROLES;
  });
  const roles = named.role ? [named.role] : [...new Set([...possible, "OTHER", "HUB"])];
  const looked = await Promise.all(
    roles.map(async (role) => ({ role: role as Role, platform: await ctx.registry.getPlatformByParty({ ...codesOf(named), role: role as Role }, from) })),
  );
  const found = looked.flatMap(({ role, platform }) => (platform && platform.status !== "SUSPENDED" ? [{ role, platform }] : []));
  const [first] = found;
  if (!first) {
    await identityOf(ctx, from);
    throw new OcpikitError("unknown_party", `${partyText(named)}${named.role ? ` ${named.role}` : ""} is on no platform connected to ${partyText(from)}`);
  }
  const apart = found.some(({ platform }) => platform.id !== first.platform.id);
  if (apart || (sides.length > 1 && found.length > 1)) {
    const what = `${found.map(({ role }) => role).join(" and ")}${apart ? ", on different platforms" : ""}`;
    throw new OcpikitError("missing_party", `${name}: ${partyText(named)} is ${what}; give the role you mean, as party({ country_code, party_id, role })`);
  }
  return { them: { ...codesOf(named), role: first.role }, platform: first.platform };
}

/** What a call that succeeded answers with: the object, once validated, or where a posted CDR is kept. Your afterCall hooks have seen it by then. */
async function finished(ctx: Context, peer: Peer, target: Target, answer: Answer): Promise<unknown> {
  const object = objectIn(ctx, target, answer, await judged(ctx, peer, target, answer));
  await afterCall(ctx, answer, answer.seen.objects[0]?.value);
  return target.op.name === "postCdr" ? storedAt(answer.headers, answer.from.url) : object;
}

/** Runs your hooks after a call that succeeded. data is the answer's, as they see it. They get a copy of the answer: what they put in its place goes nowhere. */
function afterCall(ctx: Context, { seen: { call, response } }: Answer, data: unknown): Promise<void> {
  const { httpStatus, ocpiStatus, message, headers } = response;
  return runHooks(ctx.afterCall, {
    ...call,
    headers: new Headers(call.headers),
    response: { httpStatus, ocpiStatus, ...(message === undefined ? {} : { message }), headers: new Headers(headers), data },
  });
}

const OPTIONS = ["correlationId", "toParty", "signal", "timeoutMs"];

/**
 * A call's arguments, as its type declares them: params, the body and the
 * options, each only where the operation has it. The operations that OCPI
 * leaves the URL of to the platform take that URL first: a stored CDR's, which
 * the answer to its POST said, and the response_url a command or a charging
 * profile request came with.
 */
function readArguments(op: OperationRule, args: unknown[]): { url?: unknown; params: Params; body: unknown; options: CallOptions } {
  const rest = [...args];
  const wrong = (what: string): OcpikitError => new OcpikitError("invalid_param", `${op.name}: ${what}`);
  const givesUrl = op.name === "getCdr" || RESULT_CALLBACKS.has(op.name);
  const url = givesUrl ? (rest.shift() ?? "") : undefined;
  const params = !givesUrl && takesParams(op) ? (rest.shift() ?? {}) : {};
  if (!isRecord(params)) throw wrong("its parameters are one object, such as { location_id }");
  const body = op.request ? rest.shift() : undefined;
  if (op.request?.required && body === undefined) throw wrong(`it sends ${op.request.object ?? "an object"}, and none was given`);
  const options = rest.shift() ?? {};
  if (!isRecord(options) || rest.length > 0 || Object.keys(options).some((key) => !OPTIONS.includes(key))) {
    throw wrong(`its last argument is its options (${OPTIONS.join(", ")}), and this is something else`);
  }
  const { correlationId, timeoutMs } = options as CallOptions;
  if (correlationId !== undefined && !carriable(correlationId)) throw wrong("correlationId must be 1 to 255 printable ASCII characters");
  if (timeoutMs !== undefined && !(Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= LONGEST_WAIT)) {
    throw wrong(`timeoutMs must be a whole number of milliseconds, 1 to ${LONGEST_WAIT}`);
  }
  return { url, params, body, options };
}

/** The URL parameter a PUT reads from its object. */
const idInObject = (op: OperationRule): string | undefined => (PUT_IDS as Record<string, string>)[op.name];

/** Whether a call has params: something in the URL that neither the object nor the connection says. */
function takesParams(op: OperationRule): boolean {
  const id = idInObject(op);
  const path = op.pathParams.filter((p) => p.name !== "country_code" && p.name !== "party_id" && p.name !== id);
  return path.length > 0 || (op.query.length > 0 && id === undefined);
}

const SIDES = ["sender", "receiver"] as const;

/**
 * The side of a platform's module a call goes to, and the operation there.
 * Most names are on one side. A few GETs are on both (getLocation, getEvse,
 * getConnector), and the role the party is called in says which: a CPO is
 * asked for its own location, an eMSP for its copy of yours. A role that is on
 * neither side, such as a hub's, leaves it to what the platform lists, and then
 * to your own roles: the call goes to the side you are not on.
 */
function calledSide(ctx: Context, { platform, identity }: Peer, them: Party, module: string, name: string): Pick<Target, "side" | "op"> {
  const version = ctx.config.ocpiVersion;
  const found = SIDES.flatMap((side) => {
    const op = TABLES[version][module]?.[side]?.operations.find((o) => o.name === name);
    return op ? [{ side, op }] : [];
  });
  const [only, second] = found;
  if (only && !second) return only;
  const names = (side: Side | undefined, roles: readonly string[]): boolean => roles.some((role) => sideRoles(version, module, side).includes(role));
  // OCPI has no role to announce for one side of Payments, so there the party's role says nothing.
  const byRole = found.every(({ side }) => sideRoles(version, module, side).length > 0) ? found.filter(({ side }) => names(side, [them.role])) : [];
  const listed = found.filter(({ side }) => endpointOf(platform, module, side) !== undefined);
  const notOurs = listed.filter(({ side }) => names(otherSide(side), identity.roles));
  const [to, other] = byRole.length === 1 ? byRole : listed.length > 1 ? notOurs : listed;
  if (to && !other) return to;
  if (listed.length === 0) throw noEndpoint(platform, module);
  // The roles that say which: not one that is on both sides, such as a national access point's.
  const [sender, receiver] = SIDES.map((side) => {
    const both = sideRoles(version, module, otherSide(side));
    return sideRoles(version, module, side)
      .filter((role) => !both.includes(role))
      .join(" or ");
  });
  throw new OcpikitError(
    "missing_party",
    `${name} is on both sides of ${module}, and the role ${them.role} does not say which: call the party in the role you mean, ${sender} for its own object or ${receiver} for its copy of yours`,
  );
}

/** The pushes that are for every party, which a hub sends on to all of them. */
const FOR_EVERYONE = /^(put|patch|delete)(Location|Evse|Connector|Tariff|Token|BookingLocation|Calendar)$/;

/**
 * The party a call is for: the one called. A hub is addressed itself only for
 * what OCPI has it do itself: a list of what all its parties have (GET All via
 * Hubs), and a push for every party (Broadcast Push). Anything else names
 * nobody, so that the hub finds the party (an Open Routing Request): a GET of
 * one object, a CDR, a command.
 */
async function addressee(ctx: Context, platform: Platform, them: Party, op: OperationRule, given: PartyKey | undefined): Promise<PartyKey | undefined> {
  if (given) {
    // The party asked for must be one the platform announced; a hub also hosts parties it does not list.
    if (platform.hub || hosts(await theirParties(ctx, platform), given)) return codesOf(given);
    throw new OcpikitError("foreign_party", `${op.name}: ${partyText(given)} is not one of the parties of platform ${platform.id}`);
  }
  return them.role !== "HUB" || op.paginated || FOR_EVERYONE.test(op.name) ? codesOf(them) : undefined;
}

/** A platform that does not list what is called. */
function noEndpoint(platform: Platform, module: string, side?: Side): OcpikitError {
  return new OcpikitError("no_endpoint", `platform ${platform.id} has no ${module} ${side ? `${side} ` : ""}endpoint in OCPI ${platform.version}`);
}

/** The URL of an operation at a platform, with its path parameters: those given, the object's own id, and the owner, which is your identity. */
function operationTo(
  ctx: ClientContext,
  { platform, identity }: Peer,
  target: Target,
  params: Params,
  body: unknown,
): { url: string; path: Record<string, string> } {
  const { module, side, op } = target;
  const endpoint = endpointOf(platform, module, side);
  if (!endpoint) throw noEndpoint(platform, module, side);
  checkOwner(op, identity, params, body);
  checkBody(ctx, platform, target, body);
  const id = idInObject(op);
  const field = Object.entries(op.alsoInUrl ?? {}).find(([, param]) => param === id)?.[0];
  const said: Params = { ...params, country_code: identity.country_code, party_id: identity.party_id };
  if (id && field) said[id] = (body as Params | undefined)?.[field];
  const path = Object.fromEntries(op.pathParams.flatMap(({ name }) => (said[name] === undefined || said[name] === null ? [] : [[name, String(said[name])]])));
  const unlike = unlikeUrl(op, path, body);
  if (unlike) throw new OcpikitError("invalid_param", `${op.name}: the object's ${unlike} is not the ${op.alsoInUrl?.[unlike]} given`);
  const url = new URL(operationUrl(endpoint.url, fillPath(op.path, path)));
  addQuery(url, op, { ...saidByBody(op, body), ...params });
  return { url: url.toString(), path };
}

/** Puts the operation's query parameters on a URL, those that are given. */
function addQuery(url: URL, op: OperationRule, params: Params): void {
  for (const { name } of op.query) {
    const value = params[name] ?? undefined;
    if (value !== undefined) url.searchParams.set(name, paramText(value));
  }
}

/**
 * Nothing goes out under a company you are not at this platform: the owner in
 * the URL, the object's own, and the party a CDR or a command's token is of
 * must be the identity the platform is connected to.
 */
function checkOwner(op: OperationRule, identity: Identity, params: Params, body: unknown): void {
  const inUrl = op.pathParams.some((p) => p.name === "country_code");
  const { country_code = identity.country_code, party_id = identity.party_id } = params as Partial<PartyKey>;
  for (const owner of [{ country_code, party_id }, inUrl ? ownerOf(body) : senderOf(op, body)]) {
    if (owner && !sameParty(owner, identity)) {
      throw new OcpikitError("foreign_party", `${op.name}: ${partyText(owner)} is not ${partyText(identity)}, the identity this platform is connected to`);
    }
  }
}

/** Validates an object that is about to be sent. With issues it is not, unless blockInvalidRequests is false. */
function checkBody(ctx: ClientContext, platform: Platform, { module, side, op, party }: Target, body: unknown): void {
  if (!op.request || body === undefined) return;
  const issues = validateBody(validatorOf(ctx, module), op.request, body);
  if (issues.length === 0) return;
  const object = op.request.object ?? op.name;
  const about = { platformId: platform.id, party, version: ctx.config.ocpiVersion, module, side, operation: op.name };
  emit(ctx, { type: "object.flagged", ...about, direction: "outgoing", object, issues });
  if (ctx.config.blockInvalidRequests) throw invalidObject(object, issues);
}

/**
 * What the URL must say because the object is not what leaving it out means: a
 * Token pushed without a type is an RFID token to the platform.
 */
function saidByBody(op: OperationRule, body: unknown): Record<string, unknown> {
  const fields = (body ?? {}) as Record<string, unknown>;
  const differs = op.query.filter((p) => p.default !== undefined && fields[p.name] !== undefined && fields[p.name] !== p.default);
  return Object.fromEntries(differs.map((p) => [p.name, fields[p.name]]));
}

/**
 * A URL the platform gave (a stored CDR's, a response_url) as the URL to call.
 * One on a host the platform announced, for its versions or any module, is
 * called as it is. Any other is moved to the host of its endpoint for the
 * module side, or of its versions URL when it lists none: a platform that sends
 * commands need not list where their results go, as each command says it.
 */
function givenUrl(platform: Platform, { module, side, op }: Target, given: unknown): string {
  const home = endpointOf(platform, module, side)?.url ?? platform.versionsUrl;
  if (!home) throw noEndpoint(platform, module, side);
  if (typeof given !== "string" || given === "" || !URL.canParse(given)) {
    const what = op.name === "getCdr" ? "the URL the platform gave for the CDR: what postCdr answered" : "the response_url the platform gave with its request";
    throw new OcpikitError("invalid_param", `${op.name} takes ${what}`);
  }
  const url = new URL(given);
  const announced = [platform.versionsUrl, ...platform.endpoints.map((e) => e.url)].some((own) => own && URL.parse(own)?.origin === url.origin);
  return onPlatformHost(platform, url, announced ? url.origin : new URL(home).origin, "a URL the platform gave");
}

/** Where a platform keeps the object it was sent: its Location header, read against the URL posted to. */
function storedAt(headers: Headers, posted: string): string | undefined {
  const location = headers.get("Location");
  return location && URL.canParse(location, posted) ? new URL(location, posted).toString() : undefined;
}

/** A URL a platform gave, kept on the platform's own host: our token for it goes nowhere else. */
function onPlatformHost({ id, outgoingToken }: Platform, url: URL, origin: string, what: string): string {
  if (url.origin === origin) return url.toString();
  const link = hideTokens(url.toString(), outgoingToken);
  logWarning(`${what} pointed at another host; following it on the platform's host`, { platformId: id, link });
  return origin + url.pathname + url.search;
}

/**
 * A platform's URL for an operation: its endpoint, then the operation's path.
 * With no path to add, the endpoint is called exactly as the platform
 * announced it, trailing slash included: OCPI leaves the URLs to each party.
 */
function operationUrl(endpoint: string, path: string): string {
  return path === "" ? endpoint : endpoint.replace(/\/+$/, "") + path;
}

/** What a successful answer carries: its data, and each object in it with what validation found. */
interface Carried {
  data: unknown;
  objects: Decoded<unknown>[];
}

/** Reads an answer's data as the operation's response. In a list each object is read by itself, so that one bad object does not cost the page. */
function carriedBy(ctx: Context, { module, op }: Target, data: unknown): Carried {
  if (!op.response || data === undefined || (op.paginated && !Array.isArray(data))) return { data: plain(data), objects: [] };
  const { list, ...one } = op.response;
  const read = (value: unknown): Decoded<unknown> => readBody(ctx.config.ocpiVersion, validatorOf(ctx, module), op.paginated ? one : { ...one, list }, value);
  if (!op.paginated) {
    const object = read(data);
    return { data: object.value, objects: [object] };
  }
  const objects = (data as unknown[]).map(read);
  return { data: objects.map((o) => o.value), objects };
}

/** What a platform answered, as it came or as your code sees it. */
interface Shown {
  carried: Carried;
  headers: Headers;
}

/** An answer that succeeded. */
interface Answer extends Carried {
  from: Answered;
  /** As the platform sent them, but for what middleware changed. */
  headers: Headers;
  about: { platformId: string; party: PartyKey | undefined; module: string; side: Side; operation: string };
  /** The call, its answer and each object in it as your code sees them on the way: our token is hidden there, when the answer repeats it. */
  seen: { call: ClientCall; response: OcpiResponse; objects: Decoded<unknown>[] };
}

/**
 * One request and its answer, through your beforeCall hooks, logging and your
 * middleware. Anything but a success is thrown as the platform's error. again
 * is for a page asked for once more: the call is the same, so its hooks have run.
 */
async function exchange(
  ctx: Context,
  { platform, identity }: Peer,
  target: Target,
  { url, body, params = {}, again = false }: { url: string; body?: unknown; params?: Record<string, string>; again?: boolean },
): Promise<Answer> {
  const { module, side, op, party, options } = target;
  const from = asParty(identity, ctx.config.ocpiVersion, module, otherSide(side));
  const token = platform.outgoingToken ?? "";
  const hide = tokenHider(token, platform.incomingToken);
  checkUrl(ctx, url, token);
  const text = op.request && body !== undefined ? JSON.stringify(body) : "";
  const requestId = randomUUID();
  const correlationId = correlationOf(options.correlationId);
  const headers = new Headers({ "X-Request-ID": requestId, "X-Correlation-ID": correlationId });
  if (text) headers.set("Content-Type", "application/json");
  if (!UNROUTED.has(module)) setRouting(headers, from, party);

  const call = {
    platform: withoutTokens(platform),
    module,
    operation: op.name,
    fromParty: from,
    toParty: party && { ...party },
    params,
    method: op.method,
    url: hide(url),
    headers,
    requestId,
    correlationId,
    body: op.request ? body : undefined,
  } as ClientCall;
  // The JSON is written by now, and the headers are a copy: a hook looks at the call, and changes nothing of it.
  if (!again) await runHooks(ctx.beforeCall, { ...call, headers: new Headers(headers) });
  // What the platform answered, and the same as middleware sees it. They differ only when the answer repeats our token.
  let answered: Shown | undefined;
  let shown: Shown | undefined;
  const last = async (): Promise<OcpiResponse> => {
    // The two ids are ours, as the log line has them, whatever a middleware set.
    headers.set("X-Request-ID", requestId);
    headers.set("X-Correlation-ID", correlationId);
    // The token is added past the middleware, on a copy, unless one set an Authorization header of its own.
    const sent = new Headers(headers);
    if (!sent.has("Authorization")) sent.set("Authorization", authorization(token));
    const answer = await send(ctx, platform.id, { method: op.method, url, headers: sent, body: text, token, options });
    const { code, message, data } = readEnvelope(answer.body);
    const read = (value: unknown): Carried => (succeeded(answer.status, code) ? carriedBy(ctx, target, value) : { data: plain(value), objects: [] });
    const hidden = hideIn(data, hide);
    answered = { carried: read(data), headers: answer.headers };
    shown = {
      carried: hidden === data ? answered.carried : read(hidden),
      headers: new Headers([...answer.headers].map(([name, value]) => [name, hide(value)])),
    };
    return {
      httpStatus: answer.status,
      ocpiStatus: code,
      ...(message === undefined ? {} : { message: hide(message) }),
      headers: new Headers(shown.headers),
      data: shown.carried.data,
    };
  };
  const line: OpenLine = {
    direction: "outgoing",
    method: op.method,
    url: hide(withoutQuery(url)),
    platformId: platform.id,
    operation: op.name,
    requestId,
    correlationId,
  };
  const res = await logged(
    ctx.logging,
    line,
    () => runMiddleware(ctx.middleware, call, last),
    (r) => r.httpStatus,
  );
  const answeredBy: Answered = { platformId: platform.id, url, httpStatus: res.httpStatus, ocpiStatus: res.ocpiStatus };
  if (!succeeded(res.httpStatus, res.ocpiStatus)) throw refusedBy(answeredBy, res.message);
  // Data a middleware put in place of the platform's is checked like the platform's. What it left as it saw it is what the platform sent.
  const left = shown !== undefined && res.data === shown.carried.data;
  const seen = left ? (shown as Shown).carried : carriedBy(ctx, target, res.data);
  const carried = left ? (answered as Shown).carried : seen;
  const own = new Headers(res.headers);
  for (const [name, value] of shown?.headers ?? []) if (own.get(name) === value) own.set(name, answered?.headers.get(name) ?? value);
  const about = { platformId: platform.id, party, module, side, operation: op.name };
  return { ...carried, from: answeredBy, headers: own, about, seen: { call, response: res, objects: seen.objects } };
}

/** Refuses to call a URL that is not safe, unless httpsOnly is false. The token is the one the call would carry: the error does not repeat it. */
export function checkUrl(ctx: Context, url: string, token: string): void {
  const unsafe = ctx.config.httpsOnly ? unsafeUrl(url) : undefined;
  if (unsafe) throw new OcpikitError("unsafe_url", `not calling ${hideTokens(url, token)}: ${unsafe} (set httpsOnly: false for local development)`);
}

/** A URL without its query, as it is logged. */
export function withoutQuery(url: string): string {
  const { origin, pathname } = new URL(url);
  return origin + pathname;
}

/** An object of an answer, with all its issues, and whether it is refused: it is not the platform's to send. */
interface Judged extends Decoded<unknown> {
  refused: boolean;
}

/**
 * The objects of an answer, judged: your code gets each as it came, also with
 * issues, but not one of a company the platform may not speak for. What a
 * platform lists is held to the rule of what it pushes, or its list could
 * replace another company's locations and CDRs in your database. The party the
 * call names is one of its own.
 */
async function judged(ctx: Context, { platform, identity }: Peer, { module, side, party }: Target, { objects }: Answer): Promise<Judged[]> {
  const { ocpiVersion } = ctx.config;
  const owned = side === "sender" && !UNROUTED.has(module) && sideRoles(ocpiVersion, module, side).length > 0;
  let theirs: Party[] | undefined;
  // Each party is looked up once, one after the other: a hub's page can hold objects of thousands.
  const reasons = new Map<string, string | undefined>();
  const all: Judged[] = [];
  for (const { value, issues } of objects) {
    const owner = owned ? ownerOf(value) : undefined;
    // An owner that is no text, such as ["VIC"], would pass for another company's once your code makes text of it.
    let why =
      owned && !owner && isRecord(value) && [value.country_code, value.party_id].some((code) => typeof (code ?? "") !== "string")
        ? "its codes must be text"
        : undefined;
    if (owner && !(party && sameParty(owner, party))) {
      const name = `${owner.country_code}-${owner.party_id}`.toUpperCase();
      if (!reasons.has(name)) {
        theirs ??= await theirParties(ctx, platform);
        reasons.set(name, await notTheirs(ctx, { platform, identity, theirs }, { module, side, called: "the platform" }, owner));
      }
      why = reasons.get(name);
    }
    if (why === undefined) all.push({ value, issues, refused: false });
    else {
      const issue = { path: "party_id", rule: "owner", message: `must be a party the platform speaks for: ${why}` };
      all.push({ value, issues: [...issues, issue], refused: true });
    }
  }
  return all;
}

/** The object an answer carries, or the error for one that is refused. */
function objectIn(ctx: Context, { op }: Target, { from, about }: Answer, [answer]: Judged[]): unknown {
  if (!op.response) return undefined;
  if (!answer) throw wrongAnswer(from, `the answer to ${op.name} carries no data`);
  if (answer.issues.length > 0) {
    const object = op.response.object ?? op.name;
    emit(ctx, { type: "object.flagged", ...about, version: ctx.config.ocpiVersion, direction: "incoming", object, issues: answer.issues });
    if (answer.refused) throw invalidAnswer(from, object, answer.issues);
  }
  return answer.value;
}

/** One HTTP request as it goes out. */
interface Outgoing {
  method: Method;
  url: string;
  headers: Headers;
  body: string;
  /** Hidden where an event or an error names the URL: a platform can put it there. */
  token: string;
  options?: CallOptions;
}

/** Sends one call, with the timeout, trying a GET again as configured until the signal is aborted. */
export async function send(ctx: Context, platformId: string, { method, url, headers, body, token, options = {} }: Outgoing): Promise<HttpAnswer> {
  const { retry, maxBodyBytes, httpsOnly } = ctx.config;
  const { signal, timeoutMs = ctx.config.timeoutMs } = options;
  // Only a GET is safe to send twice whatever the platform made of the first one.
  const attempts = method === "GET" ? retry.attempts : 1;
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    // Each attempt is a request of its own, so it carries its own id.
    if (attempt > 1) headers.set("X-Request-ID", randomUUID());
    const again = (reason: string): void => emit(ctx, { type: "call.retried", platformId, method, url: hideTokens(url, token), attempt, reason });
    try {
      const answer = await within(timeoutMs, signal, async (stop): Promise<HttpAnswer | Response> => {
        // Not through a Request object: only the call itself would hold its signal.
        const res = await fetch(url, {
          method,
          headers,
          body: body === "" ? undefined : body,
          signal: stop,
          // A redirect could lead anywhere, past the URL check. And fetch follows one of a POST with a GET, which leaves the body behind.
          redirect: httpsOnly || method !== "GET" ? "manual" : "follow",
        });
        if ((res.status === 429 || res.status >= 500) && attempt < attempts) return res;
        const { text, over } = await readLimited(res.body, maxBodyBytes);
        if (over) throw new PlatformError({ platformId, url }, res.status, undefined, `the answer ${over}`);
        return { status: res.status, headers: res.headers, body: text };
      });
      if (!(answer instanceof Response)) return answer;
      again(`HTTP ${answer.status}`);
      // This answer is not read: let its connection go.
      await answer.body?.cancel().catch(() => undefined);
      await sleep(retryAfter(answer) ?? retry.delayMs, signal);
    } catch (err) {
      // An answer too large is the platform's error: asking again would not help.
      if (err instanceof PlatformError) throw err;
      signal?.throwIfAborted();
      if (attempt >= attempts) throw noAnswer({ platformId, url }, `${method} ${hideTokens(url, token)}`, timeoutMs, err);
      again(errorText(err));
      await sleep(retry.delayMs, signal);
    }
  }
}

/** Runs one attempt with a signal that ends it when the time is up, or when the caller's own signal does. */
async function within<T>(timeoutMs: number, signal: AbortSignal | undefined, run: (stop: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const abort = (): void => stop.abort(signal?.reason);
  const timer = setTimeout(() => stop.abort(new DOMException("The time is up", "TimeoutError")), timeoutMs);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    return await run(stop.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/**
 * A request that got no answer, as the platform's error: it could not be
 * reached, or was too slow. What fetch threw is kept as the cause.
 */
function noAnswer(called: Called, request: string, timeoutMs: number, err: unknown): PlatformError {
  // Node's fetch says only "fetch failed"; why is in its cause (the host was not found, the connection was refused).
  // A host with several addresses has a cause for each, and then only a code for them all.
  const cause = err instanceof Error && err.cause instanceof Error ? (err.cause as Error & { code?: string }) : undefined;
  const why = cause?.message || cause?.code;
  const reason = err instanceof Error && err.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : `${errorText(err)}${why ? `: ${why}` : ""}`;
  return new PlatformError(called, undefined, undefined, `${request}: ${reason}`, { cause: err });
}

/** How long a platform asks us to wait: Retry-After in seconds or as an HTTP date, a minute at most. */
function retryAfter(res: Response): number | undefined {
  const v = res.headers.get("Retry-After")?.trim() ?? "";
  if (/^[0-9]+$/.test(v)) return Math.min(Number(v) * 1000, 60_000);
  const at = /^[A-Za-z]+, .+ GMT$/.test(v) ? Date.parse(v) : Number.NaN;
  return Number.isNaN(at) ? undefined : Math.min(Math.max(at - Date.now(), 0), 60_000);
}

// Lists. One call reads one page. The next page is a plain string, page.next:
// the platform's own Link, kept on the platform's host, with what the call
// after it must know in its fragment, which is never sent: the list it belongs
// to, how many objects the list had, and what finds a list that never ends.

/** How often an answer whose X-Total-Count dropped is asked for again. A platform cannot keep a call busy with it. */
const REREADS = 100;

/** How many pages in a row may be empty and link one more. */
const EMPTY_PAGES = 100;

/** The date_from that asks for everything. */
const THE_BEGINNING = "1970-01-01T00:00:00Z";

/**
 * Reads one page of a platform's list: the first, with the filters given, or
 * the one page.next names. When objects left the list since the page before
 * (X-Total-Count dropped), every later one moved as many places earlier and
 * this page may have stepped over some. It is asked for again that much
 * earlier, as OCPI advises: an object read twice is harmless, one never read
 * is not.
 */
export async function listPage(ctx: Context, peer: Peer, target: Target, { next, ...filters }: Params): Promise<List<unknown>> {
  const { platform } = peer;
  const { module, side, op, party } = target;
  const endpoint = endpointOf(platform, module, side);
  if (!endpoint) throw noEndpoint(platform, module, side);
  const first = new URL(operationUrl(endpoint.url, op.path));
  const list = [platform.id, partyText(party), op.name].join(" ");
  const asked: Named =
    next === undefined || next === null ? { url: first, total: undefined, page: 1, mark: undefined, empty: 0 } : pageNamed(next, list, first.origin, op);
  const { url, page } = asked;
  let { total: before, mark } = asked;
  if (url === first) {
    // OCPI requires a date_from when Sessions are listed, so one is always sent: the beginning asks for every session.
    addQuery(url, op, module === "sessions" ? { ...filters, date_from: filters.date_from ?? THE_BEGINNING } : filters);
  }
  // Asking for a page again is part of the same call, so it carries the same correlation id.
  const same: Target = { ...target, options: { ...target.options, correlationId: correlationOf(target.options.correlationId) } };
  let answer = await exchange(ctx, peer, same, { url: url.href });
  let total = numberIn(answer.headers, "X-Total-Count");
  for (let i = 0; i < REREADS && before !== undefined && total !== undefined && total < before; i++) {
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (!Number.isInteger(offset) || offset <= 0) break;
    url.searchParams.set("offset", String(Math.max(0, offset - (before - total))));
    before = total;
    mark = undefined;
    answer = await exchange(ctx, peer, same, { url: url.href, again: true });
    total = numberIn(answer.headers, "X-Total-Count");
  }
  if (answer.data !== undefined && !Array.isArray(answer.data)) {
    throw wrongAnswer(answer.from, `a list answer must carry a list, not ${typeof answer.data}`);
  }
  // Asked for again, and the total is back where it was: this platform counts something else, such as the page, so its total is not looked at again.
  const counts = page === 1 || (asked.total !== undefined && (before === asked.total || total === undefined || total < asked.total));
  const empty = answer.data === undefined || answer.data.length === 0 ? asked.empty + 1 : 0;
  // An empty page past the end is the last, also when the platform links one more.
  const over = empty > 0 && total !== undefined && Number(url.searchParams.get("offset") ?? "0") >= total;
  const link = over ? undefined : nextLink(answer, first.origin, platform);
  if (link && empty >= EMPTY_PAGES) throw wrongAnswer(answer.from, `${empty} pages in a row are empty and link one more`);
  // Pages that go round come back to one of them, however long the round is, when the one to look for moves on at pages 1, 2, 4, 8 and so on.
  if (mark === undefined || Number.isInteger(Math.log2(page))) mark = url.href;
  if (link === url.href || link === mark) {
    throw wrongAnswer(answer.from, "the Link header's next page is one already read");
  }
  const read = readPage(ctx, target, answer, await judged(ctx, peer, target, answer));
  await afterCall(ctx, answer, read.seen);
  return {
    items: read.items,
    rejected: read.rejected,
    page: {
      next: link && nameOfPage(list, { url: new URL(link), total: counts ? total : undefined, page: page + 1, mark, empty }),
      total,
      limit: numberIn(answer.headers, "X-Limit"),
    },
  };
}

/** A page of a list, as page.next names it. */
interface Named {
  url: URL;
  /** How many objects the list had at the page before. Undefined when the platform's count is not to be relied on. */
  total: number | undefined;
  /** Which page this is, from 1. */
  page: number;
  /** The URL of a page read before: a Link that leads to it means that the pages go round. */
  mark: string | undefined;
  /** How many pages before this one were empty, in a row. */
  empty: number;
}

/** A page as page.next carries it: its URL, with the rest in the fragment. */
function nameOfPage(list: string, { url, total, page, mark, empty }: Named): string {
  const said = {
    list,
    page: String(page),
    ...(total === undefined ? {} : { total: String(total) }),
    ...(mark === undefined ? {} : { mark }),
    ...(empty === 0 ? {} : { empty: String(empty) }),
  };
  url.hash = new URLSearchParams(said).toString();
  return url.href;
}

/** The page a page.next names, when it is one of this list: anything else is not called. */
function pageNamed(next: unknown, list: string, origin: string, op: OperationRule): Named {
  const url = typeof next === "string" && URL.canParse(next) ? new URL(next) : undefined;
  const said = new URLSearchParams(url?.hash.slice(1));
  if (!url || url.origin !== origin || said.get("list") !== list) {
    throw new OcpikitError("invalid_param", `${op.name}: next is not a page of this list; give page.next as the same call on the same party returned it`);
  }
  url.hash = "";
  const total = said.get("total");
  return {
    url,
    total: total === null ? undefined : Number(total),
    page: Number(said.get("page")),
    mark: said.get("mark") ?? undefined,
    empty: Number(said.get("empty")),
  };
}

/**
 * A page's objects. One that is refused is left out, and the others go on.
 */
function readPage(ctx: Context, { op }: Target, { about, seen }: Answer, objects: Judged[]): Pick<List<unknown>, "items" | "rejected"> & { seen: unknown[] } {
  const issues = objects.flatMap((object, i) => inList(i, object.issues));
  if (issues.length > 0) {
    emit(ctx, { type: "object.flagged", ...about, version: ctx.config.ocpiVersion, direction: "incoming", object: op.response?.object ?? op.name, issues });
  }
  return {
    items: objects.filter((object) => !object.refused).map((object) => object.value),
    rejected: objects.filter((object) => object.refused).map((object) => ({ item: object.value, issues: object.issues })),
    // The items as hooks see them.
    seen: seen.objects.flatMap((object, i) => (objects[i]?.refused ? [] : [object.value])),
  };
}

/** A header that carries a whole number, when the platform sent one there. */
function numberIn(headers: Headers, name: string): number | undefined {
  const text = headers.get(name) ?? "";
  return /^[0-9]+$/.test(text) ? Number(text) : undefined;
}

/**
 * The next page's URL from a Link header (RFC 8288), kept on the platform's
 * own host: the link whose rel names next, wherever rel stands among its
 * parameters, read against the URL of the page it came with.
 */
function nextLink({ headers, from }: Answer, origin: string, platform: Platform): string | undefined {
  let target: string | undefined;
  for (const [, reference, parameters] of (headers.get("Link") ?? "").matchAll(/<([^>]*)>([^<]*)/g)) {
    const rel = /(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]+))/i.exec(parameters ?? "");
    const relations = (rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/);
    if (reference && relations.includes("next")) {
      target = reference;
      break;
    }
  }
  if (!target) return undefined;
  let next: URL;
  try {
    next = new URL(target, from.url);
  } catch {
    throw wrongAnswer(from, "the Link header's next page is not a URL");
  }
  return onPlatformHost(platform, next, origin, "a platform's Link");
}
