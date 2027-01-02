// What handlers, middleware, the client, the server and the version files share:
// the identities, the platform and its parties, the platform registry, the
// request, the errors, and the building blocks of the handler interfaces in
// src/v221.ts and src/v230.ts (one line per OCPI operation; each version's
// Modules map lists its module sides once, and its Handlers and Calls types
// are derived from it).

import type { DateTime, UrlString } from "../core/types.ts";
import type { Issue } from "../core/validator.ts";
import { issuesText } from "../core/validator.ts";
import type { Method, VersionNumber } from "../core/versions.ts";

export type { VersionNumber };

/**
 * The country code and party id that name a company, without a role: how the
 * routing headers and OCPI's objects carry it. Used inside ocpikit only: the
 * public types write it as Pick<Party, "country_code" | "party_id">.
 */
export interface PartyKey {
  country_code: string;
  party_id: string;
}

/** What a party tells about itself: OCPI's BusinessDetails. */
export interface BusinessDetails {
  name: string;
  website?: string | undefined;
  logo?: { url: string; thumbnail?: string | undefined; category: string; type: string; width?: number | undefined; height?: number | undefined } | undefined;
}

/** Every role OCPI has for a party. */
export const ROLES = ["CPO", "EMSP", "HUB", "NAP", "NSP", "OTHER", "SCSP"] as const;

/** The role of a party: CPO, EMSP, HUB, NAP, NSP, OTHER or SCSP. */
export type Role = (typeof ROLES)[number];

/**
 * A company in one role. A company that is both a CPO and an eMSP is two
 * parties, with the same codes. Your identities are parties, and so are the
 * parties of the platforms you are connected to, as the platform registry
 * keeps them: for one identity of yours, a party is on one platform.
 */
export interface Party {
  country_code: string;
  party_id: string;
  role: Role;
  /** Required in your identities. The other end's come from its credentials: Hub Client Info carries none. */
  business_details?: BusinessDetails | undefined;
  /**
   * In the platform registry: CONNECTED, or SUSPENDED once its platform is
   * unregistered or no longer lists it. A party behind a hub has the status
   * the hub gives it. Without one, a party is not taken to be SUSPENDED.
   */
  status?: "CONNECTED" | "OFFLINE" | "PLANNED" | "SUSPENDED" | undefined;
  /** In the platform registry: when this last changed, the hub's own time for what Hub Client Info says, else when ocpikit wrote it. */
  last_updated?: string | undefined;
}

/**
 * One company of yours, inside ocpikit: your parties with the same codes, one
 * for each role. A platform is connected to one. Not exported: the
 * configuration lists the parties themselves.
 */
export interface Identity extends PartyKey {
  roles: Role[];
  parties: Party[];
}

/**
 * Your identities: your parties, one for each role, as a list or a function
 * that reads it, for companies that come and go. The function is asked
 * whenever ocpikit needs a company's roles, for a request and a call too: keep
 * it quick.
 */
export type Identities = Party[] | (() => Party[] | Promise<Party[]>);

/** One of a platform's endpoints, as OCPI's version details list it. */
export interface Endpoint {
  /** OCPI's ModuleID, for example locations. */
  identifier: string;
  /** The side of the module the platform implements there. */
  role: "SENDER" | "RECEIVER";
  url: string;
}

/**
 * A platform at the other end, as the platform registry keeps it: one
 * credentials exchange between it and one identity of yours, with the token
 * for each way and the platform's endpoints. Its parties are kept apart, one
 * Party each. Of the identity only its codes are kept.
 */
