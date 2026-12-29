// Shows what the eMSP holds: the platforms connected to it, and how much of each object.
//
//   node src/cli/list.ts

import { close, db } from "../db.ts";
import { listPlatforms, registry } from "../registry.ts";

try {
  for (const { id, name, status, version } of await listPlatforms()) {
    // Never the tokens: they stay in the database.
    const parties = (await registry.listParties(id)).map((p) => `${p.country_code}-${p.party_id} ${p.role} ${p.status}`);
    console.log(`platform ${id}, ${name}: ${status}, OCPI ${version ?? "not known yet"}, ${parties.join(", ") || "no parties yet"}`);
  }
  for (const name of ["locations", "tariffs", "sessions", "cdrs", "tokens", "commands"]) {
    console.log(`${name}: ${await db.collection(name).countDocuments()}`);
  }
} finally {
  await close();
}
