// Parties, on both sides. Yours are the identities of the configuration, one
// party for each role, read whenever they are needed and not stored: those
// with the same codes are one company, and a platform keeps only which one it
// is connected to. The other end's are kept in the platform registry, one Party
// each, under one rule: for one identity, a party is on one platform. ocpikit
// checks that before it saves.
import { DateTime } from "../core/types.ts";
import { issuesText } from "../core/validator.ts";
import type { Side } from "../core/versions.ts";
import { validatorFor } from "../core/versions.ts";
import { emit } from "./events.ts";
import type { Context } from "./protocol.ts";
import { codesOf, endpointOf, logWarning, namedByCodes, onlyParty, onSide, partyText, sameParty, sideRoles, withoutTokens } from "./protocol.ts";
import type { Identities, Identity, Party, PartyKey, Platform, Role, VersionNumber } from "./types.ts";
import { OcpiError, OcpikitError, ROLES } from "./types.ts";

/** OCPI's Credentials object, as it is sent and received: it calls the parties roles. */
export interface CredentialsObject {
  token: string;
  url: string;
  /** From OCPI 2.3.0, a hub's own party: country code and party id in one. */
  hub_party_id?: string;
  roles: Party[];
}

/** OCPI's ClientInfo object: a party behind a hub, and its status there. */
export interface ClientInfo extends PartyKey {
  role: Role;
  status: NonNullable<Party["status"]>;
  last_updated: string;
}

/** A party that could not be kept, because another platform has it. */
interface Taken {
  party: Party;
  heldBy: string;
}

/** What a party is known by, and how errors and warnings name it: "IN-ACM CPO". */
export function keyOf(p: PartyKey & { role: string }): string {
  return `${p.country_code}-${p.party_id} ${p.role}`.toUpperCase();
}

/**
 * One of your parties as the configuration gives it, checked: an OCPI
 * CredentialsRole with a name. OCPI 2.3.0 has no role HUB, and names a hub in
 * the hub_party_id of its credentials: there a hub is checked as the rest of a
 * CredentialsRole. where names it in errors.
 */
function checkIdentity(version: VersionNumber, given: unknown, where: string): Party {
  const wrong = (what: string): OcpikitError => new OcpikitError("invalid_identities", `${where} ${what}`);
  if (!isObject(given) || typeof given.role !== "string") {
    throw wrong("needs its role: give one party for each role, { country_code, party_id, role, business_details }");
  }
  const { country_code, party_id, role, business_details } = given as unknown as Party;
  const checked = role === "HUB" && version !== "2.2.1" ? "OTHER" : role;
  const issues = validatorFor(version).validate("CredentialsRole", { role: checked, country_code, party_id, business_details });
  if (issues.length > 0) throw wrong(`is not valid: ${issuesText(issues, "(identity)")}`);
  // OCPI takes an empty name. It is one that was never filled in.
  if (business_details?.name.trim() === "") throw wrong("needs a name: its business_details.name is empty");
  return structuredClone({ ...codesOf({ country_code, party_id }), role, business_details });
}

/** A list of identities, checked: at least one party, none twice in the same role, and a hub in no other role. */
export function checkIdentities(version: VersionNumber, given: unknown, where: string): Party[] {
  if (!Array.isArray(given)) throw new OcpikitError("invalid_identities", `${where} must be a list of parties, or a function that gives one`);
  if (given.length === 0) throw new OcpikitError("invalid_identities", `${where}: give at least one`);
  const parties = given.map((party: unknown, i) => checkIdentity(version, party, `${where}[${i}]`));
  parties.forEach((party, i) => {
    if (parties.slice(0, i).some((p) => keyOf(p) === keyOf(party))) {
      throw new OcpikitError("invalid_identities", `${where}[${i}]: ${keyOf(party)} is listed twice`);
    }
    checkHubAlone(parties.slice(0, i), party, `${where}[${i}]`);
  });
  return parties;
}

