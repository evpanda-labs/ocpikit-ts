// The charge points, played here. In a real CPO this file is the charging
// side of the system (OCPP): it tells the OCPI side what the chargers did.
//
// Here a loop takes each command an eMSP sent and answers as a charger would:
// a start begins a session, a stop ends it and writes its CDR. A driver can
// hold a card to a charger too (cardTapped).
//
// Every change is checked and saved in one transaction, and pushed after it.
// The charge points do not wait for the pushes. One that fails is logged, and
// the eMSP reads what it missed from our lists. Two are more than that: a CDR
// is what we are paid by, so it is sent again (push/cdrs.ts), and a command's
// result is in no list, so an eMSP that does not get it gives up after the
// timeout we promised.

import type { Party } from "@evpanda/ocpikit";
import { CiString, DateTime, Decimal, v221 } from "@evpanda/ocpikit";
import { US } from "./config.ts";
import { db, find, fromJson, save, transaction } from "./db.ts";
import { failed, party } from "./ocpi.ts";
import { pushCdr } from "./push/cdrs.ts";
import { type Kept, pushCommandResult } from "./push/commands.ts";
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
  const sent = Promise.all(
    pushes.map(([what, call]) => call().catch((err) => console.error(`${what} not pushed: ${err instanceof Error ? err.message : err}`))),
  );
  underWay.add(sent);
  await sent;
  underWay.delete(sent);
}

/** The commands no charger has answered yet, oldest first. */
function waiting(): Kept[] {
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
  void send(waiting().flatMap((kept) => ("token" in kept.command ? [answer(kept, "TIMEOUT")] : [])));
}

/** Takes the commands no charger has answered yet. Called every second by main.ts. */
export function answerCommands(): void {
  for (const kept of waiting()) {
    try {
      void send(transaction(() => ("token" in kept.command ? start(kept, kept.command) : stop(kept, kept.command))));
    } catch (err) {
      console.error(`command ${kept.id} failed: ${err instanceof Error ? err.message : err}`);
      // Never taken twice: one that failed is closed as FAILED.
      void send([answer(kept, "FAILED")]);
    }
  }
}

/** A command's result: stored at once, so that the command is answered once, and sent after. */
function answer(kept: Kept, result: v221.CommandResultType): Push {
  db.prepare("update commands set result = ? where id = ?").run(JSON.stringify({ result }), kept.id);
  return [`result of command ${kept.id}`, () => pushCommandResult(kept, { result })];
}

function start(kept: Kept, command: v221.StartSession): Push[] {
  const location = find("locations", command.location_id);
  const named = command.evse_uid;
  const evse = location?.evses?.find((e) => (named ? CiString.equals(e.uid, named) : e.status === "AVAILABLE"));
  if (!location || (named && !evse)) return [answer(kept, "REJECTED")];
  if (evse?.status !== "AVAILABLE") return [answer(kept, "EVSE_OCCUPIED")]; // the one named is taken, or none is free
  // The connector the driver chose, or the first.
  const plug = command.connector_id;
  const connector = evse.connectors.find((c) => !plug || CiString.equals(c.id, plug));
  if (!connector) return [answer(kept, "REJECTED")];
  return [
    answer(kept, "ACCEPTED"),
    ...begin({ location, evse, connector }, command.token, "COMMAND", command.authorization_reference, kept.correlationId).pushes,
  ];
}

/** Our copy of a card, and the eMSP that issued it: it must be connected to us. Two eMSPs can have a card with the same uid, and a token stays in the table after its eMSP has left. */
async function cardOf(uid: string): Promise<{ token: v221.Token; emsp: Party } | undefined> {
  for (const row of db.prepare("select object from tokens where uid = ? and type = 'RFID'").all(uid)) {
    const token = fromJson("Token", row.object);
    const emsp: Party = { country_code: token.country_code, party_id: token.party_id, role: "EMSP" };
    if (await registry.getPlatformByParty(emsp, US)) return { token, emsp };
  }
  return undefined;
}

/**
 * A driver holds a card to a charger. The eMSP that issued the token is asked
 * whether it may charge there: OCPI's real-time authorisation. A session
 * starts when it may. cli/tap.ts plays the driver.
 */
