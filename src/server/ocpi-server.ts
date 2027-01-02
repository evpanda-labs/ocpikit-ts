// The server, made from one configuration object. It answers platforms (fetch)
// and connects them (createInvite, acceptInvite), announcing the identity each
// is connected to.

import { isRecord, UrlString } from "../core/types.ts";
import { BUILT_IN, TABLES } from "../core/versions.ts";
import type { On } from "../shared/events.ts";
import { listening } from "../shared/events.ts";
import type { AfterHandleOf, BeforeHandleOf } from "../shared/hooks.ts";
import type { Authentication, ModulesOf, ServerMiddleware } from "../shared/middleware.ts";
import type { Served, ServerContext, ServerSettings } from "../shared/protocol.ts";
import { buildRoutes, fillPath, logWarning, moduleUrl, RESULT_CALLBACKS } from "../shared/protocol.ts";
import type { OcpiConfig } from "../shared/settings.ts";
import { checkedFunctions, checkedSettings, configError, flag, SHARED_SETTINGS, settingsSchema, sharedContext, whole } from "../shared/settings.ts";
import type { HandlersOf, Invite, InviteOptions, NewInvite, Party, Platform, VersionNumber } from "../shared/types.ts";
import { OcpikitError, PAIRS } from "../shared/types.ts";
import { acceptInvite, createInvite, syncParties, unregister, updateCredentials, warnUnserved } from "./handshake.ts";
import { serve } from "./serve.ts";

/**
 * What createOcpiServer takes: who you are, where platforms are kept, its
 * address, your handlers, and how requests are treated. Only ocpiVersion,
 * identities, registry and baseUrl are required; every other key has a default.
 * timeoutMs, retry and httpsOnly are for the calls a server makes itself: to
 * connect a platform, and to read a hub's parties.
 */
export interface OcpiServerConfig<V extends VersionNumber = VersionNumber> extends OcpiConfig<V> {
  /** The public URL platforms call, for example https://emsp.example.com/ocpi. */
  baseUrl: string;
  /**
   * The module sides this server serves, by module and side:
   * { locations: { receiver: {...} }, tokens: { sender: {...} } }. Both sides
   * of a module, for a company that is on both. A platform sees the sides that
   * the roles of its identity put you on.
   */
  handlers?: HandlersOf<ModulesOf[V]> | undefined;
  /**
   * Who is calling, when the token in the registry is not how you know it. It
   * resolves with the platform's id, or with nothing, which is a 401. It must
   * know an invite's token too, by which a platform registers. Without it the
   * token is looked up with the registry's getPlatformByToken.
   */
  authentication?: Authentication | undefined;
  /** Runs around every request, in this order, after logging and authentication, and before the body is read. */
  middleware?: ServerMiddleware[] | undefined;
  /**
   * Hooks that run before each handler of yours, in this order, once the
   * request has been validated. One throws an OcpiError to refuse the request:
   * the handler is not called. v221.only (or v230.only) limits one to modules or
   * operations.
   */
  beforeHandle?: BeforeHandleOf<ModulesOf[V]>[] | undefined;
  /**
   * Hooks that run after each handler of yours that succeeded, in this order,
   * and before the answer is validated and sent: req.response is the answer,
   * whose data and headers they may change.
   */
  afterHandle?: AfterHandleOf<ModulesOf[V]>[] | undefined;
  /**
   * What happens to a request whose object has issues. true, the default: it is
   * refused with OCPI's 2001. false: your handler gets it, with the issues in
   * req.issues. An object.flagged event says either way. Credentials with
   * issues, and what a hub says of its parties, are always refused.
   */
  blockInvalidRequests?: boolean | undefined;
  /**
   * What happens to a handler's answer that has issues. true, the default: it is
   * not sent, and the request is answered with OCPI's 3000. false: it is sent.
   */
  blockInvalidResponses?: boolean | undefined;
  /** The most items you return on a page of a list: a platform can ask for fewer, and gets this many when it does not say. Default 100. */
  maxPageSize?: number | undefined;
}

