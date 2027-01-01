// Tokens, receiver side: eMSPs send us the tokens their drivers charge with.
// ocpikit has already checked that the party in the URL is one of the calling
// platform's own, so an eMSP can only write its own tokens.

import { OcpiError } from "@evpanda/ocpikit";
import * as ocpi from "@evpanda/ocpikit/v221";
import { db, fromJson, millis } from "../db.ts";

interface Key {
  country_code: string;
  party_id: string;
  token_uid: string;
}

// A request that names no type is about an RFID token: OCPI's default.
const key = (params: Key, type: ocpi.TokenType = "RFID") => [params.country_code, params.party_id, params.token_uid, type];

function token(params: Key, type?: ocpi.TokenType): ocpi.Token {
  const row = db.prepare("select object from tokens where country_code = ? and party_id = ? and uid = ? and type = ?").get(...key(params, type));
  if (!row) throw OcpiError.notFound();
  return fromJson("Token", row.object);
}

/** Adds a token, or replaces it with one that is as new or newer: two copies can arrive in the wrong order, and a blocked card must stay blocked. */
function save(params: Key, type: ocpi.TokenType | undefined, object: ocpi.Token): void {
  db.prepare(
    `insert into tokens (country_code, party_id, uid, type, last_updated, object) values (?, ?, ?, ?, ?, ?)
     on conflict (country_code, party_id, uid, type) do update set last_updated = excluded.last_updated, object = excluded.object
     where excluded.last_updated >= tokens.last_updated`,
  ).run(...key(params, type), millis(object.last_updated), JSON.stringify(object));
}

export const tokens: ocpi.TokensReceiver = {
  getToken: (req) => token(req.params, req.query.type),
  putToken(req, object) {
    save(req.params, req.query.type, object);
  },
  // A PATCH carries only what changed.
  patchToken(req, patch) {
    save(req.params, req.query.type, ocpi.patch("Token", token(req.params, req.query.type), patch));
  },
};
