// Commands, receiver side: an eMSP asks us to start or stop a session.
//
// The answer here only says whether the command is taken. What the charger
// made of it follows later, at the command's response_url: push/commands.ts.

import type { Party } from "@evpanda/ocpikit";
import { CiString, notImplemented, OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { db, find } from "../db.ts";
import { emspOf } from "./sessions.ts";

/** Keeps a command for the charger, with what its result needs later: the eMSP that sent it, and the flow it belongs to. */
function keep(type: string, emsp: Pick<Party, "country_code" | "party_id">, correlationId: string, command: unknown): void {
  db.prepare("insert into commands (type, country_code, party_id, correlation_id, command) values (?, ?, ?, ?, ?)").run(
    type,
    emsp.country_code,
    emsp.party_id,
    correlationId,
    JSON.stringify(command),
  );
}

export const commands: ocpi.CommandsReceiver = {
  sendStartSession(req, command) {
    const location = find("locations", command.location_id);
    // OCPI answers a location we do not know with 2003, Unknown Location, and the command REJECTED.
    if (!location) throw OcpiError.notFound();
    const evses = location.evses ?? [];
    const known = command.evse_uid ? evses.some((e) => CiString.equals(e.uid, command.evse_uid ?? "")) : evses.length > 0;
    if (!known) return { result: "REJECTED", timeout: 0 };
    keep("START_SESSION", emspOf(req), req.correlationId, command);
    return { result: "ACCEPTED", timeout: 30 }; // the result follows within 30 seconds
  },

  // Start and stop go together: a CPO that takes one takes the other.
  sendStopSession(req, command) {
    // Only the eMSP whose driver charges may stop the session.
    const emsp = emspOf(req);
    const session = find("sessions", command.session_id);
    const theirs = session && CiString.equals(session.cdr_token.country_code, emsp.country_code) && CiString.equals(session.cdr_token.party_id, emsp.party_id);
    if (!theirs || session.status !== "ACTIVE") return { result: "UNKNOWN_SESSION", timeout: 0 };
    keep("STOP_SESSION", emsp, req.correlationId, command);
    return { result: "ACCEPTED", timeout: 30 };
  },

  // A platform that sends one of these is answered NOT_SUPPORTED. Reserve and cancel go together too.
  sendReserveNow: notImplemented,
  sendCancelReservation: notImplemented,
  sendUnlockConnector: notImplemented,
};
