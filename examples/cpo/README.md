# The CPO app

Acme Charging (IN-ACM): a charge point operator's OCPI service, on SQLite. [The examples' README](../README.md) runs it together with the eMSP.

## What it does

| OCPI module | Side | What happens |
|---|---|---|
| Locations | Sender | eMSPs read the list in pages, or one location, EVSE or connector. When an EVSE's status changes, every connected eMSP is sent a PATCH |
| Tariffs | Sender | eMSPs read the list |
| Sessions | Sender | An eMSP reads the sessions of its own drivers. A session is sent to its eMSP when it starts and when it ends |
| CDRs | Sender | An eMSP reads the CDRs of its own drivers. A CDR is posted to its eMSP once, and the URL of the eMSP's copy is kept |
| Tokens | Receiver | eMSPs send their drivers' tokens. When a card is held to a charger, the eMSP is asked whether it may charge |
| Commands | Receiver | Start and stop a session. The charger's result goes to the command's `response_url`. Reserve, cancel and unlock are `notImplemented` |

## Files

| File | Holds |
|---|---|
| [`schema.sql`](schema.sql) | The tables |
| [`src/main.ts`](src/main.ts) | The service: `node:http`, events, and the loop of the charge points |
| [`src/config.ts`](src/config.ts) | Who the app is, and the settings |
| [`src/ocpi.ts`](src/ocpi.ts) | `createOcpiClient` and `createOcpiServer`, and what the rest of the app uses of them: `party`, `createInvite`, `unregister`. Also `failed`, `issuesText` and `errorText`, which put what went wrong in words |
| [`src/db.ts`](src/db.ts) | The SQLite file, `upsert` for a row, and `find`, `save`, `page` and `transaction` for the CPO's objects |
| [`src/registry.ts`](src/registry.ts) | The `PlatformRegistry` on the `platforms` and `parties` tables |
| [`src/handlers/`](src/handlers/) | What the app serves: one file for each module |
| [`src/push/`](src/push/) | What the app sends: one file for each module |
| [`src/chargers.ts`](src/chargers.ts) | The charge points, played: it answers commands, starts and ends sessions, writes CDRs priced with `calculateCost`. Each change is one transaction, and its pushes go out after it without being waited for |
| [`src/cli/`](src/cli/) | The tools below |

## Tables

| Table | One row for | Found by |
|---|---|---|
| `platforms` | Each eMSP's system, with the token for each way | `id`, `incoming_token` |
| `parties` | Each party on a platform | `platform_id`, `country_code`, `party_id` and `role` together |
| `locations`, `tariffs` | Each of the CPO's objects, whole, as JSON | `id`, `last_updated` |
| `sessions`, `cdrs` | Each of the CPO's objects, whole, as JSON | `id`, `last_updated`, and the eMSP that issued the token |
| `tokens` | Each token an eMSP sent, replaced only by a copy as new or newer | The eMSP, `uid` and `type`, or `uid` and `type` alone, for a card held to a charger |
| `commands` | Each command taken, with the eMSP that sent it and its correlation id | `id`; `result` is empty until the charger answers |

An OCPI object is stored whole, as the JSON text `JSON.stringify` writes, so a number keeps its exact text. The file is readable by its owner only: it holds every platform's tokens.

## Settings

| Variable | Default | |
|---|---|---|
| `PORT` | `4100` | The port the service listens on |
| `BASE_URL` | `http://localhost:<PORT>/ocpi` | Where platforms call the app. Anything but `localhost` turns `httpsOnly` on |
| `PAGE_SIZE` | `100` | The most objects in one page of a list |
| `DATABASE_FILE` | `data/cpo.db` | The SQLite file |

## Tools

| Command | Does |
|---|---|
| `node src/cli/seed.ts` | Stores five locations and their tariff, once `validate` and `checkTariff` find no issues |
| `node src/cli/invite.ts <name> [file]` | Invites an eMSP, under a name of your choice: writes the CPO's versions URL and a one-time token to a file only its owner can read (`data/invite-<name>.json`), and prints the id of the eMSP's platform. The token is never printed |
| `node src/cli/tap.ts <token uid> <location id>` | Plays a driver holding a card to a charger |
| `node src/cli/list.ts` | Shows the platforms with their ids, without their tokens, and how many of each object there are |
| `node src/cli/unregister.ts <platform id>` | Ends the connection. The platform stays, as `SUSPENDED`, and a new invite makes a new one |
