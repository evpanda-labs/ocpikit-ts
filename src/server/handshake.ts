// The credentials handshake, both ways: accepting a platform's invite (we
// start, with the token it gave us), a platform registering with our invite
// (they start, with the token from createInvite), updating credentials and
// unregistering. Our identity comes from the configuration each time we
// announce it; the platform's parties are kept from its credentials, and a
// hub's from its Hub Client Info as well.
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { Target } from "../client/calls.ts";
import { checkUrl, listPage, peerOf, send, withoutQuery } from "../client/calls.ts";
import { DateTime, isRecord } from "../core/types.ts";
import { issuesText } from "../core/validator.ts";
import type { OperationRule } from "../core/versions.ts";
import { TABLES, validatorFor } from "../core/versions.ts";
import { emit } from "../shared/events.ts";
import type { OpenLine } from "../shared/middleware.ts";
import { logged } from "../shared/middleware.ts";
import type { ClientInfo, CredentialsObject } from "../shared/parties.ts";
import {
  announced,
  chosenIdentity,
  connectedClients,
  identityOf,
  isHub,
  keepAnnounced,
  keepClientInfos,
  keyOf,
  newer,
  oneAtATime,
  suspend,
  takenAnswer,
  takenError,
  theirParty,
  unlisted,
} from "../shared/parties.ts";
import type { ServerContext } from "../shared/protocol.ts";
import {
  asOneFlow,
  asParty,
  authorization,
  correlationOf,
  endpointOf,
  errorText,
  hideTokens,
  inList,
  issuesByItem,
  logWarning,
  MAX_PAGES,
  onSide,
  partyText,
  readEnvelope,
  refusedBy,
  registered,
  succeeded,
  tokenHider,
  valueHidden,
  versionsUrl,
  withoutTokens,
} from "../shared/protocol.ts";
import type { Answered, Endpoint, Identity, Invite, InviteOptions, NewInvite, Party, Platform } from "../shared/types.ts";
import { invalidAnswer, OcpiError, OcpikitError, PlatformError, wrongAnswer } from "../shared/types.ts";

/**
 * Our Credentials object for a platform, as OCPI sends it: one role for each
 * party of the identity, with its own business details. A hub has the role
 * HUB in OCPI 2.2.1. OCPI 2.3.0 has no such role: there a hub gives its codes
 * as hub_party_id, and its roles are the parties the platform reaches through
 * it, those the registry has the business details of. Its roles must not be
 * empty, so a hub that reaches nobody yet gives itself, as OTHER.
 */
export async function credentialsObject(ctx: ServerContext, identity: Identity, platform: Platform, token = ""): Promise<CredentialsObject> {
  const rolesOf = (parties: readonly Party[]) =>
    parties.map(({ country_code, party_id, role, business_details }) => ({ role, business_details, party_id, country_code }));
  const url = versionsUrl(ctx);
  const [hub] = identity.parties;
  if (!hub || !isHub(identity) || ctx.config.ocpiVersion === "2.2.1") return { token, url, roles: rolesOf(identity.parties) };
  const reached = (await connectedClients(ctx, platform, identity)).filter((p) => p.business_details !== undefined && p.role !== "HUB");
  const roles = rolesOf(reached.length > 0 ? reached : [{ ...hub, role: "OTHER" }]);
  return { token, url, hub_party_id: identity.country_code + identity.party_id, roles };
}

/** Logs each role of these parties of yours that no handler serves: a platform would be told of it, and find nothing there. */
export function warnUnserved(ctx: ServerContext, parties: readonly Party[]): void {
  for (const role of new Set(parties.map((party) => party.role))) {
    // A hub is on every side but its own Hub Client Info, which ocpikit serves.
    if (ctx.served.some((s) => !s.builtIn && (role === "HUB" || onSide([role], ctx.config.ocpiVersion, s.module, s.side)))) continue;
    const having = parties.filter((party) => party.role === role).map(partyText);
    logWarning(`no handler serves the ${role} role of ${having.join(", ")}`);
  }
}

/** Our identity for a platform, about to be announced to it. A list has been looked at when the server was made. */
async function announcing(ctx: ServerContext, platform: Platform): Promise<Identity> {
  const ours = await identityOf(ctx, platform.identity);
  if (!Array.isArray(ctx.identities)) warnUnserved(ctx, ours.parties);
  return ours;
}

