// Connects to a CPO that sent us an invite: OCPI's registration, started by us.
//
//   node src/cli/connect.ts <name> <invite file>
//
// The name is our label for the CPO. The invite is the CPO's versions URL and a
// one-time token, in a JSON file. One call reads the CPO's versions, posts our
// credentials and stores its answer: the platform is REGISTERED when it returns.

import { readFileSync } from "node:fs";
import { close } from "../db.ts";
import { acceptInvite } from "../ocpi.ts";

const [name, file] = process.argv.slice(2);
if (!name || !file) throw new Error("usage: node src/cli/connect.ts <name> <invite file>");

try {
  const platform = await acceptInvite(JSON.parse(readFileSync(file, "utf8")), { name });
  // What is returned has no tokens: they are in the platform registry, and nowhere else.
  console.log(`${name}, platform ${platform.id}, is ${platform.status}, on OCPI ${platform.version}, with ${platform.endpoints.length} endpoints`);
} finally {
  await close();
}
