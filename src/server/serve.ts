// Incoming requests, in order: the endpoint, who is calling (authentication),
// which operation it is and between which two parties, your middleware, and
// then the body, the handler with your hooks before and after it, and the
// answer, in OCPI's envelope (with paging headers for lists).
import { randomUUID } from "node:crypto";
import { DateTime, isRecord, parse } from "../core/types.ts";
import type { Issue } from "../core/validator.ts";
import { issuesText } from "../core/validator.ts";
import type { ParamRule } from "../core/versions.ts";
import type { About, RefusedReason } from "../shared/events.ts";
import { emit } from "../shared/events.ts";
import type { HookResponse } from "../shared/hooks.ts";
import { runHooks } from "../shared/hooks.ts";
import type { OcpiResponse, OpenLine, ServerRequest } from "../shared/middleware.ts";
import { logged, runMiddleware } from "../shared/middleware.ts";
import type { ClientInfo } from "../shared/parties.ts";
import {
  activeParties,
  clientInfoOf,
  identityOf,
  isActive,
  isHub,
  keepClientInfos,
  listedClients,
  notTheirs,
  olderPush,
  oneAtATime,
  partyOnSide,
  takenAnswer,
  theirParties,
  theirParty,
} from "../shared/parties.ts";
import type { Route, Served, ServerContext } from "../shared/protocol.ts";
import {
  asParty,
  carriable,
  envelope,
  errorText,
  HIDDEN,
  hideTokens,
  hosts,
  logError,
  logWarning,
  moduleUrl,
  OWNED_BY_BODY,
  onSide,
  otherSide,
  ownerOf,
  paramText,
  partyText,
  readBody,
  readLimited,
  registered,
  routingParty,
  sameParty,
  senderOf,
  setRouting,
  sideRoles,
  tokenCandidates,
  tokenHider,
  UNROUTED,
  unlikeUrl,
  validateBody,
  validatorOf,
  valueHidden,
  versionUrl,
  withCorrelation,
  withoutAuthorization,
  withoutTokens,
} from "../shared/protocol.ts";
import type { Identity, OcpiRequest, Page, Party, PartyKey, Platform } from "../shared/types.ts";
import { OcpiError, OcpikitError } from "../shared/types.ts";
import { acceptCredentials, credentialsObject } from "./handshake.ts";

export function serve(ctx: ServerContext, request: Request): Promise<Response> {
  // The request is one flow: every call made while it is served carries its
  // correlation id. An id that cannot be carried (none, or not 1 to 255
  // printable characters) is still answered as it came, and the calls made
  // inside get a new one.
  const given = request.headers.get("X-Correlation-ID");
  const correlationId = carriable(given) ? given : randomUUID();
  const requestId = request.headers.get("X-Request-ID") || randomUUID();
  const line: OpenLine = { direction: "incoming", method: request.method.toUpperCase(), url: new URL(request.url).pathname, requestId, correlationId };
  return withCorrelation(correlationId, () =>
    // Logging is around everything else, so a request refused before your
    // middleware (an unknown token, an unknown endpoint) has its line too.
    logged(
      ctx.logging,
      line,
      async () => {
        // A status_code a middleware leaves out follows from the HTTP status: success, the client's error, or the server's.
        const written = ({
          httpStatus,
          ocpiStatus = httpStatus < 300 ? 1000 : httpStatus < 500 ? 2000 : 3000,
          message,
          headers,
          data,
        }: OcpiResponse): Response => {
          const own = new Headers(headers);
          own.set("Content-Type", "application/json");
          // The two ids are the request's, whatever middleware answered with.
          own.set("X-Request-ID", requestId);
          own.set("X-Correlation-ID", given || correlationId);
          return new Response(envelope(ocpiStatus, message, data), { status: httpStatus, headers: own });
        };
        const answer = await answerTo(ctx, request, line);
        try {
          return written(answer);
        } catch (err) {
          // What a handler or middleware answered with cannot be sent: data that JSON cannot hold, or no HTTP status.
          logError("an answer could not be written", { url: line.url, error: errorText(err) });
          return written(without(200, 3000, "Internal error"));
        }
      },
      (res) => res.status,
    ),
  );
}

/** What an event says of a request: the operation it is for, and who sent it once that is known. */
const aboutOf = (ctx: ServerContext, { module, side, op }: Route, platform: Platform | undefined): Partial<About> => ({
  version: ctx.config.ocpiVersion,
  module,
  side,
  operation: op.name,
  ...(platform && { platformId: platform.id }),
});

/** An answer that carries no data: a refusal, or an internal error. */
const without = (httpStatus: number, ocpiStatus: number, message: string): OcpiResponse => ({
  httpStatus,
  ocpiStatus,
  message,
  headers: new Headers(),
  data: undefined,
});