/**
 * Creates an invite for a platform that will start the handshake: a one-time
 * token and our versions URL. The platform is PENDING until it registers, so
 * the token does nothing else.
 */
export async function createInvite(ctx: ServerContext, options: InviteOptions = {}): Promise<NewInvite> {
  const platform = await invited(ctx, options);
  const token = randomUUID();
  await ctx.registry.savePlatform({ ...platform, incomingToken: token });
  emit(ctx, { type: "platform.invited", platformId: platform.id });
  return { platformId: platform.id, versionsUrl: versionsUrl(ctx), token };
}

/** Starts the handshake with a platform from its invite: its versions URL and the one-time token it gave you. */
export async function acceptInvite(ctx: ServerContext, invite: Invite, options: InviteOptions = {}): Promise<Platform> {
  const { versionsUrl, token } = invite ?? {};
  if ([versionsUrl, token].some((said) => typeof said !== "string" || said === "") || !URL.canParse(versionsUrl)) {
    throw new OcpikitError("invalid_param", "an invite is { versionsUrl, token }: the platform's versions URL, and the token it gave you");
  }
  const platform = await invited(ctx, options);
  return reported(ctx, platform.id, "platform.registered", () =>
    sendCredentials(ctx, "POST", { ...platform, versionsUrl, outgoingToken: token }, versionsUrl, token),
  );
}

/** A platform before its handshake, with a new id, for one identity of ours. */
async function invited(ctx: ServerContext, options: InviteOptions | undefined): Promise<Platform> {
  const { name, identity } = options ?? {};
  const { country_code, party_id } = await identityOf(ctx, chosenIdentity(ctx.identities, identity));
  return {
    id: randomUUID(),
    ...(name === undefined ? {} : { name }),
    identity: { country_code, party_id },
    hub: false,
    status: "PENDING",
    endpoints: [],
    last_updated: DateTime.now(),
  };
}

/** Renews the tokens with a registered platform, reads its versions and endpoints again, and announces our identity as it is now. */
export async function updateCredentials(ctx: ServerContext, id: string): Promise<Platform> {
  const platform = await ctx.registry.getPlatformById(id);
  const { versionsUrl: url, outgoingToken: token } = platform ?? {};
  if (!registered(platform) || !url || !token) throw new OcpikitError("not_registered", `platform ${id} is not registered`);
  return reported(ctx, id, "platform.updated", () => sendCredentials(ctx, "PUT", platform, url, token));
}

/**
 * The exchange we start, to register (POST) or to update (PUT): read the
 * platform's versions and endpoints, with the invite's token or the one we
 * call it with, send our credentials with a new token,
 * and keep theirs, with its parties. The new token is saved first, because the
 * platform calls back with it while answering; during a registration it is
 * PENDING, so the token only registers. A registration that fails leaves the
 * platform SUSPENDED, and an update that fails leaves it as it was before, but
 * for the tokens when the platform had already answered with a new one.
 * What the platform itself did while an update ran stands: it may have ended
 * the connection, or renewed the tokens on its side.
 */
