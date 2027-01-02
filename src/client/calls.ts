// Everything outgoing: each operation as a call to a party, with your hooks
// before and after it, one page of a list, and the one HTTP request behind
// them, with its retries. A call returns how it went, as a ClientResult:
// inside, an answer that cannot be used is an Unusable, which the server's own
// requests (a hub's list of parties) throw as the PlatformError it holds.
import { randomUUID } from "node:crypto";
import { isRecord, plain } from "../core/types.ts";
import type { Issue, ResponseRule } from "../core/validator.ts";
import type { Decoded, Method, OperationRule, Side } from "../core/versions.ts";
import { TABLES } from "../core/versions.ts";
import { emit } from "../shared/events.ts";
import { runHooks } from "../shared/hooks.ts";
import type { ClientCall, OcpiResponse, OpenLine } from "../shared/middleware.ts";
import { logged, runMiddleware } from "../shared/middleware.ts";
import { connectedClients, identityOf, isHub, listedClients, notTheirs, partyOnSide, theirParties } from "../shared/parties.ts";
import type { ClientContext, Context, HttpAnswer } from "../shared/protocol.ts";
import {
  asParty,
  authorization,
  carriable,
  checkedDispatcher,
  codesOf,
  correlationOf,
  endpointOf,
  errorText,
  fillPath,
  hideIn,
  hideTokens,
  hosts,
  httpOk,
  inList,
  logWarning,
  MAX_PAGES,
  namedByCodes,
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
  unsafeHost,
  validateBody,
  validatorOf,
  valueHidden,
  withoutHidden,
  withoutTokens,
} from "../shared/protocol.ts";
import { LONGEST_WAIT } from "../shared/settings.ts";
import type { Answered, Called, CallOptions, ClientResult, Identity, ListPage, Party, PartyKey, Platform, Role, VersionNumber } from "../shared/types.ts";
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

/** The operation of a platform a call is to, the party it is from and the one it is for, and its options. */
export interface Target {
  module: string;
  side: Side;
  op: OperationRule;
  /** Your identity in its role on the calling side, or for a hub of yours a client of it that the platform reaches. */
  from: Party;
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
    // One operation on both sides (getLocation) is one call, so the second is passed over. Of Hub Client Info's receiver, a hub pushes ClientInfo.
    for (const [side, rule] of Object.entries(sides)) {
      for (const op of rule.operations) {
        if (module === "hubclientinfo" && side === "receiver" && op.name !== "putClientInfo") continue;
        calls[op.name] ??= async (...args) => call(ctx, them, from, module, op, args);
      }
    }
    return [module, calls];
  });
  return Object.fromEntries(modules);
}

/** What a call of any operation returns. */
type Result = ClientResult<unknown, ListPage<unknown> | undefined>;

/**
 * One call: finds the platform the party is on, sends the operation to it,
 * and returns how it went. What is wrong before anything is sent is thrown.
 */
async function call(ctx: ClientContext, named: CalledParty, from: PartyKey, module: string, rule: OperationRule, args: unknown[]): Promise<Result> {
  const { url: given, params, body, options } = readArguments(rule, args);
  // A call whose signal has aborted already runs nothing: no hook, no middleware, no log line.
  options.signal?.throwIfAborted();
  const { them, platform } = await calledParty(ctx, named, from, module, rule.name);
  const peer = await peerOf(ctx, platform);
  const { side, op } = calledSide(ctx, peer, them, module, rule.name);
  const sender = await senderFor(ctx, peer, module, side, op, options.fromParty);
  const target: Target = { module, side, op, from: sender, party: await addressee(ctx, platform, them, op, options.toParty), options };
  if (op.paginated) return listResult(await pageOf(ctx, peer, target, params));
  if (given !== undefined) {
    // The URL first: an object that cannot be sent is not checked, and no event says it was.
    const url = givenUrl(platform, target, given);
    checkBody(ctx, platform, target, body);
    return finished(ctx, peer, target, await exchange(ctx, peer, target, { url, body }));
  }
  const { url, path } = await operationTo(ctx, peer, target, params, body);
  return finished(ctx, peer, target, await exchange(ctx, peer, target, { url, body, params: path }));
}

/**
 * The party a call is from: your identity, in its role on the side that calls
 * the operation. fromParty names another only for a hub of yours: a party the
 * platform called reaches through it, in a role on that side. Only a hub sends
 * ClientInfo.
 */