/** The answer to one request. line is what the log says of it, completed here. */
async function answerTo(ctx: ServerContext, request: Request, line: OpenLine): Promise<OcpiResponse> {
  const { method, url: path } = line;
  const version = ctx.config.ocpiVersion;
  // Several, when this server serves both sides of the module and this URL is on each: the two parties settle which.
  const matches = ctx.routes.filter((r) => r.op.method === method && r.pattern.test(path));
  const [first] = matches;
  let platform: Platform | undefined;
  // A request refused before anything of it is read.
  const refuse = (httpStatus: number, reason: RefusedReason, message: string, ocpiStatus = 2000): OcpiResponse => {
    emit(ctx, { type: "request.refused", ...(first && aboutOf(ctx, first, platform)), method, path, httpStatus, reason, message });
    return without(httpStatus, ocpiStatus, message);
  };
  const noEndpoint = `No OCPI endpoint for ${method} ${path}`;
  if (!first) return refuse(404, "unknown_endpoint", noEndpoint);
  line.operation = first.op.name;

  try {
    platform = await authenticate(ctx, request.headers);
  } catch (err) {
    if (err instanceof OcpiError) return refuse(err.httpStatus, "unknown_token", err.message, err.ocpiStatus);
    logError("a request could not be authenticated", { error: hideTokens(errorText(err), ...tokenCandidates(request.headers.get("Authorization"))) });
    return without(500, 3000, "Internal error");
  }
  if (!platform) return refuse(401, "unknown_token", "Unknown or missing token");
  line.platformId = platform.id;
  // The token of a PENDING platform (an invite's, or ours while our registration is in flight) reads versions and posts credentials, nothing else.
  if (!registered(platform) && first.module !== "versions" && first.op.name !== "postCredentials") {
    // OCPI: updating or deleting credentials answers 405 while the client is not registered.
    const credentials = first.op.name === "putCredentials" || first.op.name === "deleteCredentials";
    if (credentials) return refuse(405, "not_registered", "Not registered; use POST to register");
    return refuse(401, "not_registered", "The token is only for registration: it may read versions and post credentials");
  }
  // And a POST once it is, whatever its body holds.
  if (registered(platform) && first.op.name === "postCredentials") {
    return refuse(405, "invalid_request", "Already registered; use PUT to update");
  }
  // Both sides: the roles of our identity decide which module sides there are, and the platform's parties what it may change.
  let identity: Identity;
  let theirs: Party[] = [];
  try {
    identity = await identityOf(ctx, platform.identity).catch((err: unknown): Identity => {
      // A platform may always end its connection, also one to a company you no longer list.
      if (first.op.name !== "deleteCredentials" || !(err instanceof OcpikitError && err.code === "unknown_identity")) throw err;
      return {
        ...platform.identity,
        roles: ["OTHER"],
        parties: [{ ...platform.identity, role: "OTHER", business_details: { name: platform.identity.party_id } }],
      };
    });
    if (registered(platform)) theirs = await theirParties(ctx, platform);
  } catch (err) {
    // Not our failure: the configuration no longer lists the company this platform is connected to.
    if (err instanceof OcpikitError && err.code === "unknown_identity") {
      logWarning("a platform is connected to a company that is not one of your identities: its requests are refused", {
        platformId: platform.id,
        fix: "unregister it",
      });
      return refuse(401, "not_registered", "The token belongs to a connection to a company this server no longer serves");
    }
    logError("the parties for a request could not be read", { platformId: platform.id, error: errorText(err) });
    return without(200, 3000, "Internal error");
  }
  const sides = sidesOf(ctx, identity);
  const open = matches.filter(({ served }) => !served || (sides.includes(served) && (platform.hub || !served.hubOnly)));
  if (open.length === 0) return refuse(404, "unknown_endpoint", noEndpoint);
  if (first.served && platform.version !== version) {
    return refuse(401, "not_registered", `The token belongs to a platform registered for OCPI ${platform.version ?? "no version"}`);
  }
  let read: Promise<Party[]> | undefined;
  const listed = (): Promise<Party[]> => (read ??= listedClients(ctx, platform, identity));
  const clients = async (): Promise<Party[]> => (await listed()).filter(isActive);
  return answerCaller(ctx, request, { platform, identity, theirs, clients, listed }, open, line);
}

/**
 * Who sent a request: the platform, the identity of ours it is connected to,
 * and its parties (none are read for a hub). For a hub of ours, the parties
 * the platform reaches through it, read once, when they are needed.
 */
interface Caller {
  platform: Platform;
  identity: Identity;
  theirs: Party[];
  clients: () => Promise<Party[]>;
  listed: () => Promise<Party[]>;
}

