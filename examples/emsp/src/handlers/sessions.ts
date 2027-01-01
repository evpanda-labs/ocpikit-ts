// Sessions, receiver side: a CPO sends us the session of one of our drivers
// when it starts, and again whenever it changes.

import { OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { change, find, save } from "../db.ts";
import { patched } from "./locations.ts";

async function session(params: { country_code: string; party_id: string; session_id: string }): Promise<ocpi.Session> {
  const found = await find("sessions", { ...params, id: params.session_id });
  if (!found) throw OcpiError.notFound();
  return found;
}

export const sessions: ocpi.SessionsReceiver = {
  getSession: (req) => session(req.params),
  putSession: (_req, object) => save("sessions", object),
  async patchSession(req, fields) {
    // OCPI's rule for a session, which ocpi.patch knows: the charging periods of a PATCH are added to those it has, and every other field replaces.
    const changed = await change("sessions", { ...req.params, id: req.params.session_id }, (current) => patched("Session", current, fields));
    if (!changed) throw OcpiError.notFound();
  },
};