export interface Platform {
  /** Made by ocpikit when it is invited, or when you accept its invite. */
  id: string;
  /** Your label for it. ocpikit looks nothing up by it. */
  name?: string | undefined;
  /** The company of yours it is connected to: the codes of your identities, which may have several roles. */
  identity: Pick<Party, "country_code" | "party_id">;
  /**
   * The platform is a hub: it may act for parties it does not list in its
   * credentials, but not for one that another platform of the same identity
   * has. Read from its credentials when it registers (the role HUB in OCPI
   * 2.2.1, hub_party_id in 2.3.0), and never changed after that.
   */
  hub: boolean;
  /**
   * PENDING until the handshake completes: its token may only read versions
   * and post credentials. SUSPENDED once either side unregisters, or when a
   * handshake you started fails after the platform was sent your credentials:
   * it has no tokens, and connecting again makes a new platform.
   */
  status: "PENDING" | "REGISTERED" | "SUSPENDED";
  /** The token the platform sends when it calls us. */
  incomingToken?: string | undefined;
  /** The token we send when we call the platform. */
  outgoingToken?: string | undefined;
  /** The platform's versions URL. */
  versionsUrl?: string | undefined;
  /** The OCPI version agreed in the handshake. */
  version?: VersionNumber | undefined;
  /** A hub's own party as it announced it, country code and party id in one, for example NLHBX. */
  hub_party_id?: string | undefined;
  /** The platform's endpoints, from its version details. */
  endpoints: Endpoint[];
  /** When its tokens last changed. */
  last_updated: string;
}

/** What a request and a call have in common, known before the body of either is read. */
export interface Exchange {
  /** The platform at the other end, as the platform registry keeps it but without its tokens. To change a platform, read it from your registry. */
  readonly platform: Platform;
  /** The module's identifier, for example locations. */
  readonly module: string;
  /** The operation's name: the handler method that serves it, or the client method that was called. For example putLocation. */
  readonly operation: string;
  /** The path parameters, with OCPI's names. */
  readonly params: Readonly<Record<string, string>>;
  readonly method: Method;
  readonly url: string;
  /** The HTTP headers as sent or received, but for the Authorization header: your code never sees a token. */
  readonly headers: Headers;
  /** The id of this one request (X-Request-ID): the one it came with, or a new one. A call that is tried again gets another for each new try. */
  readonly requestId: string;
  /**
   * The id of the flow this request belongs to (X-Correlation-ID), which every
   * call made while serving it carries. Keep it with work you finish later, and
   * give it to that call as its correlationId option.
   */
  readonly correlationId: string;
}

/** One request a platform sent you, as a handler receives it: what server middleware saw, and the query and the issues, read after it. */
export interface OcpiRequest<Params = Record<string, string>, Query = Record<string, unknown>> extends Omit<Exchange, "params"> {
  /**
   * Your party the request is for: the identity the platform is connected to,
   * in the role this operation serves. For a hub of yours, the party that
   * OCPI-to names, one the platform reaches through you, in its role there:
   * the hub itself when OCPI-to names it or nobody.
   */
  readonly toParty: Party;
  /** The party the request comes from: the routing headers, or the platform's only party (a hub's own). Undefined when a platform with several parties does not say. */
  readonly fromParty: Pick<Party, "country_code" | "party_id"> | undefined;
  /** The path parameters, with OCPI's names. */
  readonly params: Params;
  /** The query parameters, with OCPI's names. */
  readonly query: Query;
  /** What validation found in the body. Empty unless blockInvalidRequests is false: otherwise an object with issues does not get this far. */
  readonly issues: Issue[];
  /** Values middleware attaches for handlers to read. */
  readonly values: Map<unknown, unknown>;
}

/** What a list handler returns: one page of items, and how many there are in all. */
export interface Page<T> {
  items: T[];
  total: number;
}

/** What a partner needs to connect, handed over outside OCPI: a versions URL and a one-time token (OCPI's CREDENTIALS_TOKEN_A). */
export interface Invite {
  versionsUrl: string;
  token: string;
}

/** An invite of yours, and the id its platform has from now on. */
export interface NewInvite extends Invite {
  platformId: string;
}

/** What to keep of a platform when it is connected. */
export interface InviteOptions {
  /** Your label for the platform. Nothing looks it up, and two may be the same. */
  name?: string | undefined;
  /** The identity that connects, by its codes. Left out, it is the one company in the configuration; with several, an error. */
  identity?: Pick<Party, "country_code" | "party_id"> | undefined;
}

/** What a registry may answer: directly or with a promise, and null or undefined for what is not there, as databases do. */
type Found<T> = T | null | undefined | Promise<T | null | undefined>;

