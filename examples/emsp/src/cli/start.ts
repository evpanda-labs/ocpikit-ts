// Starts a session for a driver: sends START_SESSION to the location's CPO,
// then waits for the charger's result and for the session the CPO pushes.
//
//   node src/cli/start.ts <location id> [EVSE uid] [token uid]
//
// The service must be running: the result and the session arrive there.

import { CiString } from "@evpanda/ocpikit";
import { close, first } from "../db.ts";
import { startSession } from "../push/commands.ts";
import { sent } from "../sent-commands.ts";
import { arrived } from "./wait.ts";

const [locationId, evseUid, tokenUid] = process.argv.slice(2);
if (!locationId) throw new Error("usage: node src/cli/start.ts <location id> [EVSE uid] [token uid]");

try {
  const location = await first("locations", { "object.id": locationId });
  const token = await first("tokens", tokenUid ? { "object.uid": tokenUid } : { "object.valid": true });
  if (!location || !token) throw new Error(location ? "no such token" : `no location ${locationId}: pull the CPO's locations first`);

  const command = await startSession(location, evseUid ? CiString.of(evseUid) : undefined, token);
  console.log(`START_SESSION at ${location.id} for token ${token.uid}: the CPO answered ${command.response}`);
  if (command.response !== "ACCEPTED") throw new Error("the CPO did not take the command");

  // The charger's result comes to handlers/commands.ts, within the time the CPO gave.
  const result = await arrived(command.timeout, async () => (await sent.findOne({ _id: command._id }))?.result);
  console.log(`the charger answered ${result}`);
  if (result !== "ACCEPTED") throw new Error("the charger did not start");

  // The session comes to handlers/sessions.ts. It carries the command's id as its authorization_reference: that is how we know it is this one.
  const session = await arrived(command.timeout, () => first("sessions", { "object.authorization_reference": command._id }));
  console.log(`session ${session.id} is ${session.status} at ${session.location_id}, EVSE ${session.evse_uid}`);
} finally {
  await close();
}
