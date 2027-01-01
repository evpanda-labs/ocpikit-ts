// The charge points, played here. In a real CPO this file is the charging
// side of the system (OCPP): it tells the OCPI side what the chargers did.
//
// Here a loop takes each command an eMSP sent and answers as a charger would:
// a start begins a session, a stop ends it, prices it and writes its CDR. A
// driver can hold a card to a charger too (cardTapped).
//
// Every change is checked and saved in one transaction, and pushed after it.
// The charge points do not wait for the pushes. One that fails is logged, and
// the eMSP reads what it missed from our lists. Two are more than that: a CDR
// is what we are paid by, so it is sent again (push/cdrs.ts), and a command's
// result is in no list, so an eMSP that does not get it gives up after the
// timeout we promised.

import type { Party } from "@evpanda/ocpikit";
import { CiString, DateTime, Decimal } from "@evpanda/ocpikit";
import * as ocpi from "@evpanda/ocpikit/v221";
import { OWNER } from "./config.ts";
import { db, find, fromJson, save, transaction } from "./db.ts";
import { errorText, failed, issuesText, party } from "./ocpi.ts";
import { pushCdr } from "./push/cdrs.ts";
import { pushCommandResult, type TakenCommand } from "./push/commands.ts";
import { pushEvseStatus } from "./push/locations.ts";
import { pushSession } from "./push/sessions.ts";
import { registry } from "./registry.ts";

/** Something to send once a change is saved: what it is, for the log, and the call. */
type Push = [what: string, call: () => Promise<unknown>];

/** The pushes that have no answer yet. main.ts waits for them before it closes the database. */
const underWay = new Set<Promise<unknown>>();
export const pushesDone = (): Promise<unknown> => Promise.all(underWay);

/** Sends what a change left to send, each on its own: an eMSP that does not answer holds up nothing else. */
async function send(pushes: Push[]): Promise<void> {
  const sent = Promise.all(pushes.map(([what, call]) => call().catch((err) => console.error(`${what} not pushed: ${errorText(err)}`))));
  underWay.add(sent);
  await sent;
  underWay.delete(sent);
}

/** The commands no charger has answered yet, oldest first. */
function waiting(): TakenCommand[] {
  const rows = db.prepare("select * from commands where result is null order by id").all();
  return rows.map((row) => ({
    id: Number(row.id),
    emsp: { country_code: String(row.country_code), party_id: String(row.party_id) },
    correlationId: String(row.correlation_id),
    command: fromJson(row.type === "START_SESSION" ? "StartSession" : "StopSession", row.command),
  }));
}

/**
 * Closes the starts that were taken before the service stopped: the eMSP may
 * have given up on them and the driver may have left, so none begins a session
 * now. A stop is still wanted, and is carried out. Called by main.ts as it starts.
 */
export function closeOldStarts(): void {
  void send(waiting().flatMap((taken) => ("token" in taken.command ? [answer(taken, "TIMEOUT")] : [])));
}

/** Takes the commands no charger has answered yet. Called every second by main.ts. */
export function answerCommands(): void {
  for (const taken of waiting()) {
    try {
      void send(transaction(() => ("token" in taken.command ? start(taken, taken.command) : stop(taken, taken.command))));
    } catch (err) {
      console.error(`command ${taken.id} failed: ${errorText(err)}`);
      // Never taken twice: one that failed is closed as FAILED.
      void send([answer(taken, "FAILED")]);
    }
  }
}

/** A command's result: stored at once, so that the command is answered once, and sent after. */
function answer(taken: TakenCommand, result: ocpi.CommandResultType): Push {
  db.prepare("update commands set result = ? where id = ?").run(JSON.stringify({ result }), taken.id);
  return [`result of command ${taken.id}`, () => pushCommandResult(taken, { result })];
}

function start(taken: TakenCommand, command: ocpi.StartSession): Push[] {
  const location = find("locations", command.location_id);
  const named = command.evse_uid;
  const evse = location?.evses?.find((e) => (named ? CiString.equals(e.uid, named) : e.status === "AVAILABLE"));
  if (!location || (named && !evse)) return [answer(taken, "REJECTED")];
  if (evse?.status !== "AVAILABLE") return [answer(taken, "EVSE_OCCUPIED")]; // the one named is in use, or none is free
  // The connector the driver chose, or the first.
  const plug = command.connector_id;
  const connector = evse.connectors.find((c) => !plug || CiString.equals(c.id, plug));
  if (!connector) return [answer(taken, "REJECTED")];
  return [
    answer(taken, "ACCEPTED"),
    ...begin({ location, evse, connector }, command.token, "COMMAND", command.authorization_reference, taken.correlationId).pushes,
  ];
}