/** The answer to a platform that may call these routes: through your middleware to the handler. */
async function answerCaller(ctx: ServerContext, request: Request, caller: Caller, open: Route[], line: OpenLine): Promise<OcpiResponse> {
  const { platform, identity, theirs } = caller;
  const { method, url: path, requestId, correlationId } = line;
  const version = ctx.config.ocpiVersion;
  let route = open[0] as Route;
  let fromParty: PartyKey | undefined;
  let toParty: Party = asParty(identity, version, route.module, route.side);
  /** Until the handler runs, or an event has said why it does not. */
  let refusable = true;
  let notOwner = false;
  const about = () => aboutOf(ctx, route, platform);
  // What a step throws is an answer too, so that middleware sees a refusal with its status like any other answer.
  const settle = async (step: () => Promise<OcpiResponse>): Promise<OcpiResponse> => {
    try {
      return await step();
    } catch (err) {
      if (err instanceof OcpiError) {
        const answer = errorAnswer(route, err);
        const { httpStatus } = answer;
        const { message } = err;
        if (refusable)
          emit(ctx, { type: "request.refused", ...about(), method, path, httpStatus, reason: notOwner ? "not_owner" : "invalid_request", message });
        refusable = false;
        return answer;
      }
      // The one place its stack is told: the event and the platform's answer leave it out.
      const error = err instanceof Error && err.stack ? err.stack : errorText(err);
      logError("handler failed", { module: route.module, operation: route.op.name, platformId: platform.id, requestId, error });
      emit(ctx, { type: "handler.failed", ...about(), error: errorText(err) });
      refusable = false;
      return without(200, 3000, "Internal error");
    }
  };
  const checkOwner = async (owner: PartyKey, httpStatus?: number): Promise<void> => {
    const refusal = await refusalOf(ctx, caller, route, owner);
    if (refusal === undefined) return;
    notOwner = true;
    throw new OcpiError(2001, refusal, httpStatus);
  };
  let text: Promise<string> | undefined;
  const bodyText = (): Promise<string> => (text ??= readText(ctx, request));

  const res = await settle(async () => {
    const claimed = routedParty(ctx, route, request.headers, "from");
    if (claimed && !platform.hub && !hosts(theirs, claimed)) {
      throw OcpiError.invalid(`OCPI-from names ${partyText(claimed)}, which is not one of the platform's parties`);
    }
    fromParty = claimed || theirParty(platform, theirs);
    if (open.length > 1) route = await meant(ctx, caller, open, path, fromParty, bodyText);
    line.operation = route.op.name;
    const params = checkedParams(ctx, route, readParams(route, path));
    toParty = await addressee(ctx, caller, route, routedParty(ctx, route, request.headers, "to"));
    if (claimed && platform.hub) await checkOwner(claimed);
    if (route.side === "receiver" && params.country_code && params.party_id) {
      // OCPI's own answer to a URL of someone else's object.
      await checkOwner({ country_code: params.country_code, party_id: params.party_id }, 404);
    }
    const req = {
      platform: withoutTokens(platform),
      toParty: { ...toParty },
      fromParty: fromParty && { ...fromParty },
      module: route.module,
      operation: route.op.name,
      params,
      method: route.op.method,
      url: request.url,
      headers: withoutAuthorization(request.headers),
      requestId,
      correlationId,
      values: new Map(),
    } as ServerRequest;

    // Our token in the answer to a credentials request: middleware sees it hidden, and it goes back in after them.
    let token: unknown;
    const answer = await runMiddleware(
      ctx.server.middleware,
      req,
      async () => {
        const { body, issues: found } = readObjectIn(ctx, route, await bodyText());
        // A value can repeat a token: the one the platform calls us with, the one we call it with, or the one its credentials give.
        const tokens = [platform.incomingToken, platform.outgoingToken, isRecord(body) && typeof body.token === "string" ? body.token : undefined];
        const hide = tokenHider(...tokens);
        const issues = found.map((issue) => valueHidden(issue, hide, tokens));
        const query = readQuery(ctx, route, new URL(request.url).searchParams);
        if (issues.length > 0) {
          emit(ctx, { type: "object.flagged", ...about(), direction: "incoming", object: route.op.request?.object ?? route.op.name, issues });
          // Credentials and what a hub says of its parties are always refused with issues: who a platform or a party is must not rest on a malformed claim.
          const always = route.module === "credentials" || (platform.hub && route.module === "hubclientinfo");
          if (ctx.config.blockInvalidRequests || always) throw OcpiError.invalid(issuesText(issues, "(body)"));
        }
        const unlike = unlikeUrl(route.op, params, body);
        if (unlike) throw OcpiError.invalid(`${unlike} in the body must match the URL`);
        const unasked = unlikeQuery(route, query, body);
        if (unasked) throw OcpiError.invalid(`${unasked} in the body must match the query parameter ${unasked}, or its default when the URL leaves it out`);
        // Without an owner in the URL, the one the body names must be one of the calling platform's parties.
        const sender = senderOf(route.op, body);
        if (sender) await checkOwner(sender);
        else if (OWNED_BY_BODY[route.op.name]) throw OcpiError.invalid("The body does not say whose it is: country_code and party_id must be text");
        const given: OcpiRequest = { ...req, query, issues };
        // Hooks are around a handler of yours, and what ocpikit answers itself has none: versions, credentials, and what is notImplemented.
        const yours = typeof route.served?.handler[route.op.name] === "function";
        if (yours) await runHooks(ctx.server.beforeHandle, { ...given, body });
        refusable = false;
        const result = await invoke(ctx, route, caller, given, body);
        const response = answerWith(ctx, route, given, result, body);
        // The handler's word, 200 or 201: a hook does not change the statuses.
        const { httpStatus } = response;
        if (yours) await runHooks(ctx.server.afterHandle, { ...given, body, response });
        await checkTheirs(ctx, route, caller, params, response.data);
        const done = { ...(await checked(ctx, route, caller, toParty, response)), httpStatus };
        if (route.module !== "credentials" || !isRecord(done.data)) return done;
        token = done.data.token;
        return { ...done, data: { ...done.data, token: HIDDEN } };
      },
      settle,
    );
    return token !== undefined && isRecord(answer.data) && answer.data.token === HIDDEN ? { ...answer, data: { ...answer.data, token } } : answer;
  });
  // The request's parties, swapped, on every answer of a functional module, an error as much as a success. What a middleware set stays.
  const headers = new Headers(res.headers);
  if (!UNROUTED.has(route.module)) setRouting(headers, toParty, fromParty);
  return { ...res, headers };
}

