// Sessions, sender side: an eMSP reads the sessions of its own drivers.

import type { OcpiRequest } from "@evpanda/ocpikit";
import { notImplemented, OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { page } from "../db.ts";

/**
 * The eMSP a request comes from. ocpikit reads it from the OCPI-from headers,
 * or takes the platform's only party; a platform with several parties that
 * names none cannot be shown anyone's sessions or CDRs, or send a command.
 */
export function emspOf(req: Pick<OcpiRequest, "fromParty">): NonNullable<OcpiRequest["fromParty"]> {
  if (!req.fromParty) throw OcpiError.invalid("OCPI-from-country-code and OCPI-from-party-id must name the party that asks");
  return req.fromParty;
}

export const sessions: ocpi.SessionsSender = {
  listSessions: (req) => page("sessions", req.query, emspOf(req)),
  // OCPI makes this one optional. An optional method is implemented or set to notImplemented, never left out.
  putChargingPreferences: notImplemented,
};