/**
 * The platform registry: where platforms and their parties live, in your
 * database. You write these six methods, and ocpikit calls them when it
 * registers a partner, checks a token or routes a call. Two tables do:
 * platforms, by id, and parties, by the platform's id, country_code, party_id
 * and role together. Nothing is ever deleted: a platform or a party that is
 * gone is saved as SUSPENDED. A hub of yours needs a seventh,
 * listConnectedClients.
 */
export interface PlatformRegistry {
  getPlatformById(id: string): Found<Platform>;
  /** The platform that sends this token when it calls us: its incomingToken. */
  getPlatformByToken(incomingToken: string): Found<Platform>;
  /**
   * The platform a party is on, among those connected to one identity of yours.
   * What is SUSPENDED does not count, neither the platform nor the party on it,
   * so there is one at most. Codes are given in capitals.
   */
  getPlatformByParty(party: Party, identity: Pick<Party, "country_code" | "party_id">): Found<Platform>;
  /** Adds the platform or replaces it whole, by its id: a field that is absent, such as a token, is cleared. */
  savePlatform(platform: Platform): void | Promise<void>;
  /** The parties on a platform, whatever their status, each as it was saved. */
  listParties(platformId: string): Party[] | Promise<Party[]>;
  /** Adds each party of a platform, or replaces it whole, by the platform's id and the party's country_code, party_id and role. */
  saveParties(platformId: string, parties: Party[]): void | Promise<void>;
  /**
   * Only for an identity of yours with the role HUB, and required then: the
   * hub's connected clients that a platform is told of in Hub Client Info,
   * whatever their status, each as it was saved. These are the parties of the
   * hub's other platforms that this one may exchange messages with, and never
   * its own. ocpikit calls it for requests and calls that name another party
   * than the hub, for a list or a push of the hub itself that contains other
   * parties' objects, for the hub's Hub Client Info, and for its credentials
   * in OCPI 2.3.0: keep it quick.
   */
  listConnectedClients?(platformId: string): Party[] | Promise<Party[]>;
}

/** A platform registry in memory, which starts with these platforms and their parties, by platform id. Everything is lost when the process ends. */
export function memoryPlatformRegistry(platforms: Platform[] = [], parties: Record<string, Party[]> = {}): PlatformRegistry {
  const byId = new Map<string, Platform>();
  const byKey = new Map<string, { platformId: string; party: Party }>();
  const active = (id: string, identity: PartyKey): Platform | undefined => {
    const platform = byId.get(id);
    const same = platform?.identity.country_code === identity.country_code && platform.identity.party_id === identity.party_id;
    return same && platform.status !== "SUSPENDED" ? platform : undefined;
  };
  const registry: PlatformRegistry = {
    // Copies both ways, as a database gives them: changing one changes nothing here.
    getPlatformById: (id) => structuredClone(byId.get(id)),
    getPlatformByToken: (token) => structuredClone([...byId.values()].find((p) => p.incomingToken === token)),
    getPlatformByParty: ({ country_code, party_id, role }, identity) => {
      const rows = [...byKey.values()].filter(
        ({ party: p }) => p.country_code === country_code && p.party_id === party_id && p.role === role && p.status !== "SUSPENDED",
      );
      return structuredClone(rows.map((row) => active(row.platformId, identity)).find((p) => p !== undefined));
    },
    savePlatform: (platform) => {
      byId.set(platform.id, structuredClone(platform));
    },
    listParties: (platformId) => structuredClone([...byKey.values()].filter((row) => row.platformId === platformId).map((row) => row.party)),
    saveParties: (platformId, rows) => {
      for (const party of rows) byKey.set(`${platformId} ${party.country_code}-${party.party_id} ${party.role}`, { platformId, party: structuredClone(party) });
    },
    // Every party of the identity's other platforms that are not SUSPENDED: each reaches all the others.
    listConnectedClients: (platformId) => {
      const identity = byId.get(platformId)?.identity;
      const reached = [...byKey.values()].filter((row) => identity && row.platformId !== platformId && active(row.platformId, identity));
      return structuredClone(reached.map((row) => row.party));
    },
  };
  for (const platform of platforms) void registry.savePlatform(platform);
  for (const [platformId, rows] of Object.entries(parties)) void registry.saveParties(platformId, rows);
  return registry;
}

