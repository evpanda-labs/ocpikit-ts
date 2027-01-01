// Fills the database with three drivers' tokens, to try the example with.
//
//   node src/cli/seed.ts

import { CiString, contractId, DateTime } from "@evpanda/ocpikit";
import * as ocpi from "@evpanda/ocpikit/v221";
import { OWNER } from "../config.ts";
import { close, save } from "../db.ts";
import { issuesText } from "../ocpi.ts";

const now = DateTime.now();

const tokens: ocpi.Token[] = [
  { uid: "04A1B2C3D4E5F6", contract: "00000001", visual_number: "VLT-0001", valid: true },
  { uid: "04B2C3D4E5F6A7", contract: "00000002", visual_number: "VLT-0002", valid: true },
  { uid: "04C3D4E5F6A7B8", contract: "00000003", visual_number: "VLT-0003", valid: false }, // a card that was reported lost
].map((card) => ({
  ...OWNER,
  uid: CiString.of(card.uid),
  type: "RFID",
  // The contract id: our codes, C for a contract, the contract's number and a check digit, such as IN-VLT-C00000001-0.
  contract_id: CiString.of(contractId({ countryCode: OWNER.country_code, partyId: OWNER.party_id, instance: card.contract })),
  visual_number: card.visual_number,
  issuer: "Volt Mobility",
  valid: card.valid,
  // ALLOWED: a CPO may let the token charge from its own copy, or ask us first.
  whitelist: "ALLOWED",
  last_updated: now,
}));

// What we publish is checked before it is stored: the same rules ocpikit checks it by when it is sent.
const issues = tokens.flatMap((token) => ocpi.validate("Token", token));
if (issues.length > 0) throw new Error(`the seed has issues: ${issuesText(issues)}`);

for (const token of tokens) await save("tokens", token);
console.log(`seeded ${tokens.length} tokens`);
await close();
