# Examples

Two apps, built the way you would build yours: a CPO and an eMSP, each a service with a database of its own, connected by OCPI. They import `@evpanda/ocpikit` by name, as your code does.

For the smallest thing that works, start with [`quickstart/`](quickstart/): a CPO and an eMSP of one file each, with no database, which [the quickstart](../docs/quickstart.md) builds step by step.

| App | Database | It serves | It sends |
|---|---|---|---|
| [`cpo/`](cpo/) Acme Charging, IN-ACM | SQLite, through Node's own `node:sqlite` | Its locations, tariffs, sessions and CDRs; takes tokens and commands | EVSE status, sessions, CDRs and command results; asks the eMSP whether a card may charge |
| [`emsp/`](emsp/) Volt Mobility, IN-VLT | MongoDB, through the `mongodb` driver | Its tokens and real-time authorization; takes locations, tariffs, sessions, CDRs and command results | Tokens, and commands to start and stop a session; pulls the CPO's lists |

Both have the same shape:

```text
src/
├── main.ts               the service: node:http and toNodeHandler
├── config.ts             who the app is, and what the environment can change
├── ocpi.ts               the server that answers platforms, and the client that calls them
├── db.ts                 the database, and how an OCPI object is kept in it
├── registry.ts           the PlatformRegistry: six methods on the database
├── handlers/             one file for each OCPI module it serves
├── hooks.ts              the eMSP only: what is checked before a handler runs
├── sent-commands.ts      the eMSP only: the commands it sent, and their results
├── push/                 one file for each OCPI module it sends
├── chargers.ts           the CPO only: the charge points it plays, in place of OCPP
├── pull.ts               the eMSP only: reads each CPO's lists, page by page
└── cli/                  what an operator runs: seed, invite, connect, pull, start, stop, tap, list
```

## Run them together

The eMSP needs MongoDB. The compose file starts one on this machine:

```bash
docker compose -f examples/emsp/compose.yaml up -d
npm run examples
```

[`run.ts`](run.ts) starts each app as a process of its own, on ports 4100 and 4200, and takes them from an invite to a CDR with the apps' own command line tools:

```text
3. The CPO invites the eMSP, and the eMSP connects with the invite.
  $ node cpo/src/cli/invite.ts volt /tmp/ocpikit-examples-rd6vt4/invite.json
    cpo  | invite for volt, platform dbed7c7a-1cb0-46ca-9d09-c90d55b4806e, written to /tmp/ocpikit-examples-rd6vt4/invite.json
  $ node emsp/src/cli/connect.ts acme /tmp/ocpikit-examples-rd6vt4/invite.json
    cpo  | ocpikit: received GET /ocpi/versions, answered 200
    emsp | ocpikit: sent GET http://localhost:4100/ocpi/versions, got 200
    ...
    emsp | acme, platform 02b8b6ef-7f2f-4132-9edb-c3061dd8b751, is REGISTERED, on OCPI 2.2.1, with 8 endpoints

4. The eMSP reads the CPO's lists, and sends its tokens.
  $ node emsp/src/cli/pull.ts
    ...
    emsp | IN-ACM/locations: 5 in 3 pages
    ...

5. A driver charges from the eMSP's app: the eMSP starts a session at the CPO, and stops it. The CPO sends the session and its CDR.
  $ node emsp/src/cli/start.ts BLR-01
    emsp | START_SESSION at BLR-01 for token VLT-0001: the CPO answered ACCEPTED
    emsp | the charger answered ACCEPTED
    emsp | session S-1 is ACTIVE at BLR-01, EVSE BLR-01-1
  $ node emsp/src/cli/stop.ts
    ...
    emsp | CDR CDR-S-1: 0.75 kWh, 16.37 INR with VAT

6. Two drivers hold a card to a charger: the CPO asks the eMSP first. One card was reported lost.
  $ node cpo/src/cli/tap.ts 04C3D4E5F6A7B8 HYD-01
    cpo  | token 04C3D4E5F6A7B8 at HYD-01: BLOCKED, no session
```

Each line is under the app that printed it. The `ocpikit:` lines are the request log: a request served shows its path, a call made shows its full URL. The run makes a SQLite file and a MongoDB database for itself and removes both when it ends. It fails when a step does, so it is also the test that the two apps still work: CI runs it.

`CPO_PORT`, `EMSP_PORT` and `MONGODB_URL` change the ports and where MongoDB is.

## Run them by hand

From the root of this repository. The examples live inside the package they use, so Node is told to read `@evpanda/ocpikit` from `src/`: the first line, in every terminal you use. In your own project it is not needed. Node 22.18 or later runs the TypeScript files directly.