// Errors: every error ocpikit throws is an OcpikitError with a code. A
// handler throws OcpiError to answer with an OCPI error, and a platform's
// error to a request the server sends itself is a PlatformError (a call to a
// party returns a ClientResult instead, whose outcome says how it went).
// Everything else is told by its code: an object that failed validation is
// invalid_object, with its issues, and a setting a client or a server cannot
// be created with is invalid_config.

/** What went wrong, for code that handles errors. */
export type ErrorCode =
  | "ocpi_error"
  | "platform_error"
  | "invalid_object"
  | "invalid_result"
  | "invalid_config"
  | "invalid_identities"
  | "invalid_middleware"
  | "missing_identity"
  | "unknown_identity"
  | "unknown_party"
  | "unknown_platform"
  | "not_registered"
  | "version_mismatch"
  | "no_endpoint"
  | "missing_party"
  | "missing_param"
  | "invalid_param"
  | "foreign_party"
  | "party_taken"
  | "unsafe_url"
  | "validator_failed";

/** Every error ocpikit throws: its code says what went wrong. */
export class OcpikitError extends Error {
  override name = "OcpikitError";
  readonly code: ErrorCode;
  /** What is wrong with an object: yours, when the code is invalid_object, or the one a platform answered with, in a PlatformError. Empty for any other error. */
  readonly issues: Issue[];

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown; issues?: Issue[] | undefined }) {
    super(message, options);
    this.code = code;
    this.issues = options?.issues ?? [];
  }
}

/**
 * Thrown by a handler to answer with an OCPI error: OCPI's status code (the
 * envelope's status_code) and a message. The HTTP status stays 200 unless you
 * give another: OCPI allows no HTTP error for a request it could read, except
 * for what does not exist (404) or is not allowed (401, 405).
 */
export class OcpiError extends OcpikitError {
  override name = "OcpiError";
  /** OCPI's status code, for example 2001. */
  readonly ocpiStatus: number;
  readonly httpStatus: number;

  constructor(ocpiStatus: number, message: string, httpStatus = 200) {
    super("ocpi_error", message);
    if (httpStatus !== 200 && !(Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599)) {
      throw new RangeError(`OcpiError: the HTTP status, its third argument, must be 200 or 400 to 599, not ${httpStatus}`);
    }
    this.ocpiStatus = ocpiStatus;
    this.httpStatus = httpStatus;
  }

  /** Invalid or missing parameters (2001). */
  static invalid(message = "Invalid or missing parameters"): OcpiError {
    return new OcpiError(2001, message);
  }

  /** The object asked for does not exist (HTTP 404). Locations answer 2003 and tokens 2004, as OCPI defines. */
  static notFound(message = "Not found"): OcpiError {
    return new OcpiError(2000, message, 404);
  }

  /** Not enough information (2002). */
  static notEnoughInformation(message = "Not enough information"): OcpiError {
    return new OcpiError(2002, message);
  }

  /**
   * For a hub of yours: the answer to a request it forwarded, when the call
   * that forwarded it did not succeed. OCPI has a hub pass on the party's own
   * error, a 2xxx, 3xxx or 4xxx code with its message (and HTTP 404 when the
   * party answered so), and use its own codes for what went wrong on the way:
   * 4003 when the party did not answer, or refused the hub's token; 4002 when
   * it did not answer in time; 4000 for an answer that cannot be used.
   * @throws TypeError for a call whose answer was read: return its data.
   */
  static forwarded(result: ClientResult<unknown, unknown>): OcpiError {
    if (result.outcome === "unreachable") {
      const late = (result.cause as { name?: unknown } | undefined)?.name === "TimeoutError";
      return late ? new OcpiError(4002, "Timeout on forwarded request") : new OcpiError(4003, "Connection problem: the receiving party is not connected");
    }
    if (result.outcome === "unreadable") return new OcpiError(4000, "The receiving party's answer could not be used");
    if (result.outcome !== "refused") throw new TypeError("OcpiError.forwarded: the call succeeded, so return its data");
    const { httpStatus, ocpiStatus, message } = result;
    if (httpStatus === 401) return new OcpiError(4003, "Connection problem: the receiving party is not connected");
    if (ocpiStatus === undefined || ocpiStatus < 2000 || ocpiStatus > 4999) return new OcpiError(4000, `The receiving party answered HTTP ${httpStatus}`);
    return new OcpiError(ocpiStatus, message ?? "", httpStatus === 404 ? 404 : 200);
  }
}

