// Stops a session: sends STOP_SESSION to its CPO, then waits for the charger's
// result and for the CDR the CPO posts.
//
//   node src/cli/stop.ts [session id]
//
// Without an id, a session that is active. The service must be running.

import { close, first } from "../db.ts";
import { stopSession } from "../push/commands.ts";
import { sentCommands } from "../sent-commands.ts";
import { arrived } from "./wait.ts";

const [sessionId] = process.argv.slice(2);

try {
  const session = await first("sessions", { "object.status": "ACTIVE", ...(sessionId && { "object.id": sessionId }) });
  if (!session) throw new Error(sessionId ? `no active session ${sessionId}` : "no session is active");

  const command = await stopSession(session);
  // Without an answer, the CPO may have taken the command (push/commands.ts says why there is none), so its result is waited for all the same.
  if (command.response) {
    console.log(`STOP_SESSION for ${session.id}: the CPO answered ${command.response}`);
    if (command.response !== "ACCEPTED") throw new Error("the CPO did not take the command");
  }

  const result = await arrived(command.timeout, async () => (await sentCommands.findOne({ _id: command._id }))?.result);
  console.log(`the charger answered ${result}`);
  if (result !== "ACCEPTED") throw new Error("the charger did not stop");

  // The CDR comes to handlers/cdrs.ts. Its numbers are exact, as the CPO sent them: 0.500 is still 0.500.
  // A session's id is unique for one CPO only, so the CDR is looked for under that CPO. The codes are stored in upper case.
  const cpo = { country_code: session.country_code.toUpperCase(), party_id: session.party_id.toUpperCase() };
  const cdr = await arrived(command.timeout, () => first("cdrs", { ...cpo, "object.session_id": session.id }));
  console.log(`CDR ${cdr.id}: ${cdr.total_energy} kWh, ${cdr.total_cost.incl_vat ?? cdr.total_cost.excl_vat} ${cdr.currency} with VAT`);
} finally {
  await close();
}
