// CDRs, pushed: the charge detail record goes to the eMSP when the session has
// ended. A CDR is never changed afterwards, and it is what we are paid by: one
// that could not be delivered is sent again until the eMSP has taken it.

import type { v221 } from "@evpanda/ocpikit";
import { OcpikitError, PlatformError } from "@evpanda/ocpikit";
import { db, fromJson } from "../db.ts";
import { party } from "../ocpi.ts";

/** How long an undelivered CDR rests before it is sent again. Longer than a push takes, so none is sent twice at once. */
const REST_MS = 60_000;

/** True when the connection or the eMSP was the problem. False when what was sent is: the same CDR would be refused again. */
function worthSendingAgain(err: unknown): boolean {
  if (err instanceof PlatformError) {
    const { answered, httpStatus = 0, ocpiStatus } = err;
    return !answered || httpStatus === 401 || httpStatus === 429 || httpStatus >= 500 || (ocpiStatus ?? 3000) >= 3000;
  }
  return !(err instanceof OcpikitError) || !["invalid_object", "invalid_param", "foreign_party"].includes(err.code);
}

export async function pushCdr(cdr: v221.CDR, correlationId?: string): Promise<void> {
  const { country_code, party_id } = cdr.cdr_token;
  const done = (url: string) => db.prepare("update cdrs set emsp_url = ? where id = ?").run(url, cdr.id);
  let url: string | undefined;
  try {
    url = await party({ country_code, party_id }).cdrs.postCdr(cdr, { correlationId });
  } catch (err) {
    // Refused for good: somebody has to look at it, and sending it again changes nothing.
    if (!worthSendingAgain(err)) done("");
    throw err;
  }
  // The eMSP answers with the URL it keeps its copy at. OCPI leaves that URL to the eMSP, so it is kept with the CDR.
  done(url ?? "");
}

/** Sends the CDRs a connected eMSP has not taken yet, oldest first. Called every minute by main.ts. */
export async function pushUndelivered(): Promise<void> {
  const rows = db
    .prepare(
      `select object from cdrs where emsp_url is null and last_updated < ? and exists (
         select 1 from parties where role = 'EMSP' and status = 'CONNECTED' and country_code = cdrs.country_code and party_id = cdrs.party_id
       ) order by rowid`,
    )
    .all(Date.now() - REST_MS);
  for (const row of rows) {
    const cdr = fromJson("CDR", row.object);
    try {
      await pushCdr(cdr);
      console.log(`CDR ${cdr.id} is delivered`);
    } catch (err) {
      console.error(`CDR ${cdr.id} not pushed: ${err instanceof Error ? err.message : err}`);
    }
  }
}