/** A platform, and the URL that was called there: what its error names. */
export interface Called {
  platformId: string;
  url: string;
}

/**
 * Thrown by the server's own requests to a platform (registering, updating
 * credentials, unregistering, reading a hub's parties): the platform answered
 * with an OCPI error, an HTTP error without one or an object that is not its
 * own, or did not answer at all. A call to a party never throws it: its
 * result says how it went.
 */
export class PlatformError extends OcpikitError {
  override name = "PlatformError";
  readonly platformId: string;
  /**
   * Whether the platform answered. False when it could not be reached or was
   * too slow: nothing is known then of what it did with the request.
   */
  readonly answered: boolean;
  /** The answer's HTTP status. Undefined when there was no answer. */
  readonly httpStatus: number | undefined;
  /** OCPI's status code, when the platform sent an envelope. */
  readonly ocpiStatus: number | undefined;

  /** The message names the host that was called, which says more to a person than the platform's id. */
  constructor(
    called: Called,
    httpStatus: number | undefined,
    ocpiStatus: number | undefined,
    message: string,
    options?: { cause?: unknown; issues?: Issue[] | undefined },
  ) {
    const { platformId, url } = called;
    const did = httpStatus === undefined ? "did not answer" : `answered ${ocpiStatus ?? `HTTP ${httpStatus}`}`;
    super("platform_error", `${new URL(url).host} ${did}: ${message}`, options);
    this.platformId = platformId;
    this.answered = httpStatus !== undefined;
    this.httpStatus = httpStatus;
    this.ocpiStatus = ocpiStatus;
  }
}

/** The error for an object of yours with issues, which was not sent. */
export function invalidObject(object: string, issues: Issue[]): OcpikitError {
  return new OcpikitError("invalid_object", `${object} is not valid: ${issuesText(issues)}`, { issues });
}

/** An answer of a platform, by where it came from and its two statuses. */
export interface Answered extends Called {
  httpStatus: number;
  ocpiStatus: number | undefined;
}

/** The error for an answer that says it worked and does not carry what OCPI has it carry. The platform took the request: only its answer is refused. */
export function wrongAnswer(answered: Answered, message: string, issues?: Issue[]): PlatformError {
  return new PlatformError(answered, answered.httpStatus, answered.ocpiStatus, message, { issues });
}

/** The same for an object with issues in it. */
export function invalidAnswer(answered: Answered, object: string, issues: Issue[]): PlatformError {
  return wrongAnswer(answered, `${object} is not valid: ${issuesText(issues)}`, issues);
}

// The handler interfaces' building blocks.

/** No parameters. */
export type None = Record<never, never>;

/** A handler method: the request, the body when the operation has one (optional when OCPI makes it so), and the answer's data. */
export type Handle<Params, Body, Result, Query = None> = (
  req: OcpiRequest<Params, Query>,
  ...body: [Body] extends [never] ? [] : undefined extends Body ? [body?: Body] : [body: Body]
) => Result | Promise<Result>;

/**
 * What the handler of a PUT or a POST that answers with no data returns:
 * { created: true } when the object is new to you, or nothing (or
 * { created: false }) when it replaces one that you had. The platform is
 * answered HTTP 201 or 200, as OCPI asks. An object, not a word: a word that
 * an async method returns is widened to string where strict is off.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: a handler that returns nothing is a void function, or declares Promise<void>, which undefined would refuse
export type Stored = void | { created: boolean };

/** What notImplemented is. */
export interface NotImplemented {
  readonly notImplemented: true;
}

