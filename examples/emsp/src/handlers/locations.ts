// Locations, receiver side: CPOs send us their locations, whole or in part.
// ocpikit has already checked that the party in the URL is one of the calling
// platform's own, and that a body has the id and the owner its URL has: a CPO
// can only write its own locations.

import { CiString, DateTime, OcpiError } from "@evpanda/ocpikit";
import * as ocpi from "@evpanda/ocpikit/v221";
import { change, find, save } from "../db.ts";

interface Params {
  country_code: string;
  party_id: string;
  location_id: string;
}

async function location(params: Params): Promise<ocpi.Location> {
  const found = await find("locations", { ...params, id: params.location_id });
  if (!found) throw OcpiError.notFound(); // answered as OCPI 2003, with HTTP 404
  return found;
}

function evseOf(of: ocpi.Location, uid: string): ocpi.EVSE {
  const found = of.evses?.find((e) => CiString.equals(e.uid, uid));
  if (!found) throw OcpiError.notFound(`EVSE ${uid}`);
  return found;
}

function connectorOf(of: ocpi.EVSE, id: string): ocpi.Connector {
  const found = of.connectors.find((c) => CiString.equals(c.id, id));
  if (!found) throw OcpiError.notFound(`connector ${id}`);
  return found;
}

// OCPI's rules for a change in part are ocpikit's, as three functions that store nothing:
//   ocpi.patch          a PATCH's fields take the place of the object's, the rest stays;
//   ocpi.withEvse       an EVSE put into its location, whose last_updated moves with it;
//   ocpi.withConnector  a connector put into its EVSE, whose last_updated moves with it.
// This file adds one of its own to them, in patched and newest: a change that is older than what we hold changes nothing.
const { withEvse, withConnector } = ocpi;

/**
 * ocpi.patch, unless the fields are older than what we hold: two changes can
 * arrive in the wrong order, and a late one must not undo the newer. What it
 * said comes with the next pull. handlers/sessions.ts uses it too.
 */
export function patched<K extends "Location" | "EVSE" | "Connector" | "Session">(
  object: K,
  current: ocpi.Objects[K],
  fields: ocpi.Objects[`${K}Patch`],
): ocpi.Objects[K] {
  return newest(current, fields) === current ? current : ocpi.patch(object, current, fields as never);
}

/** The one of two that changed last. The second, when both changed at once. */
function newest<A extends Changed, B extends Partial<Changed>>(held: A, given: B): A | B {
  return given.last_updated && DateTime.toDate(given.last_updated) < DateTime.toDate(held.last_updated) ? held : given;
}

/** What OCPI objects say of their last change. */
interface Changed {
  last_updated: DateTime;
}

/** A location with an EVSE a CPO put: a new one, or one in place of the copy we hold, when that is not newer. */
function withPutEvse(current: ocpi.Location, evse: ocpi.EVSE): ocpi.Location {
  const held = current.evses?.find((e) => CiString.equals(e.uid, evse.uid));
  return withEvse(current, held ? newest(held, evse) : evse);
}

/** The same for a connector and its EVSE. */
function withPutConnector(evse: ocpi.EVSE, connector: ocpi.Connector): ocpi.EVSE {
  const held = evse.connectors.find((c) => CiString.equals(c.id, connector.id));
  return withConnector(evse, held ? newest(held, connector) : connector);
}

/** Changes a location that is there. Two changes that arrive together are both kept: db.ts reads again when another got in first. */
async function changeLocation(params: Params, make: (current: ocpi.Location) => ocpi.Location): Promise<void> {
  if (!(await change("locations", { ...params, id: params.location_id }, make))) throw OcpiError.notFound();
}

export const locations: ocpi.LocationsReceiver = {
  getLocation: (req) => location(req.params),
  putLocation: (_req, object) => save("locations", object),
  patchLocation: (req, fields) => changeLocation(req.params, (current) => patched("Location", current, fields)),

  getEvse: async (req) => evseOf(await location(req.params), req.params.evse_uid),
  putEvse: (req, evse) => changeLocation(req.params, (current) => withPutEvse(current, evse)),
  patchEvse: (req, fields) => changeLocation(req.params, (current) => withEvse(current, patched("EVSE", evseOf(current, req.params.evse_uid), fields))),

  getConnector: async (req) => connectorOf(evseOf(await location(req.params), req.params.evse_uid), req.params.connector_id),
  putConnector: (req, connector) =>
    changeLocation(req.params, (current) => withEvse(current, withPutConnector(evseOf(current, req.params.evse_uid), connector))),
  patchConnector: (req, fields) =>
    changeLocation(req.params, (current) => {
      const evse = evseOf(current, req.params.evse_uid);
      return withEvse(current, withConnector(evse, patched("Connector", connectorOf(evse, req.params.connector_id), fields)));
    }),
};
