// Invites an eMSP to connect: the first step of OCPI's registration.
//
//   node src/cli/invite.ts <name> [file]
//
// The name is our label for the eMSP. The invite is our versions URL and a
// one-time token (OCPI's CREDENTIALS_TOKEN_A). It is written to a file only its
// owner can read, and never printed: send the file to the eMSP by a safe channel.

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInvite } from "../ocpi.ts";

const [name, file = join(import.meta.dirname, "..", "..", "data", `invite-${name}.json`)] = process.argv.slice(2);
if (!name) throw new Error("usage: node src/cli/invite.ts <name> [file]");

// The platform is kept as PENDING, with the token. It becomes REGISTERED when the eMSP posts its credentials.
const { platformId, ...invite } = await createInvite({ name });

mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${JSON.stringify(invite, null, 2)}\n`, { mode: 0o600 });
chmodSync(file, 0o600); // the mode above is for a new file: one that was there keeps its own
console.log(`invite for ${name}, platform ${platformId}, written to ${file}`);
