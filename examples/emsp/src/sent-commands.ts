// The commands we sent to CPOs. push/commands.ts writes one when it sends it;
// handlers/commands.ts adds the charger's result when it arrives.

import type * as ocpi from "@evpanda/ocpikit/v221";
import { db } from "./db.ts";

/** A command we sent, by the id its response_url carries. */
export interface Sent {
  _id: string;
  type: "START_SESSION" | "STOP_SESSION";
  /** The platform it went to. */
  platformId: string;
  sent: Date;
  /** The CPO's answer to the command itself. None when no answer came: the CPO may have taken the command all the same. */
  response?: ocpi.CommandResponseType;
  /** How many seconds the CPO said the result may take. */
  timeout?: number;
  /** What the charger made of it. */
  result?: ocpi.CommandResultType;
}

export const sentCommands = db.collection<Sent>("commands");
