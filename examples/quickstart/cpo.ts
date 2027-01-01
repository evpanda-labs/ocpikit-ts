// The quickstart's CPO: one charging location, served over OCPI, and an invite
// for an eMSP to connect with. docs/quickstart.md walks through it.
//
//   node --conditions=ocpikit-source examples/quickstart/cpo.ts

import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { CiString, createOcpiServer, DateTime, memoryPlatformRegistry, OcpiError } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import type * as ocpi from "@evpanda/ocpikit/v221";

const port = Number(process.env.CPO_PORT ?? 4100);

// Use your database in a real CPO.
const stations: ocpi.Location[] = [
  {
    country_code: "IN",
    party_id: CiString.of("ACM"),
    id: CiString.of("BLR-01"),
    publish: true,
    name: "Indiranagar Hub",
    address: "100 Feet Road, Indiranagar",
    city: "Bengaluru",
    country: "IND",
    coordinates: { latitude: "12.971599", longitude: "77.641151" },
    time_zone: "Asia/Kolkata",
    last_updated: DateTime.now(),
  },
];

function station(id: string): ocpi.Location {
  const found = stations.find((s) => CiString.equals(s.id, id));
  if (!found) throw OcpiError.notFound(); // the partner receives HTTP 404 and OCPI status 2003
  return found;
}

// A handler implements one side of a module. A CPO owns its locations, so it
// implements the sender side of Locations. eMSPs read the locations from it.
const locations: ocpi.LocationsSender = {
  listLocations: (req) => ({ items: stations.slice(req.query.offset, req.query.offset + req.query.limit), total: stations.length }),
  getLocation: (req) => station(req.params.location_id),
  getEvse(req) {
    const evse = station(req.params.location_id).evses?.find((e) => CiString.equals(e.uid, req.params.evse_uid));
    if (!evse) throw OcpiError.notFound();
    return evse;
  },
  getConnector(req) {
    const evse = station(req.params.location_id).evses?.find((e) => CiString.equals(e.uid, req.params.evse_uid));
    const connector = evse?.connectors.find((c) => CiString.equals(c.id, req.params.connector_id));
    if (!connector) throw OcpiError.notFound();
    return connector;
  },
};

// The server answers other platforms, and connects them.
const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  baseUrl: `http://localhost:${port}/ocpi`, // the URL that partners call
  identities: [{ country_code: "IN", party_id: "ACM", role: "CPO", business_details: { name: "Acme Charging" } }], // who you are
  registry: memoryPlatformRegistry(), // stores your connections; use your database in production
  handlers: { locations: { sender: locations } },
  httpsOnly: false, // only because everything is on this machine
});

createServer(toNodeHandler(server)).listen(port);

// An invite is your versions URL and a one-time token. You send it to the eMSP
// outside OCPI. Here, it is written to a file that only you can read.
const { versionsUrl, token } = await server.createInvite({ name: "Volt Mobility" });
writeFileSync(new URL("invite.json", import.meta.url), JSON.stringify({ versionsUrl, token }), { mode: 0o600 });
console.log(`CPO serving ${server.config.baseUrl}; the invite for Volt Mobility is in invite.json`);
