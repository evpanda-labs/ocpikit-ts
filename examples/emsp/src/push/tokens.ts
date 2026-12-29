// Tokens, pushed: call pushToken when a token is new or has changed. Every
// connected CPO is sent it, so its chargers know the token before the driver
// arrives.

import type { v221 } from "@evpanda/ocpikit";
import { party } from "../ocpi.ts";
import { connectedCpos } from "../registry.ts";

/** Sends one token to every CPO. Answers with the CPOs that have it now. */
export async function pushToken(token: v221.Token): Promise<string[]> {
  const reached: string[] = [];
  for (const cpo of await connectedCpos()) {
    const name = `${cpo.country_code}-${cpo.party_id}`;
    try {
      // The URL it goes to has the token's uid and our codes in it: ocpikit reads them from the token.
      await party(cpo).tokens.putToken(token);
      reached.push(name);
    } catch (err) {
      // One CPO that is down does not hold back the others. It gets the token when it reads our list, or when cli/send-tokens.ts runs again.
      console.error(`token ${token.uid} not pushed to ${name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return reached;
}
