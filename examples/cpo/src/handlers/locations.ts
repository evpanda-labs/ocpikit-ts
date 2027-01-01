// Locations, sender side: eMSPs read our locations, page by page or one by one.

import { CiString, OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { find, page } from "../db.ts";

function location(id: string): ocpi.Location {
  const found = find("locations", id);
  if (!found) throw OcpiError.notFound(); // answered as OCPI 2003, with HTTP 404
  return found;
}

function evse(locationId: string, uid: string): ocpi.EVSE {
  const found = location(locationId).evses?.find((e) => CiString.equals(e.uid, uid));
  if (!found) throw OcpiError.notFound(`EVSE ${uid}`);
  return found;
}

export const locations: ocpi.LocationsSender = {
  // req.query holds offset and limit, already capped at maxPageSize, and OCPI's date_from and date_to.
  // ocpikit writes X-Total-Count, X-Limit and the Link to the next page from what is returned.
  // This app is one CPO, so every object in its lists is ours. A CMS hosting many CPOs lists only req.toParty's.
  listLocations: (req) => page("locations", req.query),
  getLocation: (req) => location(req.params.location_id),
  getEvse: (req) => evse(req.params.location_id, req.params.evse_uid),
  getConnector(req) {
    const found = evse(req.params.location_id, req.params.evse_uid).connectors.find((c) => CiString.equals(c.id, req.params.connector_id));
    if (!found) throw OcpiError.notFound(`connector ${req.params.connector_id}`);
    return found;
  },
};
