// The eMSP's OCPI: the server that answers CPOs, and the client that calls
// them. The service (main.ts) answers requests with it; the command line tools,
// the pushes and the pull make calls with it. They share nothing but the database.

import type { ClientResult, OcpiConfig } from "@evpanda/ocpikit";
import { createOcpiClient, createOcpiServer } from "@evpanda/ocpikit";
import { BASE_URL, NAME, PAGE_SIZE, US } from "./config.ts";
import { cdrs } from "./handlers/cdrs.ts";
import { commands } from "./handlers/commands.ts";
import { locations } from "./handlers/locations.ts";
import { sessions } from "./handlers/sessions.ts";
import { tariffs } from "./handlers/tariffs.ts";
import { tokens } from "./handlers/tokens.ts";
import { forOurToken } from "./hooks.ts";
import { registry } from "./registry.ts";

// What the server and the client both take.
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities: [{ ...US, role: "EMSP", business_details: { name: NAME } }],
  registry,
  // Only https, and no private address, unless everything runs on this machine.
  httpsOnly: new URL(BASE_URL).hostname !== "localhost",
};

export const server = createOcpiServer({
  ...config,
  baseUrl: BASE_URL,
  handlers: {
    locations: { receiver: locations },
    tariffs: { receiver: tariffs },
    sessions: { receiver: sessions },
    cdrs: { receiver: cdrs },
    tokens: { sender: tokens },
    commands: { sender: commands },
  },
  beforeHandle: [forOurToken],
  maxPageSize: PAGE_SIZE,
});

const client = createOcpiClient(config);

/** The calls to one CPO: party({ country_code, party_id }). The operation says the role. */
export const { party } = client;

/** How a call failed, or undefined when it did not: the CPO answered, and its answer was read. */
export function failed(result: ClientResult<unknown>): string | undefined {
  if (result.outcome === "valid" || result.outcome === "invalid") return undefined;
  return result.message ? `${result.outcome}: ${result.message}` : result.outcome;
}
export const { acceptInvite, unregister, responseUrl } = server;
