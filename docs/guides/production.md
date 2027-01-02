# Production checklist

Review these lists before you connect to a real partner. ocpikit already handles the tokens, validation, timeouts and retries, so the lists cover what stays with you: your network, your security, your data and your operations. The links lead to the guides with the details.

## Server and network

| Check | Details |
|---|---|
| [`baseUrl`](../reference/configuration.md#baseurl) is your public `https` address | Partners call it, and every URL that you send them starts with it. [Test it](configure.md#mount-and-start-the-server) from outside your network |
| Your proxy forwards complete requests | The full path, the `Authorization`, `X-` and `OCPI-` headers, and bodies of up to [`maxBodyBytes`](../reference/configuration.md#maxbodybytes), 5 MB by default |
| The server is mounted before any body parser | A parser changes exact numbers. See [Mount and start the server](configure.md#mount-and-start-the-server) |
| All instances share one platform registry | You can then run several instances behind one `baseUrl` |

## Security

| Check | Details |
|---|---|
| The platform registry uses your database, and the tokens are protected | See [Implement the platform registry](platform-registry.md) |
| [`httpsOnly`](../reference/configuration.md#httpsonly) is `true` | It is off by default, for local development. Set it to `true` on both the server and the client |
| Your firewall blocks calls to your private network | `httpsOnly` refuses private addresses and host names that resolve to one, also when a name changes its address after the check. A firewall rule also covers your own code's requests |
| Partners read only their own data | Filter sessions and CDRs by partner. See [Return a list](handlers.md#return-a-list) |
| Invites are sent through a secure channel | Anyone who has an invite can register. See [Create an invite](registration.md#create-an-invite) |
| The number of requests is limited | See [Server middleware](middleware.md#server-middleware) |

## Data

| Check | Details |
|---|---|
| All your objects are valid | One invalid object stops a complete page of a list. See [Check all your objects](objects.md#check-all-your-objects) |
| Every call's outcome is checked | A refusal or no response is the call's `outcome`, not an error. See [Use the result](send-requests.md#use-the-result) |
| CDRs always arrive | Store a CDR before you send it, and try again if sending fails. See [Decide whether to retry](send-requests.md#decide-whether-to-retry) |
| Duplicate CDRs are ignored | A partner sends a CDR again if your response was lost |
| Lists are read regularly | Run a job that reads the changes of each partner, because an update can be lost. See [Read a list](send-requests.md#read-a-list) |

## Operation

| Check | Details |
|---|---|
| Credentials are renewed | Once a month, and when your modules change. See [Renew credentials](registration.md#renew-credentials) |
| Logs reach your logging system | See [Use your own logger](middleware.md#use-your-own-logger) |
| Problems raise an alert | See [Monitor events](#monitor-events) |
| Your handlers are tested | See [Test your handlers](#test-your-handlers) |

## Monitor events

The server and the client report problems as events. Send them to your alerting system:

```ts
server.on("handler.failed", ({ platformId, operation, error }) => {
  log.error("handler failed", { platformId, operation, error });
});

server.on("request.refused", ({ platformId, operation, reason }) => {
  log.warn("request refused", { platformId, operation, reason });
});

client.on("object.flagged", ({ platformId, operation, issues }) => {
  log.warn("invalid object", { platformId, operation, issues });
});
```

These events indicate a problem:

| Event | Reported by | Meaning |
|---|---|---|
| [`handler.failed`](../reference/events.md#handlerfailed) | Server | Your handler, hook or middleware threw an unexpected error |
| [`request.refused`](../reference/events.md#requestrefused) | Server | A request was refused before it reached your handler |
| [`object.flagged`](../reference/events.md#objectflagged) | Both | An object is invalid |
| [`handshake.failed`](../reference/events.md#handshakefailed) | Server | A registration or a renewal failed |
| [`party.refused`](../reference/events.md#partyrefused) | Server | A party was skipped, because another platform has it |

A call that the partner refuses, or that gets no response, is not an event: it is the call's `outcome`.

> **Note:** Do not rely on the HTTP status alone. OCPI returns most errors with HTTP 200, and the actual result is in the OCPI status. To measure it, [read the response in a middleware](middleware.md#read-the-response).

## Correlation ids

ocpikit adds an `X-Correlation-ID` to every request. Calls that you make while you handle a request have the id of that request, so you and your partner can follow a complete flow in your logs.

If you continue the work in a background job, store `req.correlationId`, and pass it to the call:

```ts
await client.party(volt).sessions.putSession(session, { correlationId: job.correlationId });
```

## Test your handlers

You can test your handlers without a network and without a partner. First, create a server with a registry that already contains a registered partner:

```ts
import { createOcpiServer, memoryPlatformRegistry } from "@evpanda/ocpikit";

const last_updated = "2026-01-31T10:00:00Z";

const registry = memoryPlatformRegistry(
  [
    {
      id: "acme",
      identity: { country_code: "IN", party_id: "VLT" },
      hub: false,
      status: "REGISTERED",
      incomingToken: "test-token",
      version: "2.2.1",
      endpoints: [],
      last_updated,
    },
  ],
  {
    acme: [
      {
        country_code: "IN",
        party_id: "ACM",
        role: "CPO",
        status: "CONNECTED",
        last_updated,
      },
    ],
  },
);

const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  baseUrl: "https://emsp.example.com/ocpi",
  identities,
  registry,
  handlers,
});
```

Then pass a request to [`server.fetch`](../reference/server.md#fetch), and check the response:

```ts
import assert from "node:assert/strict";

const res = await server.fetch(
  new Request("https://emsp.example.com/ocpi/2.2.1/locations/IN/ACM/BLR-01", {
    method: "PUT",
    headers: {
      Authorization: `Token ${btoa("test-token")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(location),
  }),
);

const { status_code } = (await res.json()) as { status_code: number };
assert.equal(status_code, 1000);
```

## Reference

- [Follow the OCPI rules for your data](ocpi-rules.md): the OCPI rules that your own data must follow
- [Configuration options](../reference/configuration.md): every setting and its default
- [Events](../reference/events.md): every event and its fields
- [Troubleshooting](../troubleshooting.md): common errors and their solutions