async function sendCredentials(ctx: ServerContext, method: "POST" | "PUT", given: Platform, remoteUrl: string, versionsToken: string): Promise<Platform> {
  const version = ctx.config.ocpiVersion;
  const ours = await announcing(ctx, given);
  const endpoints = await discover(ctx, given, remoteUrl, versionsToken);
  const credentialsUrl = endpoints.find((e) => e.identifier === "credentials")?.url;
  if (!credentialsUrl) throw new OcpikitError("no_endpoint", `platform ${given.id} lists no credentials endpoint for OCPI ${version}`);
  const ended = (): OcpikitError => new OcpikitError("not_registered", `platform ${given.id} ended the connection while its credentials were being updated`);
  const platform = method === "POST" ? given : await ctx.registry.getPlatformById(given.id);
  const remoteToken = platform?.outgoingToken;
  if (!platform || !remoteToken || (method === "PUT" && !registered(platform))) throw ended();
  await checkUrl(ctx, credentialsUrl, remoteToken);
  const incomingToken = randomUUID();
  await ctx.registry.savePlatform({ ...platform, incomingToken, last_updated: DateTime.now() });
  let theirToken: string | undefined;
  try {
    const sent = await credentialsObject(ctx, ours, platform, incomingToken);
    const { data, from } = await request(ctx, platform, method, credentialsUrl, remoteToken, sent);
    const answer = data as CredentialsObject;
    const found = validatorFor(version).validate("Credentials", answer);
    if (isRecord(answer) && !found.some((i) => i.path === "token")) theirToken = answer.token;
    // A value can repeat a token: the one we called with, the one we just gave, or theirs.
    const tokens = [remoteToken, incomingToken, theirToken];
    const hide = tokenHider(...tokens);
    const issues = found.map((issue) => valueHidden(issue, hide, tokens));
    if (issues.length > 0) throw invalidAnswer(from, "Credentials", issues);
    // Checked and saved after a registration with ours that announces the same party, or before it.
    const done = await oneAtATime(platform.identity, async () => {
      if ((await ctx.registry.getPlatformById(platform.id))?.status === "SUSPENDED") throw ended();
      const { done, parties } = exchanged(ctx, platform, answer, endpoints, incomingToken);
      // By now the platform has made an update on its side, and it cannot be taken back: a party we cannot keep is left out.
      const taken = await keepAnnounced(ctx, done, parties, { since: platform.last_updated, leaveOut: method === "PUT" });
      if (taken) throw takenError(taken);
      await ctx.registry.savePlatform(done);
      return done;
    });
    warnOfLateHub(done);
    return done;
  } catch (err) {
    if (method === "POST" && theirToken !== undefined) {
      // The platform has us registered, and we cannot have it: tell it so, or it could not invite us again.
      await request(ctx, { id: platform.id, incomingToken }, "DELETE", credentialsUrl, theirToken).catch((failure: unknown) =>
        logWarning("a platform that could not be registered still has your party registered", { platformId: platform.id, error: errorText(failure) }),
      );
    }
    if ((await ctx.registry.getPlatformById(platform.id))?.incomingToken === incomingToken) {
      // An answer with a token was an update: both tokens changed on the platform's side, whatever else was wrong with it.
      const kept = theirToken === undefined ? platform : { ...platform, incomingToken, outgoingToken: theirToken };
      await (method === "POST" ? suspend(ctx, platform) : ctx.registry.savePlatform(kept));
    }
    throw err;
  }
}

/** The platform once credentials are exchanged, and the parties it announced. Whether it is a hub is settled when it registers, for good. */
function exchanged(
  ctx: ServerContext,
  platform: Platform,
  theirs: CredentialsObject,
  endpoints: Endpoint[],
  incomingToken: string,
): { done: Platform; parties: Party[] } {
  const { hub_party_id, parties } = announced(theirs);
  const { id, name, identity } = platform;
  const done: Platform = {
    id,
    ...(name === undefined || name === null ? {} : { name }),
    identity,
    hub: registered(platform) ? platform.hub : hub_party_id !== undefined,
    status: "REGISTERED",
    incomingToken,
    outgoingToken: theirs.token,
    versionsUrl: theirs.url,
    version: ctx.config.ocpiVersion,
    ...(hub_party_id ? { hub_party_id } : {}),
    endpoints,
    last_updated: DateTime.now(),
  };
  return { done, parties };
}

/**
 * Runs a handshake we start as one flow, so its calls share a correlation
 * id, emitting its event when it succeeds and handshake.failed when it does not.
 */
async function reported(ctx: ServerContext, id: string, type: "platform.registered" | "platform.updated", run: () => Promise<Platform>): Promise<Platform> {
  try {
    const platform = await asOneFlow(async () => {
      const done = await run();
      if (tellsItsParties(done)) await syncParties(ctx, id).catch((err: unknown) => warnOfSync(id, err));
      return done;
    });
    emit(ctx, { type, platformId: id, version: platform.version, direction: "outgoing" });
    return withoutTokens(platform);
  } catch (err) {
    emit(ctx, { type: "handshake.failed", platformId: id, error: errorText(err) });
    throw err;
  }
}