/**
 * An OCPI server: it answers platforms (fetch) and connects them
 * (createInvite, acceptInvite), doing the credentials handshake in both
 * directions. Make one with createOcpiServer. Its methods can be taken off
 * it: const { createInvite, acceptInvite } = server.
 */
export interface OcpiServer {
  /** The settings, with every default applied. */
  readonly config: ServerSettings;
  /**
   * Serves one request: a web-standard Request in, a Response out. Use it as is
   * on Bun, Deno, Hono or Next.js, or through toNodeHandler from @evpanda/ocpikit/node.
   */
  fetch(request: Request): Promise<Response>;
  /**
   * An invite for a platform that will start the handshake: our versions URL
   * and a one-time token, only for registration, to send it outside OCPI. The
   * platform is kept as PENDING, with the platformId that comes with them.
   * @throws OcpikitError (missing_identity, unknown_identity, invalid_identities, invalid_param when identity is not
   * { country_code, party_id }).
   * @example
   * const { platformId, versionsUrl, token } = await server.createInvite({ name: "EVgo" });
   */
  createInvite(options?: InviteOptions): Promise<NewInvite>;
  /**
   * Starts the handshake with a platform from its invite: the versions URL and
   * the one-time token it gave you. A hub's parties are read before this
   * resolves. Resolves with the platform, without its tokens. When it fails
   * before the platform was sent your credentials, nothing is kept; after
   * that, the platform is kept as SUSPENDED.
   * @throws OcpikitError (missing_identity, unknown_identity, invalid_identities, invalid_param, no_endpoint, unsafe_url,
   * party_taken when a party of it is on another platform), OcpiError with 3002 when it does not offer this
   * server's version, or PlatformError, which has the issues when its credentials have any.
   */
  acceptInvite(invite: Invite, options?: InviteOptions): Promise<Platform>;
  /**
   * Renews the tokens with a platform, reads its endpoints again, and
   * announces its identity as the configuration gives it now. Resolves with
   * the platform, without its tokens.
   * @throws OcpikitError (unknown_identity, invalid_identities, not_registered, no_endpoint, unsafe_url),
   * OcpiError with 3002 when it no longer offers this server's version, or PlatformError, which has the
   * issues when its credentials have any.
   */
  updateCredentials(platformId: string): Promise<Platform>;
  /**
   * Unregisters a platform: ends its credentials on both sides. The platform
   * and its parties are kept as SUSPENDED, without tokens.
   * @throws OcpikitError (not_registered, unsafe_url) or PlatformError.
   */
  unregister(platformId: string): Promise<void>;
  /**
   * Reads the parties behind a hub from its Hub Client Info, every page, and
   * keeps them in the registry. One the whole list no longer has becomes
   * SUSPENDED. ocpikit does this by itself when a hub registers or updates its
   * credentials, and the hub pushes each change after that; call it when you
   * are not sure the list is right. Resolves with the hub's parties.
   * @throws OcpikitError (unknown_platform, not_registered, version_mismatch, unknown_identity, invalid_identities, unsafe_url,
   * invalid_param when it is not a hub, no_endpoint) or PlatformError.
   */
  syncParties(platformId: string): Promise<Party[]>;
  /**
   * The response_url to put in a command or a charging profile request you
   * send, so the platform's asynchronous result reaches your commands or
   * chargingprofiles sender handler with req.params.ref set to ref.
   * @throws OcpikitError (no_endpoint) when no handler can receive it, or for a ref a URL cannot carry (missing_param, invalid_param).
   */
  responseUrl(module: "commands" | "chargingprofiles", ref: string): UrlString;
  /**
   * Watches what happens on this server: server.on("platform.registered", (e) => ...),
   * or "*" for every event. Returns a function that detaches the listener.
   * Listeners only observe, are not awaited, and never break a request.
   */
  on: On;
}