/**
 * Says that you do not support a method OCPI makes optional, in place of
 * implementing it: { sendReserveNow: notImplemented }. A platform that calls it
 * is told so in OCPI's own words where it has them: a command is answered
 * NOT_SUPPORTED, and charging preferences HTTP 404 with OCPI 2001 (the EVSE
 * cannot use them). Any other method is HTTP 501 with OCPI 2000. A method OCPI
 * requires cannot be notImplemented.
 */
export const notImplemented: NotImplemented = Object.freeze({ notImplemented: true });

/**
 * A handler method OCPI makes optional, always or under a condition. You
 * decide: implement it, or say notImplemented. Leaving it out is an error, so
 * that a method is never missing by accident.
 */
export type OptionalHandle<Params, Body, Result, Query = None> = Handle<Params, Body, Result, Query> | NotImplemented;

/**
 * The commands that go together: a CPO that starts sessions also stops them,
 * and one that takes reservations also cancels them. OCPI has one capability
 * for each pair (REMOTE_START_STOP_CAPABLE, RESERVABLE), though it makes every
 * command optional on its own.
 */
export const PAIRS = [
  ["sendStartSession", "sendStopSession"],
  ["sendReserveNow", "sendCancelReservation"],
] as const;

/** A handler interface with one pair of its methods both implemented or both notImplemented. */
type Both<H, K extends keyof H> = { [P in K]: Exclude<H[P], NotImplemented> } | { [P in K]: NotImplemented };

/** A handler interface with each pair of commands both implemented or both notImplemented. Any other side is as it was. */
export type InPairs<H> =
  H extends Record<(typeof PAIRS)[number][number], unknown> ? H & Both<H, (typeof PAIRS)[0][number]> & Both<H, (typeof PAIRS)[1][number]> : H;

/** The query of every paginated list: OCPI's filters, with offset and limit always set. */
export type PageQuery = {
  date_from?: DateTime | undefined;
  date_to?: DateTime | undefined;
  offset: number;
  limit: number;
};

// The calls, derived from the handler interfaces: a call is
// operation(params, body, options), and has params and a body only when the
// operation does.

/** What any call takes last: all of it optional. */
export interface CallOptions {
  /** The call's X-Correlation-ID: 1 to 255 printable ASCII characters. Without it a call carries the id of the request being served when it is made, or a new one. */
  correlationId?: string | undefined;
  /**
   * Another party for OCPI-to than the one called. For a hub: a party behind it
   * that it does not list, because one it lists is called by its own codes. On
   * any other platform it must be one of its parties.
   */
  toParty?: Pick<Party, "country_code" | "party_id"> | undefined;
  /**
   * Another party for OCPI-from than your identity: for a hub of yours, the
   * party it forwards a request of, one that the platform called reaches
   * through it. The object sent, and the owner in the URL, are that party's.
   * Left out, a call is from your identity, and a hub then also passes on the
   * objects of the hub's clients that this platform may reach (a Broadcast Push).
   */
  fromParty?: Pick<Party, "country_code" | "party_id"> | undefined;
  /** Stops the call, its retries included: it throws the signal's reason. */
  signal?: AbortSignal | undefined;
  /** How long to wait for an answer, in whole milliseconds, in place of the client's timeoutMs. */
  timeoutMs?: number | undefined;
}

/**
 * What a call to a party returns, however it went. outcome says how: valid or
 * invalid when the partner's answer was read, unreadable when an answer came
 * that cannot be used, refused when the partner said no, and unreachable when
 * no answer came. data, and page on a list, are there only when the answer was
 * read: check outcome first, and they are typed.
 */
export type ClientResult<T, P = undefined> =
  | ReadResult<"valid", T, P>
  | ReadResult<"invalid", T, P>
  | UnusedResult<"unreadable">
  | UnusedResult<"refused">
  | UnreachableResult;

/** What a partner's answer says, as a result has it. Your tokens are hidden in each field, should the partner repeat them. */
interface AnswerFields {
  /** What is wrong with the answer: the checks that failed. Empty when outcome is valid or refused. */
  issues: Issue[];
  /** The answer's HTTP status. */
  httpStatus: number;
  /** OCPI's status code, the envelope's status_code. Undefined when the answer is not an OCPI envelope. */
  ocpiStatus: number | undefined;
  /** OCPI's status message, the envelope's status_message, when the partner sent one. */
  message: string | undefined;
  /** The envelope's timestamp, as the partner wrote it. Undefined when it has none, or your middleware answered itself. */
  timestamp: string | undefined;
  /** The answer's HTTP headers. */
  headers: Headers;
}

