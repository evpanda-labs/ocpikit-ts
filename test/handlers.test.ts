// The handler interfaces in src/v221.ts and src/v230.ts are written by hand,
// one line per operation. This keeps them true to the OpenAPI documents: the
// Modules map lists every module side and nothing else, each side's methods
// are exactly the document's operations, and only the optional and
// conditional ones may be notImplemented. It also keeps the operation names
// to one grammar, so a method can be guessed from the specification.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { DateTime } from "../src/core/types.ts";
import { TABLES } from "../src/core/versions.ts";
import type { CommandResult, Connector, Location } from "../src/gen/v221/types.ts";
import type { About, CallOptions, ClientResult, Exchange, ListPage, OcpiClient, OcpiRequest, Party, ServerRequest, v221, v230 } from "../src/index.ts";
import { createOcpiClient, createOcpiServer, memoryPlatformRegistry, notImplemented } from "../src/index.ts";
import { PUT_IDS } from "../src/shared/types.ts";
import type { Calls, CommandsSender } from "../src/v221.ts";

/**
 * The verbs an operation name may start with, by HTTP method: the method
 * itself and the object (putLocation); list and the objects for a paginated
 * GET (listLocations); send and the command for the Commands receiver
 * (sendStartSession); the action and the object for a POST that acts
 * (activateTerminal, authorizeToken).
 */
const VERBS: Record<string, string[]> = {
  get: ["get", "list"],
  put: ["put"],
  patch: ["patch"],
  delete: ["delete"],
  post: ["post", "send", "activate", "deactivate", "authorize"],
};

interface DocumentOperation {
  operationId: string;
  "x-ocpi-operation": string;
  "x-ocpi-paginated"?: boolean;
}

/** The part of a document that the PUT test reads. */
interface Document {
  components: { schemas: Record<string, { properties?: object }> };
}