async function senderFor(
  ctx: Context,
  { platform, identity }: Peer,
  module: string,
  side: Side,
  op: OperationRule,
  given: PartyKey | undefined,
): Promise<Party> {
  const version = ctx.config.ocpiVersion;
  const calling = otherSide(side);
  if (module === "hubclientinfo" && side === "receiver" && !isHub(identity)) {
    throw new OcpikitError("invalid_param", `${op.name}: only a hub sends ClientInfo, and ${partyText(identity)} is not one`);
  }
  if (!given || sameParty(given, identity)) return asParty(identity, version, module, calling);
  const reached = isHub(identity) ? partyOnSide(await connectedClients(ctx, platform, identity), version, module, calling, given) : undefined;
  if (reached) return reached;
  const why = isHub(identity)
    ? `a party that platform ${platform.id} reaches through ${partyText(identity)}`
    : `${partyText(identity)}, the identity this platform is connected to`;
  throw new OcpikitError("foreign_party", `${op.name}: fromParty ${partyText(given)} is not ${why}`);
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
  const sides = sidesOf(version, module, name).map(({ side }) => side);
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

/**
 * What a call that is not a list returns: the object, once validated, or where
 * a posted CDR is kept, or why there is none. Your afterCall hooks have seen
 * an answer that was read by then.
 */
async function finished(ctx: Context, peer: Peer, target: Target, got: Answer | Unusable): Promise<Result> {
  if (isUnusable(got)) return unused(got);
  const object = objectIn(ctx, target, got, await judged(ctx, peer, target, got));
  if (isUnusable(object)) return unused(object);
  await afterCall(ctx, got, got.seen.objects[0]?.value);
  const data = target.op.name === "postCdr" ? storedAt(got.headers, got.from.url) : object.value;
  return readResult(data, undefined, object.issues, got.reply);
}

/** What a call whose answer was read returns: valid, or invalid with the issues found. */
function readResult(data: unknown, page: ListPage<unknown> | undefined, issues: Issue[], reply: Reply): Result {
  return { outcome: issues.length > 0 ? "invalid" : "valid", data, page, issues, ...reply };
}

/**
 * Runs your hooks after a call whose answer was read. data is the answer's,
 * as they see it: unless the answer repeats our token, its objects are those
 * of the call's result, so what a hook changes in one the result has too. The
 * headers are copies, and what a hook puts in the place of either goes nowhere.
 */
function afterCall(ctx: Context, { seen: { call, response } }: Answer, data: unknown): Promise<void> {
  const { httpStatus, ocpiStatus, message, headers } = response;
  return runHooks(ctx.afterCall, {
    ...call,
    headers: new Headers(call.headers),
    response: { httpStatus, ocpiStatus, ...(message === undefined ? {} : { message }), headers: new Headers(headers), data },
  });
}

const OPTIONS = ["correlationId", "toParty", "fromParty", "signal", "timeoutMs"];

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
  const { correlationId, timeoutMs, toParty, fromParty, signal } = options as CallOptions;
  if (correlationId !== undefined && !carriable(correlationId)) throw wrong("correlationId must be 1 to 255 printable ASCII characters");
  if (timeoutMs !== undefined && !(Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= LONGEST_WAIT)) {
    throw wrong(`timeoutMs must be a whole number of milliseconds, 1 to ${LONGEST_WAIT}`);
  }
  if (toParty !== undefined && !namedByCodes(toParty)) throw wrong("toParty must be a party's { country_code, party_id }");
  if (fromParty !== undefined && !namedByCodes(fromParty)) throw wrong("fromParty must be a party's { country_code, party_id }");
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw wrong("signal must be an AbortSignal");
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

/** The sides of a module an operation is on, each with the operation there: most are on one, and a few GETs on both. */
function sidesOf(version: VersionNumber, module: string, name: string): Pick<Target, "side" | "op">[] {
  return SIDES.flatMap((side) => {
    const op = TABLES[version][module]?.[side]?.operations.find((o) => o.name === name);
    return op ? [{ side, op }] : [];
  });
}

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
  const found = sidesOf(version, module, name);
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

/** The URL of an operation at a platform, with its path parameters: those given, the object's own id, and the owner, the party the call is from unless a hub passes on another's object. */
async function operationTo(
  ctx: ClientContext,
  peer: Peer,
  target: Target,
  params: Params,
  body: unknown,
): Promise<{ url: string; path: Record<string, string> }> {
  const { platform } = peer;
  const { module, side, op } = target;
  const endpoint = endpointOf(platform, module, side);
  if (!endpoint) throw noEndpoint(platform, module, side);
  const owner = await checkOwner(ctx, peer, target, params, body);
  const id = idInObject(op);
  const field = Object.entries(op.alsoInUrl ?? {}).find(([, param]) => param === id)?.[0];
  const said: Params = { ...params, ...owner };
  if (id && field) said[id] = (body as Params | undefined)?.[field];
  const path = Object.fromEntries(op.pathParams.flatMap(({ name }) => (said[name] === undefined || said[name] === null ? [] : [[name, String(said[name])]])));
  // The URL first: an object that cannot be sent is not checked, and no event says it was.
  const url = new URL(operationUrl(endpoint.url, fillPath(op.path, path, op.name)));
  checkBody(ctx, platform, target, body);
  const unlike = unlikeUrl(op, path, body);
  if (unlike) throw new OcpikitError("invalid_param", `${op.name}: the object's ${unlike} is not the ${op.alsoInUrl?.[unlike]} given`);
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
 * Nothing goes out under a company you do not speak for: the owner in the URL,
 * the object's own, and the party a CDR or a command's token is of must be the
 * party the call is from. A hub of yours that calls as itself passes on the
 * objects of the parties the platform reaches through it, as OCPI's Broadcast
 * Push does: the owner is one of them. A ClientInfo is of the party it
 * describes, which a hub tells of whatever its status. Returns the owner the
 * URL has.
 */
async function checkOwner(ctx: Context, { platform, identity }: Peer, { module, side, op, from }: Target, params: Params, body: unknown): Promise<PartyKey> {
  const inUrl = op.pathParams.some((p) => p.name === "country_code");
  const { country_code, party_id } = params as Partial<PartyKey>;
  const given =
    country_code !== undefined || party_id !== undefined ? { country_code: country_code ?? from.country_code, party_id: party_id ?? from.party_id } : undefined;
  const owners = [given, inUrl ? ownerOf(body) : senderOf(op, body)];
  const [first = codesOf(from)] = owners.filter((owner) => owner !== undefined);
  if (module === "hubclientinfo") {
    // Only a hub calls this side: it tells a platform of the parties it reaches, as listConnectedClients gives them.
    const role = isRecord(body) ? body.role : undefined;
    const about = codesOf(first);
    const listed = await listedClients(ctx, platform, identity);
    if (!listed.some((p) => sameParty(p, about) && (role === undefined || p.role === role))) {
      throw new OcpikitError(
        "foreign_party",
        `${op.name}: ${partyText(about)} is not a party that platform ${platform.id} reaches through ${partyText(identity)}`,
      );
    }
    return about;
  }
  const forAll = isHub(identity) && sameParty(from, identity);
  for (const owner of owners) {
    if (!owner || sameParty(owner, from)) continue;
    if (forAll && partyOnSide(await connectedClients(ctx, platform, identity), ctx.config.ocpiVersion, module, otherSide(side), owner)) continue;
    const who = sameParty(from, identity)
      ? `${partyText(identity)}, the identity this platform is connected to`
      : `${partyText(from)}, the party this call is from`;
    throw new OcpikitError(
      "foreign_party",
      `${op.name}: ${partyText(owner)} is not ${who}${forAll ? `, nor a party that platform ${platform.id} reaches through it` : ""}`,
    );
  }
  return codesOf(first);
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
  // Not URL.parse, which Node 22.0 does not have.
  const announced = [platform.versionsUrl, ...platform.endpoints.map((e) => e.url)].some(
    (own) => own && URL.canParse(own) && new URL(own).origin === url.origin,
  );
  return onPlatformHost(platform, url, announced ? url.origin : new URL(home).origin, "a URL the platform gave");
}

/** Where a platform keeps the object it was sent: its Location header, read against the URL posted to. */
function storedAt(headers: Headers, posted: string): string | undefined {
  const location = headers.get("Location");
  return location && URL.canParse(location, posted) ? new URL(location, posted).toString() : undefined;
}

/**
 * A URL a platform gave, kept on the platform's own host: our token for it
 * goes nowhere else. Its fragment is dropped: it is never sent, and a page of
 * a list is known by the rest.
 */
function onPlatformHost({ id, outgoingToken, incomingToken }: Platform, url: URL, origin: string, what: string): string {
  url.hash = "";
  if (url.origin === origin) return url.toString();
  const link = hideTokens(url.toString(), outgoingToken, incomingToken);
  logWarning(`${what} pointed at another host; following it on the platform's host`, { platformId: id, link });
  return origin + url.pathname + url.search;
}

/**
 * A platform's URL for an operation: its endpoint, then the operation's path,
 * before the endpoint's query when it has one. With no path to add, the
 * endpoint is called exactly as the platform announced it, trailing slash
 * included: OCPI leaves the URLs to each party.
 */
function operationUrl(endpoint: string, path: string): string {
  if (path === "") return endpoint;
  const url = new URL(endpoint);
  url.pathname = url.pathname.replace(/\/+$/, "") + path;
  return url.href;
}

/** What a successful answer carries: its data, and each object in it with what validation found. */
interface Carried {
  data: unknown;
  objects: Decoded<unknown>[];
  /** A page whose objects had more than PAGE_ISSUES issues: the rest was not read. */
  cut?: true;
}

/**
 * The most issues one page of a list may have. Each object stops at a hundred,
 * and a page far under maxBodyBytes can hold a hundred thousand broken ones:
 * past this, the page is not read on.
 */
const PAGE_ISSUES = 10_000;

/** Reads an answer's data as the operation's response. In a list each object is read by itself, so that one bad object does not cost the page. */
function carriedBy(ctx: Context, { module, op }: Target, data: unknown): Carried {
  if (!op.response || data === undefined || (op.paginated && !Array.isArray(data))) return { data: plain(data), objects: [] };
  const { list, ...one } = op.response;
  const read = (value: unknown): Decoded<unknown> => readBody(ctx.config.ocpiVersion, validatorOf(ctx, module), op.paginated ? one : { ...one, list }, value);
  if (!op.paginated) {
    const object = read(data);
    return { data: object.value, objects: [object] };
  }
  const objects: Decoded<unknown>[] = [];
  let issues = 0;
  for (const item of data as unknown[]) {
    if (issues > PAGE_ISSUES) return { data: objects.map((o) => o.value), objects, cut: true };
    const object = read(item);
    objects.push(object);
    issues += object.issues.length;
  }
  return { data: objects.map((o) => o.value), objects };
}

/** What a platform answered, as it came or as your code sees it. */
interface Shown {
  carried: Carried;
  headers: Headers;
}

/** What a platform's answer says, as a call's result has it. */
interface Reply {
  httpStatus: number;
  ocpiStatus: number | undefined;
  message: string | undefined;
  timestamp: string | undefined;
  headers: Headers;
}

/** An answer that succeeded: HTTP 2xx and OCPI 1xxx. */
interface Answer extends Carried {
  from: Answered;
  /** As the platform sent them, but for what middleware changed. */
  headers: Headers;
  /** What an event says the answer is about. */
  about: { platformId: string; party: PartyKey | undefined; version: VersionNumber; module: string; side: Side; operation: string };
  /** The call, its answer and each object in it as your code sees them on the way: our token is hidden there, when the answer repeats it. */
  seen: { call: ClientCall; response: OcpiResponse; objects: Decoded<unknown>[] };
  /** What the answer says, as the call's result has it. */
  reply: Reply;
}

/**
 * An answer a call cannot use, or none: what the call returns, and the error
 * the server's own requests throw for it, as they always have. The cause of
 * none is the error's, with the platform's tokens hidden.
 */
type Unusable =
  | { outcome: "unreadable" | "refused"; error: PlatformError; issues: Issue[]; reply: Reply }
  | { outcome: "unreachable"; error: PlatformError; cause: unknown };

const isUnusable = (got: object): got is Unusable => "outcome" in got;

/** The issue of an answer that cannot be used, for what is wrong with it as a whole: it has the path of the answer itself, and the rule that says what. */
const answerIssue = (rule: ResponseRule, message: string): Issue => ({ path: "", rule, message });

/** An answer that succeeded but cannot be used, for the rule it breaks and the reason given. */
function wrongIn(answer: Answer, rule: ResponseRule, why: string): Unusable {
  return { outcome: "unreadable", error: wrongAnswer(answer.from, why), issues: [answerIssue(rule, why)], reply: answer.reply };
}

/** What a call returns for an answer that cannot be used, or none. */
function unused(got: Unusable): Result {
  if (got.outcome === "unreachable") {
    return {
      ...NOTHING,
      issues: [],
      httpStatus: undefined,
      ocpiStatus: undefined,
      message: got.error.message,
      timestamp: undefined,
      headers: undefined,
      outcome: "unreachable",
      cause: got.cause,
    };
  }
  return { ...NOTHING, outcome: got.outcome, issues: got.issues, ...got.reply };
}

/** The data and the page of a result without them. */
const NOTHING = { data: undefined, page: undefined };

/**
 * One request and its answer, through your beforeCall hooks, logging and your
 * middleware. Anything but a success is returned as what the call cannot use.
 */
async function exchange(
  ctx: Context,
  { platform }: Peer,
  target: Target,
  { url, body, params = {} }: { url: string; body?: unknown; params?: Record<string, string> },
): Promise<Answer | Unusable> {
  const { module, side, op, from, party, options } = target;
  const token = platform.outgoingToken ?? "";
  const hide = tokenHider(token, platform.incomingToken);
  await checkUrl(ctx, url, token, platform.incomingToken);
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
  await runHooks(ctx.beforeCall, { ...call, headers: new Headers(headers) });
  // What the platform answered, and the same as middleware sees it (they differ only when the answer repeats our token), with its envelope's timestamp and whether its body was not JSON at all.
  let got: { answered: Shown; shown: Shown; timestamp: string | undefined; notJson: boolean } | undefined;
  // What your middleware is thrown when no answer can be read, as it always has been (none came, or one too large), and what the call returns then.
  let failed: { error: PlatformError; result: Unusable } | undefined;
  const last = async (): Promise<OcpiResponse> => {
    // The two ids are ours, as the log line has them, whatever a middleware set.
    headers.set("X-Request-ID", requestId);
    headers.set("X-Correlation-ID", correlationId);
    // The token is added past the middleware, on a copy, unless one set an Authorization header of its own.
    const sent = new Headers(headers);
    if (!sent.has("Authorization")) sent.set("Authorization", authorization(token));
    const answer = await deliver(ctx, platform.id, { method: op.method, url, headers: sent, body: text, hide, options }).catch((err: unknown) => {
      // Not the reason of your own signal: that is thrown to you.
      if (err instanceof PlatformError && !options.signal?.aborted) {
        failed = { error: err, result: { outcome: "unreachable", error: err, cause: err.cause } };
      }
      throw err;
    });
    if (answer.over !== undefined) {
      const error = tooLarge({ platformId: platform.id, url }, answer.status, answer.over);
      const reply = {
        httpStatus: answer.status,
        ocpiStatus: undefined,
        message: undefined,
        timestamp: undefined,
        headers: hiddenHeaders(answer.headers, hide),
      };
      const result: Unusable = httpOk(answer.status)
        ? { outcome: "unreadable", error, issues: [answerIssue("too_large", `the response ${answer.over}`)], reply }
        : { outcome: "refused", error, issues: [], reply };
      failed = { error, result };
      throw error;
    }
    const { code, message, data, timestamp, json } = readEnvelope(answer.body);
    // A refusal's data is read too: a middleware may make a success of the answer, and keep its data.
    const hidden = hideIn(data, hide);
    const answered = { carried: carriedBy(ctx, target, data), headers: answer.headers };
    const shown = {
      carried: hidden === data ? answered.carried : carriedBy(ctx, target, hidden),
      headers: hiddenHeaders(answer.headers, hide),
    };
    got = { answered, shown, timestamp: timestamp === undefined ? undefined : hide(timestamp), notJson: json === false };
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
  let res: OcpiResponse;
  try {
    res = await logged(
      ctx.logging,
      line,
      () => runMiddleware(ctx.middleware, call, last),
      (r) => r.httpStatus,
    );
  } catch (err) {
    // What your middleware let through is the call's result. Anything else it threw is yours.
    if (failed !== undefined && failed.error === err) return failed.result;
    throw err;
  }
  const answeredBy: Answered = { platformId: platform.id, url, httpStatus: res.httpStatus, ocpiStatus: res.ocpiStatus };
  // The timestamp is the platform's envelope's: an answer your middleware made itself has none.
  const reply: Reply = { ...pickReply(res), timestamp: got?.timestamp };
  if (!succeeded(res.httpStatus, res.ocpiStatus)) {
    const error = refusedBy(answeredBy, res.message);
    if (httpOk(res.httpStatus) && res.ocpiStatus === undefined) {
      // Not JSON, unless a middleware put data of its own in the answer.
      const issue =
        got?.notJson && res.data === undefined
          ? answerIssue("not_json", "the response is not JSON")
          : answerIssue("no_envelope", "the response is not an OCPI envelope");
      return { outcome: "unreadable", error, issues: [issue], reply };
    }
    return { outcome: "refused", error, issues: [], reply };
  }
  // Data a middleware put in place of the platform's is checked like the platform's. What it left as it saw it is what the platform sent.
  const left = got !== undefined && res.data === got.shown.carried.data ? got : undefined;
  const seen = left ? left.shown.carried : carriedBy(ctx, target, res.data);
  const carried = left ? left.answered.carried : seen;
  const own = new Headers(res.headers);
  for (const [name, value] of got?.shown.headers ?? []) if (own.get(name) === value) own.set(name, got?.answered.headers.get(name) ?? value);
  const about = { platformId: platform.id, party, version: ctx.config.ocpiVersion, module, side, operation: op.name };
  // What validation found in the platform's data is the platform's text: it may repeat our token.
  const objects = carried.objects.map((o) => ({ ...o, issues: o.issues.map((issue) => valueHidden(issue, hide, [token, platform.incomingToken])) }));
  return { ...carried, objects, from: answeredBy, headers: own, about, seen: { call, response: res, objects: seen.objects }, reply };
}

/** Headers with the platform's tokens hidden in their values, as your code sees them. */
const hiddenHeaders = (headers: Headers, hide: (text: string) => string): Headers => new Headers([...headers].map(([name, value]) => [name, hide(value)]));

/** What an answer, as your middleware gives it, says to a call's result. */
function pickReply({ httpStatus, ocpiStatus, message, headers }: OcpiResponse): Omit<Reply, "timestamp"> {
  return { httpStatus, ocpiStatus, message, headers: new Headers(headers) };
}

/** Refuses to call a URL that is not safe, unless httpsOnly is false. The tokens are the platform's, the one the call would carry first: the error repeats neither. */
export async function checkUrl(ctx: Context, url: string, ...tokens: (string | undefined)[]): Promise<void> {
  const unsafe = ctx.config.httpsOnly ? await unsafeHost(url) : undefined;
  if (unsafe) throw new OcpikitError("unsafe_url", `not calling ${hideTokens(url, ...tokens)}: ${unsafe} (httpsOnly is true)`);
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

/**
 * The object an answer carries, with its issues, or why the answer cannot be
 * used: OCPI has it carry an object and it has none, or the object is refused.
 */
function objectIn(ctx: Context, { op }: Target, answer: Answer, [object]: Judged[]): Decoded<unknown> | Unusable {
  if (!op.response) return { value: undefined, issues: [] };
  if (!object) return wrongIn(answer, "no_data", `the response to ${op.name} carries no data`);
  if (object.issues.length > 0) {
    const name = op.response.object ?? op.name;
    emit(ctx, { type: "object.flagged", ...answer.about, direction: "incoming", object: name, issues: object.issues });
    if (object.refused) return { outcome: "unreadable", error: invalidAnswer(answer.from, name, object.issues), issues: object.issues, reply: answer.reply };
  }
  return { value: object.value, issues: object.issues };
}

/** One HTTP request as it goes out. */
interface Outgoing {
  method: Method;
  url: string;
  headers: Headers;
  body: string;
  /** Hides the platform's tokens where an event or an error names the URL: a platform can put them there. */
  hide: (text: string) => string;
  options?: CallOptions;
}

/** Sends one call, with the timeout, trying a GET again as configured until the signal is aborted. An answer larger than maxBodyBytes is a PlatformError. */
export async function send(ctx: Context, platformId: string, outgoing: Outgoing): Promise<HttpAnswer> {
  const answer = await deliver(ctx, platformId, outgoing);
  if (answer.over !== undefined) throw tooLarge({ platformId, url: outgoing.url }, answer.status, answer.over);
  return answer;
}

/** The error of an answer larger than maxBodyBytes, which is not read: over says how it is too large. */
function tooLarge(called: Called, status: number, over: string): PlatformError {
  return new PlatformError(called, status, undefined, `the response ${over}`);
}

/** send, with an answer larger than maxBodyBytes returned unread: over says how it is too large. */
async function deliver(
  ctx: Context,
  platformId: string,
  { method, url, headers, body, hide, options = {} }: Outgoing,
): Promise<HttpAnswer & { over?: string | undefined }> {
  const { retry, maxBodyBytes, httpsOnly } = ctx.config;
  const { signal, timeoutMs = ctx.config.timeoutMs } = options;
  // Only a GET is safe to send twice whatever the platform made of the first one.
  const attempts = method === "GET" ? retry.attempts : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal?.throwIfAborted();
    // Each attempt is a request of its own, so it carries its own id.
    if (attempt > 1) headers.set("X-Request-ID", randomUUID());
    const again = (reason: string): void => emit(ctx, { type: "call.retried", platformId, method, url: hide(url), attempt, reason });
    try {
      const answer = await within(timeoutMs, signal, async (stop): Promise<(HttpAnswer & { over?: string | undefined }) | Response> => {
        // Not through a Request object: only the call itself would hold its signal.
        const res = await fetch(url, {
          method,
          headers,
          body: body === "" ? undefined : body,
          signal: stop,
          // A redirect could lead anywhere, past the URL check. And fetch follows one of a POST with a GET, which leaves the body behind.
          redirect: httpsOnly || method !== "GET" ? "manual" : "follow",
          // It connects only to an address it has checked itself, whatever the host name says by then.
          ...(httpsOnly ? { dispatcher: checkedDispatcher } : {}),
        });
        if ((res.status === 429 || res.status >= 500) && attempt < attempts) return res;
        // An answer too large is the platform's error: asking again would not help.
        const { text, over } = await readLimited(res.body, maxBodyBytes, stop);
        return { status: res.status, headers: res.headers, body: text, over };
      });
      if (!(answer instanceof Response)) return answer;
      again(`HTTP ${answer.status}`);
      // This answer is not read: let its connection go.
      await answer.body?.cancel().catch(() => undefined);
      await sleep(retryAfter(answer) ?? retry.delayMs, signal);
    } catch (err) {
      signal?.throwIfAborted();
      if (attempt >= attempts) throw noAnswer({ platformId, url }, `${method} ${hide(url)}`, timeoutMs, err, hide);
      again(errorText(err));
      await sleep(retry.delayMs, signal);
    }
  }
  // The last attempt returns or throws, so the loop never ends here.
  throw new Error(`${method} ${hide(url)} made no attempt`);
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
 * reached, or was too slow. What fetch threw is kept as the cause, and what it
 * says is in the message, both with the platform's tokens hidden.
 */
function noAnswer(called: Called, request: string, timeoutMs: number, err: unknown, hide: (text: string) => string): PlatformError {
  // Node's fetch says only "fetch failed"; why is in its cause (the host was not found, the connection was refused).
  // A host with several addresses has a cause for each, and then only a code for them all.
  const cause = err instanceof Error && err.cause instanceof Error ? (err.cause as Error & { code?: string }) : undefined;
  const why = cause?.message || cause?.code;
  const said = `${errorText(err)}${why ? `: ${why}` : ""}`;
  const reason = err instanceof Error && err.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : hide(said);
  // The cause is what fetch threw: it can repeat the URL, and so a token in it.
  return new PlatformError(called, undefined, undefined, `${request}: ${reason}`, { cause: withoutHidden(err, hide) });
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

/** The most objects asked for on a page, when the call gives no limit. */
const PAGE_LIMIT = 20;

/** One page of a list, as it was read. */
interface PageRead {
  answer: Answer;
  /** The objects, but those refused. */
  items: unknown[];
  /** Their issues, each with the index of its object in items. */
  issues: Issue[];
  rejected: ListPage<unknown>["rejected"];
  page: Omit<ListPage<unknown>, "rejected">;
}

/** What a call to a list returns. */
function listResult(read: PageRead | Unusable): Result {
  if (isUnusable(read)) return unused(read);
  const { answer, items, issues, rejected, page } = read;
  return readResult(items, { ...page, rejected }, issues, answer.reply);
}

/** One page of a list, for the server's own requests (a hub's list of parties): an answer that cannot be used is thrown as a PlatformError. */
export async function listPage(ctx: Context, peer: Peer, target: Target, params: Params): Promise<Pick<PageRead, "items" | "issues" | "page">> {
  const read = await pageOf(ctx, peer, target, params);
  if (isUnusable(read)) throw read.error;
  const { items, issues, page } = read;
  return { items, issues, page };
}

/**
 * Reads one page of a platform's list: the first, with the filters given, or
 * the one page.next names. An empty page is the last, also when the platform
 * links one more.
 */
async function pageOf(ctx: Context, peer: Peer, target: Target, { next, ...filters }: Params): Promise<PageRead | Unusable> {
  const { platform } = peer;
  const { module, side, op, party } = target;
  const endpoint = endpointOf(platform, module, side);
  if (!endpoint) throw noEndpoint(platform, module, side);
  const first = new URL(operationUrl(endpoint.url, op.path));
  const list = [platform.id, partyText(party), op.name].join(" ");
  const asked: Named = next === undefined || next === null ? { url: first, page: 1, mark: undefined } : pageNamed(next, list, first.origin, op);
  const { url, page } = asked;
  let { mark } = asked;
  if (url === first) {
    // OCPI requires a date_from when Sessions are listed: it is yours to choose, as where the sessions start.
    if (module === "sessions" && filters.date_from === undefined) {
      throw new OcpikitError("invalid_param", `${op.name}: date_from is required, because OCPI requires it when Sessions are listed`);
    }
    addQuery(url, op, { ...filters, limit: filters.limit ?? PAGE_LIMIT });
  }
  const answer = await exchange(ctx, peer, target, { url: url.href });
  if (isUnusable(answer)) return answer;
  if (answer.data !== undefined && !Array.isArray(answer.data))
    return wrongIn(answer, "not_a_list", `a list response must carry a list, not ${typeof answer.data}`);
  if (answer.cut) return wrongIn(answer, "too_many_issues", `the page has more than ${PAGE_ISSUES} issues, so it was not read to its end`);
  const empty = answer.data === undefined || answer.data.length === 0;
  const reference = empty ? undefined : nextReference(answer.headers);
  if (reference !== undefined && !URL.canParse(reference, answer.from.url)) return wrongIn(answer, "bad_link", "the next page in the Link header is not a URL");
  const link = reference === undefined ? undefined : onPlatformHost(platform, new URL(reference, answer.from.url), first.origin, "a platform's Link");
  if (link && page >= MAX_PAGES) return wrongIn(answer, "too_many_pages", `the list has more than ${MAX_PAGES} pages: page ${page} links one more`);
  // Pages that go round come back to one of them, however long the round is, when the one to look for moves on at pages 1, 2, 4, 8 and so on.
  if (mark === undefined || Number.isInteger(Math.log2(page))) mark = url.href;
  if (link === url.href || link === mark) return wrongIn(answer, "link_loop", "the next page in the Link header was already read");
  const read = readPage(ctx, target, answer, await judged(ctx, peer, target, answer));
  await afterCall(ctx, answer, read.seen);
  return {
    answer,
    items: read.items,
    issues: read.issues,
    rejected: read.rejected,
    page: {
      next: link && nameOfPage(list, { url: new URL(link), page: page + 1, mark }),
      total: numberIn(answer.headers, "X-Total-Count"),
      limit: numberIn(answer.headers, "X-Limit"),
    },
  };
}

/** A page of a list, as page.next names it. */
interface Named {
  url: URL;
  /** Which page this is, from 1. */
  page: number;
  /** The URL of a page read before: a Link that leads to it means that the pages go round. */
  mark: string | undefined;
}

/** A page as page.next carries it: its URL, with the rest in the fragment. */
function nameOfPage(list: string, { url, page, mark }: Named): string {
  const said = { list, page: String(page), ...(mark === undefined ? {} : { mark }) };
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
  const page = Number(said.get("page"));
  // The count that ends a list: a next whose count was changed could read forever.
  if (!Number.isInteger(page) || page < 1) {
    throw new OcpikitError("invalid_param", `${op.name}: next was changed; give page.next as the same call on the same party returned it`);
  }
  return { url, page, mark: said.get("mark") ?? undefined };
}

/**
 * A page's objects. One that is refused is left out, and the others go on.
 * The event has the issues of the page as it came, each path with the place of
 * its object in front; the call's result has those of the objects kept, each
 * with the index of its object there.
 */
function readPage(
  ctx: Context,
  { op }: Target,
  { about, seen }: Answer,
  objects: Judged[],
): Pick<PageRead, "items" | "issues" | "rejected"> & { seen: unknown[] } {
  const flagged = objects.flatMap((object, i) => inList(i, object.issues));
  if (flagged.length > 0) {
    emit(ctx, { type: "object.flagged", ...about, direction: "incoming", object: op.response?.object ?? op.name, issues: flagged });
  }
  const kept = objects.filter((object) => !object.refused);
  return {
    items: kept.map((object) => object.value),
    issues: kept.flatMap((object, item) => object.issues.map((issue) => ({ ...issue, item }))),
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
 * The next page's reference in a Link header (RFC 8288): the link whose rel
 * names next, wherever rel stands among its parameters. It is read against the
 * URL of the page it came with.
 */
function nextReference(headers: Headers): string | undefined {
  for (const [, reference, parameters] of (headers.get("Link") ?? "").matchAll(/<([^>]*)>([^<]*)/g)) {
    const rel = /(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]+))/i.exec(parameters ?? "");
    const relations = (rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/);
    if (reference && relations.includes("next")) return reference;
  }
  return undefined;
}