/**
 * The party of ours a request is for: the identity, in its role on the module
 * side. OCPI-to may name another only for a hub of ours: a party the platform
 * reaches through it, in a role on that side. One it does not reach is OCPI's
 * 4001, an unknown receiver.
 */
async function addressee(ctx: ServerContext, { identity, clients }: Caller, route: Route, addressed: PartyKey | undefined): Promise<Party> {
  const version = ctx.config.ocpiVersion;
  if (!addressed || sameParty(addressed, identity)) return asParty(identity, version, route.module, route.side);
  if (!isHub(identity)) throw OcpiError.invalid(`OCPI-to names ${partyText(addressed)}, and this platform is connected to ${partyText(identity)}`);
  const reached = partyOnSide(await clients(), version, route.module, route.side, addressed);
  if (!reached)
    throw new OcpiError(4001, `Unknown receiver: OCPI-to names ${partyText(addressed)}, which this platform does not reach through ${partyText(identity)}`);
  return reached;
}

/**
 * The party a request's routing headers name, from or to, on a module that is
 * routed. Who is calling and who is called rest on it, so its codes must be a
 * country code and a party id, whatever blockInvalidRequests says.
 */
function routedParty(ctx: ServerContext, { side }: Route, headers: Headers, direction: "from" | "to"): PartyKey | undefined {
  const party = side && routingParty(headers, direction);
  if (!party) return undefined;
  const issues = [...ctx.validator.validate("CountryCode", party.country_code), ...ctx.validator.validate("PartyId", party.party_id)];
  if (issues.length > 0) throw OcpiError.invalid(`OCPI-${direction}-country-code and OCPI-${direction}-party-id must be a country code and a party id`);
  return party;
}

/**
 * The module sides an identity of ours serves, by its roles. OCPI names no
 * role a party can announce for one side of Payments: that one is ours only
 * when our roles do not put us on the other. A hub is on both sides of every
 * module, as the hub's clients that this platform may reach are, but for Hub Client Info,
 * which it sends.
 */
function sidesOf(ctx: ServerContext, { roles }: Identity): Served[] {
  const version = ctx.config.ocpiVersion;
  if (isHub({ roles })) return ctx.served.filter((s) => s.module !== "hubclientinfo" || s.side === "sender");
  const named = (s: Served): boolean => sideRoles(version, s.module, s.side).length > 0;
  // Only a hub lists its clients, whatever OTHER is on.
  const ours = ctx.served.filter((s) => onSide(roles, version, s.module, s.side) && !(s.builtIn && s.side === "sender"));
  return ours.filter((s) => named(s) || !ours.some((other) => other.module === s.module && named(other)));
}

/**
 * Which of several operations at one URL a request is for. It takes two
 * companies that are both on both sides of a module, for example each a CPO
 * and an eMSP. A caller on one side means our other one. Else the URL says it:
 * a receiver's has the owner of the object, which is the caller. The two that
 * PUT a charging profile differ in nothing but their object, so there the body
 * is read before middleware runs. A hub that names no party, or itself, may
 * speak for any party behind it.
 */