/** Every key of OcpiServerConfig as a JSON Schema: typed so that a key added there must be added here. */
const SETTINGS: Record<keyof OcpiServerConfig, object> = {
  ...SHARED_SETTINGS,
  baseUrl: { type: "string", format: "http or https URL" },
  handlers: { type: "object" },
  // Checked below.
  authentication: {},
  middleware: { type: "array" },
  beforeHandle: { type: "array" },
  afterHandle: { type: "array" },
  blockInvalidRequests: flag(true),
  blockInvalidResponses: flag(true),
  maxPageSize: whole(1, 100),
};
const checkSettings = settingsSchema<ServerSettings & OcpiServerConfig>(SETTINGS, ["ocpiVersion", "identities", "registry", "baseUrl"]);

/**
 * Makes the OCPI server of your platform from one configuration: who you are,
 * where platforms are kept, its address and your handlers. It serves the
 * Versions and Credentials endpoints and every module you give a handler,
 * checks each request's token, validates what comes in and what goes out, and
 * answers in OCPI's envelope.
 * @throws OcpikitError invalid_config, naming the setting that is missing, unknown or invalid, or the handler that is incomplete.
 * @example
 * const server = createOcpiServer({
 *   ocpiVersion: "2.2.1",
 *   identities: [us],
 *   registry,
 *   baseUrl: "https://emsp.example.com/ocpi",
 *   handlers: { cdrs: { receiver: cdrs } },
 * });
 * createServer(toNodeHandler(server)).listen(8080);
 */
export function createOcpiServer<V extends VersionNumber>(config: OcpiServerConfig<V>): OcpiServer {
  const given = checkedSettings(checkSettings, config);
  const { ocpiVersion, timeoutMs, retry, httpsOnly, maxBodyBytes, blockInvalidRequests, blockInvalidResponses, maxPageSize } = given;
  const { authentication } = config;
  if (authentication !== undefined && typeof authentication !== "function") {
    throw configError("config.authentication must be a function: it can be replaced, and not turned off");
  }
  const settings: ServerSettings = {
    ocpiVersion,
    baseUrl: given.baseUrl.replace(/\/+$/, ""),
    timeoutMs,
    retry,
    httpsOnly,
    maxBodyBytes,
    blockInvalidRequests,
    blockInvalidResponses,
    maxPageSize,
  };
  const served = servedSides(ocpiVersion, config.handlers ?? {});
  for (const h of served) if (!h.builtIn) checkHandler(ocpiVersion, h);
  const ctx: ServerContext = {
    ...sharedContext(config, settings),
    // The calls a server makes itself are logged, and run no code of yours: that is for the client's.
    middleware: [],
    beforeCall: [],
    afterCall: [],
    server: {
      middleware: checkedFunctions("middleware", config.middleware),
      beforeHandle: checkedFunctions("beforeHandle", config.beforeHandle),
      afterHandle: checkedFunctions("afterHandle", config.afterHandle),
      authentication,
    },
    served,
    routes: buildRoutes(settings.baseUrl, ocpiVersion, served),
  };
  warnDependencies(ctx);
  if (Array.isArray(ctx.identities)) warnUnserved(ctx, ctx.identities);
  return {
    config: ctx.config,
    fetch: (request) => serve(ctx, request),
    createInvite: (options) => createInvite(ctx, options),
    acceptInvite: (invite, options) => acceptInvite(ctx, invite, options),
    updateCredentials: (platformId) => updateCredentials(ctx, platformId),
    unregister: (platformId) => unregister(ctx, platformId),
    syncParties: (platformId) => syncParties(ctx, platformId),
    responseUrl(module, ref) {
      if (!served.some((s) => s.module === module && s.side === "sender")) {
        throw new OcpikitError("no_endpoint", `register a ${module} sender handler to receive results`);
      }
      const callback = TABLES[ocpiVersion][module]?.sender?.operations.find((op) => RESULT_CALLBACKS.has(op.name));
      return UrlString.of(`${moduleUrl(ctx, module)}${callback?.path ?? ""}${fillPath("/{ref}", { ref }, "responseUrl")}`);
    },
    on: listening(ctx),
  };
}

