// The quickstart's eMSP: it connects to the CPO with the invite, and reads the
// CPO's locations. docs/quickstart.md walks through it.
//
//   node --conditions=ocpikit-source examples/quickstart/emsp.ts   (while the CPO runs)

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { OcpiConfig } from "@evpanda/ocpikit";
import { CiString, createOcpiClient, createOcpiServer, DateTime, memoryPlatformRegistry, notImplemented } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import type * as ocpi from "@evpanda/ocpikit/v221";

const port = Number(process.env.EMSP_PORT ?? 4200);

// Use your database in a real eMSP. These are the cards and app accounts of your drivers.
const cards: ocpi.Token[] = [
  {
    country_code: "IN",
    party_id: CiString.of("VLT"),
    uid: CiString.of("04A1B2C3D4E5F6"),
    type: "RFID",
    contract_id: CiString.of("IN-VLT-C00000001"),
    issuer: "Volt Mobility",
    valid: true,
    whitelist: "ALWAYS",
    last_updated: DateTime.now(),
  },
];

// An eMSP owns its tokens, so it implements the sender side of Tokens. CPOs read
// the tokens from it. authorizeToken is optional in OCPI. Implement an optional
// method or set it to notImplemented.
const tokens: ocpi.TokensSender = {
  listTokens: (req) => ({ items: cards.slice(req.query.offset, req.query.offset + req.query.limit), total: cards.length }),
  authorizeToken: notImplemented,
};

// Who you are, and where platforms are kept: the same for the server and the client.
// The settings that the server and the client have in common.
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities: [{ country_code: "IN", party_id: "VLT", role: "EMSP", business_details: { name: "Volt Mobility" } }],
  registry: memoryPlatformRegistry(),
  httpsOnly: false, // only because everything is on this machine
};

const server = createOcpiServer({
  ...config,
  baseUrl: `http://localhost:${port}/ocpi`,
  handlers: { tokens: { sender: tokens } },
});

// The CPO sends requests to the eMSP during registration, so the eMSP needs a server too.
const http = createServer(toNodeHandler(server)).listen(port);

// Accepting the CPO's invite performs the complete registration.
const invite = JSON.parse(readFileSync(new URL("invite.json", import.meta.url), "utf8"));
const platform = await server.acceptInvite(invite, { name: "Acme Charging" });
console.log(`${platform.name} is ${platform.status}, on OCPI ${platform.version}`);

// The client sends requests to partners.
const client = createOcpiClient(config);

// Read a list one page at a time. A call returns a result: its outcome says
// whether the answer was read. Then data holds the page's locations, and
// page.next is the next page, undefined on the last one. The other outcomes
// have no data, and their fields say why.
const cpo = client.party({ country_code: "IN", party_id: "ACM" });
let next: string | undefined;
do {
  const result = await cpo.locations.listLocations({ next });
  if (result.outcome === "unreachable") throw new Error(`unreachable: ${result.message}`);
  if (result.outcome === "unreadable") throw new Error(`unreadable: ${result.issues.map((i) => `${i.rule}: ${i.message}`).join("; ")}`);
  if (result.outcome === "refused")
    throw new Error(`refused: HTTP ${result.httpStatus}, OCPI ${result.ocpiStatus ?? "none"}${result.message ? `, ${result.message}` : ""}`);
  for (const location of result.data) console.log(`${location.id}: ${location.name}, ${location.city}`);
  next = result.page.next;
} while (next);

http.close();