for (const [version, file] of [
  ["2.2.1", "v221.ts"],
  ["2.3.0", "v230.ts"],
] as const) {
  describe(`src/${file}`, () => {
    const source = readFileSync(join(import.meta.dirname, "..", "src", file), "utf8");
    const interfaces = new Map([...source.matchAll(/export interface (\w+) \{\n([\s\S]*?)\n\}/g)].map(([, name, body]) => [name ?? "", body ?? ""]));
    // Modules: { locations: { sender: LocationsSender; receiver: LocationsReceiver }; ... }
    const modules = new Map(
      [...(interfaces.get("Modules") ?? "").matchAll(/^ {2}(\w+): \{\n([\s\S]*?)\n {2}\};/gm)].map(([, property, sides]) => [
        property ?? "",
        new Map([...(sides ?? "").matchAll(/^ {4}(\w+): (\w+);/gm)].map(([, side, iface]) => [side ?? "", iface ?? ""])),
      ]),
    );
    const expected = Object.entries(TABLES[version]);

    test("operation names follow one grammar, and each operationId is the side and the name, or the name alone where the module has no sides; a further path of an operation adds to it what tells the two apart", () => {
      const documentFile = join(import.meta.dirname, "..", "src", "gen", file.replace(".ts", ""), "openapi.json");
      const paths = (JSON.parse(readFileSync(documentFile, "utf8")) as { paths: Record<string, Record<string, DocumentOperation>> }).paths;
      const wrong: string[] = [];
      const ids = new Set<string>();
      for (const [path, item] of Object.entries(paths)) {
        for (const [method, op] of Object.entries(item)) {
          if (!(method in VERBS)) continue;
          const name = op["x-ocpi-operation"];
          const verb = /^[a-z]+/.exec(name)?.[0] ?? "";
          // /sender/locations/..., and /credentials or /versions for the modules with no sides.
          const [, first, second] = path.split("/");
          const side = first === "sender" || first === "receiver" ? first : undefined;
          const module = side ? second : first;
          const operationId = side ? `${side}${name.charAt(0).toUpperCase()}${name.slice(1)}` : name;
          const problems = [
            !VERBS[method]?.includes(verb) && `${verb} is not a verb for ${method.toUpperCase()}`,
            (verb === "list") !== Boolean(op["x-ocpi-paginated"]) && "list names a paginated GET, and only that",
            verb === "list" && !name.endsWith("s") && "a list is named in the plural",
            (verb === "send") !== (module === "commands" && side === "receiver") && "send names a command to the Commands receiver, and only that",
            // OpenAPI wants every operationId to be the only one of its name.
            (ids.has(operationId)
              ? !(op.operationId.startsWith(operationId) && op.operationId.length > operationId.length && !ids.has(op.operationId))
              : op.operationId !== operationId) && `the operationId ${op.operationId} is not ${operationId}`,
          ].filter((p): p is string => typeof p === "string");
          ids.add(op.operationId);
          if (problems.length > 0) wrong.push(`${method.toUpperCase()} ${path} ${name}: ${problems.join("; ")}`);
        }
      }
      assert.deepEqual(wrong, []);
    });

    test("a name on both sides of a module is one call: it takes the same arguments on both, and is a GET of one object", () => {
      const shared: string[] = [];
      for (const [module, sides] of expected) {
        for (const op of sides.sender?.operations ?? []) {
          const other = sides.receiver?.operations.find((o) => o.name === op.name);
          if (!other) continue;
          shared.push(`${module}.${op.name}`);
          const shape = (o: typeof op) => [o.method, o.pathParams.length > 0, Boolean(o.request), Boolean(o.paginated)];
          assert.deepEqual(shape(op), ["GET", true, false, false], `${module}.${op.name}`);
          assert.deepEqual(shape(other), shape(op), `${module}.${op.name}`);
          // What the receiver's URL has more is the owner, which a call may leave out.
          const more = other.pathParams.map((p) => p.name).filter((name) => !op.pathParams.some((p) => p.name === name));
          assert.ok(more.length === 0 || more.join() === "country_code,party_id", `${module}.${op.name}: ${more.join()}`);
        }
      }
      const locations = ["locations.getLocation", "locations.getEvse", "locations.getConnector"];
      const later = ["bookings.getBookingLocation", "bookings.getCalendar", "payments.getTerminal", "payments.getFinancialAdviceConfirmation"];
      assert.deepEqual(shared.sort(), (version === "2.2.1" ? locations : [...locations, ...later]).sort());
    });

    test("Modules lists every module, and only those, each with only the sides OCPI gives it", () => {
      const sorted = (pairs: [string, string[]][]) => Object.fromEntries(pairs.map(([module, sides]) => [module, [...sides].sort()]));
      assert.deepEqual(
        sorted([...modules].map(([module, sides]) => [module, [...sides.keys()]])),
        sorted(expected.map(([module, sides]) => [module, Object.keys(sides)])),
      );
    });

    test("PUT_IDS has every PUT whose object says its own id, with the URL parameter that id is for, and no other", () => {
      const documentFile = join(import.meta.dirname, "..", "src", "gen", file.replace(".ts", ""), "openapi.json");
      const { schemas } = (JSON.parse(readFileSync(documentFile, "utf8")) as Document).components;
      const ids: Record<string, string> = PUT_IDS;
      const puts = expected.flatMap(([, sides]) => Object.values(sides).flatMap((rule) => rule.operations.filter((op) => op.method === "PUT")));
      assert.ok(puts.length > 5);
      for (const { name, pathParams, request } of puts) {
        const last = pathParams.at(-1)?.name ?? "";
        const { properties = {} } = schemas[request?.object ?? ""] ?? {};
        // A charging profile does not say which session it is for, and a hub's client is named by its owner alone.
        const saysItsId = last !== "party_id" && ["id", "uid", last].some((field) => field in properties);
        assert.equal(ids[name], saysItsId ? last : undefined, name);
      }
    });

    for (const [module, sides] of expected) {
      for (const [side, rule] of Object.entries(sides)) {
        test(`${module} ${side}`, () => {
          const iface = modules.get(module)?.get(side);
          assert.ok(iface, `Modules has no ${module}.${side}`);
          const body = interfaces.get(iface);
          assert.ok(body !== undefined, `no interface ${iface}`);
          const methods = [...body.matchAll(/^ {2}(\w+\??): (\w+)</gm)].map(([, method, type]) => `${method}: ${type}`);
          assert.deepEqual(methods.sort(), rule.operations.map((op) => `${op.name}: ${op.need ? "OptionalHandle" : "Handle"}`).sort());
        });
      }
    }
  });
}

// The derived client types, checked by the compiler.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** The same shape, each assignable to the other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const assertType = <T extends true>(): T | undefined => undefined;

