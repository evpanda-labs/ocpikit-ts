// The CPO's OCPI: the server that answers eMSPs, and the client that calls
// them. The service (main.ts) answers requests with it; the command line tools
// and the pushes make calls with it. They share nothing but the database.

import type { ClientResult, Issue, OcpiConfig } from "@evpanda/ocpikit";
import { createOcpiClient, createOcpiServer } from "@evpanda/ocpikit";
import { BASE_URL, NAME, OWNER, PAGE_SIZE } from "./config.ts";
import { cdrs } from "./handlers/cdrs.ts";
import { commands } from "./handlers/commands.ts";
import { locations } from "./handlers/locations.ts";
import { sessions } from "./handlers/sessions.ts";
import { tariffs } from "./handlers/tariffs.ts";
import { tokens } from "./handlers/tokens.ts";
import { registry } from "./registry.ts";

// What the server and the client both take.
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  // Who we are. A CMS hosting many CPOs lists each of them, or gives a function that reads them from its database.
  identities: [{ ...OWNER, role: "CPO", business_details: { name: NAME } }],
  registry,
  // Only https, and no private address, unless everything runs on this machine.
  httpsOnly: new URL(BASE_URL).hostname !== "localhost",
};

export const server = createOcpiServer({
  ...config,
  baseUrl: BASE_URL,
  handlers: {
    locations: { sender: locations },
    tariffs: { sender: tariffs },
    sessions: { sender: sessions },
    cdrs: { sender: cdrs },
    tokens: { receiver: tokens },
    commands: { receiver: commands },
  },
  maxPageSize: PAGE_SIZE,
});

const client = createOcpiClient(config);

/** The calls to one eMSP: party({ country_code, party_id }). The operation says the role. */
export const { party } = client;

/** How a call failed, in words, or undefined when it did not: the eMSP answered, and its answer was read. */
export function failed(result: ClientResult<unknown>): string | undefined {
  switch (result.outcome) {
    case "valid":
    case "invalid":
      return undefined;
    // No answer came, and message says why. The eMSP may have done what was asked all the same.
    case "unreachable":
      return `unreachable: ${result.message}`;
    // An answer came that cannot be used: each issue names the rule it broke, such as not_json.
    case "unreadable":
      return `unreadable: ${result.issues.map((i) => `${i.rule}: ${i.message}`).join("; ")}`;
    // The eMSP said no. A proxy that answered in its place sends no OCPI status.
    case "refused":
      return `refused: HTTP ${result.httpStatus}, OCPI ${result.ocpiStatus ?? "none"}${result.message ? `, ${result.message}` : ""}`;
  }
}

/** Issues in words: where each one is, what is wrong there, and what the field holds when the issue has its value. */
export function issuesText(issues: readonly Issue[]): string {
  return issues.map((i) => `${i.path || "(object)"}: ${i.message}${i.value === undefined ? "" : ` (got ${JSON.stringify(i.value)})`}`).join("; ");
}

/** What was thrown, in words. */
export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const { createInvite, unregister } = server;