/** A hub has the role HUB and no other: the same codes in another role would make one company both, which OCPI's routing cannot tell apart. */
function checkHubAlone(before: readonly Party[], party: Party, where: string): void {
  const other = before.find((p) => sameParty(p, party) && (p.role === "HUB") !== (party.role === "HUB"));
  if (other)
    throw new OcpikitError(
      "invalid_identities",
      `${where}: ${partyText(party)} is a HUB and also ${other.role === "HUB" ? party.role : other.role}: a hub has no other role`,
    );
}

/** Whether a company of yours is a hub: one with the role HUB, which it alone has. */
export function isHub(identity: Pick<Identity, "roles">): boolean {
  return identity.roles.includes("HUB");
}

/**
 * The parties a platform reaches through a hub of yours, as your registry
 * gives them, with any status: Hub Client Info lists them all, as OCPI never
 * deletes a ClientInfo. A party with the role HUB is left out: OCPI 2.3.0 has
 * no such role, and a hub of yours does not connect other hubs. For any other
 * identity none: it speaks for itself alone.
 */
export async function listedClients(ctx: Context, platform: Platform, identity: Identity): Promise<Party[]> {
  if (!isHub(identity)) return [];
  if (!ctx.registry.listConnectedClients) {
    throw new OcpikitError("invalid_config", `config.registry has no listConnectedClients, which a hub needs: ${partyText(identity)} is one`);
  }
  const parties = await ctx.registry.listConnectedClients(platform.id);
  return parties.flatMap((p) => (p.role === "HUB" ? [] : [{ ...p, ...codesOf(p) }]));
}

/** The parties a platform reaches through a hub of yours and may deal with: those of listedClients that are not SUSPENDED. */
export async function connectedClients(ctx: Context, platform: Platform, identity: Identity): Promise<Party[]> {
  return (await listedClients(ctx, platform, identity)).filter(isActive);
}

/**
 * The party of these with a company's codes that is on a module side: in a
 * role OCPI names there, OTHER, or any role where OCPI names none. The first,
 * when the company has several roles there.
 */
export function partyOnSide(parties: readonly Party[], version: VersionNumber, module: string, side: Side | undefined, key: PartyKey): Party | undefined {
  const found = parties.find((p) => sameParty(p, key) && p.role !== "HUB" && onSide([p.role], version, module, side));
  return found && { ...codesOf(found), role: found.role };
}

/**
 * The codes of the identity that is meant: the one given, else the one
 * company the configuration lists, whatever its roles. With several, or a
 * function, there is no default. What your code gives is checked here, for
 * every method that takes an identity.
 */
export function chosenIdentity(identities: Identities, given: PartyKey | undefined): PartyKey {
  if (given !== undefined) {
    if (!namedByCodes(given)) throw new OcpikitError("invalid_param", "an identity is named by { country_code, party_id }");
    return codesOf(given);
  }
  const [only] = Array.isArray(identities) ? identities : [];
  if (only && Array.isArray(identities) && identities.every((p) => sameParty(p, only))) return codesOf(only);
  throw new OcpikitError(
    "missing_identity",
    "say which of your identities this is for, { identity: { country_code, party_id } }: the configuration does not list exactly one company",
  );
}

/** One of your companies by its codes, as the configuration has it now: its parties, one for each role. */
export async function identityOf(ctx: Context, key: PartyKey): Promise<Identity> {
  const listed: unknown = Array.isArray(ctx.identities) ? ctx.identities : await ctx.identities();
  const given = Array.isArray(listed) ? (listed as unknown[]) : [];
  const found = given.flatMap((p, i) => (isObject(p) && sameParty(codesAsText(p as unknown as PartyKey), key) ? [i] : []));
  if (found.length === 0) throw new OcpikitError("unknown_identity", `${partyText(key)} is not one of your identities`);
  const parties = Array.isArray(ctx.identities)
    ? found.map((i) => given[i] as Party)
    : found.map((i) => checkIdentity(ctx.config.ocpiVersion, given[i], `identities()[${i}]`));
  parties.forEach((party, i) => {
    if (parties.slice(0, i).some((p) => p.role === party.role)) {
      throw new OcpikitError("invalid_identities", `identities()[${found[i]}]: ${keyOf(party)} is listed twice`);
    }
    checkHubAlone(parties.slice(0, i), party, `identities()[${found[i]}]`);
  });
  return { ...codesOf(key), roles: parties.map((p) => p.role), parties };
}