test("types: the fields every event has are exported, for a listener of every event", () => {
  assertType<Equal<About["platformId"], string | undefined>>();
});

test("types: the calls are derived from the handler interfaces: the operations of both sides of a module, by name", () => {
  type Locations = Calls["locations"];
  // A PUT takes its object, which says its own id and whose it is, and then the call's options.
  type Put = Parameters<Locations["putLocation"]>;
  assertType<Equal<Put, [body: Location, options?: CallOptions]>>();
  // Each returns how it went; a push has no data.
  assertType<Equal<ReturnType<Locations["putLocation"]>, Promise<ClientResult<undefined>>>>();
  // What the object does not say comes first, as plain strings.
  assertType<Same<Parameters<Locations["putEvse"]>[0], { location_id: string; country_code?: string; party_id?: string }>>();
  assertType<Same<Parameters<Locations["putConnector"]>[0], { location_id: string; evse_uid: string; country_code?: string; party_id?: string }>>();
  assertType<Same<Parameters<Locations["patchLocation"]>[0], { location_id: string; country_code?: string; party_id?: string }>>();
  // A list is read one page at a time, with the filters or the next page.
  assertType<Equal<ReturnType<Locations["listLocations"]>, Promise<ClientResult<Location[], ListPage<Location>>>>>();
  type ListOf = Parameters<Locations["listLocations"]>;
  assertType<Equal<ListOf["length"], 0 | 1 | 2>>();
  assertType<Same<NonNullable<ListOf[0]>, { date_from?: DateTime; date_to?: DateTime; offset?: number; limit?: number; next?: string }>>();
  assertType<Equal<ReturnType<Locations["getConnector"]>, Promise<ClientResult<Connector>>>>();
  // Every call takes its options last.
  const read = undefined as unknown as Locations;
  void (() => read.getLocation({ location_id: "LOC1" }));
  void (() => read.getLocation({ location_id: "LOC1", country_code: "IN", party_id: "ACM" }, { timeoutMs: 500 }));
  // @ts-expect-error a location is read by its id
  void (() => read.getLocation({}));
  // @ts-expect-error a PUT takes no id beside its object
  void (() => read.putLocation({ location_id: "LOC1" }, undefined as unknown as Location));
  // A call names no side.
  // @ts-expect-error
  void (() => read.receiver);
  // @ts-expect-error
  void (() => read.sender);
  // A result posted to a response_url carries its ref for the handler; the client posts it to the response_url the platform gave.
  assertType<Equal<Parameters<CommandsSender["postCommandResult"]>[0]["params"]["ref"], string | undefined>>();
  assertType<Equal<Parameters<Calls["commands"]["postCommandResult"]>, [responseUrl: string, body: CommandResult, options?: CallOptions]>>();
  assertType<Equal<Parameters<Calls["chargingprofiles"]["postChargingProfileResult"]>[0], string>>();
  assertType<Equal<Parameters<Calls["chargingprofiles"]["postChargingProfileResult"]>["length"], 2 | 3>>();
  // A CDR is read from the URL that posting it gave.
  assertType<Equal<Parameters<Calls["cdrs"]["getCdr"]>, [url: string, options?: CallOptions]>>();
});

test("types: a handler receives what server middleware saw, with the query and the issues", () => {
  type InHandler = Parameters<v221.LocationsReceiver["putLocation"]>[0];
  type Both = keyof Exchange | "fromParty" | "toParty" | "values";
  assertType<Equal<keyof ServerRequest, Both>>();
  assertType<Equal<keyof InHandler, Both | "query" | "issues">>();
  assertType<Equal<InHandler, OcpiRequest<InHandler["params"], InHandler["query"]>>>();
});

