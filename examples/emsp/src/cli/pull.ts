// Reads from every CPO what changed since the last pull: locations, tariffs, sessions and CDRs.
//
//   node src/cli/pull.ts

import { close } from "../db.ts";
import { pull } from "../pull.ts";

try {
  const pulled = await pull();
  for (const { id, objects, pages, error } of pulled) console.log(`${id}: ${objects} in ${pages} pages${error ? `, then ${error}` : ""}`);
  if (pulled.some((list) => list.error)) process.exitCode = 1;
} finally {
  await close();
}