/** Whether a function gave an object: a database row and an instance of a class count too. */
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** What a function gave as an identity's codes, as text whatever it is. */
const codesAsText = (key: PartyKey): PartyKey => ({ country_code: String(key.country_code), party_id: String(key.party_id) });

/**
 * The parties a registered platform can act for: those it lists, without the
 * ones it dropped. A hub's are not read: it may act for any party.
 */
export async function theirParties(ctx: Context, platform: Platform): Promise<Party[]> {
  if (platform.hub) return [];
  return activeParties(ctx, platform);
}

/** Every party on a platform that is not gone, a hub's too. */
export async function activeParties(ctx: Context, platform: Platform): Promise<Party[]> {
  return (await ctx.registry.listParties(platform.id)).filter(isActive);
}

/** The party a platform's messages are from or for when none is named: a hub's own, or the only one of a regular platform. */
export function theirParty(platform: Platform, theirs: readonly Party[]): PartyKey | undefined {
  if (!platform.hub) return onlyParty(theirs);
  return platform.hub_party_id ? hubParty(platform.hub_party_id) : undefined;
}

/** A hub_party_id as the two codes in it: NLHUB is NL and HUB. */
const hubParty = (id: string): PartyKey => ({ country_code: id.slice(0, 2), party_id: id.slice(2) });

/** Whether a party of a platform is one behind a hub, not the hub's own. */
function behindHub(platform: Platform, party: PartyKey): boolean {
  return platform.hub && party.country_code + party.party_id !== platform.hub_party_id;
}

/** The other platform that has a party for the same identity, if one does. */
async function heldElsewhere(ctx: Context, { id, identity }: Platform, { country_code, party_id, role }: Party): Promise<string | undefined> {
  const holder = await ctx.registry.getPlatformByParty({ country_code, party_id, role }, identity);
  return holder && holder.id !== id && holder.status !== "SUSPENDED" ? holder.id : undefined;
}

/**
 * The other platform that already has a party this one speaks for, in a role
 * that is on the side of the module it calls from. A hub is known by its own
 * word, so it does not get to act for a company you are connected with directly.
 * On the side of Payments that OCPI names no role for, any role counts.
 */
async function heldByAnother(ctx: Context, platform: Platform, party: PartyKey, module: string, side: Side | undefined): Promise<string | undefined> {
  const named = sideRoles(ctx.config.ocpiVersion, module, side);
  const roles = named.length > 0 ? [...named, "OTHER"] : ROLES;
  const holders = await Promise.all(roles.map((role) => heldElsewhere(ctx, platform, { ...codesOf(party), role: role as Role })));
  return holders.find((id) => id !== undefined);
}

/** The modules whose objects each role OCPI names owns: a CPO and an eMSP both send invoice reconciliation records. */
const EVERY_ROLE_OWNS: ReadonlySet<string> = new Set(["invoicereconciliation"]);

/**
 * Why a party is not one a platform may speak for, or nothing when it is. What
 * a platform pushes and what it lists must be of its own parties, in the role
 * that has such objects: a party of another company with the same codes in
 * another role owns none of them. side is the platform's own side of the
 * module, the one with those objects. Only the first role OCPI names there is
 * that of the usual owner (a CPO has locations; each role has invoice
 * reconciliation records), so a party in another one,
 * such as a national access point, owns them unless a platform of its own has
 * the usual owner. A hub speaks for the parties behind it, but not for one we
 * are connected with another way, nor for us.
 */