test("types: a method OCPI makes optional is implemented or notImplemented, and a required one is implemented", () => {
  const rest = { sendReserveNow: notImplemented, sendCancelReservation: notImplemented, sendUnlockConnector: notImplemented };
  const accept = () => ({ result: "ACCEPTED", timeout: 30 }) as const;
  const decided: v221.CommandsReceiver = { ...rest, sendStartSession: accept, sendStopSession: accept };
  // @ts-expect-error sendStopSession is left out
  const leftOut: v221.CommandsReceiver = { ...rest, sendStartSession: accept };
  // @ts-expect-error OCPI requires getTariff
  const required: Pick<v221.TariffsReceiver, "getTariff"> = { getTariff: notImplemented };
  void [decided, leftOut, required];
  // Start and stop go together, and so do reserve and cancel; unlock is on its own.
  const none = { ...rest, sendStartSession: notImplemented, sendStopSession: notImplemented };
  const pairs: v230.CommandsReceiver[] = [none, { ...none, sendReserveNow: accept, sendCancelReservation: accept }, { ...none, sendUnlockConnector: accept }];
  // @ts-expect-error start without stop
  pairs.push({ ...none, sendStartSession: accept });
  // @ts-expect-error cancel without reserve
  pairs.push({ ...none, sendCancelReservation: accept });
  // A class can be the handler: it implements the methods, and is checked as a pair where it is given.
  class Commands implements v221.CommandsReceiverMethods {
    sendStartSession = accept;
    sendStopSession = accept;
    sendReserveNow = notImplemented;
    sendCancelReservation = notImplemented;
    sendUnlockConnector = notImplemented;
  }
  pairs.push(new Commands());
  // The client has the call either way: it is the platform that decides whether to support it.
  assertType<Equal<ReturnType<Calls["commands"]["sendStopSession"]>, Promise<ClientResult<v221.CommandResponse>>>>();
});

test("types: a list is typed by its module", () => {
  // Never called: the compiler checks these calls.
  const calls = async (c221: OcpiClient<"2.2.1">, c230: OcpiClient<"2.3.0">) => {
    const them: Party = { country_code: "IN", party_id: "CPO", role: "CPO" };
    const result = await c221.party(them).locations.listLocations();
    if (result.outcome !== "valid") return;
    const location: v221.Location | undefined = result.data[0];
    // @ts-expect-error a Location is not a CDR
    const cdr: v221.CDR | undefined = result.data[0];
    const bookings = await c230.party(them).bookings.listBookings();
    const booking: v230.Booking | undefined = bookings.outcome === "invalid" ? bookings.data[0] : undefined;
    // @ts-expect-error commands has no list
    void c221.party(them).commands.listCommands;
    void [location, cdr, booking];
  };
  void calls;
});

test("types: ocpiVersion types a server's handlers and a client's calls", () => {
  const baseUrl = "https://emsp.example.com/ocpi";
  const identities: Party[] = [{ country_code: "NL", party_id: "EMS", role: "EMSP", business_details: { name: "Example eMSP" } }];
  const registry = memoryPlatformRegistry();
  const cpo: Party = { country_code: "IN", party_id: "CPO", role: "CPO" };
  // Never called: the compiler checks these calls.
  const calls = (bookings: v230.BookingsReceiver, tokens: v221.TokensReceiver) => {
    const c221 = createOcpiClient({ ocpiVersion: "2.2.1", identities, registry });
    const c230 = createOcpiClient({ ocpiVersion: "2.3.0", identities, registry });
    assertType<Equal<typeof c221, OcpiClient<"2.2.1">>>();
    assertType<Equal<typeof c230, OcpiClient<"2.3.0">>>();
    void createOcpiServer({ ocpiVersion: "2.2.1", identities, registry, baseUrl, handlers: { tokens: { receiver: tokens } } });
    void createOcpiServer({ ocpiVersion: "2.3.0", identities, registry, baseUrl, handlers: { bookings: { receiver: bookings } } });
    void c230.party(cpo).bookings;
    // @ts-expect-error bookings came with OCPI 2.3.0
    void c221.party(cpo).bookings;
    // @ts-expect-error bookings came with OCPI 2.3.0
    void createOcpiServer({ ocpiVersion: "2.2.1", identities, registry, baseUrl, handlers: { bookings: { receiver: bookings } } });
    // @ts-expect-error a handler of the other side: a tokens sender has other methods
    void createOcpiServer({ ocpiVersion: "2.2.1", identities, registry, baseUrl, handlers: { tokens: { sender: tokens } } });
    // @ts-expect-error OCPI 2.1.1 is not spoken
    void createOcpiClient({ ocpiVersion: "2.1.1", identities, registry });
    // @ts-expect-error HUB is no role of ours
    void createOcpiClient({ ocpiVersion: "2.2.1", identities: [{ ...identities[0], role: "HUB" }], registry });
  };
  void calls;
});