/** Our copy of a card, and the eMSP that issued it: it must be connected to us. Two eMSPs can have a card with the same uid, and a token stays in the table after its eMSP has left. */
async function cardOf(uid: string): Promise<{ token: ocpi.Token; emsp: Party } | undefined> {
  for (const row of db.prepare("select object from tokens where uid = ? and type = 'RFID'").all(uid)) {
    const token = fromJson("Token", row.object);
    const emsp: Party = { country_code: token.country_code, party_id: token.party_id, role: "EMSP" };
    if (await registry.getPlatformByParty(emsp, OWNER)) return { token, emsp };
  }
  return undefined;
}

/**
 * A driver holds a card to a charger. The eMSP that issued the token is asked
 * whether it may charge there: OCPI's real-time authorisation. A session
 * starts when it may. cli/tap.ts plays the driver.
 */
export async function cardTapped(uid: string, locationId: string): Promise<{ allowed: ocpi.AllowedType | "UNKNOWN"; session?: ocpi.Session }> {
  // The token is one an eMSP sent us (handlers/tokens.ts): it says whose driver this is.
  const card = await cardOf(uid);
  if (!card || !find("locations", locationId)) return { allowed: "UNKNOWN" };
  const { token, emsp } = card;

  // The token's whitelist says who decides. ALWAYS: our copy of the token, and the eMSP is not asked.
  // NEVER: the eMSP alone. ALLOWED and ALLOWED_OFFLINE: the eMSP, and our copy when it cannot be asked.
  let decision: { allowed: ocpi.AllowedType; by: ocpi.AuthMethod; reference?: ocpi.Session["authorization_reference"] } = {
    allowed: token.valid ? "ALLOWED" : "BLOCKED",
    by: "WHITELIST",
  };
  if (token.whitelist !== "ALWAYS") {
    const asked = await party(emsp).tokens.authorizeToken({ token_uid: token.uid }, { location_id: CiString.of(locationId) });
    // An answer with issues decides too, unless allowed is one of them: then what it says is not known.
    if ((asked.outcome === "valid" || asked.outcome === "invalid") && !asked.issues.some((issue) => issue.path === "allowed")) {
      decision = { allowed: asked.data.allowed, by: "AUTH_REQUEST", reference: asked.data.authorization_reference };
    } else {
      // Our copy decides when the eMSP cannot: it does not answer, or it or the proxy before it says that it is down.
      // Any other answer is the eMSP's: it has spoken, and the driver does not charge.
      const down = asked.outcome === "unreachable" || asked.httpStatus >= 500 || (asked.ocpiStatus ?? 0) >= 3000;
      if (!down || token.whitelist === "NEVER")
        throw new Error(`the eMSP did not authorise the card: ${failed(asked) ?? "its answer says nothing of allowed"}`);
    }
  }
  if (decision.allowed !== "ALLOWED") return { allowed: decision.allowed };

  // The EVSE is looked for only now: asking took a while, and another driver may have plugged in.
  const started = transaction(() => {
    const location = find("locations", locationId);
    const evse = location?.evses?.find((e) => e.status === "AVAILABLE");
    const connector = evse?.connectors[0];
    return location && evse && connector ? begin({ location, evse, connector }, token, decision.by, decision.reference) : undefined;
  });
  if (!started) return { allowed: "ALLOWED" }; // the card may charge, and no EVSE is free
  await send(started.pushes);
  return { allowed: "ALLOWED", session: started.session };
}

/** A session begins: it is saved and its EVSE is taken. Answers with the session and what there is to send. */
function begin(
  { location, evse, connector }: { location: ocpi.Location; evse: ocpi.EVSE; connector: ocpi.Connector },
  token: ocpi.Token,
  authMethod: ocpi.AuthMethod,
  authorizationReference: ocpi.Session["authorization_reference"],
  correlationId?: string,
): { session: ocpi.Session; pushes: Push[] } {
  const now = DateTime.now();
  const session: ocpi.Session = {
    ...OWNER,
    id: CiString.of(`S-${Number(db.prepare("select count(*) as sessions from sessions").get()?.sessions) + 1}`),
    start_date_time: now,
    kwh: Decimal.of("0.000"),
    // The token as a session and a CDR carry it: enough to say whose driver charges.
    cdr_token: { country_code: token.country_code, party_id: token.party_id, uid: token.uid, type: token.type, contract_id: token.contract_id },
    auth_method: authMethod,
    authorization_reference: authorizationReference,
    location_id: location.id,
    evse_uid: evse.uid,
    connector_id: connector.id,
    currency: "INR",
    status: "ACTIVE",
    last_updated: now,
  };
  save("sessions", session);
  return { session, pushes: [setStatus(location, evse, "CHARGING"), [`session ${session.id}`, () => pushSession(session, correlationId)]] };
}

