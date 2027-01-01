// Commands, the second half: what the charger made of a command goes to the
// response_url the command came with, addressed to the party that sent it.
// chargers.ts stores the result before it calls this.

import type { Party, v221 } from "@evpanda/ocpikit";
import { failed, party } from "../ocpi.ts";

/** A command kept by handlers/commands.ts, waiting for the charger. */
export interface Kept {
  id: number;
  /** The eMSP that sent it. */
  emsp: Pick<Party, "country_code" | "party_id">;
  correlationId: string;
  command: v221.StartSession | v221.StopSession;
}

export async function pushCommandResult({ emsp, correlationId, command }: Kept, result: v221.CommandResult): Promise<void> {
  // The correlation id the command came with is on this call too: both sides can find the whole flow by it.
  const why = failed(await party(emsp).commands.postCommandResult(command.response_url, result, { correlationId }));
  if (why) throw new Error(why);
}