async function meant(
  ctx: ServerContext,
  { platform, theirs }: Caller,
  routes: Route[],
  path: string,
  from: PartyKey | undefined,
  bodyText: () => Promise<string>,
): Promise<Route> {
  const version = ctx.config.ocpiVersion;
  const itself = platform.hub ? theirParty(platform, theirs) : undefined;
  const any = !from || (itself !== undefined && sameParty(from, itself));
  const callers = (platform.hub ? await activeParties(ctx, platform) : theirs).filter((p) => any || sameParty(p, from));
  const narrowed = (from: Route[], test: (route: Route) => boolean): Route[] => {
    const left = from.filter(test);
    return left.length > 0 ? left : from;
  };
  let left = narrowed(routes, ({ module, side }) => callers.some((p) => sideRoles(version, module, otherSide(side)).includes(p.role)));
  const ownerIn = (route: Route): PartyKey | undefined => ownerOf(readParams(route, path));
  left = narrowed(left, (route) => {
    const owner = ownerIn(route);
    return owner !== undefined && hosts(from ? [...callers, from] : callers, owner);
  });
  if (left.length > 1) left = narrowed(left, (route) => ownerIn(route) === undefined);
  const [first, ...others] = left as [Route, ...Route[]];
  if (others.length === 0 || !first.op.request) return first;
  const text = await bodyText();
  const issueCount = (route: Route): number => readObjectIn(ctx, route, text).issues.length;
  return others.reduce((best, route) => (issueCount(route) < issueCount(best) ? route : best), first);
}

/** The parameters that are a party's codes, with their types. */
const PARTY_CODES: Record<string, string> = { country_code: "CountryCode", party_id: "PartyId" };

/** The path parameters of a request, by name. */
function readParams(route: Route, path: string): Record<string, string> {
  const segments = route.pattern.exec(path)?.slice(1) ?? [];
  const read = (name: string, segment: string): string => {
    try {
      return decodeURIComponent(segment);
    } catch {
      throw new OcpiError(2001, `${name} is not a valid URL segment`, 400);
    }
  };
  // A segment with nothing in it is a parameter left out: the ref of a result posted without one.
  return Object.fromEntries(route.names.flatMap((name, i) => (segments[i] ? [[name, read(name, segments[i])]] : [])));
}

/**
 * The path parameters as a handler gets them: each checked as the type OCPI
 * gives it when blockInvalidRequests is on, and a party's codes in capitals,
 * as they are in fromParty. A URL may write those in either case, and objects
 * are looked up by them.
 */
function checkedParams(ctx: ServerContext, { op }: Route, params: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => {
      const type = PARTY_CODES[name] ?? op.pathParams.find((p) => p.name === name)?.type;
      const [issue] = type && ctx.config.blockInvalidRequests ? ctx.validator.validate(type, value) : [];
      if (issue) throw OcpiError.invalid(`${name} in the URL ${issue.message}`);
      return [name, PARTY_CODES[name] ? value.toUpperCase() : value];
    }),
  );
}

/**
 * A request's body as text. OCPI answers only what is not JSON with an HTTP
 * error: whatever could be parsed gets HTTP 200 and OCPI's own status code.
 */
async function readText(ctx: ServerContext, request: Request): Promise<string> {
  const { maxBodyBytes, timeoutMs } = ctx.config;
  // A body that stops coming is not waited for: the platform has timeoutMs to send it, as it has to answer this server.
  const { text, over } = await readLimited(request.body, maxBodyBytes, AbortSignal.timeout(timeoutMs)).catch((err: unknown) => {
    if (err instanceof DOMException && err.name === "TimeoutError") throw new OcpiError(2001, `The request body did not arrive within ${timeoutMs} ms`, 408);
    // The caller went away while sending it: its failure, not a handler's.
    throw new OcpiError(2001, "The request body could not be read", 400);
  });
  if (over) throw new OcpiError(2001, `The request body ${over}`, 413);
  return text;
}

/** What a request's body holds as the object of an operation, with its issues. */
function readObjectIn(ctx: ServerContext, { op, module }: Route, text: string): { body?: unknown; issues: Issue[] } {
  if (!op.request) return { issues: [] };
  if (text.trim() === "") {
    if (op.request.required) throw new OcpiError(2001, "A request body is required", 400);
    return { issues: [] };
  }
  let raw: unknown;
  try {
    raw = parse(text);
  } catch {
    throw new OcpiError(2001, "The request body is not valid JSON", 400);
  }
  const { value, issues } = readBody(ctx.config.ocpiVersion, validatorOf(ctx, module), op.request, raw);
  return { body: value, issues };
}

/** The platform that is calling: by its token in the registry, or as your own authentication says. */
async function authenticate(ctx: ServerContext, headers: Headers): Promise<Platform | undefined> {
  const { authentication } = ctx.server;
  const tokens = tokenCandidates(headers.get("Authorization"));
  // Your own is asked without a token too: it may go by another header.
  for (const token of authentication && tokens.length === 0 ? [undefined] : tokens) {
    let platform: Platform | null | undefined;
    if (authentication) {
      const id = await authentication({ token, headers: new Headers(headers) });
      platform = id ? await ctx.registry.getPlatformById(id) : undefined;
    } else if (token !== undefined) {
      platform = await ctx.registry.getPlatformByToken(token);
    }
    if (platform && platform.status !== "SUSPENDED") return platform;
  }
  return undefined;
}

