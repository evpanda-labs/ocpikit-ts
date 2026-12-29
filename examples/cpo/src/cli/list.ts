// Shows what the CPO holds: the platforms connected to it, and how much of each object.
//
//   node src/cli/list.ts

import { db } from "../db.ts";
import { listPlatforms, registry } from "../registry.ts";

for (const { id, name, status, version } of listPlatforms()) {
  // Never the tokens: they stay in the database.
  const parties = (await registry.listParties(id)).map((p) => `${p.country_code}-${p.party_id} ${p.role} ${p.status}`);
  console.log(`platform ${id}, ${name}: ${status}, OCPI ${version ?? "not known yet"}, ${parties.join(", ") || "no parties yet"}`);
}

for (const table of ["locations", "tariffs", "sessions", "cdrs", "tokens", "commands"]) {
  console.log(`${table}: ${db.prepare(`select count(*) as rows from ${table}`).get()?.rows}`);
}
