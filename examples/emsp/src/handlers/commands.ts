// Commands, sender side: the second half of a command. The CPO answered the
// command itself at once; what the charger made of it arrives here, at the
// response_url the command gave.

import { OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { sentCommands } from "../sent-commands.ts";

export const commands: ocpi.CommandsSender = {
  async postCommandResult(req, result) {
    // req.params.ref is what push/commands.ts gave responseUrl: the command's own id.
    // Only the platform the command went to may say how it ended.
    const found = await sentCommands.updateOne({ _id: req.params.ref ?? "", platformId: req.platform.id }, { $set: { result: result.result } });
    if (found.matchedCount === 0) throw OcpiError.notFound("no such command");
  },
};