function readQuery(ctx: ServerContext, { op }: Route, search: URLSearchParams): Record<string, unknown> {
  const { blockInvalidRequests, maxPageSize } = ctx.config;
  const query: Record<string, unknown> = {};
  for (const p of op.query) {
    const v = search.get(p.name) ?? p.default;
    if (v === undefined) {
      if (p.required) throw OcpiError.invalid(`The query parameter ${p.name} is required`);
      continue;
    }
    query[p.name] = queryValue(p, v);
    const [issue] = p.type && blockInvalidRequests ? ctx.validator.validate(p.type, v) : [];
    if (issue) throw OcpiError.invalid(`The query parameter ${p.name} ${issue.message}`);
  }
  if (op.paginated) {
    const offset = (query.offset as number | undefined) ?? 0;
    const limit = Math.min((query.limit as number | undefined) ?? maxPageSize, maxPageSize);
    if (offset < 0 || limit < 1) throw OcpiError.invalid("The query parameter offset must be 0 or more, and limit 1 or more");
    query.offset = offset;
    query.limit = limit;
  }
  return query;
}

/**
 * A query parameter with a default that the body says otherwise: a Token's
 * type, which is RFID when the URL leaves it out. With uid, it says which token
 * the URL is of, as the client's calls put it there.
 */
function unlikeQuery({ op }: Route, query: Record<string, unknown>, body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const fields = body as Record<string, unknown>;
  return op.query.find((p) => p.default !== undefined && fields[p.name] !== undefined && fields[p.name] !== query[p.name])?.name;
}

/** A query parameter's value: a number when its type is carried as a JSON integer. */
function queryValue(p: ParamRule, v: string): unknown {
  if (p.integer) {
    if (!/^-?[0-9]+$/.test(v) || !Number.isSafeInteger(Number(v))) throw OcpiError.invalid(`The query parameter ${p.name} must be a whole number`);
    return Number(v);
  }
  return v;
}

async function invoke(ctx: ServerContext, route: Route, caller: Caller, req: OcpiRequest, body: unknown): Promise<unknown> {
  const { platform, identity } = caller;
  if (route.module === "versions") {
    return route.op.name === "getVersions" ? [{ version: ctx.config.ocpiVersion, url: versionUrl(ctx) }] : versionDetails(ctx, identity);
  }
  if (route.module === "credentials") {
    if (route.op.name === "getCredentials") return credentialsObject(ctx, identity, platform, platform.incomingToken);
    return acceptCredentials(ctx, route.op.name, platform, identity, body);
  }
  const handler = route.served?.handler;
  const fn = handler?.[route.op.name];
  // A hub of ours tells a platform of the parties it reaches through it: ocpikit keeps them, in the registry.
  if (route.served?.builtIn && route.side === "sender") return clientInfoPage(caller, req);
  if (platform.hub && route.module === "hubclientinfo" && route.side === "receiver") {
    // ocpikit keeps the hub's parties, whether or not you have a handler that sees them too.
    if (route.op.name === "putClientInfo") await receiveClientInfo(ctx, platform, body as ClientInfo);
    if (typeof fn !== "function") return route.op.name === "getClientInfo" ? storedClientInfo(ctx, platform, req) : undefined;
  }
  if (typeof fn !== "function") {
    // You said notImplemented. OCPI has an answer of its own for a command.
    if (route.module === "commands" && route.side === "receiver") return { result: "NOT_SUPPORTED", timeout: 0 };
    // So have charging preferences, for an EVSE that cannot use them.
    if (route.op.name === "putChargingPreferences") throw new OcpiError(2001, "The EVSE does not have the capability CHARGING_PREFERENCES_CAPABLE", 404);
    throw new OcpiError(2000, `${route.op.name} is not implemented`, 501);
  }
  return (fn as (...args: unknown[]) => unknown).call(handler, req, ...(route.op.request ? [body] : []));
}

/** A hub says how one of its parties is doing. An older message never replaces a newer one, and a party another platform has is not kept. */
async function receiveClientInfo(ctx: ServerContext, platform: Platform, info: ClientInfo): Promise<void> {
  const [taken] = await oneAtATime(platform.identity, () => keepClientInfos(ctx, platform, [info], olderPush(platform)));
  if (taken) throw takenAnswer(taken);
}

/**
 * A page of the parties a platform reaches through a hub of ours, as OCPI's
 * ClientInfo: each with its role and its status, CONNECTED when the registry
 * has none, and those that changed from date_from and before date_to.
 */