/** An answer that was read: the partner answered OCPI 1xxx with HTTP 2xx. */
interface ReadResult<Outcome extends "valid" | "invalid", T, P> extends AnswerFields {
  /** valid: every check passed. invalid: some failed, and issues lists them. */
  outcome: Outcome;
  /** The partner's object, or its objects on a page of a list, as they came. Undefined for a push that answers with none. */
  data: T;
  /** On a page of a list: where the page stands in its list. Undefined on any other call. */
  page: P;
}

/** An answer that cannot be used, or that says no. */
interface UnusedResult<Outcome extends "unreadable" | "refused"> extends AnswerFields {
  /** unreadable: the answer cannot be used, and issues says why. refused: HTTP is not 2xx, or OCPI's status is not 1xxx. */
  outcome: Outcome;
  /** Nothing: the answer cannot be used. */
  data: undefined;
  /** Nothing: the answer cannot be used. */
  page: undefined;
}

/** No answer came: the network, TLS, or timeoutMs, after the retries. Nothing is known of what the partner did with the request. */
interface UnreachableResult {
  outcome: "unreachable";
  /** Nothing: no answer came. */
  data: undefined;
  /** Nothing: no answer came. */
  page: undefined;
  /** Always empty: there is no answer to check. */
  issues: Issue[];
  /** Nothing: no answer came. */
  httpStatus: undefined;
  /** Nothing: no answer came. */
  ocpiStatus: undefined;
  /** Why, in words: the host, the request, and what went wrong. */
  message: string;
  /** Nothing: no answer came. */
  timestamp: undefined;
  /** Nothing: no answer came. */
  headers: undefined;
  /** What the network threw. */
  cause: unknown;
}

/** Where a page stands in its list, and what was left out of it. */
export interface ListPage<T> {
  /** Give it to the same call to read the next page. Undefined on the last page. A plain string, so it can be stored. */
  next: string | undefined;
  /** How many objects the whole list has (X-Total-Count), when the platform says so. */
  total: number | undefined;
  /** The most objects the platform puts on a page (X-Limit), when it says so. */
  limit: number | undefined;
  /**
   * The objects left out of data because they are of a company the platform
   * may not speak for, each as it came, with all its issues. They count neither
   * in outcome nor in issues.
   */
  rejected: { item: T; issues: Issue[] }[];
}

/** The URL parameter each PUT reads from its object: the object says its own id, and whose it is. */
export const PUT_IDS = {
  putLocation: "location_id",
  putEvse: "evse_uid",
  putConnector: "connector_id",
  putSession: "session_id",
  putTariff: "tariff_id",
  putToken: "token_uid",
  putBookingLocation: "booking_location_id",
  putCalendar: "calendar_id",
  putBooking: "booking_id",
  putTerminal: "terminal_id",
  putInvoiceReconciliationRecord: "id",
} as const;
type PutIds = typeof PUT_IDS;

/** The owner of an object, in a receiver's URL. */
type Owner = "country_code" | "party_id";

/** The parameters that must be given: optional ones (the ref of a response_url) are the server's to fill. */
type RequiredParams<P> = { [K in keyof P as Record<never, never> extends Pick<P, K> ? never : K]: P[K] };

/** Parameters that may each be left out, or undefined: exactOptionalPropertyTypes tells the two apart. */
type Optional<T> = { [K in keyof T]?: T[K] | undefined };

/** The path parameters of a call, as plain strings. The owner is always the identity the platform is connected to, so its codes may be left out. */
type PathParams<P> = [keyof P] extends [never]
  ? unknown
  : [Exclude<keyof RequiredParams<P>, Owner>] extends [never]
    ? unknown
    : Record<Exclude<keyof RequiredParams<P>, Owner>, string> & Partial<Record<Extract<keyof RequiredParams<P>, Owner>, string>>;