export async function notTheirs(
  ctx: Context,
  { platform, identity, theirs }: { platform: Platform; identity: Identity; theirs: readonly Party[] },
  { module, side, called }: { module: string; side: Side | undefined; called: string },
  party: PartyKey,
): Promise<string | undefined> {
  const { ocpiVersion } = ctx.config;
  // A hub of ours has no other role: nobody speaks for its codes, in any role.
  if (isHub(identity) && sameParty(party, identity)) return `${partyText(party)} is the company this platform is connected to`;
  if (platform.hub) {
    if (sameParty(party, identity) && onSide(identity.roles, ocpiVersion, module, side)) {
      return `${partyText(party)} is the company this platform is connected to, not one behind it`;
    }
  } else {
    const roles = sideRoles(ocpiVersion, module, side);
    const owners = theirs.filter((p) => sameParty(p, party) && onSide([p.role], ocpiVersion, module, side));
    if (owners.length === 0) return `${partyText(party)} is not a party of ${called}${roles.length > 0 ? ` with the role ${roles.join(" or ")}` : ""}`;
    if (roles.length === 0 || owners.some((p) => p.role === roles[0] || (EVERY_ROLE_OWNS.has(module) && roles.includes(p.role)))) return undefined;
  }
  const heldBy = await heldByAnother(ctx, platform, party, module, side);
  return heldBy === undefined ? undefined : `${partyText(party)} is already connected another way`;
}

/**
 * What a platform's credentials say of its parties, codes in capitals. It is a
 * hub when they name a hub's own party: the one with the role HUB in OCPI
 * 2.2.1, and hub_party_id in 2.3.0, which has no such role: there it is kept as
 * a party with the role HUB all the same.
 */
export function announced(credentials: CredentialsObject): { hub_party_id?: string; parties: Party[] } {
  const parties: Party[] = credentials.roles.map((r) => ({ ...r, ...codesOf(r) }));
  const named = parties.find((p) => p.role === "HUB");
  if (named) return { hub_party_id: named.country_code + named.party_id, parties };
  const given = String(credentials.hub_party_id ?? "").toUpperCase();
  if (given.length !== 5) return { parties };
  return { hub_party_id: given, parties: [...parties, { ...hubParty(given), role: "HUB" }] };
}

/**
 * Keeps the parties a platform's credentials list, in the registry.
 *
 * A party another platform has cannot be kept. On a regular platform that
 * refuses the whole exchange, and so does a hub's own party: it is returned,
 * and nothing is saved. A party behind a hub is left out and the others stay.
 * With leaveOut, any party is left out: for an update both sides have already
 * made, which cannot be taken back.
 *
 * since is the platform's last_updated before this exchange. A party behind a
 * hub that has the same time came from the credentials and not from Hub Client
 * Info, so it gets the time of these.
 *
 * What a regular platform no longer lists becomes SUSPENDED. A hub's other
 * parties are Hub Client Info's to change; a 2.3.0 hub without that module
 * lists them in its credentials, so there it is as on a regular platform.
 */
export async function keepAnnounced(
  ctx: Context,
  platform: Platform,
  listed: readonly Party[],
  { since, leaveOut = false }: { since: string; leaveOut?: boolean },
): Promise<Taken | undefined> {
  const [ours, rows] = await Promise.all([ourParty(ctx, platform), ctx.registry.listParties(platform.id)]);
  const kept = new Map(rows.map((row) => [keyOf(row), row]));
  const all = [...new Map(listed.map((p) => [keyOf(p), p])).values()];
  // A hub lists us like any other party behind it. Another platform cannot have our party: nothing it sends counts as ours.
  const parties = all.filter((p) => !ours(p));
  if (!platform.hub && parties.length < all.length) {
    const fields = { platformId: platform.id, parties: all.filter(ours).map(keyOf) };
    logWarning("a platform lists a party of ours as its own, which was left out", fields);
  }
  // One lookup at a time: the registry is yours, and how it would take many at once is not known.
  const taken: Taken[] = [];
  for (const party of parties) {
    const heldBy = isActive(kept.get(keyOf(party))) ? undefined : await heldElsewhere(ctx, platform, party);
    if (heldBy !== undefined) taken.push({ party, heldBy });
  }
  const refused = leaveOut ? undefined : taken.find((t) => !behindHub(platform, t.party));
  if (refused) return refused;
  const now = platform.last_updated;
  const saved: Party[] = [];
  const left = new Set(taken.map((t) => t.party));
  parties.forEach((party) => {
    if (left.has(party)) return;
    const row = kept.get(keyOf(party));
    kept.delete(keyOf(party));
    const details = party.business_details ?? row?.business_details;
    const known = platform.hub && isActive(row) && row.last_updated !== since;
    saved.push({
      country_code: party.country_code,
      party_id: party.party_id,
      role: party.role,
      // What Hub Client Info said of a party behind a hub stands.
      status: known ? row.status : "CONNECTED",
      ...(details ? { business_details: details } : {}),
      last_updated: known ? row.last_updated : now,
    });
  });
  if (!platform.hub || (platform.version !== "2.2.1" && !endpointOf(platform, "hubclientinfo", "sender"))) {
    for (const row of kept.values()) if (isActive(row)) saved.push({ ...row, status: "SUSPENDED", last_updated: now });
  }
  if (saved.length > 0) await ctx.registry.saveParties(platform.id, saved);
  reportTaken(ctx, platform, taken);
  return undefined;
}