/** Unregisters a platform: ends its credentials on both sides. The platform and its parties stay, SUSPENDED. */
export async function unregister(ctx: ServerContext, id: string): Promise<void> {
  const platform = await ctx.registry.getPlatformById(id);
  if (!registered(platform) || !platform.outgoingToken) throw new OcpikitError("not_registered", `platform ${id} is not registered`);
  const credentialsUrl = platform.endpoints.find((e) => e.identifier === "credentials")?.url;
  if (credentialsUrl) {
    try {
      await request(ctx, platform, "DELETE", credentialsUrl, platform.outgoingToken);
    } catch (err) {
      // A platform that no longer knows our token (401), or us as registered (405), has ended it already.
      if (!(err instanceof PlatformError && (err.httpStatus === 401 || err.httpStatus === 405))) throw err;
    }
  }
  await suspend(ctx, platform);
  emit(ctx, { type: "platform.unregistered", platformId: id, version: platform.version, direction: "outgoing" });
}

// A hub's parties. OCPI has a hub tell them with Hub Client Info: the whole
// list when we ask, and each change as it happens (serve.ts receives those).
// The module is optional: without it, the registry has the parties the hub's
// credentials list, and a call can still name any other.

/** Whether a platform is a hub that lists its parties. */
function tellsItsParties(platform: Platform): boolean {
  return platform.hub && endpointOf(platform, "hubclientinfo", "sender") !== undefined;
}

/**
 * Reads every party behind a hub and keeps them. One the list no longer has
 * becomes SUSPENDED, but only when the whole list was read: a list cut short
 * says nothing of the parties it did not get to.
 */
export async function syncParties(ctx: ServerContext, id: string): Promise<Party[]> {
  const platform = await ctx.registry.getPlatformById(id);
  if (!platform) throw new OcpikitError("unknown_platform", `no platform ${id}`);
  const peer = await peerOf(ctx, platform);
  if (!platform.hub) throw new OcpikitError("invalid_param", `platform ${id} is not a hub: its parties are those of its credentials`);
  const list: Target = {
    module: "hubclientinfo",
    side: "sender",
    // Both versions have it.
    op: TABLES[ctx.config.ocpiVersion].hubclientinfo?.sender?.operations.find((o) => o.paginated) as OperationRule,
    from: asParty(peer.identity, ctx.config.ocpiVersion, "hubclientinfo", "receiver"),
    // A hub's own party, which its list of parties does not decide.
    party: theirParty(platform, []),
    options: { correlationId: correlationOf() },
  };
  // The list is how things are now, whatever we have, unless the hub pushed something newer while we were reading it.
  const known = new Map((await ctx.registry.listParties(id)).map((p) => [keyOf(p), p.last_updated]));
  const pushed = (row: Party, info: ClientInfo): boolean => known.get(keyOf(row)) !== row.last_updated && newer(row, info);
  const listed = new Set<string>();
  let pages = 0;
  let read = 0;
  let total: number | undefined;
  let whole = true;
  let next: string | undefined;
  let more: boolean;
  do {
    pages += 1;
    // Each entry was validated as it was read. None is refused for its owner: Hub Client Info is the hub's own.
    const { items, issues: found, page } = await listPage(ctx, peer, list, { next });
    const sent = items as ClientInfo[];
    const byItem = issuesByItem(found);
    const infos = sent.filter((item, i) => {
      const issues = byItem.get(i) ?? [];
      // An entry whose party cannot be told: the list says less than it holds.
      if (issues.some((issue) => !["status", "last_updated"].includes(issue.path))) whole = false;
      else listed.add(keyOf(item));
      return issues.length === 0;
    });
    // One warning for the page, with the first few: a page can hold thousands.
    if (infos.length < sent.length) {
      const left = sent.length - infos.length;
      logWarning(left === 1 ? "1 of a hub's parties was left out: it has issues" : `${left} of a hub's parties were left out: they have issues`, {
        platformId: id,
        issues: issuesText(found.slice(0, 10).flatMap((issue) => inList(issue.item ?? 0, [issue]))),
      });
    }
    await oneAtATime(platform.identity, () => keepClientInfos(ctx, platform, infos, pushed));
    for (const info of infos) known.set(keyOf(info), info.last_updated);
    read += sent.length;
    total = page.total;
    next = page.next;
    more = next !== undefined && pages < MAX_PAGES;
    // Too many pages, and an empty last page, are no end of a list.
    if (next === undefined ? sent.length === 0 : !more) whole = false;
  } while (more);
  const gone = await unlisted(ctx, platform, listed, (row) => known.get(keyOf(row)) === row.last_updated);
  if (gone.length > 0) {
    if (whole && read >= (total ?? 0)) {
      // The hub's time stays, so whatever it says of them next counts.
      await ctx.registry.saveParties(
        id,
        gone.map((row) => ({ ...row, status: "SUSPENDED" })),
      );
    } else {
      logWarning("a hub's list was not complete, so the parties it does not have stay as they were", { platformId: id, parties: gone.map(keyOf) });
    }
  }
  return ctx.registry.listParties(id);
}

