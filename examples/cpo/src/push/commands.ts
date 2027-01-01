// Commands, the second half: what the charger made of a command goes to the
// response_url the command came with, addressed to the party that sent it.
// chargers.ts stores the result before it calls this.

import type { Party } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { failed, party } from "../ocpi.ts";

/** A command that handlers/commands.ts took, waiting for the charger. */
export interface TakenCommand {
  id: number;
  /** The eMSP that sent it. */
  emsp: Pick<Party, "country_code" | "party_id">;
  correlationId: string;
  command: ocpi.StartSession | ocpi.StopSession;
}

export async function pushCommandResult({ emsp, correlationId, command }: TakenCommand, result: ocpi.CommandResult): Promise<void> {
  // The correlation id the command came with is on this call too: both sides can find the whole flow by it.
  const why = failed(await party(emsp).commands.postCommandResult(command.response_url, result, { correlationId }));
  if (why) throw new Error(why);
}
