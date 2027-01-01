// Commands, sent: we ask a CPO to start or stop a session for one of our
// drivers. The CPO answers at once whether it takes the command; the charger's
// result follows at the response_url, in handlers/commands.ts.

import { randomUUID } from "node:crypto";
import type { ClientResult, Party, v221 } from "@evpanda/ocpikit";
import { CiString } from "@evpanda/ocpikit";
import { US } from "../config.ts";
import { failed, party, responseUrl } from "../ocpi.ts";
import { registry } from "../registry.ts";
import { type Sent, sent } from "../sent-commands.ts";

/** Asks the CPO of a location to start a session for a token of ours. */
export function startSession(location: v221.Location, evseUid: CiString | undefined, token: v221.Token): Promise<Sent> {
  // The command's id goes along as the authorization_reference. The CPO puts it on the session it starts: that is how we know which session is this command's.
  return send("START_SESSION", location, (commands, id, response_url) =>
    commands.sendStartSession({ response_url, token, location_id: location.id, evse_uid: evseUid, authorization_reference: CiString.of(id) }),
  );
}

/** Asks the CPO of a session to stop it. */
export function stopSession(session: v221.Session): Promise<Sent> {
  return send("STOP_SESSION", session, (commands, _id, response_url) => commands.sendStopSession({ response_url, session_id: session.id }));
}

/** Sends a command to the CPO that owns the location or the session, and keeps it for its result. */
async function send(
  type: Sent["type"],
  owner: Pick<Party, "country_code" | "party_id">,
  call: (commands: v221.Calls["commands"], id: string, responseUrl: v221.URL) => Promise<ClientResult<v221.CommandResponse>>,
): Promise<Sent> {
  // In capitals: the platform registry has every code so.
  const cpo: Party = { country_code: owner.country_code.toUpperCase(), party_id: owner.party_id.toUpperCase(), role: "CPO" };
  const platform = await registry.getPlatformByParty(cpo, US);
  if (!platform) throw new Error(`${cpo.country_code}-${cpo.party_id} is not connected to us`);
  // Kept before it is sent: the result can arrive before the answer to the command is read.
  const command: Sent = { _id: randomUUID(), type, platformId: platform.id, sent: new Date() };
  await sent.insertOne(command);
  // The response_url reaches our commands sender handler with req.params.ref set to the command's id.
  const answer = await call(party(cpo).commands, command._id, responseUrl("commands", command._id));
  if (answer.outcome !== "valid" && answer.outcome !== "invalid")
    throw new Error(`${type} not taken by ${cpo.country_code}-${cpo.party_id}: ${failed(answer)}`);
  // An answer with issues is read too, unless they are in result or timeout: those are what we go by.
  const wrong = answer.issues.filter((issue) => issue.path === "result" || issue.path === "timeout");
  if (wrong.length > 0) throw new Error(`the answer to ${type} cannot be read: ${wrong.map((i) => `${i.path} ${i.message}`).join("; ")}`);
  const { result, timeout } = answer.data;
  await sent.updateOne({ _id: command._id }, { $set: { response: result, timeout } });
  return { ...command, response: result, timeout };
}