/**
 * Reads the parties of a hub that registered with us, once it can let us in:
 * it knows our new token only when it has our answer, so this waits, and tries
 * again as a GET is tried again.
 */
function syncAfterAnswer(ctx: ServerContext, id: string): void {
  const { attempts, delayMs } = ctx.config.retry;
  void (async () => {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      // Not a reason for the process to stay: a server that is stopped does not wait for it.
      await wait(delayMs, undefined, { ref: false });
      try {
        await syncParties(ctx, id);
        return;
      } catch (err) {
        if (attempt === attempts) warnOfSync(id, err);
      }
    }
  })();
}

function warnOfSync(id: string, err: unknown): void {
  logWarning("a hub's parties could not be read", { platformId: id, error: errorText(err), fix: "call syncParties" });
}

/**
 * The server side: a platform POSTs (registering with our invite), PUTs or
 * DELETEs its credentials. We answer with our identity as it is now, the one
 * read for the request, and a new token.
 */
export async function acceptCredentials(ctx: ServerContext, operation: string, platform: Platform, ours: Identity, body: unknown): Promise<unknown> {
  const version = ctx.config.ocpiVersion;
  const isRegistered = registered(platform);
  const about = { platformId: platform.id, version };
  // A PUT or DELETE from a platform that is not registered, or a POST from one that is, never comes this far: serve.ts answers it 405.
  if (operation === "deleteCredentials") {
    await suspend(ctx, platform);
    emit(ctx, { type: "platform.unregistered", ...about, direction: "incoming" });
    return undefined;
  }
  const answer = body as CredentialsObject;
  // Our identity was read for the request: a list was looked at when the server was made.
  if (!Array.isArray(ctx.identities)) warnUnserved(ctx, ours.parties);
  let endpoints: Endpoint[];
  try {
    // The platform waits for our answer meanwhile, so what went wrong must reach it before it gives up.
    endpoints = await discover(ctx, platform, answer.url, answer.token, AbortSignal.timeout(Math.ceil(ctx.config.timeoutMs / 2)));
    if (!endpoints.some((e) => e.identifier === "credentials")) throw new OcpiError(3003, `Your version details for ${version} list no credentials endpoint`);
  } catch (err) {
    // The detail stays here: what the platform's URL answered is never sent back to it.
    const detail = errorText(err);
    logWarning("a platform's credentials could not be used", { platformId: platform.id, error: detail });
    emit(ctx, { type: "handshake.failed", ...about, error: detail });
    if (err instanceof OcpiError && err.ocpiStatus === 3002) throw new OcpiError(3002, `No common version: this server speaks ${version}`);
    if (err instanceof OcpiError) throw err;
    throw new OcpiError(3001, "Unable to use the client's API: its versions or version details could not be read");
  }
  const { done, parties } = exchanged(ctx, platform, answer, endpoints, randomUUID());
  // Our answer is made before anything is saved: a hub's reads its clients, and if that fails, the platform stays as it was.
  const ourCredentials = await credentialsObject(ctx, ours, done, done.incomingToken);
  await oneAtATime(platform.identity, async () => {
    // Reading the platform's versions takes a while, so a platform that gave up
    // waiting may have sent its credentials again and been answered meanwhile.
    // That answer holds the token it uses: this request must not replace it.
    if ((await ctx.registry.getPlatformById(platform.id))?.incomingToken !== platform.incomingToken) {
      emit(ctx, { type: "handshake.failed", ...about, error: "a later credentials request replaced this one" });
      throw new OcpiError(2000, "A later credentials request replaced this one");
    }
    const taken = await keepAnnounced(ctx, done, parties, { since: platform.last_updated });
    if (taken) {
      const { message } = takenError(taken);
      logWarning("a platform's credentials were refused", { platformId: platform.id, error: message });
      emit(ctx, { type: "handshake.failed", ...about, error: message });
      throw takenAnswer(taken);
    }
    await ctx.registry.savePlatform(done);
  });
  warnOfLateHub(done);
  emit(ctx, { type: isRegistered ? "platform.updated" : "platform.registered", ...about, direction: "incoming" });
  if (tellsItsParties(done)) syncAfterAnswer(ctx, platform.id);
  return ourCredentials;
}

