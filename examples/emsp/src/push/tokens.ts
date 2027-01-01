// Tokens, pushed: call pushToken when a token is new or has changed. Every
// connected CPO is sent it, so its chargers know the token before the driver
// arrives.

import type * as ocpi from "@evpanda/ocpikit/v221";
import { errorText, failed, party } from "../ocpi.ts";
import { connectedCpos } from "../registry.ts";

/** A token as the logs name it: by the number printed on the card. Never by its uid, which is what a charger lets charge. */
export const tokenLabel = (token: ocpi.Token): string => token.visual_number ?? "with no visual number";

/** Sends one token to every CPO. Answers with the CPOs that have it now. */
export async function pushToken(token: ocpi.Token): Promise<string[]> {
  // All at once: one CPO that is down does not hold back the others. It gets the token when cli/send-tokens.ts sends them all again.
  const reached = await Promise.all(
    (await connectedCpos()).map(async (cpo) => {
      const name = `${cpo.country_code}-${cpo.party_id}`;
      let why: string | undefined;
      try {
        // The URL it goes to has the token's uid and our codes in it: ocpikit reads them from the token.
        why = failed(await party(cpo).tokens.putToken(token));
      } catch (err) {
        // What is thrown was never sent: this CPO takes no tokens, say.
        why = errorText(err);
      }
      if (why) console.error(`token ${tokenLabel(token)} not pushed to ${name}: ${why}`);
      return why ? [] : [name];
    }),
  );
  return reached.flat();
}
