// Fills the database with three drivers' tokens, to try the example with.
//
//   node src/cli/seed.ts

import { CiString, DateTime, v221 } from "@evpanda/ocpikit";
import { US } from "../config.ts";
import { close, save } from "../db.ts";

const now = DateTime.now();

const tokens: v221.Token[] = [
  { uid: "04A1B2C3D4E5F6", contract_id: "IN-VLT-C00000001-A", visual_number: "VLT-0001", valid: true },
  { uid: "04B2C3D4E5F6A7", contract_id: "IN-VLT-C00000002-B", visual_number: "VLT-0002", valid: true },
  { uid: "04C3D4E5F6A7B8", contract_id: "IN-VLT-C00000003-C", visual_number: "VLT-0003", valid: false }, // a card that was reported lost
].map((card) => ({
  ...US,
  uid: CiString.of(card.uid),
  type: "RFID",
  contract_id: CiString.of(card.contract_id),
  visual_number: card.visual_number,
  issuer: "Volt Mobility",
  valid: card.valid,
  // ALLOWED: a CPO may let the token charge from its own copy, or ask us first.
  whitelist: "ALLOWED",
  last_updated: now,
}));

// What we publish is checked before it is stored: the same rules ocpikit checks it by when it is sent.
const issues = tokens.flatMap((token) => v221.validate("Token", token));
if (issues.length > 0) throw new Error(`the seed has issues: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`);

for (const token of tokens) await save("tokens", token);
console.log(`seeded ${tokens.length} tokens`);
await close();
