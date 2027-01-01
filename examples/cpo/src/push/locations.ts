// Locations, pushed: when an EVSE changes, every connected eMSP is told. A
// PATCH carries only what changed.

import type * as ocpi from "@evpanda/ocpikit/v221";
import { errorText, failed, party } from "../ocpi.ts";
import { connectedEmsps } from "../registry.ts";

export async function pushEvseStatus(location: ocpi.Location, evse: ocpi.EVSE): Promise<void> {
  // All at once: one eMSP that is down does not hold back the others. It reads the change when it next pulls the list.
  await Promise.all(
    connectedEmsps().map(async (emsp) => {
      let why: string | undefined;
      try {
        // country_code and party_id in the URL are ours: ocpikit fills them in.
        const changed = { status: evse.status, last_updated: evse.last_updated };
        why = failed(await party(emsp).locations.patchEvse({ location_id: location.id, evse_uid: evse.uid }, changed));
      } catch (err) {
        // What is thrown was never sent: this eMSP takes no locations, say.
        why = errorText(err);
      }
      if (why) console.error(`EVSE ${evse.uid} not pushed to ${emsp.country_code}-${emsp.party_id}: ${why}`);
    }),
  );
}
