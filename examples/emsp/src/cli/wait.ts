// Waiting for what the service receives: the tools here send a command, and
// its result reaches the service, which writes it to the database.

import { setTimeout as sleep } from "node:timers/promises";

/** Looks every quarter of a second until there is something, for the seconds given (and five more, for the network). */
export async function arrived<T>(seconds: number | undefined, look: () => Promise<T | null | undefined>): Promise<T> {
  const until = Date.now() + ((seconds ?? 30) + 5) * 1000;
  for (;;) {
    const found = await look();
    if (found !== null && found !== undefined) return found;
    if (Date.now() > until) throw new Error("nothing arrived in time: is the service running?");
    await sleep(250);
  }
}
