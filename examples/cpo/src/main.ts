// The CPO's OCPI service: a plain node:http server, and the loop that plays
// the charge points.
//
//   node src/main.ts
//
// config.ts has the settings the environment can change, such as PORT.

import { createServer } from "node:http";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import { answerCommands, closeOldStarts, pushesDone } from "./chargers.ts";
import { PORT } from "./config.ts";
import { db } from "./db.ts";
import { errorText, server } from "./ocpi.ts";
import { pushUndelivered } from "./push/cdrs.ts";

// The server is a web-standard fetch handler: on Bun or Deno, serve server.fetch itself.
const http = createServer(toNodeHandler(server)).listen(PORT, () => console.log(`serving ${server.config.baseUrl} on port ${PORT}`));

// Events say what the request log does not.
server.on("platform.registered", (e) => console.log(`platform ${e.platformId} is registered`));
server.on("platform.unregistered", (e) => console.log(`platform ${e.platformId} is unregistered`));

// Once a second, the charge points answer the commands that came in.
closeOldStarts();
const chargers = setInterval(() => {
  try {
    answerCommands();
  } catch (err) {
    console.error(errorText(err));
  }
}, 1000);

// Once a minute, the CDRs that could not be delivered are sent again. One round ends before the next begins.
// A round that fails, when the database is busy say, is logged: the service goes on, and the next round tries again.
let resending: Promise<void> | undefined;
const resend = setInterval(() => {
  resending ??= pushUndelivered()
    .catch((err) => console.error(`CDRs not sent again: ${errorText(err)}`))
    .finally(() => {
      resending = undefined;
    });
}, 60_000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(chargers);
    clearInterval(resend);
    // A request or a push that never ends does not keep the service up: 25 seconds, within Kubernetes' 30.
    setTimeout(() => process.exit(1), 25_000).unref();
    // What is being sent still writes to the database, so that is closed last, also when a push failed.
    http.close(() => {
      Promise.all([pushesDone(), resending])
        .catch((err: unknown) => console.error(`stopping: ${errorText(err)}`))
        .finally(() => db.close());
    });
  });
}