```bash
export NODE_OPTIONS=--conditions=ocpikit-source
docker compose -f examples/emsp/compose.yaml up -d

node examples/cpo/src/cli/seed.ts          # five locations and a tariff
node examples/emsp/src/cli/seed.ts         # three tokens
node examples/cpo/src/main.ts              # in one terminal
node examples/emsp/src/main.ts             # in another

node examples/cpo/src/cli/invite.ts volt
node examples/emsp/src/cli/connect.ts acme examples/cpo/data/invite-volt.json
node examples/emsp/src/cli/pull.ts
node examples/emsp/src/cli/send-tokens.ts
node examples/emsp/src/cli/start.ts BLR-01
node examples/emsp/src/cli/stop.ts
node examples/cpo/src/cli/tap.ts 04B2C3D4E5F6A7 HYD-01
node examples/cpo/src/cli/list.ts
```

Each app's README has its settings and all its tools: [`cpo/`](cpo/README.md), [`emsp/`](emsp/README.md).

## Where to look

| To see | Read |
|---|---|
| A platform registry on SQL | [`cpo/schema.sql`](cpo/schema.sql), [`cpo/src/registry.ts`](cpo/src/registry.ts) |
| A platform registry on MongoDB | [`emsp/src/registry.ts`](emsp/src/registry.ts) |
| A list served in pages, with `date_from` and `date_to` | [`cpo/src/handlers/locations.ts`](cpo/src/handlers/locations.ts), `page` in [`cpo/src/db.ts`](cpo/src/db.ts) |
| A receiver with GET, PUT and PATCH, down to a connector | [`emsp/src/handlers/locations.ts`](emsp/src/handlers/locations.ts) |
| Exact numbers in a database: 18.50 stays 18.50 | [`cpo/src/db.ts`](cpo/src/db.ts) (JSON text), [`emsp/src/db.ts`](emsp/src/db.ts) (`Decimal128`) |
| The handshake, with the invite in a file only its owner can read | [`cpo/src/cli/invite.ts`](cpo/src/cli/invite.ts), [`emsp/src/cli/connect.ts`](emsp/src/cli/connect.ts) |
| A command and its result, from end to end | [`emsp/src/push/commands.ts`](emsp/src/push/commands.ts), [`cpo/src/handlers/commands.ts`](cpo/src/handlers/commands.ts), [`cpo/src/push/commands.ts`](cpo/src/push/commands.ts), [`emsp/src/handlers/commands.ts`](emsp/src/handlers/commands.ts) |
| A session priced by its tariff with `calculateCost`, and the tariff checked with `checkTariff` | `stop` in [`cpo/src/chargers.ts`](cpo/src/chargers.ts), [`cpo/src/cli/seed.ts`](cpo/src/cli/seed.ts) |
| EVSE ids and contract ids made with `evseId` and `contractId` | [`cpo/src/cli/seed.ts`](cpo/src/cli/seed.ts), [`emsp/src/cli/seed.ts`](emsp/src/cli/seed.ts) |
| A CDR posted until the eMSP has it, and the URL of the eMSP's copy kept | [`cpo/src/push/cdrs.ts`](cpo/src/push/cdrs.ts), [`emsp/src/handlers/cdrs.ts`](emsp/src/handlers/cdrs.ts) |
| Real-time authorization | `cardTapped` in [`cpo/src/chargers.ts`](cpo/src/chargers.ts), [`emsp/src/handlers/tokens.ts`](emsp/src/handlers/tokens.ts) |
| A hook: a check against the database before two handlers | [`emsp/src/hooks.ts`](emsp/src/hooks.ts), listed in [`emsp/src/ocpi.ts`](emsp/src/ocpi.ts) |
| Lists read page by page, and only what changed since the last pull | [`emsp/src/pull.ts`](emsp/src/pull.ts) |
| A call's result read by its outcome, and an invalid answer used where its issues allow | `failed` in [`cpo/src/ocpi.ts`](cpo/src/ocpi.ts), `cardTapped` in [`cpo/src/chargers.ts`](cpo/src/chargers.ts), [`emsp/src/push/commands.ts`](emsp/src/push/commands.ts), [`emsp/src/pull.ts`](emsp/src/pull.ts) |
| Optional methods, set to `notImplemented` | [`cpo/src/handlers/sessions.ts`](cpo/src/handlers/sessions.ts), [`cpo/src/handlers/commands.ts`](cpo/src/handlers/commands.ts) |
| One correlation id for a whole flow, kept with a command | [`cpo/src/handlers/commands.ts`](cpo/src/handlers/commands.ts), [`cpo/src/push/commands.ts`](cpo/src/push/commands.ts) |

## In your project

Copy an app's folder, install `@evpanda/ocpikit` as [Installation](../docs/installation.md) describes (and `mongodb` for the eMSP's database layer), and keep the imports as they are. Two things here stand in for your own:

- **The charge points.** [`cpo/src/chargers.ts`](cpo/src/chargers.ts) plays them: it answers each command and makes up what the meter read. In a real CPO that file is the charging side of the system, on OCPP.
- **The database client.** `node:sqlite` is part of Node and needs nothing installed, but Node 22 still marks it experimental and prints a warning. Only `db.ts` and `registry.ts` know the database: another SQLite client, PostgreSQL or anything else changes those two files.
