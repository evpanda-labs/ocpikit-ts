// Locations, receiver side: CPOs send us their locations, whole or in part.
// ocpikit has already checked that the party in the URL is one of the calling
// platform's own, and that a body has the id and the owner its URL has: a CPO
// can only write its own locations.

import { CiString, OcpiError, v221 } from "@evpanda/ocpikit";
import { change as changeStored, find, newest, patched, save } from "../db.ts";

interface Params {
  country_code: string;
  party_id: string;
  location_id: string;
}

async function location(params: Params): Promise<v221.Location> {
  const found = await find("locations", { ...params, id: params.location_id });
  if (!found) throw OcpiError.notFound(); // answered as OCPI 2003, with HTTP 404
  return found;
}

function evseOf(of: v221.Location, uid: string): v221.EVSE {
  const found = of.evses?.find((e) => CiString.equals(e.uid, uid));
  if (!found) throw OcpiError.notFound(`EVSE ${uid}`);
  return found;
}

function connectorOf(of: v221.EVSE, id: string): v221.Connector {
  const found = of.connectors.find((c) => CiString.equals(c.id, id));
  if (!found) throw OcpiError.notFound(`connector ${id}`);
  return found;
}

// OCPI's rules for a change in part are ocpikit's, as three functions that store nothing:
//   v221.patch          a PATCH's fields take the place of the object's, the rest stays;
//   v221.withEvse       an EVSE put into its location, whose last_updated moves with it;
//   v221.withConnector  a connector put into its EVSE, whose last_updated moves with it.
// db.ts adds one of its own to them: a change that is older than what we hold changes nothing.
const { withEvse, withConnector } = v221;

/** A location with an EVSE a CPO put: a new one, or one in place of the copy we hold, when that is not newer. */
function withPutEvse(current: v221.Location, evse: v221.EVSE): v221.Location {
  const held = current.evses?.find((e) => CiString.equals(e.uid, evse.uid));
  return withEvse(current, held ? newest(held, evse) : evse);
}

/** The same for a connector and its EVSE. */
function withPutConnector(evse: v221.EVSE, connector: v221.Connector): v221.EVSE {
  const held = evse.connectors.find((c) => CiString.equals(c.id, connector.id));
  return withConnector(evse, held ? newest(held, connector) : connector);
}

/** Changes a location that is there. Two changes that arrive together are both kept: db.ts reads again when another got in first. */
async function change(params: Params, make: (current: v221.Location) => v221.Location): Promise<void> {
  if (!(await changeStored("locations", { ...params, id: params.location_id }, make))) throw OcpiError.notFound();
}

export const locations: v221.LocationsReceiver = {
  getLocation: (req) => location(req.params),
  putLocation: (_req, object) => save("locations", object),
  patchLocation: (req, fields) => change(req.params, (current) => patched("Location", current, fields)),

  getEvse: async (req) => evseOf(await location(req.params), req.params.evse_uid),
  putEvse: (req, evse) => change(req.params, (current) => withPutEvse(current, evse)),
  patchEvse: (req, fields) => change(req.params, (current) => withEvse(current, patched("EVSE", evseOf(current, req.params.evse_uid), fields))),

  getConnector: async (req) => connectorOf(evseOf(await location(req.params), req.params.evse_uid), req.params.connector_id),
  putConnector: (req, connector) => change(req.params, (current) => withEvse(current, withPutConnector(evseOf(current, req.params.evse_uid), connector))),
  patchConnector: (req, fields) =>
    change(req.params, (current) => {
      const evse = evseOf(current, req.params.evse_uid);
      return withEvse(current, withConnector(evse, patched("Connector", connectorOf(evse, req.params.connector_id), fields)));
    }),
};
