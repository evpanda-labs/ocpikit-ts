// Locations, pushed: when an EVSE changes, every connected eMSP is told. A
// PATCH carries only what changed.

import type { v221 } from "@evpanda/ocpikit";
import { party } from "../ocpi.ts";
import { connectedEmsps } from "../registry.ts";

export async function pushEvseStatus(location: v221.Location, evse: v221.EVSE): Promise<void> {
  // All at once: one eMSP that is down does not hold back the others. It reads the change when it next pulls the list.
  await Promise.all(
    connectedEmsps().map(async (emsp) => {
      try {
        // country_code and party_id in the URL are ours: ocpikit fills them in.
        await party(emsp).locations.patchEvse({ location_id: location.id, evse_uid: evse.uid }, { status: evse.status, last_updated: evse.last_updated });
      } catch (err) {
        console.error(`EVSE ${evse.uid} not pushed to ${emsp.country_code}-${emsp.party_id}: ${err instanceof Error ? err.message : err}`);
      }
    }),
  );
}
