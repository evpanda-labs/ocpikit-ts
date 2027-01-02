# Send and receive commands

With a command, an eMSP asks a CPO to do something at a charger, such as start a session when a driver taps "Start" in the app. You send the command with one call and receive its result in a handler, and ocpikit creates the `response_url` and brings the result to your handler with your own id for the command.

The eMSP sends commands, and the CPO receives them:

| Command | Method | What it does |
|---|---|---|
| `START_SESSION` | [`sendStartSession`](../reference/modules-2.2.1.md#commandsreceiver) | Starts a session |
| `STOP_SESSION` | [`sendStopSession`](../reference/modules-2.2.1.md#commandsreceiver) | Stops a session |
| `RESERVE_NOW` | [`sendReserveNow`](../reference/modules-2.2.1.md#commandsreceiver) | Reserves a charger for a driver |
| `CANCEL_RESERVATION` | [`sendCancelReservation`](../reference/modules-2.2.1.md#commandsreceiver) | Cancels a reservation |
| `UNLOCK_CONNECTOR` | [`sendUnlockConnector`](../reference/modules-2.2.1.md#commandsreceiver) | Unlocks a connector, for example when a cable is stuck. For your support staff only, not for drivers |

## How a command works

The CPO reports to the eMSP twice for each command:

1. **The response** comes immediately. It states whether the CPO accepts the command.
2. **The result** comes later, in a separate request. It states what the charger did.

```text
 eMSP                                                  CPO
  │  sendStartSession(command)                          │
  │ ──────────────────────────────────────────────────> │
  │  response: ACCEPTED, timeout 30 seconds             │
  │ <────────────────────────────────────────────────── │ ── start ──> charger
  │                                                     │ <─ started ─
  │  postCommandResult(result: ACCEPTED)                │
  │ <────────────────────────────────────────────────── │
```

Each command contains a `response_url`, to which the CPO sends the result.

## What ocpikit does

- Creates the `response_url`, and passes the result to your handler with your own id for the command.
- Validates the command, the response and the result.
- Sends each command only once. It does not repeat a failed command, because the CPO could then start two sessions.
- Returns `NOT_SUPPORTED` for the commands that you do not support.

## What you do

| Role | Your task |
|---|---|
| eMSP | Authorize the driver before you send the command. The CPO does not check the token again |
| eMSP | Store each command before you send it, and wait for its result |
| CPO | Respond immediately, and do not wait for the charger |
| CPO | Send the result when the charger has responded |

## Send commands as an eMSP

### Send a command

[`server.responseUrl`](../reference/server.md#responseurl) creates the `response_url`. Its second argument is your own id for the command:

```ts
// Store the command first, because the result can arrive quickly.
await db.commands.insert({ id: "cmd-1", cpo: acme });

const sent = await client.party(acme).commands.sendStartSession({
  response_url: server.responseUrl("commands", "cmd-1"),
  token,
  location_id: CiString.of("LOC1"),
  authorization_reference: CiString.of("cmd-1"),
});

// A response with issues can still be used, unless they are in result or timeout.
const read = sent.outcome === "valid" || sent.outcome === "invalid";
if (read && !sent.issues.some((issue) => issue.path === "result" || issue.path === "timeout")) {
  await db.commands.update("cmd-1", { response: sent.data.result, timeout: sent.data.timeout });
} else {
  // The CPO refused the command, sent a response that cannot be used, or did not respond.
  // After invalid or unreachable the CPO may have received the command, so a result can still arrive.
  await db.commands.update("cmd-1", { failed: sent.outcome });
}
```

The CPO copies `authorization_reference` to the session that it starts, so you can find the session that belongs to the command.

`sent.data.result` is one of these values:

| Response | Meaning |
|---|---|
| `ACCEPTED` | The CPO sends the command to the charger. Wait for the result |
| `REJECTED` | The CPO refuses the command. No result follows |
| `NOT_SUPPORTED` | The CPO does not support this command. No result follows |
| `UNKNOWN_SESSION` | The CPO does not know the session. No result follows |

### Receive the result

The result arrives in your [handler](handlers.md) for the sender side of the module, [`CommandsSender`](../reference/modules-2.2.1.md#commandssender). `req.params.ref` contains your id for the command:

```ts
const commands: ocpi.CommandsSender = {
  async postCommandResult(req, result) {
    // Only the CPO that received the command may send its result.
    const command = await db.commands.findOne({ id: req.params.ref, cpo: req.fromParty });
    if (!command) throw OcpiError.notFound();

    await db.commands.update(command.id, { result: result.result });
  },
};
```

`ACCEPTED` means that the charger performed the command. Every other value, such as `FAILED`, `TIMEOUT` or `EVSE_OCCUPIED`, means that it did not.

> **Note:** If no result arrives within `sent.data.timeout` seconds, treat the command as failed.

## Receive commands as a CPO

### Accept a command

Store the command with the data that you need for the result: the eMSP and the correlation id. Then respond immediately:

```ts
const commands: ocpi.CommandsReceiver = {
  async sendStartSession(req, command) {
    const found = await db.locations.findOne({ id: command.location_id });
    // OCPI status 2003, Unknown Location, with the result REJECTED.
    if (!found) throw OcpiError.notFound();

    const { fromParty: emsp, correlationId } = req;
    await queue.add("start", { emsp, correlationId, command });
    return { result: "ACCEPTED", timeout: 30 };
  },

  async sendStopSession(req, command) {
    const { fromParty: emsp, correlationId } = req;
    // Only the eMSP of the driver may stop the session.
    const found = await db.sessions.findOne({ id: command.session_id, emsp });
    if (!found) return { result: "UNKNOWN_SESSION", timeout: 0 };

    await queue.add("stop", { emsp, correlationId, command });
    return { result: "ACCEPTED", timeout: 30 };
  },

  // Commands that you do not support.
  sendReserveNow: notImplemented,
  sendCancelReservation: notImplemented,
  sendUnlockConnector: notImplemented,
};
```

For a location that you do not know, throw [`OcpiError.notFound()`](../reference/errors.md#ocpierror) in `sendStartSession`, `sendReserveNow` and `sendUnlockConnector`. The eMSP then receives OCPI status 2003, Unknown Location, over HTTP 200, with the result `REJECTED`, as OCPI shows it. For its call, the outcome is `refused`.

`timeout` is the number of seconds within which you send the result. Do not start a session after this time, because the driver may have left.

> **Note:** [`req.fromParty`](../reference/request.md#fromparty) is `undefined` if a partner has several parties and its request does not name one. Refuse such a command with `OcpiError.invalid`, because you could not send its result.

Two pairs of commands belong together: start and stop, and reserve and cancel. Support both commands of a pair, or set both to [`notImplemented`](../reference/request.md#notimplemented).

### Send the result

When the charger has responded, send the result to the `response_url` of the command:

```ts
const { emsp, correlationId, command } = job.data;

await client.party(emsp).commands.postCommandResult(
  command.response_url,
  { result: "ACCEPTED" },
  { correlationId },
);
```

With the same `correlationId`, you and the eMSP can find the complete flow in your logs.

If the charger does not respond, send the result `TIMEOUT`.

## Charging profiles

The Charging Profiles module works in the same way. An eMSP uses it to limit the power of a session:

| Step | Method |
|---|---|
| The eMSP creates the `response_url` | [`server.responseUrl("chargingprofiles", id)`](../reference/server.md#responseurl) |
| The eMSP sends the profile | [`putChargingProfile`](../reference/modules-2.2.1.md#chargingprofilesreceiver) |
| The CPO sends the result | [`postChargingProfileResult`](../reference/modules-2.2.1.md#chargingprofilessender) |

[Modules and methods](../reference/methods.md#charging-profiles) lists all methods of this module.

## Complete examples

In the example applications:

- the eMSP [sends the command](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/push/commands.ts), and [receives the result](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/handlers/commands.ts)
- the CPO [accepts the command](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/handlers/commands.ts), and [sends the result](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/push/commands.ts)

## Reference

- [Commands in OCPI 2.2.1](../reference/modules-2.2.1.md#commands) and [in OCPI 2.3.0](../reference/modules-2.3.0.md#commands): every method and its objects
- [`responseUrl`](../reference/server.md#responseurl): the URL that it creates, and its errors
- [Arguments of a call](../reference/client.md#arguments-of-a-call): how a result is addressed