function stop(taken: TakenCommand, command: ocpi.StopSession): Push[] {
  const session = find("sessions", command.session_id);
  const location = session && find("locations", session.location_id);
  const evse = location?.evses?.find((e) => CiString.equals(e.uid, session?.evse_uid ?? ""));
  const connector = evse?.connectors.find((c) => CiString.equals(c.id, session?.connector_id ?? ""));
  if (!session || !location || !evse || !connector || session.status !== "ACTIVE") return [answer(taken, "REJECTED")];

  // What the meter read. This charger delivers a quarter of a kilowatt-hour for every second plugged in, and charges all the while.
  const now = DateTime.now();
  const seconds = Math.max(1, Math.round((DateTime.toDate(now).getTime() - DateTime.toDate(session.start_date_time).getTime()) / 1000));
  const energy = thousandths(seconds * 250);
  // Every connector here has a tariff (cli/seed.ts): a session is priced by it, and a stop without one fails.
  const tariff = find("tariffs", connector.tariff_ids?.[0] ?? "");
  if (!tariff) throw new Error(`session ${session.id} has no tariff to be priced by`);

  // One charging period, with the dimensions a tariff prices: ENERGY in kWh, and TIME, the hours of charging.
  const periods: ocpi.ChargingPeriod[] = [
    {
      start_date_time: session.start_date_time,
      dimensions: [
        { type: "ENERGY", volume: energy },
        { type: "TIME", volume: Decimal.of((seconds / 3600).toFixed(4)) },
      ],
      tariff_id: tariff.id,
    },
  ];
  // OCPI's rules for a price: every element of the tariff, its restrictions, step_size and VAT, and each amount rounded once.
  const { totals, issues } = ocpi.calculateCost({ tariffs: [tariff], periods, end: now, timeZone: location.time_zone });
  // An issue says what calculateCost assumed. Each one has a cause to fix, in the tariff or in what the charger reports.
  if (issues.length > 0) console.error(`session ${session.id} priced with assumptions: ${issuesText(issues)}`);

  const ended: ocpi.Session = {
    ...session,
    end_date_time: now,
    kwh: energy,
    charging_periods: periods,
    total_cost: totals.total_cost,
    status: "COMPLETED",
    last_updated: now,
  };
  save("sessions", ended);

  const cdr: ocpi.CDR = {
    ...OWNER,
    id: CiString.of(`CDR-${session.id}`),
    start_date_time: session.start_date_time,
    end_date_time: now,
    session_id: session.id,
    cdr_token: session.cdr_token,
    auth_method: session.auth_method,
    authorization_reference: session.authorization_reference,
    cdr_location: {
      id: location.id,
      name: location.name,
      address: location.address,
      city: location.city,
      country: location.country,
      coordinates: location.coordinates,
      evse_uid: evse.uid,
      evse_id: evse.evse_id ?? evse.uid,
      connector_id: connector.id,
      connector_standard: connector.standard,
      connector_format: connector.format,
      connector_power_type: connector.power_type,
    },
    currency: session.currency,
    tariffs: [tariff],
    charging_periods: periods,
    // total_cost, total_energy, total_time and the other totals, as calculateCost wrote them: none is rounded again.
    ...totals,
    last_updated: now,
  };
  save("cdrs", cdr);

  return [
    answer(taken, "ACCEPTED"),
    setStatus(location, evse, "AVAILABLE"),
    [`session ${ended.id}`, () => pushSession(ended, taken.correlationId)],
    [`CDR ${cdr.id}`, () => pushCdr(cdr, taken.correlationId)],
  ];
}

/** Saves an EVSE's new status on its location. Answers with the push that tells the eMSPs. */
function setStatus(location: ocpi.Location, evse: ocpi.EVSE, status: ocpi.Status): Push {
  const changed: ocpi.EVSE = { ...evse, status, last_updated: DateTime.now() };
  // A change to an EVSE is a change to its location: withEvse moves last_updated on both, as OCPI wants.
  save("locations", ocpi.withEvse(location, changed));
  return [`EVSE ${evse.uid}`, () => pushEvseStatus(location, changed)];
}

/** Watt-hours as kilowatt-hours with three decimals: 1250 is 1.250. Whole numbers in, exact text out. */
function thousandths(value: number): Decimal {
  return Decimal.of(`${Math.floor(value / 1000)}.${String(value % 1000).padStart(3, "0")}`);
}