/** What is being saved for the platforms of an identity of ours, by the identity's codes. */
const saving = new Map<string, Promise<unknown>>();

/**
 * Runs a step that checks and saves parties for an identity of ours after the
 * one before it for the same identity, so that of two requests with one
 * token, or two platforms with one party, at the same moment, one is kept. A
 * step makes no call to a platform: it waits for nothing but the registry.
 * This holds within a process: two processes with one registry can still meet.
 */
export async function oneAtATime<T>(identity: PartyKey, step: () => Promise<T>): Promise<T> {
  const key = `${identity.country_code}-${identity.party_id}`.toUpperCase();
  const mine = (saving.get(key) ?? Promise.resolve()).then(step, step);
  saving.set(key, mine);
  try {
    return await mine;
  } finally {
    if (saving.get(key) === mine) saving.delete(key);
  }
}

/** Whether a party already kept is still there. One that is gone may be on another platform by now. */
export function isActive(row: Party | undefined): row is Party {
  return row !== undefined && row.status !== "SUSPENDED";
}

/** Why a platform is not registered when another has its party, for you: the message names the other platform. */
export function takenError({ party, heldBy }: Taken): OcpikitError {
  return new OcpikitError("party_taken", `${keyOf(party)} is already on platform ${heldBy}: unregister that one first`);
}

/** The same as an answer to the platform, which is not told how else we reach the party. */
export function takenAnswer({ party }: Taken): OcpiError {
  return new OcpiError(2000, `${keyOf(party)} is already connected another way`);
}

/**
 * Keeps what a hub says about the parties behind it. stale says which of the
 * parties already kept should stay as they are. Returns the parties another
 * platform has, which are left out.
 */
export async function keepClientInfos(
  ctx: Context,
  platform: Platform,
  infos: readonly ClientInfo[],
  stale: (row: Party, info: ClientInfo) => boolean,
): Promise<Taken[]> {
  const [ours, rows] = await Promise.all([ourParty(ctx, platform), ctx.registry.listParties(platform.id)]);
  const kept = new Map(rows.map((row) => [keyOf(row), row]));
  const taken: Taken[] = [];
  const saved: Party[] = [];
  // One lookup at a time: the registry is yours, and how it would take many at once is not known.
  for (const info of infos) {
    const party = { ...codesOf(info), role: info.role };
    const row = kept.get(keyOf(party));
    if (ours(party) || (row && stale(row, info))) continue;
    const heldBy = isActive(row) ? undefined : await heldElsewhere(ctx, platform, party);
    if (heldBy !== undefined) {
      taken.push({ party, heldBy });
      continue;
    }
    const details = row?.business_details;
    saved.push({ ...party, status: info.status, ...(details ? { business_details: details } : {}), last_updated: info.last_updated });
  }
  if (saved.length > 0) await ctx.registry.saveParties(platform.id, saved);
  reportTaken(ctx, platform, taken);
  return taken;
}

