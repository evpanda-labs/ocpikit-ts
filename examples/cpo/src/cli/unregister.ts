// Ends the connection with a platform: OCPI's DELETE credentials.
//
//   node src/cli/unregister.ts <platform id>
//
// cli/list.ts shows the ids. Nothing is deleted here: the platform and its
// parties stay in the database as SUSPENDED, without their tokens. A new
// invite makes a new platform.

import { unregister } from "../ocpi.ts";

const [id] = process.argv.slice(2);
if (!id) throw new Error("usage: node src/cli/unregister.ts <platform id>");

await unregister(id);
console.log(`platform ${id} is unregistered`);
