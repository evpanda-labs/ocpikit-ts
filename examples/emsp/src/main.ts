// The eMSP's OCPI service: a plain node:http server.
//
//   node src/main.ts
//
// config.ts has the settings the environment can change, such as PORT.

import { createServer } from "node:http";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import { PORT } from "./config.ts";
import { close } from "./db.ts";
import { errorText, server } from "./ocpi.ts";

// The server is a web-standard fetch handler: on Bun or Deno, serve server.fetch itself.
const http = createServer(toNodeHandler(server)).listen(PORT, () => console.log(`serving ${server.config.baseUrl} on port ${PORT}`));

// Events say what the request log does not.
server.on("platform.registered", (e) => console.log(`platform ${e.platformId} is registered`));
server.on("platform.unregistered", (e) => console.log(`platform ${e.platformId} is unregistered`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // A request that never ends does not keep the service up: 25 seconds, within Kubernetes' 30.
    setTimeout(() => process.exit(1), 25_000).unref();
    http.close(() => {
      close().catch((err: unknown) => console.error(`stopping: ${errorText(err)}`));
    });
  });
}