/**
 * The parties behind a hub that its whole list no longer has: OCPI counts
 * what the list leaves out as no longer valid. listed holds the keys of those
 * it has, and unchanged says whether a row is as it was before the list was
 * read. One that only the hub's latest credentials name is not among them:
 * its Hub Client Info never had it.
 */
export async function unlisted(ctx: Context, platform: Platform, listed: ReadonlySet<string>, unchanged: (row: Party) => boolean): Promise<Party[]> {
  return (await activeParties(ctx, platform)).filter(
    (row) => behindHub(platform, row) && !listed.has(keyOf(row)) && row.last_updated !== platform.last_updated && unchanged(row),
  );
}

/** Whether a party already kept is newer than what a hub says about it now. */
export function newer(row: Party, info: ClientInfo): boolean {
  return row.last_updated !== undefined && DateTime.toDate(row.last_updated) > DateTime.toDate(info.last_updated);
}

/**
 * Whether a hub's push is older than what it said before. What came with its
 * credentials has the time of the exchange, by our clock, so it is never newer.
 */
export function olderPush(platform: Platform): (row: Party, info: ClientInfo) => boolean {
  return (row, info) => row.last_updated !== platform.last_updated && newer(row, info);
}

/** A party behind a hub as the hub may ask for it, by its codes: the one that changed last, when it has several roles. */
export async function clientInfoOf(ctx: Context, platform: Platform, party: PartyKey): Promise<ClientInfo | undefined> {
  const [found] = (await ctx.registry.listParties(platform.id)).filter((p) => p.role !== "HUB" && sameParty(p, party)).sort((a, b) => timeOf(b) - timeOf(a));
  if (!found) return undefined;
  // ocpikit saves both with every party: a registry that lost them gives what OCPI takes for one that is there.
  const { country_code, party_id, role, status = "CONNECTED", last_updated = DateTime.now() } = found;
  return { country_code, party_id, role, status, last_updated };
}

/** When a party kept in the registry last changed, as a number to sort by. */
const timeOf = (p: Party): number => (p.last_updated === undefined ? 0 : DateTime.toDate(p.last_updated).getTime());

/**
 * Ends a platform: SUSPENDED and without its tokens, and its parties SUSPENDED
 * with it. The platform goes first, so its token stops working whatever
 * happens next. A hub's parties keep the hub's time, which its next word about
 * them is compared with.
 */
export async function suspend(ctx: Context, platform: Platform): Promise<void> {
  const last_updated = DateTime.now();
  await ctx.registry.savePlatform({ ...withoutTokens(platform), status: "SUSPENDED", last_updated });
  const active = await activeParties(ctx, platform);
  if (active.length > 0)
    await ctx.registry.saveParties(
      platform.id,
      active.map((p) => ({ ...p, status: "SUSPENDED", last_updated: platform.hub ? p.last_updated : last_updated })),
    );
}

/**
 * Whether a party is our own identity, once a role: a hub may list us among
 * its parties, and we are not at its end. A hub of ours has no other role, so
 * its codes are ours in every role.
 */
async function ourParty(ctx: Context, platform: Platform): Promise<(party: Party) => boolean> {
  const identity = await identityOf(ctx, platform.identity);
  const keys = new Set(identity.roles.map((role) => keyOf({ ...codesOf(identity), role })));
  return (party) => (isHub(identity) && sameParty(party, identity)) || keys.has(keyOf(party));
}

/** Says which parties were left out: one line for all of them, and an event for each. */
function reportTaken(ctx: Context, platform: Platform, taken: readonly Taken[]): void {
  if (taken.length === 0) return;
  logWarning("parties of a platform were left out: each is already on another platform", {
    platformId: platform.id,
    parties: taken.map((t) => `${keyOf(t.party)} on ${t.heldBy}`),
  });
  for (const { party, heldBy } of taken) {
    const { country_code, party_id, role } = party;
    emit(ctx, { type: "party.refused", platformId: platform.id, party: { country_code, party_id }, role, heldBy });
  }
}