/** The query parameters of a call: those OCPI requires, and the others. */
type QueryParams<Q> = [keyof Q] extends [never] ? unknown : RequiredParams<Q> & Optional<Q>;

/** A call's params: the path's and the query's as one object. A PUT leaves out what its object says. */
type CallParams<K, P, Q> = K extends keyof PutIds ? PathParams<Omit<P, PutIds[K]>> : PathParams<P> & QueryParams<Q>;

/** The params as an argument: none when the call has none, and optional when nothing in them is required. */
type ParamsArgument<T> = unknown extends T ? [] : Record<never, never> extends T ? [params?: T] : [params: T];

/** A list call's params: the filters, or page.next of the page before. Sessions need a date_from on the first page, as OCPI requires. */
type ListParams<Q> = Optional<Q> & { /** The next page: page.next of the one before. */ next?: string | undefined };

/** The params of a list call as an argument: optional, but for listSessions, which needs date_from or next. */
type ListArgument<K, Q> = K extends "listSessions" ? [params: ListParams<Q> & ({ date_from: DateTime } | { next: string })] : [params?: ListParams<Q>];

/** The results of a command or a charging profile request: posted to the response_url the request came with. */
type ResultPost = "postCommandResult" | "postChargingProfileResult";

/** What a call's result has as its data: the object OCPI defines as the answer, or undefined for an operation that answers with none. */
type DataOf<R> = R extends Stored ? undefined : R;

/**
 * One operation as a call, derived from its handler. Its result has the
 * object OCPI defines as the answer as its data. A paginated list reads one
 * page. OCPI leaves two URLs to the platform, and the calls that use them take
 * them first: a stored CDR's (postCdr has it as its data, from the platform's
 * Location header when it sent one, and getCdr takes it), and the response_url
 * a command or a charging profile request came with, which its result is
 * posted to.
 */
type CallOf<K, H> =
  Exclude<H, NotImplemented> extends (req: OcpiRequest<infer P, infer Q>, ...body: infer B) => infer R
    ? Awaited<R> extends Page<infer T>
      ? (...args: [...ListArgument<K, Q>, options?: CallOptions]) => Promise<ClientResult<T[], ListPage<T>>>
      : K extends "getCdr"
        ? (url: string, options?: CallOptions) => Promise<ClientResult<DataOf<Awaited<R>>>>
        : K extends ResultPost
          ? (responseUrl: string, ...args: [...B, options?: CallOptions]) => Promise<ClientResult<DataOf<Awaited<R>>>>
          : (
              ...args: [...ParamsArgument<CallParams<K, P, Q>>, ...B, options?: CallOptions]
            ) => Promise<ClientResult<K extends "postCdr" ? UrlString | undefined : DataOf<Awaited<R>>>>
    : never;

/** One side of a module as calls, or nothing when the module has no such side. */
type SideCalls<M, S> = S extends keyof M ? { [K in keyof M[S]]-?: CallOf<K, M[S][K]> } : unknown;

/** Two sides' calls as one set. A name on both sides (getLocation) is one call, the receiver's: it takes the owner too, and needs none. */
type BothSides<A, B> = { [K in keyof A as K extends keyof B ? never : K]: A[K] } & B;

/**
 * Each module as calls to a party, by operation: { locations: { listLocations, putLocation, ... } }.
 * A call does not name the side: the operation says it, and for the few names
 * on both sides the role of the party called does. Of Hub Client Info there is
 * the hub's list, and the push of a ClientInfo, which only a hub of yours sends.
 */
export type CallsOf<M> = {
  [K in keyof M]: K extends "hubclientinfo"
    ? SideCalls<M[K], "sender"> & Pick<SideCalls<M[K], "receiver">, "putClientInfo" & keyof SideCalls<M[K], "receiver">>
    : BothSides<SideCalls<M[K], "sender">, SideCalls<M[K], "receiver">>;
};

/** The handlers a server serves: any module, any side. */
export type HandlersOf<M> = { [K in keyof M]?: { [S in keyof M[K]]?: InPairs<M[K][S]> } };
