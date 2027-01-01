// Tokens, sender side: CPOs read the tokens our drivers charge with, and ask
// us whether one may charge.

import { OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { OWNER } from "../config.ts";
import { find, page, tokenId } from "../db.ts";

export const tokens: ocpi.TokensSender = {
  // req.query holds offset and limit, already capped at maxPageSize, and OCPI's date_from and date_to.
  listTokens: (req) => page("tokens", req.query),

  // Real-time authorisation: a driver holds a token to a charger, and the CPO asks before it starts.
  // OCPI makes this one optional. An optional method is implemented or set to notImplemented, never left out.
  async authorizeToken(req, references) {
    // A request that names no type is about an RFID token: OCPI's default.
    const token = await find("tokens", { ...OWNER, id: tokenId({ uid: req.params.token_uid, type: req.query.type ?? "RFID" }) });
    if (!token) throw OcpiError.notFound(); // not one of ours
    // The location the CPO named is given back when the driver may charge there. This eMSP lets a valid token charge anywhere.
    return { allowed: token.valid ? "ALLOWED" : "BLOCKED", token, location: token.valid ? references : undefined };
  },
};
