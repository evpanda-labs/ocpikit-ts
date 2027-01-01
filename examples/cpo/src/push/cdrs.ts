// CDRs, pushed: the charge detail record goes to the eMSP when the session has
// ended. A CDR is never changed afterwards, and it is what we are paid by: one
// that could not be delivered is sent again until the eMSP has taken it.

import type { ClientResult } from "@evpanda/ocpikit";
import { OcpikitError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { db, fromJson } from "../db.ts";
import { errorText, failed, party } from "../ocpi.ts";

/** How long an undelivered CDR rests before it is sent again. Longer than a push takes, so none is sent twice at once. */
const REST_MS = 60_000;

/** True when the connection or the eMSP was the problem. False when what was sent is: the same CDR would be refused again. */
function worthSendingAgain(result: ClientResult<unknown>): boolean {
  if (result.outcome === "unreachable") return true;
  const { httpStatus, ocpiStatus } = result;
  return httpStatus === 401 || httpStatus === 429 || httpStatus >= 500 || (ocpiStatus ?? 3000) >= 3000;
}

export async function pushCdr(cdr: ocpi.CDR, correlationId?: string): Promise<void> {
  const { country_code, party_id } = cdr.cdr_token;
  // Either one means that the CDR is not sent again: schema.sql keeps both in emsp_url.
  const markDelivered = (url: string) => db.prepare("update cdrs set emsp_url = ? where id = ?").run(url, cdr.id);
  const markRefused = () => markDelivered("");
  let sent: ClientResult<string | undefined>;
  try {
    sent = await party({ country_code, party_id }).cdrs.postCdr(cdr, { correlationId });
  } catch (err) {
    // Not sent: the CDR is not valid, or not ours to send. Sending it again changes nothing.
    if (err instanceof OcpikitError && ["invalid_object", "invalid_param", "foreign_party"].includes(err.code)) markRefused();
    throw err;
  }
  // The eMSP took it, and answers with the URL it keeps its copy at. OCPI leaves that URL to the eMSP, so it is kept with the CDR.
  if (sent.outcome === "valid" || sent.outcome === "invalid") {
    markDelivered(sent.data ?? "");
    return;
  }
  // Refused for good: somebody has to look at it, and sending it again changes nothing.
  if (!worthSendingAgain(sent)) markRefused();
  throw new Error(failed(sent));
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
      console.error(`CDR ${cdr.id} not pushed: ${errorText(err)}`);
    }
  }
}