export async function cardTapped(uid: string, locationId: string): Promise<{ allowed: v221.AllowedType | "UNKNOWN"; session?: v221.Session }> {
  // The token is one an eMSP sent us (handlers/tokens.ts): it says whose driver this is.
  const card = await cardOf(uid);
  if (!card || !find("locations", locationId)) return { allowed: "UNKNOWN" };
  const { token, emsp } = card;

  // The token's whitelist says who decides. ALWAYS: our copy of the token, and the eMSP is not asked.
  // NEVER: the eMSP alone. ALLOWED and ALLOWED_OFFLINE: the eMSP, and our copy when it cannot be asked.
  let decision: { allowed: v221.AllowedType; by: v221.AuthMethod; reference?: v221.Session["authorization_reference"] } = {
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
        throw new Error(`the eMSP did not authorise ${token.uid}: ${failed(asked) ?? "its answer says nothing of allowed"}`);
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
  { location, evse, connector }: { location: v221.Location; evse: v221.EVSE; connector: v221.Connector },
  token: v221.Token,
  authMethod: v221.AuthMethod,
  authorizationReference: v221.Session["authorization_reference"],
  correlationId?: string,
): { session: v221.Session; pushes: Push[] } {
  const now = DateTime.now();
  const session: v221.Session = {
    ...US,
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

function stop(kept: Kept, command: v221.StopSession): Push[] {
  const session = find("sessions", command.session_id);
  const location = session && find("locations", session.location_id);
  const evse = location?.evses?.find((e) => CiString.equals(e.uid, session?.evse_uid ?? ""));
  const connector = evse?.connectors.find((c) => CiString.equals(c.id, session?.connector_id ?? ""));
  if (!session || !location || !evse || !connector || session.status !== "ACTIVE") return [answer(kept, "REJECTED")];

  // What the meter read. This charger delivers a quarter of a kilowatt-hour for every second plugged in.
  const now = DateTime.now();
  const seconds = Math.max(1, Math.round((DateTime.toDate(now).getTime() - DateTime.toDate(session.start_date_time).getTime()) / 1000));
  const wattHours = seconds * 250;
  const tariff = find("tariffs", connector.tariff_ids?.[0] ?? "");
  const cost = price(wattHours, tariff);
  const energy = thousandths(wattHours);

  const ended: v221.Session = { ...session, end_date_time: now, kwh: energy, total_cost: cost, status: "COMPLETED", last_updated: now };
  save("sessions", ended);

  const cdr: v221.CDR = {
    ...US,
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
    tariffs: tariff ? [tariff] : undefined,
    charging_periods: [{ start_date_time: session.start_date_time, dimensions: [{ type: "ENERGY", volume: energy }], tariff_id: tariff?.id }],
    total_cost: cost,
    total_energy: energy,
    total_energy_cost: cost,
    total_time: Decimal.of((seconds / 3600).toFixed(4)), // in hours
    last_updated: now,
  };
  save("cdrs", cdr);

  return [
    answer(kept, "ACCEPTED"),
    setStatus(location, evse, "AVAILABLE"),
    [`session ${ended.id}`, () => pushSession(ended, kept.correlationId)],
    [`CDR ${cdr.id}`, () => pushCdr(cdr, kept.correlationId)],
  ];
}

/** Saves an EVSE's new status on its location. Answers with the push that tells the eMSPs. */
function setStatus(location: v221.Location, evse: v221.EVSE, status: v221.Status): Push {
  const changed: v221.EVSE = { ...evse, status, last_updated: DateTime.now() };
  // A change to an EVSE is a change to its location: withEvse moves last_updated on both, as OCPI wants.
  save("locations", v221.withEvse(location, changed));
  return [`EVSE ${evse.uid}`, () => pushEvseStatus(location, changed)];
}

/** Watt-hours as kilowatt-hours with three decimals: 1250 is 1.250. Whole numbers in, exact text out. */
function thousandths(value: number): Decimal {
  return Decimal.of(`${Math.floor(value / 1000)}.${String(value % 1000).padStart(3, "0")}`);
}

/**
 * Energy times the tariff's price for a kilowatt-hour, with its VAT. A real
 * CPO rates a session with every element of the tariff; this one has one
 * price. An amount is rounded once, at the end, to whole hundredths: a price
 * may have more decimals than an amount.
 */
function price(wattHours: number, tariff: v221.Tariff | undefined): v221.Price {
  const energy = tariff?.elements.flatMap((e) => e.price_components).find((c) => c.type === "ENERGY");
  const hundredths = (wattHours * Number(energy?.price ?? 0)) / 10;
  const money = (value: number) => Decimal.of((Math.round(value) / 100).toFixed(2));
  return { excl_vat: money(hundredths), incl_vat: money(hundredths * (1 + Number(energy?.vat ?? 0) / 100)) };
}
