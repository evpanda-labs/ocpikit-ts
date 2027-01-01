# The eMSP app

Volt Mobility (IN-VLT): an e-mobility service provider's OCPI service, on MongoDB. [The examples' README](../README.md) runs it together with the CPO.

## What it does

| OCPI module | Side | What happens |
|---|---|---|
| Locations | Receiver | CPOs send their locations, whole or in part, down to one connector. The app also reads their lists |
| Tariffs | Receiver | CPOs send their tariffs, and take them back |
| Sessions | Receiver | A CPO sends the session of one of the eMSP's drivers when it starts and when it changes. The charging periods of a PATCH are added to those the session has, as OCPI says |
| CDRs | Receiver | A CPO posts the charge detail record of a session that has ended. It is kept as it first came |
| Tokens | Sender | CPOs read the eMSP's tokens in pages, and ask whether a token may charge. `pushToken` sends one token to every connected CPO at once: call it when a token is new or has changed |
| Commands | Sender | The app asks a CPO to start or stop a session. The charger's result arrives at the `response_url` it gave, and is taken only from the platform the command went to. A command with no answer is still waited for: the CPO may have taken it |

## Files

| File | Holds |
|---|---|
| [`compose.yaml`](compose.yaml) | MongoDB, for this machine |
| [`src/main.ts`](src/main.ts) | The service: `node:http` and events |
| [`src/config.ts`](src/config.ts) | Who the app is, and the settings |
| [`src/ocpi.ts`](src/ocpi.ts) | `createOcpiClient` and `createOcpiServer`, and what the rest of the app uses of them: `party`, `acceptInvite`, `unregister`, `responseUrl`. Also `failed`, `issuesText` and `errorText`, which put what went wrong in words |
| [`src/db.ts`](src/db.ts) | The connection, the indexes, and `find`, `first`, `save`, `change`, `remove` and `page` for OCPI objects |
| [`src/registry.ts`](src/registry.ts) | The `PlatformRegistry` on the `platforms` and `parties` collections |
| [`src/sent-commands.ts`](src/sent-commands.ts) | The commands the app sent |
| [`src/handlers/`](src/handlers/) | What the app serves: one file for each module |
| [`src/hooks.ts`](src/hooks.ts) | What is checked before a handler runs: a session or a CDR is for a token of ours |
| [`src/push/`](src/push/) | What the app sends: one file for each module |
| [`src/pull.ts`](src/pull.ts) | Reads from every CPO what changed since the last pull |
| [`src/cli/`](src/cli/) | The tools below |

## Collections

| Collection | One document for | Found by |
|---|---|---|
| `platforms` | Each CPO's system, with the token for each way | `_id` (its id), `incomingToken` (unique) |
| `parties` | Each party on a platform | `country_code`, `party_id`, `role` and `platformId` together (unique) |
| `locations`, `tariffs`, `sessions`, `cdrs` | Each object a CPO sent, whole, under `object` | `_id` (owner and id, such as `IN/ACM/BLR-01`), `updated` |
| `tokens` | Each of the eMSP's tokens, whole, under `object` | `_id`, `updated` |
| `commands` | Each command the app sent, with the CPO's answer and the charger's result | `_id`: the id its `response_url` carries |
| `pulls` | How far each list of each CPO has been read | `_id`, such as `IN-ACM/locations` |

An OCPI object is a document of its own. Each of its numbers is a `Decimal128`, which holds the number exactly, zeros at the end included: 18.50 is stored as 18.50, where a double would make it 18.5.

Two rules keep what is stored right when requests arrive together. An object is replaced only by one that is as new or newer, by `last_updated`: a page that `pull` read a moment ago never undoes a change a CPO has pushed since. And a change to part of an object (a PATCH, or one EVSE or connector) is written only if nobody else wrote in between, and tried again when somebody did: each document counts its writes in `version`.

## Settings

| Variable | Default | |
|---|---|---|
| `PORT` | `4200` | The port the service listens on |
| `BASE_URL` | `http://localhost:<PORT>/ocpi` | Where platforms call the app. Anything but `localhost` turns `httpsOnly` on |
| `PAGE_SIZE` | `100` | The most objects in one page of a list |
| `MONGODB_URL` | `mongodb://localhost:27017` | Where MongoDB is |
| `MONGODB_DATABASE` | `emsp` | The database in it |

## Tools

| Command | Does |
|---|---|
| `node src/cli/seed.ts` | Stores three tokens, one of them blocked |
| `node src/cli/connect.ts <name> <invite file>` | Connects to a CPO with its invite, under a name of your choice, and prints the id of its platform |
| `node src/cli/pull.ts` | Reads the CPOs' locations, tariffs, sessions and CDRs, page by page: everything the first time, then only what changed |
| `node src/cli/send-tokens.ts` | Sends every token to every connected CPO, also to one that missed a push |
| `node src/cli/start.ts <location id> [EVSE uid] [token uid]` | Starts a session, and waits for the charger's result and the session |
| `node src/cli/stop.ts [session id]` | Stops a session, and waits for the charger's result and the CDR |
| `node src/cli/list.ts` | Shows the platforms with their ids, without their tokens, and how many of each object there are |
| `node src/cli/unregister.ts <platform id>` | Ends the connection. The platform stays, as `SUSPENDED` |

`start.ts` and `stop.ts` need the service running: the result and what follows it arrive there.