async function clientInfoPage({ listed }: Caller, req: OcpiRequest): Promise<Page<ClientInfo>> {
  const { date_from, date_to, offset, limit } = req.query as { date_from?: string; date_to?: string; offset: number; limit: number };
  const from = date_from === undefined ? undefined : DateTime.toDate(date_from);
  const to = date_to === undefined ? undefined : DateTime.toDate(date_to);
  // ocpikit saves the time with every party: one a registry lost counts as changed now.
  const now = DateTime.now();
  const infos = (await listed()).flatMap(({ country_code, party_id, role, status = "CONNECTED", last_updated = now }): ClientInfo[] => {
    const at = DateTime.toDate(last_updated);
    return (from && at < from) || (to && at >= to) ? [] : [{ party_id, country_code, role, status, last_updated }];
  });
  return { items: infos.slice(offset, offset + limit), total: infos.length };
}

async function storedClientInfo(ctx: ServerContext, platform: Platform, req: OcpiRequest): Promise<ClientInfo> {
  const { country_code = "", party_id = "" } = req.params;
  const info = await clientInfoOf(ctx, platform, { country_code, party_id });
  if (!info) throw OcpiError.notFound();
  return info;
}

/**
 * The endpoints a platform sees: credentials, and every side its identity
 * serves. Where a hub pushes its Hub Client Info is there for every platform:
 * a hub reads this before it has said that it is one.
 */
function versionDetails(ctx: ServerContext, identity: Identity): unknown {
  // One endpoint for both sides, and OCPI advises to call it the SENDER's.
  const credentials = { identifier: "credentials", role: "SENDER", url: moduleUrl(ctx, "credentials") };
  const endpoints = sidesOf(ctx, identity).map(({ module, side }) => ({ identifier: module, role: side.toUpperCase(), url: moduleUrl(ctx, module) }));
  return { version: ctx.config.ocpiVersion, endpoints: [credentials, ...endpoints] };
}

const SUCCESS = { httpStatus: 200, ocpiStatus: 1000, message: "Success" };

/** A PUT or a POST whose handler says the object is new to it is answered HTTP 201, as OCPI asks. */
const created = (route: Route, result: unknown): boolean =>
  isRecord(result) && result.created === true && !route.op.response && (route.op.method === "PUT" || route.op.method === "POST");

/** A handler's result as the answer: the page's items and its paging headers, or the object. */
function answerWith(ctx: ServerContext, route: Route, req: OcpiRequest, result: unknown, body: unknown): HookResponse<unknown> {
  const headers = new Headers();
  // What a method returns where OCPI has no data to answer with stays here.
  let data = route.op.response ? result : undefined;
  if (route.op.paginated) {
    const page = result as Page<unknown> | undefined;
    if (!page || !Array.isArray(page.items) || typeof page.total !== "number") {
      throw new OcpikitError("invalid_result", `${route.op.name} must return { items, total }, a list and a number`);
    }
    const offset = req.query.offset as number;
    const limit = req.query.limit as number;
    // X-Total-Count is a count, and the partner asked for limit items at most.
    if (!Number.isSafeInteger(page.total) || page.total < 0) {
      throw new OcpikitError("invalid_result", `${route.op.name} returned a total that is not a count: a whole number, 0 or more`);
    }
    if (page.items.length > limit) throw new OcpikitError("invalid_result", `${route.op.name} returned more items than req.query.limit`);
    data = page.items;
    headers.set("X-Total-Count", String(page.total));
    headers.set("X-Limit", String(ctx.config.maxPageSize));
    if (offset + page.items.length < page.total && page.items.length > 0) {
      headers.set("Link", `<${nextPage(route, req, offset + page.items.length, limit)}>; rel="next"`);
    }
  }
  if (route.op.response && (data === undefined || data === null)) {
    throw new OcpikitError("invalid_result", `${route.op.name} returned nothing; for an object you do not have, throw OcpiError.notFound()`);
  }
  // A received CDR is answered with where it can be fetched again.
  if (route.module === "cdrs" && route.op.name === "postCdr" && isRecord(body) && typeof body.id === "string") {
    headers.set("Location", `${route.moduleUrl}/${encodeURIComponent(body.id)}`);
  }
  return { ...SUCCESS, ...(created(route, result) && { httpStatus: 201 }), headers, data };
}

/** The answer that is sent: the headers and the data as the handler and your hooks left them, once the data is there, is ours and is valid. */
async function checked(ctx: ServerContext, route: Route, caller: Caller, toParty: Party, { headers, data }: HookResponse<unknown>): Promise<OcpiResponse> {
  const { platform } = caller;
  const { op, module } = route;
  if (!(headers instanceof Headers)) {
    throw new OcpikitError("invalid_result", `an afterHandle hook replaced the headers of the answer to ${op.name}: set them with headers.set()`);
  }
  if (!op.response) return { ...SUCCESS, headers, data: undefined };
  // The handler's own result was looked at before the hooks, so this is what one of them left.
  if (data === undefined || data === null || (op.paginated && !Array.isArray(data))) {
    throw new OcpikitError("invalid_result", `an afterHandle hook left the answer to ${op.name} without ${op.paginated ? "its list" : "its object"}`);
  }
  await checkOurs(ctx, route, caller, toParty, data);
  const issues = validateBody(validatorOf(ctx, module), op.response, data);
  if (issues.length > 0) {
    emit(ctx, { type: "object.flagged", ...aboutOf(ctx, route, platform), direction: "outgoing", object: op.response.object ?? op.name, issues });
    logWarning("a handler returned an invalid object", { module, operation: op.name, issues: issuesText(issues) });
    if (ctx.config.blockInvalidResponses) throw new OcpikitError("invalid_result", `${op.name} returned an invalid object: ${issuesText(issues)}`);
  }
  return { ...SUCCESS, headers, data };
}

