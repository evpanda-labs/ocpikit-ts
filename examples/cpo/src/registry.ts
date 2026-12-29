// The platform registry on SQLite: where ocpikit keeps the eMSPs we are connected
// to, their tokens and their parties. Six methods over two tables.

import type { Party, Platform, PlatformRegistry, Role } from "@evpanda/ocpikit";
import { db, transaction } from "./db.ts";

type Row = Record<string, unknown>;

/** A column that may be empty, as the field it fills: absent, never null. */
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

function platformOf(row: Row | undefined): Platform | undefined {
  if (!row) return undefined;
  return {
    id: String(row.id),
    name: text(row.name),
    identity: { country_code: String(row.identity_country_code), party_id: String(row.identity_party_id) },
    hub: row.hub === 1,
    status: row.status as Platform["status"],
    incomingToken: text(row.incoming_token),
    outgoingToken: text(row.outgoing_token),
    versionsUrl: text(row.versions_url),
    version: text(row.version) as Platform["version"],
    hub_party_id: text(row.hub_party_id),
    endpoints: JSON.parse(String(row.endpoints)),
    last_updated: String(row.last_updated),
  };
}

function partyOf(row: Row): Party {
  return {
    country_code: String(row.country_code),
    party_id: String(row.party_id),
    role: String(row.role) as Role,
    status: row.status as Party["status"],
    business_details: typeof row.business_details === "string" ? JSON.parse(row.business_details) : undefined,
    last_updated: String(row.last_updated),
  };
}

export const registry: PlatformRegistry = {
  getPlatformById: (id) => platformOf(db.prepare("select * from platforms where id = ?").get(id)),

  getPlatformByToken: (incomingToken) => platformOf(db.prepare("select * from platforms where incoming_token = ?").get(incomingToken)),

  // A party that came back is on its old platform too, which is SUSPENDED: only the one it is on now counts.
  getPlatformByParty: ({ country_code, party_id, role }, identity) =>
    platformOf(
      db
        .prepare(
          `select platforms.* from platforms join parties on parties.platform_id = platforms.id
           where parties.country_code = ? and parties.party_id = ? and parties.role = ? and parties.status <> 'SUSPENDED'
             and platforms.identity_country_code = ? and platforms.identity_party_id = ? and platforms.status <> 'SUSPENDED'`,
        )
        .get(country_code, party_id, role, identity.country_code, identity.party_id),
    ),

  // Replaces the row whole: a token that is absent is cleared.
  savePlatform(p) {
    const row = {
      id: p.id,
      name: p.name ?? null,
      identity_country_code: p.identity.country_code,
      identity_party_id: p.identity.party_id,
      hub: p.hub ? 1 : 0,
      status: p.status,
      incoming_token: p.incomingToken ?? null,
      outgoing_token: p.outgoingToken ?? null,
      versions_url: p.versionsUrl ?? null,
      version: p.version ?? null,
      hub_party_id: p.hub_party_id ?? null,
      endpoints: JSON.stringify(p.endpoints),
      last_updated: p.last_updated,
    };
    const columns = Object.keys(row);
    db.prepare(
      `insert into platforms (${columns.join(", ")}) values (${columns.map(() => "?").join(", ")})
       on conflict (id) do update set ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
    ).run(...Object.values(row));
  },

  listParties: (platformId) => db.prepare("select * from parties where platform_id = ? order by country_code, party_id, role").all(platformId).map(partyOf),

  // All of them or none: a handshake saves a platform's parties together.
  saveParties(platformId, parties) {
    const save = db.prepare(
      `insert into parties (platform_id, country_code, party_id, role, status, business_details, last_updated)
       values (?, ?, ?, ?, ?, ?, ?)
       on conflict (platform_id, country_code, party_id, role) do update set
         status = excluded.status, business_details = excluded.business_details, last_updated = excluded.last_updated`,
    );
    transaction(() => {
      for (const p of parties) {
        const details = p.business_details ? JSON.stringify(p.business_details) : null;
        save.run(platformId, p.country_code, p.party_id, p.role, p.status ?? null, details, p.last_updated ?? null);
      }
    });
  },
};

/** The eMSPs we can send to now: each connected party with that role, on a registered platform. */
export function connectedEmsps(): Party[] {
  return db
    .prepare(
      `select parties.* from parties join platforms on platforms.id = parties.platform_id
       where parties.role = 'EMSP' and parties.status = 'CONNECTED' and platforms.status = 'REGISTERED'
       order by parties.country_code, parties.party_id`,
    )
    .all()
    .map(partyOf);
}

/** Every platform, for our own code: ocpikit never needs them all. */
export const listPlatforms = (): Platform[] =>
  db
    .prepare("select * from platforms order by rowid")
    .all()
    .flatMap((row) => platformOf(row) ?? []);