/** The handlers as one record per module side. */
function servedSides(version: VersionNumber, handlers: object): Served[] {
  const out: Served[] = [];
  for (const [module, sides] of Object.entries(handlers)) {
    if (BUILT_IN[version][module]) throw configError(`handlers: ${module} is built in, and takes no handler`);
    if (!TABLES[version][module]) throw configError(`handlers: OCPI ${version} has no module ${module}`);
    for (const [side, handler] of Object.entries(sides ?? {})) {
      if (handler === undefined) continue;
      if (side !== "sender" && side !== "receiver") throw configError(`handlers.${module} takes { sender, receiver }, and ${side} is neither`);
      if (!TABLES[version][module]?.[side]) throw configError(`handlers: OCPI ${version} ${module} has no ${side} side`);
      if (module === "hubclientinfo" && side === "sender")
        throw configError("handlers: ocpikit serves the hubclientinfo sender side itself, for a hub, from the registry's listConnectedClients");
      if (typeof handler !== "object" || handler === null) throw configError(`handlers.${module}.${side} must be an object`);
      out.push({ module, side, handler: handler as Record<string, unknown> });
    }
  }
  // A hub pushes its Hub Client Info whether or not you want to see it.
  if (!out.some((h) => h.module === "hubclientinfo" && h.side === "receiver")) {
    out.push({ module: "hubclientinfo", side: "receiver", handler: {}, hubOnly: true, builtIn: true });
  }
  // And a hub of yours lists the parties each platform reaches through it: only a hub's platforms see it.
  out.push({ module: "hubclientinfo", side: "sender", handler: {}, builtIn: true });
  return out;
}

/**
 * A handler must implement every operation the specification requires of its
 * side, and for each one it makes optional, implement it or say
 * notImplemented, the same for both commands of a pair. Which platforms see
 * it, the roles of their identity say.
 */
function checkHandler(version: VersionNumber, h: Served): void {
  const missing = (TABLES[version][h.module]?.[h.side]?.operations ?? []).filter((op) => typeof h.handler[op.name] !== "function");
  const required = missing.filter((op) => !op.need).map((op) => op.name);
  const declined = (method: unknown): boolean => isRecord(method) && method.notImplemented === true;
  const undecided = missing.filter((op) => op.need && !declined(h.handler[op.name])).map((op) => op.name);
  const problems: string[] = [];
  if (required.length > 0) problems.push(`needs ${required.join(", ")}, which the specification requires`);
  if (undecided.length > 0)
    problems.push(`says nothing of ${undecided.join(", ")}, which the specification makes optional: implement each one, or set it to notImplemented`);
  if (problems.length === 0 && h.module === "commands" && h.side === "receiver") {
    for (const pair of PAIRS) {
      const without = pair.filter((name) => declined(h.handler[name]));
      if (without.length === 1)
        problems.push(
          `has ${without[0]} as notImplemented, but not ${pair.find((name) => name !== without[0])}: implement both, or set both to notImplemented`,
        );
    }
  }
  if (problems.length > 0) throw configError(`the OCPI ${version} ${h.module} ${h.side} handler ${problems.join("; and it ")}`);
}

/** Warns once for each module a served side depends on that this server does not serve. */
function warnDependencies(ctx: ServerContext): void {
  const version = ctx.config.ocpiVersion;
  for (const h of ctx.served) {
    for (const dep of TABLES[version][h.module]?.[h.side]?.dependsOn ?? []) {
      if (!ctx.served.some((o) => o.module === dep)) {
        logWarning(`the ${h.module} ${h.side} side depends on the ${dep} module, which this server does not serve`);
      }
    }
  }
}