/**
 * What a sender answers with is its own, so an object of another company in it
 * is never sent: with several identities, a query that forgot to ask for
 * req.toParty's would hand one company's sessions or CDRs to the partner of
 * another. A hub of ours asked for itself answers with the objects of the
 * parties the platform reaches through it (GET All via Hubs). Not on the side
 * of Payments that OCPI names no role for, nor in Hub Client Info, whose
 * objects are of the parties they describe.
 */
async function checkOurs(ctx: ServerContext, route: Route, { identity, clients }: Caller, toParty: Party, data: unknown): Promise<void> {
  const version = ctx.config.ocpiVersion;
  if (route.side !== "sender" || UNROUTED.has(route.module) || sideRoles(version, route.module, "sender").length === 0) return;
  const forAll = isHub(identity) && sameParty(toParty, identity);
  for (const object of Array.isArray(data) ? data : [data]) {
    const owner = ownerOf(object);
    if (!owner || sameParty(owner, toParty)) continue;
    if (forAll && partyOnSide(await clients(), version, route.module, "sender", owner)) continue;
    const party = sameParty(toParty, identity) ? `this platform is connected to ${partyText(identity)}` : `the request is for ${partyText(toParty)}`;
    const reached = forAll ? ", or of a party the platform reaches through it" : "";
    throw new OcpikitError("invalid_result", `${route.op.name} returned an object of ${partyText(owner)}, and ${party}: answer with req.toParty's${reached}`);
  }
}

/**
 * What a receiver answers a GET with is the object of the party in the URL, or
 * of one the caller may speak for: a handler that looked a CDR up by its id
 * alone would hand one company's to another.
 */
async function checkTheirs(ctx: ServerContext, route: Route, caller: Caller, params: Record<string, string>, data: unknown): Promise<void> {
  const { side, module, op } = route;
  const owner = side === "receiver" && op.method === "GET" ? ownerOf(data) : undefined;
  if (!owner || sideRoles(ctx.config.ocpiVersion, module, "sender").length === 0) return;
  const { country_code, party_id } = params;
  const theirs = country_code && party_id ? sameParty(owner, { country_code, party_id }) : (await refusalOf(ctx, caller, route, owner)) === undefined;
  if (!theirs)
    throw new OcpikitError("invalid_result", `${op.name} returned an object of ${partyText(owner)}, which did not ask for it: look it up by its owner too`);
}

/** Why the calling platform may not speak for the owner of an object of this route's module, or undefined when it may. */
function refusalOf(ctx: ServerContext, caller: Caller, { module, side }: Route, owner: PartyKey): Promise<string | undefined> {
  return notTheirs(ctx, caller, { module, side: otherSide(side), called: "the calling platform" }, owner);
}

/** The next page's URL: the public module URL, the same filters, the next offset. */
function nextPage(route: Route, req: OcpiRequest, offset: number, limit: number): string {
  const url = new URL(route.moduleUrl + route.op.path);
  for (const [k, v] of Object.entries(req.query)) {
    if (k !== "offset" && k !== "limit" && v !== undefined) url.searchParams.set(k, paramText(v));
  }
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("limit", String(limit));
  return url.toString();
}

/** The commands that name a location, which OCPI answers with 2003 when the location is unknown. */
const LOCATION_COMMANDS = new Set(["sendStartSession", "sendReserveNow", "sendUnlockConnector"]);

/**
 * An OcpiError as the answer. Not found has OCPI's own code where OCPI gives
 * one: 2003 in Locations and 2004 in Tokens. A command whose location is
 * unknown is answered 2003 with the command REJECTED, as OCPI shows it, and
 * over HTTP 200: a request that reached OCPI gets no HTTP error.
 */
function errorAnswer(route: Route, err: OcpiError): OcpiResponse {
  const { httpStatus, ocpiStatus, message } = err;
  if (httpStatus === 404 && ocpiStatus === 2000) {
    if (route.module === "locations") return without(404, 2003, message);
    if (route.module === "tokens") return without(404, 2004, message);
    if (route.module === "commands" && LOCATION_COMMANDS.has(route.op.name)) {
      return { ...without(200, 2003, message), data: { result: "REJECTED", timeout: 0 } };
    }
  }
  return without(httpStatus, ocpiStatus, message);
}
