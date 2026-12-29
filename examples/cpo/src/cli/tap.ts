// Plays a driver holding a card to a charger.
//
//   node src/cli/tap.ts <token uid> <location id>
//
// The CPO asks the eMSP that issued the token whether it may charge there,
// and starts a session when it may.

import { cardTapped } from "../chargers.ts";

const [uid, locationId] = process.argv.slice(2);
if (!uid || !locationId) throw new Error("usage: node src/cli/tap.ts <token uid> <location id>");

const { allowed, session } = await cardTapped(uid, locationId);
console.log(`token ${uid} at ${locationId}: ${allowed}${session ? `, session ${session.id} started at EVSE ${session.evse_uid}` : ", no session"}`);
