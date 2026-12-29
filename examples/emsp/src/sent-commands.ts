// The commands we sent to CPOs. push/commands.ts writes one when it sends it;
// handlers/commands.ts adds the charger's result when it arrives.

import type { v221 } from "@evpanda/ocpikit";
import { db } from "./db.ts";

/** A command we sent, by the id its response_url carries. */
export interface Sent {
  _id: string;
  type: "START_SESSION" | "STOP_SESSION";
  /** The platform it went to. */
  platformId: string;
  sent: Date;
  /** The CPO's answer to the command itself. */
  response?: v221.CommandResponseType;
  /** How many seconds the CPO said the result may take. */
  timeout?: number;
  /** What the charger made of it. */
  result?: v221.CommandResultType;
}

export const sent = db.collection<Sent>("commands");
