// Sessions, pushed: the eMSP that issued the token is sent the session when it
// starts, and again whenever it changes.

import type * as ocpi from "@evpanda/ocpikit/v221";
import { failed, party } from "../ocpi.ts";

export async function pushSession(session: ocpi.Session, correlationId?: string): Promise<void> {
  const { country_code, party_id } = session.cdr_token;
  const why = failed(await party({ country_code, party_id }).sessions.putSession(session, { correlationId }));
  if (why) throw new Error(why);
}
