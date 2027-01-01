# Send requests

You send requests to your partners with the [client](configure.md#create-the-client). Each call is one OCPI operation: it sends an object, reads data or sends a command, and returns the result.

## When to send requests

Your application decides when to send a request. There are two common cases:

| Case | When | Examples |
|---|---|---|
| Send your own data | When it changes | A CPO sends the status of an EVSE, a session or a CDR. An eMSP sends a token |
| Read the partner's data | On a schedule | An eMSP reads the locations and CDRs of a CPO. A CPO reads the tokens of an eMSP |

An eMSP also sends commands, for example to start a session. See [Send and receive commands](commands.md).

The partner must be registered first. See [Register with a partner](registration.md). To handle the requests that a partner sends to you, use the server. See [Implement handlers](handlers.md).

## Select the partner

Select the partner with [`client.party`](../reference/client.md#party), then the module, then the method:

```ts
const volt = { country_code: "IN", party_id: "VLT" };

await client.party(volt).locations.putLocation(location);
await client.party(volt).sessions.putSession(session);
```

You identify a partner by its country code and party id. ocpikit finds the partner's platform in your platform registry, and sends the request to its URL with its token.

The role of the partner is optional: ocpikit looks for the partner in the roles that the operation goes to, such as an eMSP for `putSession`. Give the role if the same codes are on two platforms, or for a `GET` such as `getLocation` to a company that is both a CPO and an eMSP. See [The role of a party](../reference/client.md#the-role-of-a-party).

If you have several identities, also state which one sends the request:

```ts
const zap = { country_code: "IN", party_id: "ZAP" };

await client.party(volt, { identity: zap }).locations.putLocation(location);
```

If a partner is connected through a hub, use the same code. See [Connect through a hub](registration.md#connect-through-a-hub).

## Choose the method

A method has the same name as the handler method that the partner implements. These are the methods that each role calls:

| Module | A CPO calls on an eMSP | An eMSP calls on a CPO |
|---|---|---|
| [`locations`](../reference/methods.md#locations) | `putLocation`, `patchLocation`, and the same for an EVSE and a connector | `listLocations`, `getLocation`, `getEvse`, `getConnector` |
| [`tariffs`](../reference/methods.md#tariffs) | `putTariff`, `deleteTariff`, `getTariff` | `listTariffs` |
| [`tokens`](../reference/methods.md#tokens) | `listTokens`, `authorizeToken` | `putToken`, `patchToken`, `getToken` |
| [`sessions`](../reference/methods.md#sessions) | `putSession`, `patchSession`, `getSession` | `listSessions`, `putChargingPreferences` |
| [`cdrs`](../reference/methods.md#cdrs) | `postCdr`, `getCdr` | `listCdrs` |
| [`commands`](../reference/methods.md#commands) | `postCommandResult` | `sendStartSession`, `sendStopSession`, and the other commands |
| [`chargingprofiles`](../reference/methods.md#charging-profiles) | `putActiveChargingProfile`, `postChargingProfileResult` | `putChargingProfile`, `getActiveChargingProfile`, `deleteChargingProfile` |

[Calls by module and operation](../reference/client.md#calls-by-module-and-operation) lists the arguments and the result of every method.

## What ocpikit does

ocpikit does this work for every call.

Before it sends the request, ocpikit:

- finds the partner's URL and token
- validates your object, and checks that it belongs to you
- sets the token, the routing headers and the request ids

If a check fails, nothing is sent, and the call throws an error.

When the partner responds, ocpikit:

- checks the HTTP status and the OCPI status, and throws an error if the request failed
- sends a `GET` request again after a temporary failure, up to 3 times in total. You can change this with [`retry`](../reference/configuration.md#retry)
- returns only the OCPI object, without the rest of the [response](../concepts/ocpi-overview.md#response-format)
- writes one log line

The diagram in [Request lifecycle](../concepts/request-lifecycle.md#requests-you-send) shows the complete path, including your middleware and hooks.

## What you do

These parts depend on your application, so ocpikit leaves them to you:

| Your task | Details |
|---|---|
| Decide when to send | Send an object when it changes, and [read lists](#read-a-list) on a schedule |
| Choose who receives it | A session or a CDR goes only to the eMSP of its token, which `cdr_token` names. A location usually goes to every eMSP. See [an example](platform-registry.md#by-your-own-code) |
| Retry what must arrive | ocpikit repeats only `GET` requests. Store a CDR before you send it, and send it again if the call fails. See [Handle errors](#handle-errors) |
| Check what you read | A partner can return an invalid object. Validate it before you depend on it. See [Invalid objects](objects.md#invalid-objects) |

## Write a call

### Pass the arguments

A method takes the ids and query parameters first, then the object, then the options. Leave out what an operation does not have:

```ts
// An object that contains its own id
await client.party(volt).locations.putLocation(location);

// An id, because an EVSE does not contain the id of its location
await client.party(volt).locations.putEvse({ location_id: location.id }, evse);

// Options, always last
await client.party(volt).cdrs.postCdr(cdr, { timeoutMs: 60_000 });
```

You never pass your own country code and party id. ocpikit adds them to the URL.

These options are available for every call. [`CallOptions`](../reference/client.md#calloptions) describes them in detail:

| Option | Purpose |
|---|---|
| [`timeoutMs`](../reference/configuration.md#timeoutms) | How long this call waits for a response |
| `correlationId` | The correlation id of an earlier request that this call belongs to. See [Correlation ids](production.md#correlation-ids) |
| `signal` | An `AbortSignal` that cancels the call |
| [`toParty`](../reference/client.md#calloptions) | Another recipient, for a platform with several parties |

### Use the result

A call returns the OCPI object directly:

| Operation | Result |
|---|---|
| Read an object | The object |
| Read a list | One page: `{ items, page, rejected }`. See [Read a list](#read-a-list) |
| Send, update or delete an object | Nothing |
| Send a CDR | The URL of the CDR at the partner. Pass it to `getCdr` to read the CDR again |
| [Authorize a token](#authorize-a-token), or [send a command](commands.md#send-a-command) | The partner's decision, such as `{ allowed: "BLOCKED" }` or `{ result: "REJECTED" }` |

> **Note:** A decision such as `BLOCKED` or `REJECTED` is a normal result, and does not throw an error.

## Read a list

A list method returns one page. Repeat the call with `page.next` until it is `undefined`:

```ts
const started = DateTime.now();
let next: string | undefined;
do {
  const { items, page } = await client.party(acme).locations.listLocations({
    date_from: lastRun,
    next,
  });
  for (const location of items) await db.locations.save(location);
  next = page.next;
} while (next);

// The next run reads what has changed since this one.
await db.runs.save("locations", started);
```

- **`date_from`** limits the list to objects that changed since then. Omit it for the first run, to read everything.
- **Save the start time only after the last page.** A run that fails is then repeated in full.
- **`limit`** sets the number of objects on a page. The partner can return fewer.
- **`rejected`** contains objects of a company that the partner does not represent. ocpikit keeps them out of `items`, so that a partner cannot replace another company's data in your database.

Partners also send changes as they occur, but a request can be lost. Read each list every few hours to keep your copy complete. The reference describes [every parameter and property of a list](../reference/client.md#list-calls).

## Handle errors

A call throws an error if the request was not sent, if the partner did not respond, or if it refused the request:

```ts
try {
  await client.party(acme).tokens.putToken(token);
} catch (err) {
  if (err instanceof PlatformError) {
    log.warn("the partner did not accept the token", { status: err.ocpiStatus });
  } else {
    log.error("the token was not sent", { err });
  }
}
```

| Error | Meaning |
|---|---|
| [`PlatformError`](../reference/errors.md#platformerror) | The partner returned an error. See `ocpiStatus` and `httpStatus` |
| `PlatformError` with `answered: false` | The partner did not respond. It may have processed the request |
| [`OcpikitError`](../reference/errors.md#ocpikiterror) with the code `invalid_object` | Your object is invalid, and was not sent. See `issues` |
| `OcpikitError` with another code | The request was not sent, for example because the partner is not registered |

[Errors of a call](../reference/client.md#errors-of-a-call) lists every code.

### Decide whether to retry

Send a request again only if the failure was temporary. This function returns `false` if the request itself is the problem, because it would then fail again:

```ts
function worthSendingAgain(err: unknown): boolean {
  if (err instanceof PlatformError) {
    // Without an OCPI status, a proxy responded instead of the partner.
    const { answered, httpStatus = 0, ocpiStatus = 3000 } = err;
    const temporary = httpStatus === 401 || httpStatus === 429 || httpStatus >= 500;
    return !answered || temporary || ocpiStatus >= 3000;
  }
  const permanent = ["invalid_object", "invalid_param", "foreign_party"];
  return !(err instanceof OcpikitError && permanent.includes(err.code));
}
```

Use it for everything that must arrive, such as CDRs and blocked tokens. Wait longer after each attempt. Do not retry updates that are soon replaced, such as the status of an EVSE.

## Use middleware and hooks

To run the same code for many calls, add it to the client as middleware or as a hook:

| Setting | When it runs | Use it to |
|---|---|---|
| [`beforeCall`](../reference/configuration.md#beforecall) | After validation, before the request is sent | Stop a request |
| [`middleware`](../reference/configuration.md#middleware-client) | Around the request | Add a header, or measure time |
| [`afterCall`](../reference/configuration.md#aftercall) | After the call has succeeded | Record what was sent |

This client does not send a CDR that is on hold, and records each CDR that was delivered:

```ts
const client = createOcpiClient({
  ...config,
  beforeCall: [
    ocpi.onlyCalls("postCdr", async (call) => {
      if (await db.cdrs.isOnHold(call.body.id)) throw new Error("the CDR is on hold");
    }),
  ],
  afterCall: [
    ocpi.onlyCalls("postCdr", async (call) => {
      await db.cdrs.markDelivered(call.body.id);
    }),
  ],
});
```

If a `beforeCall` hook throws, nothing is sent, and the call throws the same error. If the call fails, the `afterCall` hooks do not run. [Add middleware and hooks](middleware.md) covers them in detail.

## Examples

### Send an update

Use `PUT` for a new object, and `PATCH` for a small change such as the status of an EVSE:

```ts
await client.party(volt).locations.patchEvse(
  { location_id: location.id, evse_uid: evse.uid },
  { status: evse.status, last_updated: evse.last_updated },
);
```

### Send a CDR

A CDR goes to the eMSP of its token. If a temporary failure occurs, put it in a queue and send it again later:

```ts
const { country_code, party_id } = cdr.cdr_token;
const emsp = { country_code, party_id };
try {
  const url = await client.party(emsp).cdrs.postCdr(cdr);
  await db.cdrs.saveUrl(cdr.id, url);
} catch (err) {
  if (!worthSendingAgain(err)) throw err;
  await queue.add("send-cdr", { id: cdr.id });
}
```

### Authorize a token

A CPO asks an eMSP in real time whether a driver may charge:

```ts
const { allowed } = await client.party(volt).tokens.authorizeToken({ token_uid: "04A2B3C4" });
if (allowed !== "ALLOWED") {
  log.info("the driver may not charge", { allowed });
}
```

### Complete examples

The example applications contain complete implementations: [the requests of a CPO](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/cpo/src/push), [the requests of an eMSP](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/emsp/src/push), and [an eMSP that reads every list](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/pull.ts).

## Reference

- [Client API](../reference/client.md): every call, option and result
- [Modules and methods](../reference/methods.md): the method for every OCPI operation
- [Errors and error codes](../reference/errors.md): every error class and code