/** Reads a platform's versions, and its endpoints in the version this server speaks. */
async function discover(ctx: ServerContext, platform: Platform, versionsUrl: string, token: string, signal?: AbortSignal): Promise<Endpoint[]> {
  const { data: list, from } = await request(ctx, platform, "GET", versionsUrl, token, undefined, signal);
  if (!Array.isArray(list)) throw wrongAnswer(from, "the versions answer carries no list");
  const offered = new Map(list.flatMap((v: unknown) => (isRecord(v) && typeof v.url === "string" ? [[String(v.version), v.url]] : [])));
  const url = offered.get(ctx.config.ocpiVersion);
  if (url === undefined) {
    // What they offer is their text, and can repeat a token: hidden, and no more than a few.
    const offers = [...offered.keys()].slice(0, 10).map((v) => hideTokens(v, token, platform.incomingToken).slice(0, 40));
    throw new OcpiError(3002, `No common version: this server speaks ${ctx.config.ocpiVersion}, they offer ${offers.join(", ") || "none"}`);
  }
  if (!URL.canParse(url)) throw wrongAnswer(from, `the versions answer has no full URL for ${ctx.config.ocpiVersion}`);
  const { data: details, from: answered } = await request(ctx, platform, "GET", url, token, undefined, signal);
  if (!isRecord(details) || !Array.isArray(details.endpoints)) throw wrongAnswer(answered, "the version details carry no endpoints");
  return details.endpoints.map((e: unknown): Endpoint => {
    const { identifier, role, url: at } = isRecord(e) ? e : {};
    // A module of its own is a platform's to add, so any identifier will do. The role of a credentials endpoint means nothing.
    const side = identifier === "credentials" ? "SENDER" : role;
    if (typeof identifier === "string" && (side === "SENDER" || side === "RECEIVER") && typeof at === "string" && URL.canParse(at)) {
      return { identifier, role: side, url: at };
    }
    const which = typeof identifier === "string" ? ` (${hideTokens(identifier, token, platform.incomingToken)})` : "";
    throw wrongAnswer(answered, `the version details have an endpoint${which} without an identifier, a role or a full URL`);
  });
}

/**
 * A configuration request (versions, credentials): no routing headers. Any
 * answer but a success is thrown as the platform's error. The token is the one
 * it carries; it is hidden where the URL or the platform's message is told, as
 * is the token the platform calls us with, and the one in the body.
 */
async function request(
  ctx: ServerContext,
  { id: platformId, incomingToken }: Pick<Platform, "id" | "incomingToken">,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  token: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<{ data: unknown; from: Answered }> {
  await checkUrl(ctx, url, token, incomingToken);
  const hide = tokenHider(token, incomingToken, isRecord(body) ? String(body.token) : undefined);
  const requestId = randomUUID();
  const correlationId = correlationOf();
  const headers = new Headers({ Authorization: authorization(token), "X-Request-ID": requestId, "X-Correlation-ID": correlationId });
  const text = body === undefined ? "" : JSON.stringify(body);
  if (text) headers.set("Content-Type", "application/json");
  const line: OpenLine = { direction: "outgoing", method, url: hide(withoutQuery(url)), platformId, requestId, correlationId };
  const res = await logged(
    ctx.logging,
    line,
    () => send(ctx, platformId, { method, url, headers, body: text, hide, options: { signal } }),
    (r) => r.status,
  );
  const { code, message, data } = readEnvelope(res.body);
  const from = { platformId, url, httpStatus: res.status, ocpiStatus: code };
  if (succeeded(res.status, code)) return { data, from };
  throw refusedBy(from, message && hide(message));
}

/**
 * A platform is a hub or not from its registration on, so one that says so
 * only in an update may act only for the parties it lists. Its requests for
 * other parties are refused: say why.
 */
function warnOfLateHub(platform: Platform): void {
  if (platform.hub_party_id && !platform.hub) {
    logWarning("a platform that registered as an ordinary one now says it is a hub: what it routes for other parties will be refused", {
      platformId: platform.id,
      fix: "unregister it and connect it again",
    });
  }
}
