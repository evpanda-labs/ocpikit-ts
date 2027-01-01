# Send requests

```ts
const result = await client.party(acme).locations.getLocation({ location_id: "LOC1" });

switch (result.outcome) {
  case "valid":
    await db.locations.save(result.data);
    break;
  case "invalid":
    log.warn("the location has issues", { issues: result.issues });
    break;
  case "unreadable":
    log.warn("the response cannot be read", { issues: result.issues });
    break;
  case "refused":
    log.warn("the partner refused the request", { status: result.ocpiStatus, message: result.message });
    break;
  case "unreachable":
    log.warn("the partner did not respond", { reason: result.message });
    break;
}
```

A list returns one page at a time. Check the outcome before you read `page.next`:

```ts
let next: string | undefined;
do {
  const result = await client.party(acme).locations.listLocations({ next });
  if (result.outcome !== "valid" && result.outcome !== "invalid") {
    throw new Error(`the locations were not read: ${result.outcome}`);
  }
  for (const location of result.data) await db.locations.save(location);
  next = result.page.next;
} while (next);
```

You send requests to your partners with the [client](configure.md#create-the-client). Each call is one OCPI operation: it sends an object, reads data or sends a command. It returns a result whose `outcome` says how the call went. See [Use the result](#use-the-result).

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

- checks the HTTP status and the OCPI status
- sends a `GET` request again after a temporary failure, up to 3 times in total. You can change this with [`retry`](../reference/configuration.md#retry)
- reads the OCPI object from the [response](../concepts/ocpi-overview.md#response-format), and validates it
- returns the result: the outcome, the object, its issues, and the statuses of the response
- writes one log line

Whatever the partner does, the call returns a result: a refusal, a response that cannot be read, and no response at all are outcomes too.

The diagram in [Request lifecycle](../concepts/request-lifecycle.md#requests-you-send) shows the complete path, including your middleware and hooks.

## What you do

These parts depend on your application, so ocpikit leaves them to you:

| Your task | Details |
|---|---|
| Decide when to send | Send an object when it changes, and [read lists](#read-a-list) on a schedule |
| Choose who receives it | A session or a CDR goes only to the eMSP of its token, which `cdr_token` names. A location usually goes to every eMSP. See [an example](platform-registry.md#by-your-own-code) |
| Retry what must arrive | ocpikit repeats only `GET` requests. Store a CDR before you send it, and send it again if the outcome says that it did not arrive. See [Handle errors](#handle-errors) |
| Check what you read | A partner can return an invalid object. The outcome is then `invalid`, and `issues` says what is wrong. See [Invalid objects](objects.md#invalid-objects) |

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

A call returns a [`ClientResult`](../reference/types.md#clientresult). Its `outcome` says how the call went:

| Outcome | Meaning | `data` |
|---|---|---|
| `valid` | The partner accepted the request, and its response passed every check | The OCPI object |
| `invalid` | The partner accepted the request, and its response failed some checks. `issues` lists them | The OCPI object, as the partner sent it |
| `unreadable` | The partner responded with HTTP 2xx, but ocpikit cannot use the response: it is not an OCPI response, it is too large, the object is missing, or it is the object of another company. `issues` says what is wrong, with a rule such as `not_json`. See [Rules of a response](../reference/validation.md#rules-of-a-response) | `undefined` |
| `refused` | The partner refused the request: the HTTP status is not 2xx, or the OCPI status is not 1xxx | `undefined` |
| `unreachable` | The partner did not respond after every attempt: the network failed, or the call timed out. The partner may have processed the request | `undefined` |

What `data` holds depends on the operation:

| Operation | `data` |
|---|---|
| Read an object | The object |
| Read a list | The objects of one page. `page` holds the rest. See [Read a list](#read-a-list) |
| Send, update or delete an object | `undefined` |
| Send a CDR | The URL of the CDR at the partner, or `undefined` if the partner gave none. Pass it to `getCdr` to read the CDR again |
| [Authorize a token](#authorize-a-token), or [send a command](commands.md#send-a-command) | The partner's decision, such as `{ allowed: "BLOCKED" }` or `{ result: "REJECTED" }` |

> **Note:** A decision such as `BLOCKED` or `REJECTED` is a `valid` result: the partner processed the request and decided.

When the partner responded, the result also has `httpStatus`, `ocpiStatus`, `message` (the partner's status message), `timestamp` and `headers`. An `unreachable` result has `message`, which says why there is no response, and `cause`, the error that the network gave.

### Read an invalid result

An `invalid` result has the object as the partner sent it, and `issues` lists every check that it failed. Each issue has the `path` of a field, the `rule` that failed and a `message`. Most issues of a field also have its `value`, such as `"FREE"` for a status that OCPI does not list. See [The value](../reference/validation.md#the-value). Use the object if its issues do not affect what you need, and log them so that the partner can correct its data.

> **Note:** `data` keeps the full OCPI type, but the fields that its issues name may be missing or wrong. Read `issues` before you rely on them.

```ts
const result = await client.party(volt).tokens.authorizeToken({ token_uid: "04A2B3C4" });
if (result.outcome === "invalid" && result.issues.some((issue) => issue.path === "allowed")) {
  log.warn("the decision cannot be read", { issues: result.issues });
}
```

## Read a list

A list method returns one page. Repeat the call with `page.next` until it is `undefined`. This run reads what has changed since the last one:

```ts
const started = DateTime.now();
let next: string | undefined;
do {
  const result = await client.party(acme).locations.listLocations({ date_from: lastRun, next });
  // A page that cannot be used ends the run. The next run reads from lastRun again.
  if (result.outcome !== "valid" && result.outcome !== "invalid") {
    throw new Error(`the locations were not read: ${result.outcome}`);
  }
  for (const location of result.data) await db.locations.save(location);
  next = result.page.next;
} while (next);

// The next run reads what has changed since this one.
await db.runs.save("locations", started);
```

- **`date_from`** limits the list to objects that changed since then. Omit it for the first run, to read everything.
- **Save the start time only after the last page.** A run that fails is then repeated in full.
- **`limit`** sets the number of objects on a page. The partner can return fewer.
- **`issues`** of a page name the object that they are in: `item` is its index in `data`, and `path` is a field of that object. The outcome is `invalid` if any object in `data` has issues.
- **`page.rejected`** contains the objects of a company that the partner does not represent, each with its issues. ocpikit keeps them out of `data`, so that a partner cannot replace another company's data in your database. They do not change the outcome.

This code saves only the objects that have no issues:

```ts
const result = await client.party(acme).locations.listLocations();
if (result.outcome === "valid" || result.outcome === "invalid") {
  for (const [index, location] of result.data.entries()) {
    const issues = result.issues.filter((issue) => issue.item === index);
    if (issues.length === 0) await db.locations.save(location);
    else log.warn("a location has issues", { id: location.id, issues });
  }
}
```

Partners also send changes as they occur, but a request can be lost. Read each list every few hours to keep your copy complete. The reference describes [every parameter and property of a list](../reference/client.md#list-calls).

## Handle errors

What the partner does is an outcome. A call throws an error only if nothing was sent, or if your own code failed:

```ts
try {
  const result = await client.party(acme).tokens.putToken(token);
  if (result.outcome === "refused") {
    log.warn("the partner did not accept the token", { status: result.ocpiStatus, message: result.message });
  }
} catch (err) {
  log.error("the token was not sent", { err });
}
```

| What happened | What the call does |
|---|---|
| The partner refused the request | Returns the outcome `refused`. See `httpStatus`, `ocpiStatus` and `message` |
| The partner did not respond | Returns the outcome `unreachable`. The partner may have processed the request |
| The response cannot be used | Returns the outcome `unreadable`. See `issues` |
| Your object is invalid, and was not sent | Throws an [`OcpikitError`](../reference/errors.md#ocpikiterror) with the code `invalid_object`. See `issues` |
| The request was not sent for another reason, for example because the partner is not registered | Throws an `OcpikitError` with another code |
| Your `signal` cancelled the call | Throws the reason of the signal |
| Your hook or middleware threw an error | Throws the same error |

[Errors of a call](../reference/client.md#errors-of-a-call) lists every code.

### Decide whether to retry

Send a request again only if the failure was temporary. This function returns `false` if the request arrived, or if the request itself is the problem, because it would then fail again:

```ts
function worthSendingAgain(result: ClientResult<unknown>): boolean {
  if (result.outcome === "unreachable") return true;
  // Without an OCPI status, a proxy responded instead of the partner.
  const { httpStatus, ocpiStatus = 3000 } = result;
  return httpStatus === 401 || httpStatus === 429 || httpStatus >= 500 || ocpiStatus >= 3000;
}
```

Use it for everything that must arrive, such as CDRs and blocked tokens. Wait longer after each attempt. Do not retry updates that are soon replaced, such as the status of an EVSE. An error that the call throws means that nothing was sent: correct its cause before you send again.

## Use middleware and hooks

To run the same code for many calls, add it to the client as middleware or as a hook:

| Setting | When it runs | Use it to |
|---|---|---|
| [`beforeCall`](../reference/configuration.md#beforecall) | After validation, before the request is sent | Stop a request |
| [`middleware`](../reference/configuration.md#middleware-client) | Around the request | Add a header, or measure time |
| [`afterCall`](../reference/configuration.md#aftercall) | After a response that ocpikit read: the outcome is `valid` or `invalid` | Record what was sent |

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

If a `beforeCall` hook throws, nothing is sent, and the call throws the same error. For any other outcome than `valid` or `invalid`, the `afterCall` hooks do not run. [Add middleware and hooks](middleware.md) covers them in detail.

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
const result = await client.party({ country_code, party_id }).cdrs.postCdr(cdr);
if (result.outcome === "valid" || result.outcome === "invalid") {
  await db.cdrs.saveUrl(cdr.id, result.data);
} else if (worthSendingAgain(result)) {
  await queue.add("send-cdr", { id: cdr.id });
} else {
  log.error("the eMSP refused the CDR", { id: cdr.id, message: result.message });
}
```

### Authorize a token

A CPO asks an eMSP in real time whether a driver may charge:

```ts
const result = await client.party(volt).tokens.authorizeToken({ token_uid: "04A2B3C4" });
if (result.outcome !== "valid") {
  log.warn("the eMSP did not decide", { outcome: result.outcome, issues: result.issues });
} else if (result.data.allowed !== "ALLOWED") {
  log.info("the driver may not charge", { allowed: result.data.allowed });
}
```

### Complete examples

The example applications contain complete implementations: [the requests of a CPO](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/cpo/src/push), [the requests of an eMSP](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/emsp/src/push), and [an eMSP that reads every list](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/pull.ts).

## Reference

- [Client API](../reference/client.md): every call, option and result
- [`ClientResult`](../reference/types.md#clientresult): every field of a result
- [Modules and methods](../reference/methods.md): the method for every OCPI operation
- [Errors and error codes](../reference/errors.md): every error class and code
