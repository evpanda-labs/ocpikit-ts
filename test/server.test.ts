// A CPO and an eMSP, both built with ocpikit, talking to each other in
// memory: the handshake, pushing, lists, commands, and the errors.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { inspect } from "node:util";
import type {
  ClientMiddleware,
  ClientResult,
  Endpoint,
  ListPage,
  Party,
  Platform,
  PlatformRegistry,
  Role,
  ServerRequest,
  VersionNumber,
  v221,
  v230,
} from "../src/index.ts";
import { CiString, DateTime, Decimal, memoryPlatformRegistry, notImplemented, OcpiError, OcpikitError, PlatformError } from "../src/index.ts";
import type { Ocpi, Setup, TestRegistry } from "./stand-ins.ts";
import {
  auth,
  connected,
  dataOf,
  envelope,
  hasCode,
  location,
  network,
  ocpi,
  onEvery,
  outcomeOf,
  readOf,
  standIns,
  statusesOf,
  testRegistry,
  unused,
  written,
} from "./stand-ins.ts";

standIns();

// Each company as itself (an identity) and as the other one knows it (a party).
const cpoUs: Party = { country_code: "IN", party_id: "CPO", role: "CPO", business_details: { name: "Example CPO" } };
const emspUs: Party = { country_code: "NL", party_id: "EMS", role: "EMSP", business_details: { name: "Example eMSP" } };
const cpoThem: Party = { country_code: "IN", party_id: "CPO", role: "CPO" };
const emspThem: Party = { country_code: "NL", party_id: "EMS", role: "EMSP" };

const token: v221.Token = {
  country_code: "NL",
  party_id: CiString.of("EMS"),
  uid: CiString.of("0102AB"),
  type: "RFID",
  contract_id: CiString.of("NL-EMS-C12345678-X"),
  issuer: "Example eMSP",
  valid: true,
  whitelist: "ALLOWED",
  last_updated: DateTime.of("2026-10-26T10:00:00Z"),
};

/** A Commands receiver that supports no command. */
const noCommands: v221.CommandsReceiver = {
  sendStartSession: notImplemented,
  sendStopSession: notImplemented,
  sendReserveNow: notImplemented,
  sendCancelReservation: notImplemented,
  sendUnlockConnector: notImplemented,
};

let cpo: Ocpi<"2.2.1">;
let emsp: Ocpi<"2.2.1">;
/** The eMSP as the CPO's registry has it, and the CPO as the eMSP's does. */
let emspId: string;
let cpoId: string;
let cpoRegistry: PlatformRegistry;
let emspRegistry: PlatformRegistry;
let received: Map<string, v221.Location>;
let commandResults: Map<string, v221.CommandResult>;
let commanded: v221.StartSession[];
/** Every request sent between the two servers: who it was for, and its two ids. */
let sent: { to: string; method: string; path: string; requestId: string | null; correlationId: string | null }[];
/** What the CPO does while it serves getLocation, for tests of calls made inside a request. */
let whileServing: ((locationId: string) => Promise<void>) | undefined;

beforeEach(async () => {
  received = new Map();
  commandResults = new Map();
  commanded = [];
  sent = [];
  whileServing = undefined;
  cpoRegistry = memoryPlatformRegistry();
  emspRegistry = memoryPlatformRegistry();
  const cpoLocations = Array.from({ length: 5 }, (_, i) => location(`LOC${i + 1}`));
  // Requests go to whichever server owns the URL's host.
  network((req) => {
    const url = new URL(req.url);
    sent.push({
      to: url.host,
      method: req.method,
      path: url.pathname,
      requestId: req.headers.get("X-Request-ID"),
      correlationId: req.headers.get("X-Correlation-ID"),
    });
    return url.host === "cpo.test" ? cpo.fetch(req) : emsp.fetch(req);
  });

  cpo = ocpi({
    baseUrl: "https://cpo.test/ocpi",
    ocpiVersion: "2.2.1",
    maxPageSize: 2,
    identities: [cpoUs],
    registry: cpoRegistry,
    handlers: {
      locations: {
        sender: {
          listLocations(req) {
            const { offset, limit } = req.query;
            return { items: cpoLocations.slice(offset, offset + limit), total: cpoLocations.length };
          },
          async getLocation(req) {
            await whileServing?.(req.params.location_id);
            const found = cpoLocations.find((l) => l.id === req.params.location_id);
            if (!found) throw OcpiError.notFound();
            return found;
          },
          getEvse: unused,
          getConnector: unused,
        },
      },
      commands: {
        receiver: {
          ...noCommands,
          sendStartSession(_req, command) {
            if (command.location_id !== "LOC1") throw OcpiError.notFound();
            commanded.push(command);
            return { result: "ACCEPTED", timeout: 30 };
          },
          sendStopSession: () => ({ result: "UNKNOWN_SESSION", timeout: 30 }),
        },
      },
    },
  });

  emsp = ocpi({
    baseUrl: "https://emsp.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: [emspUs],
    registry: emspRegistry,
    retry: { delayMs: 0 },
    handlers: {
      locations: {
        receiver: {
          putLocation(req, body) {
            received.set(`${req.params.country_code}/${req.params.party_id}/${req.params.location_id}`, body);
          },
          getLocation: unused,
          patchLocation: unused,
          getEvse: unused,
          putEvse: unused,
          patchEvse: unused,
          getConnector: unused,
          putConnector: unused,
          patchConnector: unused,
        },
      },
      commands: {
        sender: {
          postCommandResult(req, result) {
            commandResults.set(req.params.ref ?? "", result);
          },
        },
      },
    },
  });

  // The CPO creates an invite; the eMSP accepts it, starting the handshake.
  const { platformId, ...invite } = await cpo.createInvite({ name: "An eMSP" });
  emspId = platformId;
  cpoId = (await emsp.acceptInvite(invite, { name: "A CPO" })).id;
});

describe("the handshake", () => {
  test("a platform has an id made by ocpikit, the name given, and the identity it is connected to", async () => {
    const uuid = /^[0-9a-f-]{36}$/;
    assert.match(emspId, uuid);
    assert.match(cpoId, uuid);
    const kept = await cpoRegistry.getPlatformById(emspId);
    assert.deepEqual([kept?.name, kept?.identity, kept?.hub, kept?.status], ["An eMSP", { country_code: "IN", party_id: "CPO" }, false, "REGISTERED"]);
    assert.equal((await emspRegistry.getPlatformById(cpoId))?.name, "A CPO");
    assert.deepEqual(
      (await cpoRegistry.listParties(emspId)).map((p) => `${p.country_code}-${p.party_id} ${p.role} ${p.status}`),
      ["NL-EMS EMSP CONNECTED"],
    );
  });

  test("unregister ends it on our side when the platform has ended it already: it no longer knows our token, or us as registered", async () => {
    const credentials: Endpoint = { identifier: "credentials", role: "SENDER", url: "https://cpo.test/ocpi/2.2.1/credentials" };
    const serving = (registry: PlatformRegistry) => ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry });
    const refused = (status: number) => new Response(JSON.stringify({ status_code: 2000, status_message: "no" }), { status });
    for (const status of [401, 405]) {
      const registry = connected("cpo", emspUs, [cpoThem], { endpoints: [credentials] });
      const server = serving(registry);
      const methods: string[] = [];
      network((req) => {
        methods.push(req.method);
        return refused(status);
      });
      await server.unregister("cpo");
      assert.deepEqual(methods, ["DELETE"]);
      const kept = await registry.getPlatformById("cpo");
      assert.deepEqual([kept?.status, kept?.outgoingToken, kept?.incomingToken], ["SUSPENDED", undefined, undefined]);
    }
    // Any other answer is an error and the platform stays registered: nothing is known of what it did.
    const registry = connected("cpo", emspUs, [cpoThem], { endpoints: [credentials] });
    network(() => refused(500));
    await assert.rejects(serving(registry).unregister("cpo"), PlatformError);
    assert.equal((await registry.getPlatformById("cpo"))?.status, "REGISTERED");
  });
});

describe("the OCPI version", () => {
  const sender: v221.LocationsSender = {
    listLocations: () => ({ items: [location("LOC1")], total: 1 }),
    getLocation: () => location("LOC1"),
    getEvse: unused,
    getConnector: unused,
  };
  const versionsOf = async (server: Ocpi): Promise<{ status: number; versions: string[] }> => {
    const invite = await server.createInvite();
    const res = await server.fetch(new Request(invite.versionsUrl, { headers: { Authorization: auth(invite.token) } }));
    const body = (await res.json()) as { data?: { version: string }[] };
    return { status: res.status, versions: (body.data ?? []).map((v) => v.version) };
  };

  /** Two servers that reach each other: a CPO at a.test with Locations, an eMSP at b.test. */
  const pair = <A extends VersionNumber, B extends VersionNumber>(
    [versionA, versionB]: [A, B],
    [registryA, registryB]: [PlatformRegistry, PlatformRegistry] = [memoryPlatformRegistry(), memoryPlatformRegistry()],
  ) => {
    const a = ocpi({
      baseUrl: "https://a.test/ocpi",
      ocpiVersion: versionA,
      identities: [cpoUs],
      handlers: { locations: { sender } } as never,
      registry: registryA,
    });
    const b = ocpi({ baseUrl: "https://b.test/ocpi", ocpiVersion: versionB, identities: [emspUs], registry: registryB });
    network((req) => (new URL(req.url).host === "a.test" ? a.fetch(req) : b.fetch(req)));
    return { a, b };
  };

  test("a server offers its own version and no other, and platforms connect and call in it", async () => {
    for (const version of ["2.2.1", "2.3.0"] as const) {
      const { a, b } = pair([version, version]);
      assert.deepEqual(await versionsOf(a), { status: 200, versions: [version] });
      const platform = await b.acceptInvite(await a.createInvite());
      assert.equal(platform.version, version);
      assert.equal(platform.endpoints.find((e) => e.identifier === "locations")?.url, `https://a.test/ocpi/${version}/locations`);
      const calls: v221.Calls | v230.Calls = b.party(cpoThem);
      assert.equal((await dataOf(await calls.locations.getLocation({ location_id: "LOC1" }))).id, "LOC1");
    }
  });

  test("a platform that does not speak the server's version cannot connect: no common version, and nothing is kept", async () => {
    const registries: [PlatformRegistry, TestRegistry] = [testRegistry(), testRegistry()];
    const { a, b } = pair(["2.2.1", "2.3.0"], registries);
    await assert.rejects(b.acceptInvite(await a.createInvite()), /No common version: this server speaks 2\.3\.0, they offer 2\.2\.1/);
    assert.deepEqual(await registries[1].listPlatforms(), []);
  });

  test("a platform registered for the version spoken before: a call says so, and updateCredentials moves it over", async () => {
    const registries: [PlatformRegistry, PlatformRegistry] = [memoryPlatformRegistry(), memoryPlatformRegistry()];
    const before = pair(["2.2.1", "2.2.1"], registries);
    const { platformId, ...invite } = await before.a.createInvite();
    const { id } = await before.b.acceptInvite(invite);
    const { b } = pair(["2.3.0", "2.3.0"], registries);
    const mismatch = (err: unknown) =>
      hasCode("version_mismatch")(err) && /registered for OCPI 2\.2\.1 and this client speaks 2\.3\.0; updateCredentials moves it over/.test(err.message);
    await assert.rejects(b.party(cpoThem).locations.getLocation({ location_id: "LOC1" }), mismatch);
    await assert.rejects(b.party(cpoThem).locations.listLocations(), mismatch);
    assert.equal((await b.updateCredentials(id)).version, "2.3.0");
    assert.equal((await registries[0].getPlatformById(platformId))?.version, "2.3.0");
    assert.equal((await dataOf(b.party(cpoThem).locations.getLocation({ location_id: "LOC1" }))).id, "LOC1");
  });
});

describe("sending", () => {
  test("an invalid object is refused before anything is sent", async () => {
    const broken = { ...location("LOC9"), coordinates: { latitude: "18.5", longitude: "73.856743" } };
    await assert.rejects(cpo.party(emspThem).locations.putLocation(broken), hasCode("invalid_object"));
    assert.equal(received.size, 0);
  });

  test("the client sends nothing under a party that is not one of ours for the platform", async () => {
    const foreign = (err: unknown) => hasCode("foreign_party")(err) && /DE-OTH is not IN-CPO, the identity this platform is connected to/.test(err.message);
    await assert.rejects(cpo.party(emspThem).locations.putLocation(location("LOC1", { country_code: "DE", party_id: CiString.of("OTH") })), foreign);
    assert.equal(received.size, 0);
  });

  test("an OCPI error from a handler reaches the caller", async () => {
    const refused = await outcomeOf(emsp.party(cpoThem).locations.getLocation({ location_id: "NOPE" }), "refused");
    assert.deepEqual([refused.ocpiStatus, refused.httpStatus, refused.data], [2003, 404, undefined]);
  });

  test("an OcpiError has an HTTP status that can be answered", () => {
    for (const status of [204, 99, 2001, 301, 600, 404.5]) assert.throws(() => new OcpiError(2000, "x", status), RangeError);
    assert.deepEqual([new OcpiError(2000, "x").httpStatus, new OcpiError(2000, "x", 403).httpStatus], [200, 403]);
  });

  test("whatever a handler throws, the platform gets an answer", async () => {
    const errors: string[] = [];
    cpo.on("handler.failed", (e) => void errors.push(e.error));
    for (const thrown of [Object.create(null), null, undefined, "no database", new Error("no database"), new TypeError()]) {
      whileServing = () => Promise.reject(thrown);
      const refused = await outcomeOf(emsp.party(cpoThem).locations.getLocation({ location_id: CiString.of("LOC1") }), "refused");
      assert.equal(refused.ocpiStatus, 3000);
      assert.ok(!refused.message?.includes("no database"), refused.message);
    }
    assert.deepEqual(errors, ["something was thrown that has no text", "null", "undefined", "no database", "no database", "TypeError"]);
  });

  test("every OcpiError helper has a default message", () => {
    const answers = [OcpiError.invalid(), OcpiError.notFound(), OcpiError.notEnoughInformation()].map((e) => [e.ocpiStatus, e.httpStatus, e.message]);
    assert.deepEqual(answers, [
      [2001, 200, "Invalid or missing parameters"],
      [2000, 404, "Not found"],
      [2002, 200, "Not enough information"],
    ]);
  });

  test("a command and its result, through responseUrl", async () => {
    const response = await dataOf(
      emsp.party(cpoThem).commands.sendStartSession({
        response_url: emsp.responseUrl("commands", "cmd-1"),
        token,
        location_id: CiString.of("LOC1"),
      }),
    );
    assert.deepEqual(response, { result: "ACCEPTED", timeout: 30 });
    // The CPO later posts the result to the response_url the command came with.
    const [command] = commanded;
    assert.equal(command?.response_url, "https://emsp.test/ocpi/2.2.1/commands/cmd-1");
    await readOf(cpo.party(emspThem).commands.postCommandResult(command?.response_url ?? "", { result: "ACCEPTED" }));
    assert.deepEqual([...commandResults], [["cmd-1", { result: "ACCEPTED" }]]);
  });

  test("a response_url's ref is read with or without a slash after it, and one a URL cannot carry is refused", async () => {
    const { outgoingToken = "" } = (await cpoRegistry.getPlatformById(emspId)) ?? {};
    const headers = { Authorization: auth(outgoingToken) };
    for (const slash of ["", "/"]) {
      const url = `${emsp.responseUrl("commands", "a/b 1")}${slash}`;
      assert.deepEqual(await statusesOf(emsp.fetch(new Request(url, { method: "POST", headers, body: '{"result":"ACCEPTED"}' }))), [200, 1000]);
    }
    assert.deepEqual([...commandResults.keys()], ["a/b 1"]);
    for (const ref of ["", ".", ".."]) assert.throws(() => emsp.responseUrl("commands", ref), OcpikitError);
  });

  test("a command goes out only with a token of one of our parties, and is taken only with one of the caller's", async () => {
    const start = (server: Ocpi<"2.2.1">, party_id: string) =>
      server.party(cpoThem).commands.sendStartSession({
        response_url: emsp.responseUrl("commands", "c"),
        token: { ...token, party_id: CiString.of(party_id) },
        location_id: CiString.of("LOC1"),
      });
    await assert.rejects(start(emsp, "OTH"), (err: unknown) => err instanceof OcpikitError && err.code === "foreign_party");
    // Another server, which sends whatever it is told to.
    const platform = await emspRegistry.getPlatformById(cpoId);
    const res = await cpo.fetch(
      new Request("https://cpo.test/ocpi/2.2.1/commands/START_SESSION", {
        method: "POST",
        headers: { Authorization: auth(platform?.outgoingToken ?? "") },
        body: JSON.stringify({ response_url: "https://emsp.test/r", token: { ...token, party_id: "OTH" }, location_id: "LOC1" }),
      }),
    );
    assert.deepEqual(await statusesOf(res), [200, 2001]);
    assert.match(await res.text(), /NL-OTH is not a party of the calling platform with the role EMSP/);
    assert.deepEqual(commanded, []);
  });

  test("a command for a location the CPO does not know is answered 2003 with the command REJECTED, over HTTP 200, as OCPI shows it", async () => {
    const start = { response_url: emsp.responseUrl("commands", "cmd-3"), token, location_id: CiString.of("NOPE") };
    const refused = await outcomeOf(emsp.party(cpoThem).commands.sendStartSession(start), "refused");
    assert.deepEqual([refused.httpStatus, refused.ocpiStatus], [200, 2003]);
    // On the wire, the data says REJECTED too.
    const platform = await emspRegistry.getPlatformById(cpoId);
    const res = await cpo.fetch(
      new Request("https://cpo.test/ocpi/2.2.1/commands/START_SESSION", {
        method: "POST",
        headers: { Authorization: auth(platform?.outgoingToken ?? "") },
        body: JSON.stringify(start),
      }),
    );
    const { status_code, data } = (await res.json()) as { status_code: number; data: unknown };
    assert.deepEqual([res.status, status_code, data], [200, 2003, { result: "REJECTED", timeout: 0 }]);
    assert.deepEqual(commanded, []);
  });

  test("a PUT whose handler says the object is new to it is answered HTTP 201, as OCPI asks; a replaced object, and a PATCH, HTTP 200", async () => {
    const stored = new Set<string>();
    const seen: number[] = [];
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("cpo", emspUs, [cpoThem]),
      afterHandle: [(req) => void seen.push(req.response.httpStatus)],
      handlers: {
        locations: {
          receiver: {
            putLocation(req) {
              const known = stored.has(req.params.location_id);
              stored.add(req.params.location_id);
              return { created: !known };
            },
            // A PATCH creates nothing, so what it returns is not read.
            patchLocation: () => ({ created: true }) as unknown as undefined,
            getLocation: unused,
            getEvse: unused,
            putEvse: unused,
            patchEvse: unused,
            getConnector: unused,
            putConnector: unused,
            patchConnector: unused,
          },
        },
      },
    });
    const send = (method: string, body: unknown) =>
      server.fetch(
        new Request("https://emsp.test/ocpi/2.2.1/locations/IN/CPO/LOC1", { method, headers: { Authorization: "Token from-cpo" }, body: JSON.stringify(body) }),
      );
    assert.deepEqual(await statusesOf(send("PUT", location("LOC1"))), [201, 1000]);
    assert.deepEqual(await statusesOf(send("PUT", location("LOC1"))), [200, 1000]);
    assert.deepEqual(await statusesOf(send("PATCH", { last_updated: "2026-10-26T11:00:00Z" })), [200, 1000]);
    assert.deepEqual(seen, [201, 200, 200]);
  });

  test("a command that is notImplemented is answered NOT_SUPPORTED, as OCPI has it", async () => {
    const answer = await dataOf(
      emsp.party(cpoThem).commands.sendCancelReservation({ response_url: emsp.responseUrl("commands", "cmd-2"), reservation_id: CiString.of("R1") }),
    );
    assert.deepEqual(answer, { result: "NOT_SUPPORTED", timeout: 0 });
  });

  test("any other method that is notImplemented is answered 501, OCPI 2000", async () => {
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("cpo", emspUs, [cpoThem]),
      handlers: { tokens: { sender: { listTokens: unused, authorizeToken: notImplemented } } },
    });
    const res = await server.fetch(
      new Request("https://emsp.test/ocpi/2.2.1/tokens/0102AB/authorize", { method: "POST", headers: { Authorization: "Token from-cpo" } }),
    );
    const { status_code, status_message } = (await res.json()) as { status_code: number; status_message: string };
    assert.deepEqual([res.status, status_code, status_message], [501, 2000, "authorizeToken is not implemented"]);
  });

  test("charging preferences that are notImplemented are answered as OCPI has it for an EVSE that cannot use them: 404", async () => {
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: connected("emsp", cpoUs, [emspThem]),
      handlers: { sessions: { sender: { listSessions: unused, putChargingPreferences: notImplemented } } },
    });
    const res = await server.fetch(
      new Request("https://cpo.test/ocpi/2.2.1/sessions/S1/charging_preferences", {
        method: "PUT",
        headers: { Authorization: "Token from-emsp" },
        body: JSON.stringify({ profile_type: "GREEN" }),
      }),
    );
    assert.deepEqual(await statusesOf(res), [404, 2001]);
  });
});

// For the tests below that make servers of their own: a platform registered with our CPO, and what it is sent.
const registered = (endpoints: Endpoint[] = [], platform: Partial<Platform> = {}) => connected("platform", cpoUs, [emspThem], { endpoints, ...platform });
const byPlatform = { Authorization: auth("from-platform") };

// A platform's Locations list, two objects a page, as what answers the calls to it.
const platformList = (url: string, all: v221.Location[], link: (next: string) => string, before?: (call: number) => void) => {
  let calls = 0;
  return (req: Request): Promise<Response> => {
    before?.(++calls);
    const offset = Number(new URL(req.url).searchParams.get("offset") ?? 0);
    const headers = new Headers({ "X-Total-Count": String(all.length), "X-Limit": "2" });
    if (offset + 2 < all.length) headers.set("Link", link(`${url}?offset=${offset + 2}&limit=2`));
    return Promise.resolve(envelope(all.slice(offset, offset + 2), { headers }));
  };
};
const listedBy = async (answer: (req: Request) => Promise<Response>, url: string): Promise<string[]> => {
  const registry = connected("platform", emspUs, [cpoThem], { endpoints: [{ identifier: "locations", role: "SENDER", url }] });
  const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry });
  network(answer);
  return everyId(server.party(cpoThem).locations.listLocations);
};

// What a server that is a CPO sends to its eMSP platform.
const calling = (
  endpoints: Endpoint[],
  answer: (req: Request) => Response | Promise<Response>,
  config: Partial<Setup<"2.2.1">> = {},
  platform: Partial<Platform> = {},
) => {
  network(answer);
  return ocpi({
    baseUrl: "https://cpo.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: [cpoUs],
    blockInvalidRequests: false,
    retry: { attempts: 1 },
    registry: registered(endpoints, platform),
    ...config,
  });
};
const cdr = (country: string, party: string) => ({ country_code: country, party_id: party, id: "CDR1" }) as unknown as v221.CDR;

// What the framework does around every handler, so that no handler does it.
const plainSender = (config: Partial<Setup<"2.2.1">> = {}) =>
  ocpi({
    baseUrl: "https://cpo.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: [cpoUs],
    registry: registered(),
    handlers: {
      locations: {
        sender: { listLocations: () => ({ items: [], total: 0 }), getLocation: () => location("LOC1"), getEvse: unused, getConnector: unused },
      },
    },
    ...config,
  });
const locationsOf = "https://cpo.test/ocpi/2.2.1/locations";
const ids = { "X-Request-ID": "req-1", "X-Correlation-ID": "corr-1" };

describe("lists", () => {
  test("a list is read a page at a time, and page.next asks for the one after it", async () => {
    const { listLocations } = emsp.party(cpoThem).locations;
    const first = await outcomeOf(listLocations(), "valid");
    assert.deepEqual(
      first.data.map((l) => l.id),
      ["LOC1", "LOC2"],
    );
    assert.deepEqual([first.page.total, first.page.limit, first.page.rejected, first.issues], [5, 2, [], []]);
    // A plain string: it can be stored, and the list read on later.
    const next: unknown = JSON.parse(JSON.stringify(first.page.next));
    const second = await readOf(listLocations({ next: next as string }));
    const third = await readOf(listLocations({ next: second.page.next }));
    assert.deepEqual(
      [...second.data, ...third.data].map((l) => l.id),
      ["LOC3", "LOC4", "LOC5"],
    );
    assert.equal(third.page.next, undefined);
    assert.deepEqual(
      sent.slice(-3).map((c) => [c.method, c.path]),
      Array.from({ length: 3 }, () => ["GET", "/ocpi/2.2.1/locations"]),
    );
  });

  test("filters go with the first page, and the platform keeps them in the next one", async () => {
    const asked: string[] = [];
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: cpoRegistry,
      maxPageSize: 1,
      handlers: {
        locations: {
          sender: {
            listLocations(req) {
              asked.push(`${req.query.date_from} ${req.query.offset} ${req.query.limit}`);
              return { items: [location(`L${req.query.offset}`)], total: 2 };
            },
            getLocation: unused,
            getEvse: unused,
            getConnector: unused,
          },
        },
      },
    });
    network((req) => server.fetch(req));
    const from = "2026-12-01T00:00:00Z";
    const { page } = await readOf(emsp.party(cpoThem).locations.listLocations({ date_from: DateTime.of(from), limit: 10 }));
    await readOf(emsp.party(cpoThem).locations.listLocations({ next: page.next }));
    assert.deepEqual(asked, [`${from} 0 1`, `${from} 1 1`]);
  });

  test("the server writes X-Total-Count, X-Limit and the next Link from baseUrl", async () => {
    const res = await cpo.fetch(
      new Request("https://cpo.test/ocpi/2.2.1/locations?offset=2&limit=50", { headers: { Authorization: await tokenHeaderOf(emsp, cpo) } }),
    );
    assert.deepEqual(await statusesOf(res), [200, 1000]);
    assert.equal(res.headers.get("X-Total-Count"), "5");
    assert.equal(res.headers.get("X-Limit"), "2"); // capped by maxPageSize
    assert.equal(res.headers.get("Link"), '<https://cpo.test/ocpi/2.2.1/locations?offset=4&limit=2>; rel="next"');
    // X-Limit is the most this server gives, also when fewer were asked for.
    const one = await cpo.fetch(new Request("https://cpo.test/ocpi/2.2.1/locations?limit=1", { headers: { Authorization: await tokenHeaderOf(emsp, cpo) } }));
    assert.equal(one.headers.get("X-Limit"), "2");
    assert.equal(one.headers.get("Link"), '<https://cpo.test/ocpi/2.2.1/locations?offset=1&limit=1>; rel="next"');
  });

  test("a next that is not a page of this list is refused, and nothing is sent", async () => {
    const { locations, tariffs } = emsp.party(cpoThem);
    const { page } = await readOf(locations.listLocations());
    const url = new URL(page.next ?? "");
    const elsewhere = Object.assign(new URL(url), { host: "elsewhere.test" });
    const plain = Object.assign(new URL(url), { hash: "" });
    const another = Object.assign(new URL(url), { hash: url.hash.replace("listLocations", "listTariffs") });
    sent = [];
    const refused = (err: unknown) => hasCode("invalid_param")(err) && /next is not a page of this list/.test(err.message);
    for (const next of ["", "2", elsewhere.href, plain.href, another.href, 2]) {
      await assert.rejects(locations.listLocations({ next: next as string }), refused, String(next));
    }
    // Nor is a page of the same list as another of our identities reads it: that is another connection.
    const [ours, theirs] = [emspUs, { ...emspUs, party_id: "TWO" }];
    const registry = connected("one", ours, [cpoThem], { endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/locations" }] });
    const one = (await registry.getPlatformById("one")) as Platform;
    await registry.savePlatform({ ...one, id: "two", identity: { country_code: theirs.country_code, party_id: theirs.party_id }, incomingToken: "from-two" });
    await registry.saveParties("two", [{ ...cpoThem, status: "CONNECTED", last_updated: one.last_updated }]);
    const { party } = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [ours, theirs], registry });
    const reached = globalThis.fetch;
    const answer = JSON.stringify({ status_code: 1000, data: [location("LOC1")] });
    const link = { Link: '<https://platform.test/locations?offset=2>; rel="next"' };
    network((req) => new Response(answer, { headers: req.url.includes("offset") ? {} : link }));
    const first = await readOf(party(cpoThem, { identity: ours }).locations.listLocations());
    await assert.rejects(party(cpoThem, { identity: theirs }).locations.listLocations({ next: first.page.next }), refused);
    await readOf(party(cpoThem, { identity: ours }).locations.listLocations({ next: first.page.next }));
    globalThis.fetch = reached;
    // Locations' next page is none of Tariffs'. The CPO has no tariffs, which is told first.
    await assert.rejects(tariffs.listTariffs({ next: page.next }), hasCode("no_endpoint"));
    assert.deepEqual(sent, []);
  });

  test("an empty page is the last, also when it links one more", async () => {
    // A platform that filters after it pages: its second page is empty and still links a third, which is not asked for.
    const registry = connected("cpo", emspUs, [cpoThem], { endpoints: [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }] });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry });
    const page = (items: unknown[], next?: number) =>
      envelope(items, { headers: next === undefined ? {} : { Link: `<https://cpo.test/ocpi/locations?offset=${next}&limit=2>; rel="next"` } });
    const asked: string[] = [];
    network((req) => {
      const offset = new URL(req.url).searchParams.get("offset") ?? "0";
      asked.push(offset);
      if (offset === "0") return page([location("LOC1"), location("LOC2")], 2);
      return offset === "2" ? page([], 4) : page([location("LOC3")]);
    });
    assert.deepEqual(await everyId(server.party(cpoThem).locations.listLocations), ["LOC1", "LOC2"]);
    assert.deepEqual(asked, ["0", "2"]);
    // This platform says neither how many there are nor how many a page has.
    const { page: last } = await readOf(server.party(cpoThem).locations.listLocations());
    assert.deepEqual([last.total, last.limit], [undefined, undefined]);
  });

  test("a page may hold no fewer than one object, starts at no less than zero, and its next page keeps the filters", async () => {
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered(),
      handlers: {
        locations: {
          sender: { listLocations: () => ({ items: [location("LOC1")], total: 3 }), getLocation: unused, getEvse: unused, getConnector: unused },
        },
      },
    });
    const get = (query: string) => server.fetch(new Request(`https://cpo.test/ocpi/2.2.1/locations?${query}`, { headers: byPlatform }));
    assert.deepEqual(await statusesOf(get("limit=0")), [200, 2001]);
    assert.deepEqual(await statusesOf(get("offset=-1")), [200, 2001]);
    assert.equal(
      ((await (await get("limit=0")).json()) as { status_message: string }).status_message,
      "The query parameter offset must be 0 or more, and limit 1 or more",
    );
    assert.deepEqual(await statusesOf(get("limit=ten")), [200, 2001]);
    assert.deepEqual(await statusesOf(get(`offset=${"9".repeat(400)}`)), [200, 2001]);
    const first = await get("date_from=2026-10-26T10:00:00Z&limit=1");
    assert.equal(first.headers.get("Link"), '<https://cpo.test/ocpi/2.2.1/locations?date_from=2026-10-26T10%3A00%3A00Z&offset=1&limit=1>; rel="next"');
  });

  test("sessions are listed from the date_from you give, which OCPI requires: without one the call is refused, and nothing is sent", async () => {
    const asked: string[] = [];
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], {
        endpoints: [
          { identifier: "sessions", role: "SENDER", url: "https://platform.test/ocpi/sessions" },
          { identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" },
        ],
      }),
    });
    network((req) => {
      const url = new URL(req.url);
      asked.push(`${url.pathname.split("/").pop()} ${url.searchParams.get("date_from")} ${url.searchParams.get("date_to")}`);
      return envelope([]);
    });
    const { sessions, locations } = server.party(cpoThem);
    const refused = (err: unknown) => hasCode("invalid_param")(err) && /listSessions: date_from is required/.test(err.message);
    await assert.rejects(sessions.listSessions(undefined as never), refused);
    await assert.rejects(sessions.listSessions({ date_to: DateTime.of("2026-12-22T00:00:00Z") } as never), refused);
    assert.deepEqual(asked, []);
    await readOf(sessions.listSessions({ date_from: DateTime.of("2026-12-01T00:00:00Z") }));
    // Every other list is asked as it was: OCPI makes its date_from optional.
    await readOf(locations.listLocations());
    assert.deepEqual(asked, ["sessions 2026-12-01T00:00:00Z null", "locations null null"]);
  });

  test("a list ends at a page without a Link, or at an empty page, also when a Link is always sent", async () => {
    const url = "https://platform.test/ocpi/locations";
    const all = ["A", "B", "C", "D", "E", "F"].map((id) => location(id));
    let calls = 0;
    // Two a page. link says whether the platform links one more after a page that starts at offset and has n objects.
    const platform = (link: (offset: number, n: number) => boolean) => (req: Request) => {
      calls += 1;
      const offset = Number(new URL(req.url).searchParams.get("offset") ?? 0);
      const items = all.slice(offset, offset + 2);
      const headers = new Headers(link(offset, items.length) ? { Link: `<${url}?offset=${offset + 2}&limit=2>; rel="next"` } : {});
      return Promise.resolve(envelope(items, { headers }));
    };
    const whole = async (link: (offset: number, n: number) => boolean): Promise<[string[], number]> => {
      calls = 0;
      const ids = await listedBy(platform(link), url);
      return [ids, calls];
    };
    const ids = ["A", "B", "C", "D", "E", "F"];
    assert.deepEqual(await whole((offset) => offset + 2 < all.length), [ids, 3]);
    // A full page links one more, and the empty one after the last is the end.
    assert.deepEqual(await whole((_offset, n) => n === 2), [ids, 4]);
    // One more page is always linked: the empty page past the end is the last.
    assert.deepEqual(await whole(() => true), [ids, 4]);
  });

  test("a list that is null is an empty one, and a filter that is null is one left out", async () => {
    const asked: string[] = [];
    const registry = connected("platform", emspUs, [cpoThem], {
      endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
    });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry });
    network((req) => {
      asked.push(new URL(req.url).search);
      return envelope(null);
    });
    const { data } = await outcomeOf(server.party(cpoThem).locations.listLocations({ date_from: null, limit: 5 } as never), "valid");
    assert.deepEqual([data, asked], [[], ["?limit=5"]]);
    const none = await outcomeOf(server.party(cpoThem).locations.getLocation({ location_id: "L1" }), "unreadable");
    assert.deepEqual(none.issues, [{ path: "", rule: "no_data", message: "the response to getLocation carries no data" }]);
  });

  test("a list read past 10000 pages is unreadable, by its own rule, so that a loop over page.next always ends", async () => {
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], {
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
      }),
    });
    // A platform that always links one more page.
    network((req) => {
      const offset = Number(new URL(req.url).searchParams.get("offset") ?? "0") + 1;
      return envelope([location(`LOC${offset}`)], { headers: { Link: `<https://platform.test/ocpi/locations?offset=${offset}>; rel="next"` } });
    });
    const { listLocations } = server.party(cpoThem).locations;
    const { page } = await outcomeOf(listLocations(), "valid");
    const changed = (field: string, value: string): string => {
      const next = new URL(page.next ?? "");
      const said = new URLSearchParams(next.hash.slice(1));
      said.set(field, value);
      next.hash = said.toString();
      return next.href;
    };
    // Page 10000, as page.next names it after 9999 pages.
    const { issues } = await outcomeOf(listLocations({ next: changed("page", "10000") }), "unreadable");
    assert.deepEqual(issues, [{ path: "", rule: "too_many_pages", message: "the list has more than 10000 pages: page 10000 links one more" }]);
    // The count in page.next is what ends a list: changed, it could read it forever.
    const refused = (err: unknown) => hasCode("invalid_param")(err) && /next was changed/.test(err.message);
    for (const [field, value] of [
      ["page", "0"],
      ["page", "-1"],
      ["page", "1.5"],
      ["page", "x"],
    ] as const) {
      await assert.rejects(listLocations({ next: changed(field, value) }), refused, `${field}=${value}`);
    }
  });

  test("a list whose Link header's next page is not a URL is unreadable, by its own rule", async () => {
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], {
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
      }),
    });
    network(() => envelope([location("LOC1")], { headers: { Link: '<http://[/x>; rel="next"' } }));
    const { issues } = await outcomeOf(server.party(cpoThem).locations.listLocations(), "unreadable");
    assert.deepEqual(issues, [{ path: "", rule: "bad_link", message: "the next page in the Link header is not a URL" }]);
  });

  test("a list whose next page is the same page, or whose pages go round, is the platform's error, so that no loop is endless", async () => {
    let calls = 0;
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], {
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
      }),
    });
    network((req) => {
      calls += 1;
      return envelope([location(`LOC${calls}`)], { headers: { Link: `<${req.url}>; rel="next"`, "X-Total-Count": "9" } });
    });
    const again = async (result: Promise<ClientResult<unknown, unknown>>, message?: string) => {
      const { issues } = await outcomeOf(result, "unreadable");
      assert.deepEqual(issues, [{ path: "", rule: "link_loop", message: "the next page in the Link header was already read" }], message);
    };
    const { listLocations } = server.party(cpoThem).locations;
    await again(listLocations());
    assert.equal(calls, 1);
    // A round of any length, with pages before it, and names that say nothing of an order.
    for (const [before, round] of [
      [0, 2],
      [3, 1],
      [1, 5],
      [6, 7],
    ] as const) {
      calls = 0;
      network((req) => {
        calls += 1;
        const at = Number(new URL(req.url).searchParams.get("cursor") ?? "0");
        const to = at + 1 < before + round ? at + 1 : before;
        return envelope([location(`LOC${at}`)], { headers: { Link: `<https://platform.test/ocpi/locations?cursor=${to}>; rel="next"` } });
      });
      const readAll = async () => {
        for (let next: string | undefined; ; ) {
          const result = await listLocations({ next });
          if (result.outcome !== "valid" || result.page.next === undefined) return result;
          next = result.page.next;
        }
      };
      await again(readAll(), `${before} and ${round}`);
      assert.ok(calls >= before + round && calls <= 4 * (before + round), `${calls} calls for ${before} and ${round}`);
    }
    // A fragment makes no other page: it is never sent.
    calls = 0;
    network((req) => {
      calls += 1;
      return envelope([location(`LOC${calls}`)], { headers: { Link: `<${req.url}#again>; rel="next"` } });
    });
    await again(listLocations(), "with a fragment");
    assert.equal(calls, 1);
  });

  test("a page whose objects have more than 10,000 issues is unreadable and not read to its end; under that it is read as before", async () => {
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], {
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
      }),
    });
    // An empty location has ten issues, one for each field it must have.
    let count = 2_000;
    network(() => envelope(Array(count).fill({}), { headers: { "X-Total-Count": String(count) } }));
    const { listLocations } = server.party(cpoThem).locations;
    const cut = await outcomeOf(listLocations(), "unreadable");
    assert.deepEqual(
      cut.issues.map((i) => [i.path, i.rule, i.message]),
      [["", "too_many_issues", "the page has more than 10000 issues, so it was not read to its end"]],
    );
    count = 100;
    const read = await outcomeOf(listLocations(), "invalid");
    assert.deepEqual([read.data.length, read.issues.length], [100, 1_000]);
  });

  test("the next page is found wherever rel stands in the Link header, and read against the page's own URL", async () => {
    const url = "https://platform.test/ocpi/2.2.1/locations";
    const links: ((next: string) => string)[] = [
      (to) => `<${to}>; title="next page"; rel="next"`,
      (to) => `<${url}>; rel="prev", <${to}>; rel=next`,
      (to) => `<${new URL(to).search}>; rel="next"`,
      (to) => `<locations${new URL(to).search}>; rel="last next"`,
    ];
    for (const link of links) {
      const all = ["A", "B", "C"].map((id) => location(id));
      assert.deepEqual(await listedBy(platformList(url, all, link), url), ["A", "B", "C"], link(url));
    }
  });
});

/** The ids of a whole list, read page after page. */
async function everyId(list: (params: { next?: string }) => Promise<ClientResult<{ id: string }[], ListPage<{ id: string }>>>): Promise<string[]> {
  const ids: string[] = [];
  let next: string | undefined;
  do {
    const result = await list({ next });
    if (result.outcome !== "valid" && result.outcome !== "invalid") throw new Error(`${result.outcome}: ${result.issues.map((i) => i.message).join("; ")}`);
    ids.push(...result.data.map((item) => item.id));
    next = result.page.next;
  } while (next);
  return ids;
}

describe("the server", () => {
  test("refuses to start with a handler that lacks a method the specification requires", () => {
    assert.throws(
      () =>
        ocpi({
          baseUrl: "https://x.test/ocpi",
          ocpiVersion: "2.2.1",
          registry: memoryPlatformRegistry(),
          identities: [cpoUs],
          handlers: { locations: { sender: { listLocations: unused, getLocation: unused } as unknown as v221.LocationsSender } },
        }),
      /locations sender handler needs getEvse, getConnector, which the specification requires/,
    );
  });

  test("a side set to undefined is one you do not serve; one that is no object is refused by name", () => {
    const create = (receiver: unknown) =>
      ocpi({
        baseUrl: "https://cpo.test/ocpi",
        ocpiVersion: "2.2.1",
        registry: memoryPlatformRegistry(),
        identities: [cpoUs],
        handlers: { tokens: { receiver } } as never,
      });
    create(undefined);
    assert.throws(() => create(null), /handlers\.tokens\.receiver must be an object/);
  });

  test("versions and credentials have no sides and take no handler: the server serves them itself", () => {
    for (const module of ["versions", "credentials"]) {
      const config = { baseUrl: "https://cpo.test/ocpi", ocpiVersion: "2.2.1", registry: memoryPlatformRegistry(), identities: [cpoUs] };
      assert.throws(() => ocpi({ ...config, handlers: { [module]: { sender: {} } } } as never), new RegExp(`handlers: ${module} is built in`));
      assert.equal(module in ocpi(config as never).party(emspThem), false);
    }
  });

  test("refuses to start with a hubclientinfo sender handler: ocpikit serves that side for a hub of yours", () => {
    assert.throws(
      () =>
        ocpi({
          baseUrl: "https://cpo.test/ocpi",
          ocpiVersion: "2.2.1",
          registry: memoryPlatformRegistry(),
          identities: [cpoUs],
          handlers: { hubclientinfo: { sender: { listClientInfos: unused } } },
        }),
      /ocpikit serves the hubclientinfo sender side itself, for a hub, from the registry's listConnectedClients/,
    );
  });

  test("refuses to start when a method the specification makes optional is neither implemented nor notImplemented", () => {
    const start = (receiver: object) => () =>
      ocpi({
        baseUrl: "https://x.test/ocpi",
        ocpiVersion: "2.2.1",
        registry: memoryPlatformRegistry(),
        identities: [cpoUs],
        handlers: { commands: { receiver: receiver as v221.CommandsReceiver } },
      });
    const { sendStopSession: _left, ...rest } = noCommands;
    assert.throws(
      start(rest),
      /commands receiver handler says nothing of sendStopSession, which the specification makes optional: implement each one, or set it to notImplemented/,
    );
    assert.throws(start({ ...rest, sendStopSession: undefined }), /says nothing of sendStopSession/);
    assert.throws(start({ ...rest, sendStopSession: true }), /says nothing of sendStopSession/);
    assert.doesNotThrow(start(noCommands));
  });

  test("refuses to start when one command of a pair is implemented and the other is notImplemented", () => {
    const start = (more: object) => () =>
      ocpi({
        baseUrl: "https://x.test/ocpi",
        ocpiVersion: "2.2.1",
        registry: memoryPlatformRegistry(),
        identities: [cpoUs],
        handlers: { commands: { receiver: { ...noCommands, ...more } as v221.CommandsReceiver } },
      });
    assert.throws(
      start({ sendStartSession: unused }),
      /has sendStopSession as notImplemented, but not sendStartSession: implement both, or set both to notImplemented/,
    );
    assert.throws(start({ sendStopSession: unused }), /has sendStartSession as notImplemented, but not sendStopSession/);
    assert.throws(start({ sendReserveNow: unused }), /has sendCancelReservation as notImplemented, but not sendReserveNow/);
    assert.throws(start({ sendCancelReservation: unused }), /has sendReserveNow as notImplemented, but not sendCancelReservation/);
    assert.doesNotThrow(start({ sendStartSession: unused, sendStopSession: unused }));
    assert.doesNotThrow(start({ sendReserveNow: unused, sendCancelReservation: unused }));
    assert.doesNotThrow(start({ sendUnlockConnector: unused }));
  });

  test("refuses to start when a method the specification requires is notImplemented, and names everything that is wrong", () => {
    const sender = { listSessions: notImplemented } as unknown as v221.SessionsSender;
    assert.throws(
      () =>
        ocpi({
          baseUrl: "https://x.test/ocpi",
          ocpiVersion: "2.2.1",
          registry: memoryPlatformRegistry(),
          identities: [cpoUs],
          handlers: { sessions: { sender } },
        }),
      /sessions sender handler needs listSessions, which the specification requires; and it says nothing of putChargingPreferences/,
    );
  });

  test("warns about a module a served side depends on and the server does not serve", () => {
    written.warn.length = 0;
    ocpi({
      baseUrl: "https://x.test/ocpi",
      ocpiVersion: "2.2.1",
      registry: memoryPlatformRegistry(),
      identities: [cpoUs],
      handlers: {
        commands: { receiver: noCommands },
        locations: { sender: { listLocations: unused, getLocation: unused, getEvse: unused, getConnector: unused } },
      },
    });
    assert.deepEqual(written.warn, ["ocpikit: the commands receiver side depends on the sessions module, which this server does not serve"]);
  });
});

describe("events", () => {
  /** The types of the events a server and its company's client emit while fn runs. */
  async function watch(p: Ocpi, fn: () => Promise<unknown>): Promise<string[]> {
    const seen: string[] = [];
    const off = onEvery(p, (e) => void seen.push(e.type));
    try {
      await fn();
    } finally {
      off();
    }
    return seen;
  }

  test("a push that goes well is no event on either side", async () => {
    let emspSide: string[] = [];
    const cpoSide = await watch(cpo, async () => {
      emspSide = await watch(emsp, () => cpo.party(emspThem).locations.putLocation(location("LOC1")));
    });
    assert.deepEqual([cpoSide, emspSide], [[], []]);
    assert.ok(received.has("IN/CPO/LOC1"));
  });

  test("an event says which request, operation and platform it is about, as far as they are known, and so does the log line", async () => {
    const events: unknown[] = [];
    const lines: unknown[] = [];
    const registry = connected("ems", cpoUs, [emspThem]);
    const listed = location("LOC1");
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry,
      logging: ({ durationMs, requestId, correlationId, ...line }) => {
        assert.ok(durationMs >= 0 && requestId && correlationId);
        lines.push(line);
      },
      handlers: {
        locations: {
          sender: {
            listLocations: () => ({ items: [{ ...listed, publish: "yes" } as unknown as v221.Location], total: 1 }),
            getLocation: unused,
            getEvse: unused,
            getConnector: unused,
          },
        },
      },
    });
    server.on("*", ({ time, ...event }) => {
      assert.ok(Math.abs(Date.parse(time) - Date.now()) < 60_000);
      events.push(event);
    });
    const invite = await server.createInvite();
    const ask = (path: string, token: string) => server.fetch(new Request(`https://cpo.test/ocpi/${path}`, { headers: { Authorization: `Token ${token}` } }));
    await ask("nothing-here", "from-ems");
    await ask("2.2.1/locations", "nobody's");
    await ask("2.2.1/locations", invite.token);
    await ask("2.2.1/locations?limit=few", "from-ems");
    await ask("2.2.1/locations/LOC1", "from-ems");
    await ask("2.2.1/locations", "from-ems");
    // A platform registered for the other version.
    const platform = await registry.getPlatformById("ems");
    assert.ok(platform);
    await registry.savePlatform({ ...platform, version: "2.3.0" });
    await ask("2.2.1/locations", "from-ems");

    const about = (operation: string, platformId?: string) => ({
      version: "2.2.1",
      module: "locations",
      side: "sender",
      operation,
      ...(platformId ? { platformId } : {}),
    });
    const [list, one] = ["/ocpi/2.2.1/locations", "/ocpi/2.2.1/locations/LOC1"];
    const refused = (path: string, httpStatus: number, reason: string, message: string) => ({
      type: "request.refused",
      method: "GET",
      path,
      httpStatus,
      reason,
      message,
    });
    const issues = [{ path: "[0].publish", rule: "type", message: "must be true or false", value: "yes" }];
    assert.deepEqual(events, [
      { type: "platform.invited", platformId: invite.platformId },
      refused("/ocpi/nothing-here", 404, "unknown_endpoint", "No OCPI endpoint for GET /ocpi/nothing-here"),
      { ...refused(list, 401, "unknown_token", "Unknown or missing token"), ...about("listLocations") },
      {
        ...refused(list, 401, "not_registered", "The token is only for registration: it may read versions and post credentials"),
        ...about("listLocations", invite.platformId),
      },
      { ...refused(list, 200, "invalid_request", "The query parameter limit must be a whole number"), ...about("listLocations", "ems") },
      { type: "handler.failed", ...about("getLocation", "ems"), error: "not used in this test" },
      { type: "object.flagged", ...about("listLocations", "ems"), direction: "outgoing", object: "Location", issues },
      { type: "handler.failed", ...about("listLocations", "ems"), error: "listLocations returned an invalid object: [0].publish: must be true or false" },
      {
        ...refused(list, 401, "not_registered", "The token belongs to a platform registered for OCPI 2.3.0"),
        ...about("listLocations", "ems"),
      },
    ]);
    const line = (path: string, httpStatus: number, operation?: string, platformId?: string) => ({
      direction: "incoming",
      method: "GET",
      url: path,
      httpStatus,
      ...(operation ? { operation } : {}),
      ...(platformId ? { platformId } : {}),
    });
    assert.deepEqual(lines, [
      line("/ocpi/nothing-here", 404),
      line(list, 401, "listLocations"),
      line(list, 401, "listLocations", invite.platformId),
      line(list, 200, "listLocations", "ems"),
      line(one, 200, "getLocation", "ems"),
      line(list, 200, "listLocations", "ems"),
      line(list, 401, "listLocations", "ems"),
    ]);
    assert.equal(written.warn.filter((text) => text.includes("a handler returned an invalid object")).length, 1);
  });

  test("an object that arrives with issues: the event has the request's module, side and operation, and the object's name", async () => {
    const events: unknown[] = [];
    emsp.on("*", ({ time: _time, ...event }) => void events.push(event));
    const headers = { Authorization: await tokenHeaderOf(cpo, emsp) };
    const path = "/ocpi/2.2.1/locations/IN/CPO/LOC1";
    await emsp.fetch(new Request(`https://emsp.test${path}`, { method: "PUT", headers, body: JSON.stringify({ ...location("LOC1"), publish: "yes" }) }));
    const about = { version: "2.2.1", module: "locations", side: "receiver", operation: "putLocation", platformId: cpoId };
    const issues = [{ path: "publish", rule: "type", message: "must be true or false", value: "yes" }];
    assert.deepEqual(events, [
      { type: "object.flagged", ...about, direction: "incoming", object: "Location", issues },
      {
        type: "request.refused",
        ...about,
        method: "PUT",
        path,
        httpStatus: 200,
        reason: "invalid_request",
        message: "publish: must be true or false",
      },
    ]);
  });

  test("the events of a handshake say which platform, in which version, and who started it", async () => {
    const seen: Record<"cpo" | "emsp", unknown[]> = { cpo: [], emsp: [] };
    cpo.on("*", ({ time: _time, ...event }) => void seen.cpo.push(event));
    emsp.on("*", ({ time: _time, ...event }) => void seen.emsp.push(event));
    await emsp.updateCredentials(cpoId);
    await emsp.unregister(cpoId);
    const { platformId, ...invite } = await cpo.createInvite();
    const { id } = await emsp.acceptInvite(invite);
    await assert.rejects(emsp.acceptInvite({ ...invite, token: "used-up" }), PlatformError);
    const event = (type: string, platformId: string, direction: string) => ({ type, platformId, version: "2.2.1", direction });
    assert.deepEqual(seen.cpo.slice(0, 4), [
      event("platform.updated", emspId, "incoming"),
      event("platform.unregistered", emspId, "incoming"),
      { type: "platform.invited", platformId },
      event("platform.registered", platformId, "incoming"),
    ]);
    const [failed, ...more] = seen.emsp.splice(3) as { type: string; platformId: string; error: string }[];
    assert.deepEqual(seen.emsp, [
      event("platform.updated", cpoId, "outgoing"),
      event("platform.unregistered", cpoId, "outgoing"),
      event("platform.registered", id, "outgoing"),
    ]);
    assert.deepEqual([failed?.type, more], ["handshake.failed", []]);
    assert.match(failed?.error ?? "", /^cpo\.test answered 2000: Unknown or missing token$/);
    assert.ok(failed?.platformId && failed.platformId !== id);
  });

  test("issues found on the way out and on the way in", async () => {
    const found: string[] = [];
    const record = (side: string) => (e: { direction: string; issues: { rule: string }[] }) => {
      found.push(`${side} ${e.direction} ${e.issues.map((i) => i.rule).join()}`);
    };
    // On the way out of a call, so the client's; on the way in with a request, so the server's.
    cpo.client.on("object.flagged", record("cpo"));
    emsp.on("object.flagged", record("emsp"));
    const wrong = { ...location("LOC1"), time_zone: "Mars/Base" } as unknown as v221.Location;
    await assert.rejects(cpo.party(emspThem).locations.putLocation(wrong), hasCode("invalid_object"));
    const headers = { Authorization: await tokenHeaderOf(cpo, emsp) };
    const url = `https://emsp.test/ocpi/2.2.1/locations/${wrong.country_code}/${wrong.party_id}/LOC1`;
    assert.deepEqual(await statusesOf(emsp.fetch(new Request(url, { method: "PUT", headers, body: JSON.stringify(wrong) }))), [200, 2001]);
    assert.deepEqual(found, ["cpo outgoing unknown_code", "emsp incoming unknown_code"]);
  });

  test("a listener gets a copy of its own: what it does to an event changes nothing, for ocpikit or another listener", async () => {
    emsp.on("object.flagged", (event) => void event.issues.splice(0));
    const later: number[] = [];
    const off = [
      emsp.on("object.flagged", (event) => void later.push(event.issues.length)),
      emsp.on("*", (event) => void later.push(event.type === "object.flagged" ? event.issues.length : -1)),
    ];
    const sent = { ...location("LOC1"), publish: "yes" };
    const { outgoingToken = "" } = (await cpoRegistry.getPlatformById(emspId)) ?? {};
    const res = await emsp.fetch(
      new Request("https://emsp.test/ocpi/2.2.1/locations/IN/CPO/LOC1", {
        method: "PUT",
        headers: { Authorization: auth(outgoingToken) },
        body: JSON.stringify(sent),
      }),
    );
    // Listeners are called before the refusal is written: an issue a listener took away would be missing from it.
    const answer = (await res.json()) as { status_code: number; status_message: string };
    assert.deepEqual([res.status, answer.status_code, answer.status_message], [200, 2001, "publish: must be true or false"]);
    for (const stop of off) stop();
    assert.deepEqual(later.slice(0, 2), [1, 1]);
    assert.equal(received.size, 0);
  });

  test("a listener that fails never breaks what it watches", async () => {
    emsp.on("platform.updated", () => {
      throw new Error("listener bug");
    });
    emsp.on("*", () => Promise.reject(new Error("async listener bug")));
    assert.equal((await emsp.updateCredentials(cpoId)).status, "REGISTERED");
    assert.equal(written.error.filter((line) => line.includes("an event listener failed")).length, 2);
  });

  test("a client and a server each have listeners of their own: a call is the client's, a request and a handshake the server's", async () => {
    const seen: string[] = [];
    const off = cpo.client.on("*", (e) => void seen.push(`client ${e.type}`));
    cpo.on("*", (e) => void seen.push(`server ${e.type}`));
    const wrong = { ...location("LOC1"), time_zone: "Mars/Base" } as unknown as v221.Location;
    const push = () => assert.rejects(cpo.party(emspThem).locations.putLocation(wrong), hasCode("invalid_object"));
    await push();
    await cpo.fetch(new Request("https://cpo.test/ocpi/2.2.1/locations"));
    await cpo.updateCredentials(emspId);
    off();
    await push();
    assert.deepEqual(seen, ["client object.flagged", "server request.refused", "server platform.updated"]);
  });
});

describe("correlation ids", () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const idsOf = (calls: typeof sent) => [...new Set(calls.map((c) => c.correlationId))];
  /** While the CPO serves getLocation, it pushes that location to the eMSP. */
  const pushWhileServing = (correlationId?: string) => {
    whileServing = async (id) => {
      await readOf(cpo.party(emspThem).locations.putLocation(location(id), { correlationId }));
    };
  };
  /** A raw getLocation to the CPO, as the eMSP would send it, with these headers added. */
  const getLocation = async (headers: Record<string, string>): Promise<Response> => {
    const endpoint = (await emspRegistry.getPlatformById(cpoId))?.endpoints.find((e) => e.identifier === "locations" && e.role === "SENDER");
    return cpo.fetch(new Request(`${endpoint?.url}/LOC1`, { headers: { Authorization: await tokenHeaderOf(emsp, cpo), ...headers } }));
  };

  test("a handshake is one flow: our three calls and the two the platform makes while answering share one id", () => {
    // The handshake of beforeEach: the eMSP reads the CPO's versions and version details and posts
    // its credentials; while the CPO answers that, it reads the eMSP's versions and version details.
    assert.deepEqual(
      sent.map((c) => `${c.method} ${c.to}`),
      ["GET cpo.test", "GET cpo.test", "POST cpo.test", "GET emsp.test", "GET emsp.test"],
    );
    assert.equal(idsOf(sent).length, 1, JSON.stringify(sent));
    assert.match(sent[0]?.correlationId ?? "", uuid);
    assert.equal(new Set(sent.map((c) => c.requestId)).size, 5);
  });

  test("updating credentials is a flow of its own", async () => {
    const registration = sent[0]?.correlationId;
    sent = [];
    await emsp.updateCredentials(cpoId);
    assert.equal(sent.length, 5);
    assert.equal(idsOf(sent).length, 1, JSON.stringify(sent));
    assert.notEqual(sent[0]?.correlationId, registration);
  });

  test("separate calls have separate ids, and so have the pages of a list, unless you give them one", async () => {
    const { getLocation, listLocations } = emsp.party(cpoThem).locations;
    sent = [];
    await readOf(getLocation({ location_id: "LOC1" }));
    await readOf(getLocation({ location_id: "LOC2" }));
    assert.equal(idsOf(sent).length, 2);

    sent = [];
    await everyId((params) => listLocations(params));
    assert.deepEqual([sent.length, idsOf(sent).length], [3, 3]);

    sent = [];
    await everyId((params) => listLocations(params, { correlationId: "crawl-7" }));
    assert.deepEqual([sent.length, idsOf(sent)], [3, ["crawl-7"]]);
    assert.equal(new Set(sent.map((c) => c.requestId)).size, 3);
  });

  test("a call made while a request is served carries that request's id", async () => {
    pushWhileServing();
    sent = [];
    const res = await getLocation({ "X-Correlation-ID": "their-flow-1" });
    assert.deepEqual(await statusesOf(res), [200, 1000]);
    assert.equal(res.headers.get("X-Correlation-ID"), "their-flow-1");
    assert.deepEqual(
      sent.map((c) => [c.method, c.to, c.correlationId]),
      [["PUT", "emsp.test", "their-flow-1"]],
    );
    // Once the request is answered, a call is a flow of its own again.
    sent = [];
    await readOf(cpo.party(emspThem).locations.putLocation(location("LOC2")));
    assert.match(sent[0]?.correlationId ?? "", uuid);
  });

  test("a call made after the request is answered joins its flow with req.correlationId", async () => {
    let kept = "";
    const later = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: cpoRegistry,
      handlers: {
        locations: {
          sender: {
            listLocations: () => ({ items: [], total: 0 }),
            getLocation(req) {
              kept = req.correlationId;
              return location("LOC1");
            },
            getEvse: unused,
            getConnector: unused,
          },
        },
      },
    });
    const endpoint = (await emspRegistry.getPlatformById(cpoId))?.endpoints.find((e) => e.identifier === "locations" && e.role === "SENDER");
    const headers = { Authorization: await tokenHeaderOf(emsp, cpo), "X-Correlation-ID": "their-flow-2" };
    await later.fetch(new Request(`${endpoint?.url}/LOC1`, { headers }));
    sent = [];
    await readOf(cpo.party(emspThem).locations.putLocation(location("LOC1"), { correlationId: kept }));
    assert.deepEqual(idsOf(sent), ["their-flow-2"]);
  });

  test("a request without a correlation id is answered with a new one, which the calls inside carry", async () => {
    pushWhileServing();
    sent = [];
    const res = await getLocation({});
    const id = res.headers.get("X-Correlation-ID") ?? "";
    assert.match(id, uuid);
    assert.equal(sent[0]?.correlationId, id);
  });

  test("an id that cannot be carried is answered as it came, and the calls inside get a new one", async () => {
    pushWhileServing();
    for (const given of ["x".repeat(256), "caf\u00e9"]) {
      sent = [];
      const res = await getLocation({ "X-Correlation-ID": given });
      assert.equal(res.headers.get("X-Correlation-ID"), given);
      assert.match(sent[0]?.correlationId ?? "", uuid);
    }
  });

  test("requests served at the same time keep their own ids", async () => {
    whileServing = async (id) => {
      await new Promise((resolve) => setTimeout(resolve, id === "LOC1" ? 20 : 1));
      await readOf(cpo.party(emspThem).locations.putLocation(location(id)));
    };
    sent = [];
    await Promise.all([
      emsp.party(cpoThem).locations.getLocation({ location_id: "LOC1" }, { correlationId: "flow-a" }),
      emsp.party(cpoThem).locations.getLocation({ location_id: "LOC2" }, { correlationId: "flow-b" }),
    ]);
    const pushed = Object.fromEntries(sent.filter((c) => c.method === "PUT").map((c) => [c.path.split("/").at(-1), c.correlationId]));
    assert.deepEqual(pushed, { LOC1: "flow-a", LOC2: "flow-b" });
  });

  test("a call's own correlationId is on that call and no other, also inside a request", async () => {
    pushWhileServing("mine");
    sent = [];
    const { getLocation } = emsp.party(cpoThem).locations;
    await readOf(getLocation({ location_id: "LOC1" }, { correlationId: "theirs" }));
    assert.deepEqual(
      sent.map((c) => [c.method, c.correlationId]),
      [
        ["GET", "theirs"],
        ["PUT", "mine"],
      ],
    );
    sent = [];
    whileServing = undefined;
    await readOf(getLocation({ location_id: "LOC1" }));
    assert.match(sent[0]?.correlationId ?? "", uuid);

    // A call that takes its URL from the platform, such as a command's result.
    sent = [];
    const responseUrl = emsp.responseUrl("commands", "cmd-9");
    await readOf(cpo.party(emspThem).commands.postCommandResult(responseUrl, { result: "ACCEPTED" }, { correlationId: "command-9" }));
    assert.deepEqual(idsOf(sent), ["command-9"]);
  });

  test("a correlationId that cannot be carried is refused, and nothing is sent", async () => {
    sent = [];
    for (const bad of ["", "x".repeat(256), "two\nlines", "caf\u00e9", 7]) {
      await assert.rejects(
        emsp.party(cpoThem).locations.getLocation({ location_id: "LOC1" }, { correlationId: bad as string }),
        (err: unknown) => hasCode("invalid_param")(err) && /correlationId/.test(err.message),
        String(bad),
      );
    }
    assert.deepEqual(sent, []);
  });
});

/** The Authorization header `from` sends when calling `to`: the token `to` gave it in the handshake. */
async function tokenHeaderOf(from: Ocpi, to: Ocpi): Promise<string> {
  const [registry, id] = to === cpo ? [cpoRegistry, emspId] : [emspRegistry, cpoId];
  assert.notEqual(from, to);
  const platform = await registry.getPlatformById(id);
  return auth(platform?.incomingToken ?? "");
}

describe("requests a server reads", () => {
  test("a malformed escape in the URL is refused with 400, not 500", async () => {
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered(),
      handlers: { locations: { sender: { listLocations: unused, getLocation: unused, getEvse: unused, getConnector: unused } } },
    });
    const res = await server.fetch(new Request("https://cpo.test/ocpi/2.2.1/locations/%E0", { headers: byPlatform }));
    assert.equal(res.status, 400);
  });

  test("a required query parameter must be sent", async () => {
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered(),
      handlers: { chargingprofiles: { receiver: { getActiveChargingProfile: unused, putChargingProfile: unused, deleteChargingProfile: unused } } },
    });
    const res = await server.fetch(new Request("https://cpo.test/ocpi/2.2.1/chargingprofiles/S1?response_url=https://x.test/r", { headers: byPlatform }));
    assert.deepEqual(await statusesOf(res), [200, 2001]);
    assert.match(await res.text(), /duration is required/);
  });

  test("a query parameter is checked as the type OCPI gives it, unless blockInvalidRequests is off", async () => {
    const asked: unknown[] = [];
    const serving = (config: Partial<Setup<"2.2.1">> = {}) =>
      ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [emspUs],
        registry: connected("platform", emspUs, [cpoThem]),
        handlers: {
          tokens: {
            sender: {
              listTokens: (req) => {
                asked.push(req.query);
                return { items: [], total: 0 };
              },
              authorizeToken: (req) => {
                asked.push(req.query);
                return { allowed: "BLOCKED", token };
              },
            },
          },
        },
        ...config,
      });
    const get = (server: Ocpi, query: string) => server.fetch(new Request(`https://emsp.test/ocpi/2.2.1/tokens${query}`, { headers: byPlatform }));
    const refused = await get(serving(), "?date_from=yesterday");
    assert.deepEqual(await statusesOf(refused), [200, 2001]);
    assert.match(await refused.text(), /The query parameter date_from must be a date and time in UTC/);
    assert.deepEqual(asked, []);
    assert.deepEqual(await statusesOf(get(serving(), "?date_from=2026-10-26T10:00:00Z")), [200, 1000]);
    assert.deepEqual(await statusesOf(get(serving({ blockInvalidRequests: false }), "?date_from=yesterday")), [200, 1000]);
    assert.deepEqual(asked.splice(0), [
      { date_from: "2026-10-26T10:00:00Z", offset: 0, limit: 100 },
      { date_from: "yesterday", offset: 0, limit: 100 },
    ]);
    // A token without a type is an RFID token.
    const authorize = (query: string) =>
      serving().fetch(new Request(`https://emsp.test/ocpi/2.2.1/tokens/0102AB/authorize${query}`, { method: "POST", headers: byPlatform }));
    assert.deepEqual(await statusesOf(authorize("")), [200, 1000]);
    assert.deepEqual(await statusesOf(authorize("?type=APP_USER")), [200, 1000]);
    assert.deepEqual(await statusesOf(authorize("?type=APPUSER")), [200, 2001]);
    assert.deepEqual(asked, [{ type: "RFID" }, { type: "APP_USER" }]);
  });

  test("JSON that begins with a byte order mark is read, in a request and in an answer", async () => {
    let put = 0;
    const handlers = { tokens: { receiver: { getToken: unused, putToken: () => void put++, patchToken: unused } } };
    const registry = registered([{ identifier: "tokens", role: "SENDER", url: "https://platform.test/ocpi/tokens" }]);
    const server = ocpi({ baseUrl: "https://cpo.test/ocpi", ocpiVersion: "2.2.1", identities: [cpoUs], registry, handlers });
    const request = new Request("https://cpo.test/ocpi/2.2.1/tokens/NL/EMS/0102AB", {
      method: "PUT",
      headers: byPlatform,
      body: `\uFEFF${JSON.stringify(token)}`,
    });
    assert.deepEqual([await statusesOf(server.fetch(request)), put], [[200, 1000], 1]);
    network(() => new Response(`\uFEFF${JSON.stringify({ data: [token], status_code: 1000, timestamp: token.last_updated })}`));
    assert.equal((await dataOf(server.party(emspThem).tokens.listTokens())).length, 1);
  });

  test("a body that is not JSON, or missing, is refused with 400", async () => {
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered(),
      handlers: { sessions: { sender: { listSessions: unused, putChargingPreferences: unused } } },
    });
    const put = (body: string) =>
      server.fetch(new Request("https://cpo.test/ocpi/2.2.1/sessions/S1/charging_preferences", { method: "PUT", headers: byPlatform, body }));
    assert.deepEqual(await statusesOf(put("{ not json")), [400, 2001]);
    assert.deepEqual(await statusesOf(put("")), [400, 2001]);
  });

  test("an object with issues is refused, or reaches the handler with them when blockInvalidRequests is off", async () => {
    const seen: string[] = [];
    const serverWith = (blockInvalidRequests: boolean | undefined) =>
      ocpi({
        baseUrl: "https://cpo.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [cpoUs],
        blockInvalidRequests,
        registry: registered(),
        handlers: {
          tokens: {
            receiver: {
              getToken: unused,
              putToken(req) {
                seen.push(req.issues.map((i) => `${i.path} ${i.rule}`).join());
              },
              patchToken: unused,
            },
          },
        },
      });
    const push = (server: Ocpi) =>
      server.fetch(
        new Request("https://cpo.test/ocpi/2.2.1/tokens/NL/EMS/0102AB", {
          method: "PUT",
          headers: { ...byPlatform, "Content-Type": "application/json" },
          body: JSON.stringify({ ...token, whitelist: "SOMETIMES" }),
        }),
      );
    assert.deepEqual(await statusesOf(push(serverWith(undefined))), [200, 2001]);
    assert.deepEqual(await statusesOf(push(serverWith(true))), [200, 2001]);
    assert.deepEqual(await statusesOf(push(serverWith(false))), [200, 1000]);
    assert.deepEqual(seen, ["whitelist enum"]);
  });

  test("a token's type in the body must be the one of the URL, which is RFID when the URL leaves it out", async () => {
    const seen: string[] = [];
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered(),
      handlers: {
        tokens: {
          receiver: {
            getToken: unused,
            putToken: (req, body) => void seen.push(`${req.query.type} ${body.type}`),
            patchToken: (req, fields) => void seen.push(`${req.query.type} ${fields.type}`),
          },
        },
      },
    });
    const send = async (method: string, query: string, body: object) => {
      const url = `https://cpo.test/ocpi/2.2.1/tokens/NL/EMS/0102AB${query}`;
      const res = await server.fetch(new Request(url, { method, headers: byPlatform, body: JSON.stringify(body) }));
      return [...(await statusesOf(res)), ((await res.json()) as { status_message: string }).status_message];
    };
    const refused = [200, 2001, "type in the body must match the query parameter type, or its default when the URL leaves it out"];
    const appUser = { ...token, type: "APP_USER" };
    const { last_updated } = token;
    assert.deepEqual(await send("PUT", "", appUser), refused);
    assert.deepEqual(await send("PUT", "?type=APP_USER", token), refused);
    assert.deepEqual(await send("PATCH", "", { type: "APP_USER", last_updated }), refused);
    assert.deepEqual(await send("PATCH", "?type=APP_USER", { type: "RFID", last_updated }), refused);
    assert.deepEqual(seen, []);
    for (const [method, query, body] of [
      ["PUT", "?type=APP_USER", appUser],
      ["PUT", "", token],
      ["PATCH", "?type=APP_USER", { type: "APP_USER", last_updated }],
      ["PATCH", "?type=APP_USER", { valid: false, last_updated }],
    ] as const) {
      assert.deepEqual(await send(method, query, body), [200, 1000, "Success"]);
    }
    assert.deepEqual(seen, ["APP_USER APP_USER", "RFID RFID", "APP_USER APP_USER", "APP_USER undefined"]);
  });

  test("a field that is null is one left out, as OCPI has it, in what comes in, what a handler returns and what a platform answers; a PATCH makes one empty with it", async () => {
    const nulls = { group_id: null, energy_contract: { supplier_name: "Green", contract_id: null }, x_custom: null };
    const seen: unknown[] = [];
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered([{ identifier: "tokens", role: "SENDER", url: "https://platform.test/ocpi/tokens" }]),
      handlers: {
        tokens: {
          receiver: {
            getToken: () => ({ ...token, visual_number: null }) as never,
            putToken: (_req, body) => void seen.push(body),
            patchToken: (_req, fields) => void seen.push(fields),
          },
        },
      },
    });
    const send = (method: string, body?: object) =>
      server.fetch(new Request("https://cpo.test/ocpi/2.2.1/tokens/NL/EMS/0102AB", { method, headers: byPlatform, body: body && JSON.stringify(body) }));
    assert.deepEqual(await statusesOf(send("PUT", { ...token, ...nulls })), [200, 1000]);
    assert.deepEqual(await statusesOf(send("PATCH", { valid: false, group_id: null, last_updated: token.last_updated })), [200, 1000]);
    // OCPI requires a token's issuer, so a PATCH cannot take it away.
    assert.deepEqual(await statusesOf(send("PATCH", { issuer: null, last_updated: token.last_updated })), [200, 2001]);
    assert.deepEqual(await statusesOf(send("GET")), [200, 1000]);
    assert.deepEqual(await statusesOf(send("PUT", { ...token, issuer: null })), [200, 2001]);
    // What the object defines is left out, so its type holds. What a platform adds of its own stays as it is.
    assert.deepEqual(JSON.parse(JSON.stringify(seen)), [
      { ...token, energy_contract: { supplier_name: "Green" }, x_custom: null },
      { valid: false, last_updated: token.last_updated, group_id: null },
    ]);
    network(() => envelope([{ ...token, ...nulls }], { headers: { "X-Total-Count": "1" } }));
    const { data, page } = await readOf(server.party(emspThem).tokens.listTokens());
    assert.deepEqual([data.length, page.rejected.length, "group_id" in (data[0] as object)], [1, 0, false]);
  });

  test("a body the caller never finished sending is a refused request, not a failed handler", async () => {
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered(),
      handlers: { tokens: { receiver: { getToken: unused, putToken: unused, patchToken: unused } } },
    });
    const types: string[] = [];
    server.on("*", (e) => void types.push(e.type));
    // The connection drops after the first bytes.
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(new TextEncoder().encode('{"uid":')),
      pull: (c) => c.error(new Error("aborted")),
    });
    const res = await server.fetch(
      new Request("https://cpo.test/ocpi/2.2.1/tokens/NL/EMS/0102AB", { method: "PUT", headers: byPlatform, body, duplex: "half" }),
    );
    assert.equal(res.status, 400);
    assert.deepEqual(types, ["request.refused"]);
  });

  test("your registry and your authentication are asked only for what a request has: no token, no lookup", async () => {
    const asked: unknown[] = [];
    const watching = (): PlatformRegistry => {
      const registry = connected("ems", cpoUs, [emspThem]);
      return {
        ...registry,
        getPlatformById: (id) => {
          asked.push(id);
          return registry.getPlatformById(id);
        },
        getPlatformByToken: (given) => {
          asked.push(given);
          return registry.getPlatformByToken(given);
        },
      };
    };
    const settings = { baseUrl: "https://cpo.test/ocpi", ocpiVersion: "2.2.1" as const, identities: [cpoUs] };
    const byRegistry = ocpi({ ...settings, registry: watching() });
    const byOwn = ocpi({ ...settings, registry: watching(), authentication: () => undefined });
    const ask = (server: Ocpi, headers?: Record<string, string>) => statusesOf(server.fetch(new Request("https://cpo.test/ocpi/versions", { headers })));
    assert.deepEqual(await ask(byRegistry), [401, 2000]);
    assert.deepEqual(await ask(byRegistry, { Authorization: "Basic from-ems" }), [401, 2000]);
    assert.deepEqual(await ask(byOwn, { Authorization: "Token from-ems" }), [401, 2000]);
    assert.deepEqual(asked, []);
  });

  test("a registry may answer directly, and with null for a platform it does not have", async () => {
    // As a database answers: no promises, and null when there is no row.
    const platforms = new Map<string, Platform>();
    const parties: Party[] = [];
    const registry: PlatformRegistry = {
      getPlatformById: (id) => platforms.get(id) ?? null,
      getPlatformByToken: (incomingToken) => [...platforms.values()].find((p) => p.incomingToken === incomingToken) ?? null,
      getPlatformByParty: () => null,
      savePlatform: (p) => {
        platforms.set(p.id, structuredClone(p));
      },
      listParties: () => parties,
      saveParties: (_platformId, rows) => {
        parties.push(...rows);
      },
    };
    const server = ocpi({ baseUrl: "https://cpo.test/ocpi", ocpiVersion: "2.2.1", identities: [cpoUs], registry });
    const unknown = await server.fetch(new Request("https://cpo.test/ocpi/versions", { headers: { Authorization: "Token nope" } }));
    assert.equal(unknown.status, 401);
    await assert.rejects(server.party(emspThem).tokens.getToken({ token_uid: "0102AB" }), hasCode("unknown_party"));
    await assert.rejects(server.unregister("nobody"), /not registered/);
    const { token: inviteToken } = await server.createInvite();
    const versions = await server.fetch(new Request("https://cpo.test/ocpi/versions", { headers: { Authorization: auth(inviteToken) } }));
    assert.deepEqual(await statusesOf(versions), [200, 1000]);
  });
});

describe("what a handler answers", () => {
  test("an object that is not there has OCPI's code for it: 2003 for a location, 2004 for a token, 2000 for anything else", async () => {
    const none = () => {
      throw OcpiError.notFound();
    };
    const server = ocpi({
      baseUrl: "https://both.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs, { ...cpoUs, role: "EMSP" }],
      registry: connected("ems", cpoUs, [emspThem]),
      handlers: {
        locations: { sender: { listLocations: unused, getLocation: none, getEvse: none, getConnector: none } },
        cdrs: { sender: { listCdrs: none } },
        tokens: { receiver: { getToken: none, putToken: unused, patchToken: unused } },
      },
    });
    const ask = (path: string) =>
      statusesOf(server.fetch(new Request(`https://both.test/ocpi/2.2.1/${path}`, { headers: { Authorization: "Token from-ems" } })));
    assert.deepEqual(await ask("locations/LOC1"), [404, 2003]);
    assert.deepEqual(await ask("locations/LOC1/E1/1"), [404, 2003]);
    assert.deepEqual(await ask("tokens/NL/EMS/0102AB"), [404, 2004]);
    assert.deepEqual(await ask("cdrs"), [404, 2000]);
  });

  test("a list handler that returns something else than a page is told so, and an empty page is never followed by another", async () => {
    let page: unknown;
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: connected("ems", cpoUs, [emspThem]),
      handlers: { tariffs: { sender: { listTariffs: () => page as never } } },
    });
    const errors: string[] = [];
    server.on("handler.failed", (e) => void errors.push(e.error));
    const ask = () => server.fetch(new Request("https://cpo.test/ocpi/2.2.1/tariffs", { headers: { Authorization: "Token from-ems" } }));
    const wrong = [undefined, null, [], {}, { items: [] }, { total: 1 }, { items: "none", total: 1 }, { items: [], total: "1" }];
    for (page of wrong) assert.deepEqual(await statusesOf(ask()), [200, 3000]);
    assert.deepEqual(
      errors,
      wrong.map(() => "listTariffs must return { items, total }, a list and a number"),
    );
    page = { items: [], total: 5 };
    const { headers } = await ask();
    assert.deepEqual([headers.get("X-Total-Count"), headers.get("Link")], ["5", null]);
    // The total is a count, and a page holds no more items than the partner asked for.
    errors.length = 0;
    for (page of [
      { items: [], total: Number.NaN },
      { items: [], total: -1 },
      { items: [], total: 1.5 },
    ])
      assert.deepEqual(await statusesOf(ask()), [200, 3000]);
    page = { items: [{}, {}], total: 2 };
    const limited = new Request("https://cpo.test/ocpi/2.2.1/tariffs?limit=1", { headers: { Authorization: "Token from-ems" } });
    assert.deepEqual(await statusesOf(server.fetch(limited)), [200, 3000]);
    assert.deepEqual(errors, [
      ...Array(3).fill("listTariffs returned a total that is not a count: a whole number, 0 or more"),
      "listTariffs returned more items than req.query.limit",
    ]);
  });

  test("a handler that fails is logged with where it failed, and for which request", async () => {
    const lines: unknown[][] = [];
    const quiet = console.error;
    console.error = (...line: unknown[]) => void lines.push(line);
    try {
      const handlers = {
        locations: {
          sender: {
            listLocations: unused,
            getLocation: () => (undefined as unknown as { id: string }).id,
            getEvse: unused,
            getConnector: unused,
          },
        },
      };
      const server = ocpi({ baseUrl: "https://cpo.test/ocpi", ocpiVersion: "2.2.1", identities: [cpoUs], registry: registered(), handlers: handlers as never });
      const get = (path: string) =>
        server.fetch(new Request(`https://cpo.test/ocpi/2.2.1/locations${path}`, { headers: { ...byPlatform, "X-Request-ID": "req-1" } }));
      assert.deepEqual(await statusesOf(get("/LOC1")), [200, 3000]);
      const [text, fields] = lines[0] as [string, Record<string, string>];
      assert.deepEqual([text, fields.operation, fields.platformId, fields.requestId], ["ocpikit: handler failed", "getLocation", "platform", "req-1"]);
      assert.match(fields.error ?? "", /^TypeError: Cannot read .*\n\s+at .*server\.test\.ts/);
    } finally {
      console.error = quiet;
    }
  });

  test("a handler that returns nothing where OCPI expects an object is told what to do, and what it returns for a push stays here", async () => {
    for (const nothing of [undefined, null]) {
      const server = ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [emspUs],
        registry: connected("platform", emspUs, [cpoThem]),
        blockInvalidResponses: false,
        handlers: {
          tariffs: {
            receiver: { getTariff: () => nothing as never, putTariff: () => ({ saved_by: "row 7" }) as never, deleteTariff: () => nothing as never },
          },
        },
      });
      const url = "https://emsp.test/ocpi/2.2.1/tariffs/IN/CPO/T1";
      assert.deepEqual(await statusesOf(server.fetch(new Request(url, { headers: byPlatform }))), [200, 3000]);
      assert.match(written.error.pop() ?? "", /handler failed/);
      const tariff = {
        country_code: "IN",
        party_id: "CPO",
        id: "T1",
        currency: "INR",
        elements: [{ price_components: [{ type: "ENERGY", price: 15, step_size: 1 }] }],
        last_updated: "2026-10-26T10:00:00Z",
      };
      const put = await server.fetch(new Request(url, { method: "PUT", headers: byPlatform, body: JSON.stringify(tariff) }));
      assert.deepEqual(Object.keys((await put.json()) as object).sort(), ["status_code", "status_message", "timestamp"]);
      assert.deepEqual(await statusesOf(server.fetch(new Request(url, { method: "DELETE", headers: byPlatform }))), [200, 1000]);
    }
  });

  test("a handler's answer with issues is not sent and the request answered 3000, unless blockInvalidResponses is off", async () => {
    const broken = { ...location("LOC1"), coordinates: { latitude: "18.5", longitude: "73.856743" } } as v221.Location;
    const answered = async (blockInvalidResponses: boolean | undefined) => {
      const server = ocpi({
        baseUrl: "https://cpo.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [cpoUs],
        blockInvalidResponses,
        registry: registered(),
        handlers: { locations: { sender: { listLocations: unused, getLocation: () => broken, getEvse: unused, getConnector: unused } } },
      });
      return statusesOf(server.fetch(new Request(`${locationsOf}/LOC1`, { headers: byPlatform })));
    };
    assert.deepEqual(await answered(undefined), [200, 3000]);
    assert.deepEqual(await answered(true), [200, 3000]);
    assert.deepEqual(await answered(false), [200, 1000]);
  });
});

describe("retries", () => {
  test("a call that is stopped does not wait for its next try, and throws the signal's reason", async () => {
    let calls = 0;
    let stop = new AbortController();
    const reason = new Error("shutting down");
    const started = Date.now();
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      retry: { attempts: 3, delayMs: 30_000 },
      registry: connected("platform", emspUs, [cpoThem], {
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
      }),
    });
    let stopping: () => void = () => setTimeout(() => stop.abort(reason), 5);
    network(() => {
      calls += 1;
      stopping();
      return new Response("busy", { status: 503 });
    });
    const { getLocation } = server.party(cpoThem).locations;
    await assert.rejects(getLocation({ location_id: "LOC1" }, { signal: stop.signal }), reason);
    // Stopped before the wait began.
    stop = new AbortController();
    stopping = () => stop.abort(reason);
    await assert.rejects(getLocation({ location_id: "LOC1" }, { signal: stop.signal }), reason);
    // One already stopped is not sent at all.
    await assert.rejects(getLocation({ location_id: "LOC1" }, { signal: stop.signal }), reason);
    assert.equal(calls, 2);
    assert.ok(Date.now() - started < 15_000, "it waited for the next try");
  });

  test("each attempt of a retried call carries its own request id, and an answer that is not read is let go", async () => {
    const ids: string[] = [];
    const correlations = new Set<string | null>();
    const cancelled: number[] = [];
    const busy = (attempt: number) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start: (c) => c.enqueue(new TextEncoder().encode("busy")),
          cancel: () => void cancelled.push(attempt),
        }),
        { status: 503, headers: { "Retry-After": "0" } },
      );
    const server = calling(
      [{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }],
      (req) => {
        ids.push(req.headers.get("X-Request-ID") ?? "");
        correlations.add(req.headers.get("X-Correlation-ID"));
        return ids.length < 3 ? busy(ids.length) : envelope(cdr("IN", "CPO"));
      },
      { retry: { attempts: 3 } },
    );
    const retried: string[] = [];
    server.client.on("call.retried", (e) => void retried.push(`${e.attempt} ${e.method} ${e.url} ${e.reason}`));
    await readOf(server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1"));
    assert.equal(new Set(ids).size, 3, ids.join());
    assert.equal(correlations.size, 1);
    assert.deepEqual(cancelled, [1, 2]);
    assert.deepEqual(retried, ["1 GET https://platform.test/ocpi/cdrs/CDR1 HTTP 503", "2 GET https://platform.test/ocpi/cdrs/CDR1 HTTP 503"]);
  });

  test("a GET answered 429 is tried again; one answered with another 4xx is not", async () => {
    for (const [status, tries] of [
      [429, 2],
      [404, 1],
    ] as const) {
      let calls = 0;
      const server = calling(
        [{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }],
        () => (++calls === 1 ? new Response("", { status }) : envelope(cdr("IN", "CPO"))),
        { retry: { attempts: 3, delayMs: 0 } },
      );
      const got = server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1");
      if (tries === 1) assert.equal((await outcomeOf(got, "refused")).httpStatus, status);
      else assert.equal((await dataOf(got)).id, "CDR1");
      assert.equal(calls, tries, `${status}`);
    }
  });

  test("Retry-After is honoured when it is an HTTP date", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let calls = 0;
    const at = new Date(Date.now() + 30_000).toUTCString();
    const server = calling(
      [{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }],
      () => (++calls === 1 ? new Response("busy", { status: 503, headers: { "Retry-After": at } }) : envelope(cdr("IN", "CPO"))),
      { retry: { attempts: 2 } },
    );
    const settled = () => new Promise((resolve) => setImmediate(resolve));
    const call = server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1");
    await settled();
    // The usual wait before a second attempt is a second.
    t.mock.timers.tick(20_000);
    await settled();
    assert.equal(calls, 1);
    t.mock.timers.tick(10_000);
    await readOf(call);
    assert.equal(calls, 2);
  });

  test("Retry-After in seconds is honoured, and a wait is a minute at most", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const settled = () => new Promise((resolve) => setImmediate(resolve));
    for (const [after, waits] of [
      ["5", 5_000],
      ["3600", 60_000],
    ] as const) {
      let calls = 0;
      const server = calling(
        [{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }],
        () => (++calls === 1 ? new Response("busy", { status: 503, headers: { "Retry-After": after } }) : envelope(cdr("IN", "CPO"))),
        { retry: { attempts: 2 } },
      );
      const call = server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1");
      await settled();
      t.mock.timers.tick(waits - 1);
      await settled();
      assert.equal(calls, 1, `Retry-After: ${after}`);
      t.mock.timers.tick(1);
      await readOf(call);
      assert.equal(calls, 2, `Retry-After: ${after}`);
    }
  });

  test("only a GET is sent again: a platform may have acted on anything else that got no answer", async () => {
    const sent: string[] = [];
    const answers: (() => Response)[] = [
      () => new Response("busy", { status: 503 }),
      () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const [answer, outcome] of [
      [answers[0], "refused"],
      [answers[1], "unreachable"],
    ] as const) {
      const server = calling(
        [{ identifier: "locations", role: "RECEIVER", url: "https://platform.test/ocpi/locations" }],
        (req) => {
          sent.push(req.method);
          return (answer as () => Response)();
        },
        { retry: { attempts: 3, delayMs: 0 } },
      );
      const locations = server.party(emspThem).locations;
      await outcomeOf(locations.getLocation({ location_id: "LOC1" }), outcome);
      await outcomeOf(locations.putLocation(location("LOC1")), outcome);
      await outcomeOf(locations.patchLocation({ location_id: "LOC1" }, { city: "Pune", last_updated: DateTime.of("2026-10-26T10:00:00Z") }), outcome);
      assert.deepEqual(sent.splice(0), ["GET", "GET", "GET", "PUT", "PATCH"]);
    }
  });
});

describe("OCPI 2.3.0 modules", () => {
  test("OCPI 2.3.0: a booking request names the eMSP it is for, one of the caller's parties", async () => {
    const booked: string[] = [];
    const sender: v230.BookingsSender = {
      listBookingLocations: unused,
      getBookingLocation: unused,
      getCalendar: unused,
      listBookings: unused,
      postBooking: (_req, booking) => {
        booked.push(booking.party_id);
        return { ...booking, id: CiString.of("B1") } as unknown as v230.Booking;
      },
    };
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [cpoUs],
      registry: registered([{ identifier: "bookings", role: "SENDER", url: "https://platform.test/ocpi/bookings" }], { version: "2.3.0" }),
      blockInvalidRequests: false,
      blockInvalidResponses: false,
      handlers: { bookings: { sender } },
    });
    const post = (party_id: string) =>
      server.fetch(
        new Request("https://cpo.test/ocpi/2.3.0/bookings", { method: "POST", headers: byPlatform, body: JSON.stringify({ country_code: "NL", party_id }) }),
      );
    await post("OTH");
    assert.deepEqual(booked, []);
    await post("EMS");
    assert.deepEqual(booked, ["EMS"]);
    await assert.rejects(
      server.party(emspThem).bookings.postBooking({ country_code: "NL", party_id: "OTH" } as never),
      (err: unknown) => err instanceof OcpikitError && err.code === "foreign_party",
    );
  });

  test("OCPI 2.3.0: invoice reconciliation records go both ways, and each is its sender's own", async () => {
    const record = (country_code: string, party_id: string, id: string) =>
      ({
        country_code,
        party_id,
        id,
        invoice_id: "INV-3",
        cdrs: ["CDR-1", "CDR-2"],
        last_updated: "2027-04-01T09:00:00Z",
      }) as unknown as v230.InvoiceReconciliationRecord;
    const kept = new Map<string, v230.InvoiceReconciliationRecord>();
    const receiver: v230.InvoiceReconciliationReceiver = {
      getInvoiceReconciliationRecord: (req) => {
        const found = kept.get(req.params.id);
        if (!found) throw OcpiError.notFound();
        return found;
      },
      postInvoiceReconciliationRecord: (_req, r) => void kept.set(r.id, r),
      putInvoiceReconciliationRecord: (req, r) => void kept.set(req.params.id, r),
      deleteInvoiceReconciliationRecord: (req) => void kept.delete(req.params.id),
    };
    const url = "https://platform.test/ocpi/invoicereconciliation";
    const endpoints = [
      { identifier: "invoicereconciliation", role: "SENDER", url },
      { identifier: "invoicereconciliation", role: "RECEIVER", url },
    ] as const;
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], { version: "2.3.0", endpoints: [...endpoints] }),
      handlers: { invoicereconciliation: { receiver } },
    });
    const at = (path: string, method = "GET", body?: unknown) =>
      server.fetch(
        new Request(`https://emsp.test/ocpi/2.3.0/invoicereconciliation${path}`, {
          method,
          headers: byPlatform,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
    const { data } = (await (await server.fetch(new Request("https://emsp.test/ocpi/2.3.0", { headers: byPlatform }))).json()) as {
      data: { endpoints: Endpoint[] };
    };
    assert.ok(data.endpoints.some((e) => e.identifier === "invoicereconciliation" && e.role === "RECEIVER"));
    // Direct billing: the CPO sends the record of its invoice.
    assert.deepEqual(await statusesOf(at("", "POST", record("IN", "CPO", "IRR-1"))), [200, 1000]);
    assert.deepEqual(await statusesOf(at("", "POST", record("NL", "OTH", "IRR-2"))), [200, 2001]);
    assert.deepEqual([...kept.keys()], ["IRR-1"]);
    assert.deepEqual(await statusesOf(at("/IN/CPO/IRR-1", "PUT", { ...record("IN", "CPO", "IRR-1"), invoice_id: "INV-4" })), [200, 1000]);
    const got = (await (await at("/IN/CPO/IRR-1")).json()) as { data: { invoice_id: string } };
    assert.equal(got.data.invoice_id, "INV-4");
    assert.deepEqual(await statusesOf(at("/IN/CPO/IRR-1", "DELETE")), [200, 1000]);
    assert.equal(kept.size, 0);
    // Reverse billing: the eMSP sends its own, and pulls the CPO's.
    const asked: string[] = [];
    network((req) => {
      asked.push(`${req.method} ${req.url}`);
      return envelope(req.method === "GET" ? [record("IN", "CPO", "IRR-1")] : undefined, { headers: { "X-Total-Count": "1" } });
    });
    const calls = server.party(cpoThem).invoicereconciliation;
    await readOf(calls.putInvoiceReconciliationRecord(record("NL", "EMS", "IRR-9")));
    await assert.rejects(
      calls.postInvoiceReconciliationRecord(record("NL", "OTH", "IRR-8")),
      (err: unknown) => err instanceof OcpikitError && err.code === "foreign_party",
    );
    const { data: items } = await readOf(calls.listInvoiceReconciliationRecords());
    assert.deepEqual(
      items?.map((r) => r.id),
      ["IRR-1"],
    );
    assert.deepEqual(asked, [`PUT ${url}/NL/EMS/IRR-9`, `GET ${url}?limit=20`]);
  });

  test("OCPI 2.3.0: an eMSP's invoice reconciliation record is its own, though its company's CPO is on another platform", async () => {
    const at = "2027-01-02T10:00:00Z";
    const platform = (id: string): Platform => ({
      id,
      identity: { country_code: "NL", party_id: "EMS" },
      hub: false,
      status: "REGISTERED",
      version: "2.3.0",
      endpoints: [],
      incomingToken: `from-${id}`,
      outgoingToken: `to-${id}`,
      last_updated: at,
    });
    const acme = { country_code: "IN", party_id: "ACM", status: "CONNECTED", last_updated: at } as const;
    const kept: string[] = [];
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [emspUs, { ...emspUs, role: "CPO" }],
      registry: memoryPlatformRegistry([platform("cpo-side"), platform("emsp-side")], {
        "cpo-side": [{ ...acme, role: "CPO" }],
        "emsp-side": [{ ...acme, role: "EMSP" }],
      }),
      handlers: {
        invoicereconciliation: {
          receiver: {
            getInvoiceReconciliationRecord: unused,
            postInvoiceReconciliationRecord: (_req: unknown, r: v230.InvoiceReconciliationRecord) => void kept.push(r.id),
            putInvoiceReconciliationRecord: unused,
            deleteInvoiceReconciliationRecord: unused,
          },
        },
      },
    });
    const record = { country_code: "IN", party_id: "ACM", id: "IRR-1", invoice_id: "INV-1", cdrs: ["CDR-1"], last_updated: at };
    const res = await server.fetch(
      new Request("https://emsp.test/ocpi/2.3.0/invoicereconciliation", {
        method: "POST",
        headers: { Authorization: auth("from-emsp-side") },
        body: JSON.stringify(record),
      }),
    );
    assert.deepEqual(await statusesOf(res), [200, 1000]);
    assert.deepEqual(kept, ["IRR-1"]);
  });

  test("OCPI 2.3.0: a payment terminal provider has no role in OCPI, so any party may be one", async () => {
    const terminals = { identifier: "payments", role: "SENDER", url: "https://platform.test/ocpi/payments" } as const;
    const sender = Object.fromEntries(
      ["getTerminal", "putTerminal", "patchTerminal", "activateTerminal", "deactivateTerminal", "getFinancialAdviceConfirmation"].map((n) => [n, unused]),
    );
    const none = () => ({ items: [], total: 0 });
    const server = ocpi({
      baseUrl: "https://ptp.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [{ ...emspUs, role: "OTHER" }],
      registry: connected("platform", emspUs, [{ ...cpoThem, role: "OTHER" }], { version: "2.3.0", endpoints: [terminals] }),
      handlers: { payments: { sender: { ...sender, listTerminals: none, listFinancialAdviceConfirmations: none } } } as never,
    });
    const get = (path: string) => server.fetch(new Request(`https://ptp.test/ocpi${path}`, { headers: byPlatform }));
    const { data } = (await (await get("/2.3.0")).json()) as { data: { endpoints: Endpoint[] } };
    const listed = data.endpoints.find((e) => e.identifier === "payments");
    assert.deepEqual(listed, { identifier: "payments", role: "SENDER", url: "https://ptp.test/ocpi/2.3.0/payments" });
    assert.deepEqual(await statusesOf(get("/2.3.0/payments/terminals")), [200, 1000]);
    network((req) => envelope([], { headers: { "X-Total-Count": req.headers.get("OCPI-to-party-id") === "CPO" ? "0" : "1" } }));
    const { data: items, page } = await readOf(server.party({ ...cpoThem, role: "OTHER" }).payments.listTerminals());
    assert.deepEqual([items, page.total], [[], 0]);
  });

  test("OCPI 2.3.0: a payment terminal provider, which announces OTHER, is on whatever side it has handlers for, and may start a session", async () => {
    const ptp: Party = { ...emspUs, role: "OTHER" };
    const cdrs = { postCdr: () => undefined, getCdr: unused };
    const server = ocpi({
      baseUrl: "https://ptp.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [ptp],
      registry: connected("platform", ptp, [cpoThem], { version: "2.3.0" }),
      handlers: { cdrs: { receiver: cdrs } },
    });
    const { data } = (await (await server.fetch(new Request("https://ptp.test/ocpi/2.3.0", { headers: byPlatform }))).json()) as {
      data: { endpoints: Endpoint[] };
    };
    assert.deepEqual(
      data.endpoints.map((e) => `${e.identifier} ${e.role}`),
      ["credentials SENDER", "cdrs RECEIVER", "hubclientinfo RECEIVER"],
    );
    assert.equal(written.warn.filter((w) => w.includes("no handler serves the OTHER role")).length, 0);
    // At the CPO, the terminal's party owns the tokens it sends with its commands.
    const started: string[] = [];
    const at = (registry: PlatformRegistry) =>
      ocpi({
        baseUrl: "https://cpo.test/ocpi",
        ocpiVersion: "2.3.0",
        identities: [cpoUs],
        registry,
        handlers: {
          commands: {
            receiver: {
              ...noCommands,
              sendStartSession: (_req: unknown, { token }: v230.StartSession) => {
                started.push(token.uid);
                return { result: "ACCEPTED", timeout: 30 };
              },
              sendStopSession: () => ({ result: "ACCEPTED", timeout: 30 }),
            },
          },
        } as never,
      });
    const { party_id, ...others } = token;
    const body = JSON.stringify({ response_url: "https://platform.test/result/1", location_id: "LOC1", token: { ...others, party_id } });
    const start = (server: Ocpi) =>
      server.fetch(new Request("https://cpo.test/ocpi/2.3.0/commands/START_SESSION", { method: "POST", headers: byPlatform, body }));
    const registry = connected("platform", cpoUs, [{ ...emspThem, role: "OTHER" }], { version: "2.3.0" });
    assert.deepEqual(await statusesOf(start(at(registry))), [200, 1000]);
    // Not once the company with these codes is known in the role that has tokens, on a platform of its own.
    const direct = { ...((await registry.getPlatformById("platform")) as Platform), id: "direct", incomingToken: "from-direct" };
    await registry.savePlatform(direct);
    await registry.saveParties("direct", [{ ...emspThem, status: "CONNECTED", last_updated: direct.last_updated }]);
    assert.deepEqual(await statusesOf(start(at(registry))), [200, 2001]);
    assert.deepEqual(started, ["0102AB"]);
  });

  test("OCPI 2.3.0: an eMSP's Bookings receiver takes a CPO's booking locations, calendars and bookings at their URL's codes and ids", async () => {
    const got: string[] = [];
    const noted =
      (name: string) =>
      (req: { params: Record<string, unknown> }, body?: object): undefined =>
        void got.push(`${name} ${Object.values(req.params).join("/")}${body && "id" in body ? ` ${body.id}` : ""}`);
    const at = "2026-10-26T10:00:00Z";
    const bookingLocation = (id: string, party_id = "CPO") => ({ country_code: "IN", party_id, id, location_id: "LOC1", last_updated: at });
    const calendar = (id: string) => ({ id, begin_from: at, end_before: "2026-10-27T10:00:00Z", available_timeslots: [], last_updated: at });
    const receiver: v230.BookingsReceiver = {
      getBookingLocation: (req) => {
        noted("getBookingLocation")(req);
        return bookingLocation(req.params.booking_location_id) as v230.BookingLocation;
      },
      putBookingLocation: noted("putBookingLocation"),
      patchBookingLocation: noted("patchBookingLocation"),
      getCalendar: (req) => {
        noted("getCalendar")(req);
        return calendar(req.params.calendar_id) as unknown as v230.Calendar;
      },
      putCalendar: noted("putCalendar"),
      patchCalendar: noted("patchCalendar"),
      getBooking: (req) => {
        noted("getBooking")(req);
        return { id: req.params.booking_id, country_code: "IN", party_id: "CPO" } as v230.Booking;
      },
      putBooking: noted("putBooking"),
      patchBooking: noted("patchBooking"),
    };
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], { version: "2.3.0" }),
      blockInvalidRequests: false,
      blockInvalidResponses: false,
      handlers: { bookings: { receiver } },
    });
    const send = (method: string, path: string, body?: object) =>
      statusesOf(
        server.fetch(
          new Request(`https://emsp.test/ocpi/2.3.0/bookings/${path}`, {
            method,
            headers: byPlatform,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        ),
      );
    assert.deepEqual(await send("PUT", "IN/CPO/booking_locations/BL1", bookingLocation("BL1")), [200, 1000]);
    assert.deepEqual(await send("PATCH", "IN/CPO/booking_locations/BL1", { last_updated: at }), [200, 1000]);
    assert.deepEqual(await send("GET", "IN/CPO/booking_locations/BL1"), [200, 1000]);
    assert.deepEqual(await send("PUT", "IN/CPO/booking_locations/BL1/C1", calendar("C1")), [200, 1000]);
    assert.deepEqual(await send("PATCH", "IN/CPO/booking_locations/BL1/C1", { last_updated: at }), [200, 1000]);
    assert.deepEqual(await send("GET", "IN/CPO/booking_locations/BL1/C1"), [200, 1000]);
    assert.deepEqual(await send("PUT", "IN/CPO/B1", { id: "B1", country_code: "IN", party_id: "CPO", location_id: "LOC1", last_updated: at }), [200, 1000]);
    assert.deepEqual(await send("PATCH", "IN/CPO/B1", { last_updated: at }), [200, 1000]);
    assert.deepEqual(await send("GET", "IN/CPO/B1"), [200, 1000]);
    assert.deepEqual(got, [
      "putBookingLocation IN/CPO/BL1 BL1",
      "patchBookingLocation IN/CPO/BL1",
      "getBookingLocation IN/CPO/BL1",
      "putCalendar IN/CPO/BL1/C1 C1",
      "patchCalendar IN/CPO/BL1/C1",
      "getCalendar IN/CPO/BL1/C1",
      "putBooking IN/CPO/B1 B1",
      "patchBooking IN/CPO/B1",
      "getBooking IN/CPO/B1",
    ]);
    // What the body says of its codes and id must be what the URL says, and the URL's party one of the caller's: none of these reaches a handler.
    got.length = 0;
    assert.deepEqual(await send("PUT", "IN/CPO/booking_locations/BL1", bookingLocation("BL2")), [200, 2001]);
    assert.deepEqual(await send("PUT", "IN/CPO/booking_locations/BL1", bookingLocation("BL1", "OTH")), [200, 2001]);
    assert.deepEqual(await send("PUT", "IN/OTH/booking_locations/BL1", bookingLocation("BL1", "OTH")), [404, 2001]);
    assert.deepEqual(await send("PUT", "IN/CPO/booking_locations/BL1/C1", calendar("C2")), [200, 2001]);
    assert.deepEqual(await send("PUT", "IN/CPO/B1", { id: "B2", country_code: "IN", party_id: "CPO", last_updated: at }), [200, 2001]);
    assert.deepEqual(await send("PATCH", "IN/OTH/B1", { last_updated: at }), [404, 2001]);
    assert.deepEqual(got, []);
  });

  test("OCPI 2.3.0: a payment terminal provider posts a financial advice confirmation, and the CPO's handler gets it", async () => {
    const ptp: Party = { ...emspUs, role: "OTHER" };
    const confirmation: v230.FinancialAdviceConfirmation = {
      id: CiString.of("FAC1"),
      authorization_reference: CiString.of("AUTH1"),
      total_costs: { before_taxes: Decimal.of("12.50") },
      currency: "EUR",
      eft_data: [CiString.of("receipt 1")],
      capture_status_code: "SUCCESS",
      last_updated: DateTime.of("2026-10-26T10:00:00Z"),
    };
    const confirmed: string[] = [];
    const cpoServer = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [cpoUs],
      registry: connected("platform", cpoUs, [ptp], { version: "2.3.0" }),
      handlers: {
        payments: {
          receiver: {
            getTerminal: unused,
            postTerminal: unused,
            getFinancialAdviceConfirmation: unused,
            postFinancialAdviceConfirmation: (req, body) => void confirmed.push(`${req.fromParty?.party_id} ${body.id} ${body.total_costs.before_taxes}`),
          },
        },
      },
    });
    const terminals = { identifier: "payments", role: "RECEIVER", url: "https://cpo.test/ocpi/2.3.0/payments" } as const;
    const ptpClient = ocpi({
      baseUrl: "https://ptp.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [ptp],
      registry: connected("cpo", ptp, [cpoThem], { version: "2.3.0", outgoingToken: "from-platform", endpoints: [terminals] }),
    });
    network((req) => cpoServer.fetch(req));
    await readOf(ptpClient.party(cpoThem).payments.postFinancialAdviceConfirmation(confirmation));
    assert.deepEqual(confirmed, ["EMS FAC1 12.50"]);
    // One with issues is refused before the handler.
    const { capture_status_code: _, ...incomplete } = confirmation;
    const refused = cpoServer.fetch(
      new Request("https://cpo.test/ocpi/2.3.0/payments/financial-advice-confirmations", {
        method: "POST",
        headers: byPlatform,
        body: JSON.stringify(incomplete),
      }),
    );
    assert.deepEqual(await statusesOf(refused), [200, 2001]);
    assert.deepEqual(confirmed, ["EMS FAC1 12.50"]);
  });

  test("OCPI 2.3.0: booking locations may be listed by their timeslots", async () => {
    let asked = "";
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], {
        version: "2.3.0",
        endpoints: [{ identifier: "bookings", role: "SENDER", url: "https://platform.test/ocpi/bookings" }],
      }),
    });
    network((req) => {
      asked = new URL(req.url).searchParams.get("timeslot_from") ?? "";
      return envelope([]);
    });
    await readOf(server.party(cpoThem).bookings.listBookingLocations({ timeslot_from: DateTime.of("2026-10-27T08:00:00Z") }));
    assert.equal(asked, "2026-10-27T08:00:00Z");
  });
});

describe("a call names no side", () => {
  const sides = (...modules: string[]): Endpoint[] =>
    modules.flatMap((identifier) => [
      { identifier, role: "SENDER", url: `https://platform.test/ocpi/sender/${identifier}` },
      { identifier, role: "RECEIVER", url: `https://platform.test/ocpi/receiver/${identifier}` },
    ]);
  /** One of our identities, IN-CPO in these roles, a platform with these parties and both sides of these modules, and the calls sent to it. */
  const serving = <V extends VersionNumber>(ocpiVersion: V, roles: Role[], theirRoles: Role[], endpoints: Endpoint[]) => {
    const sent: string[] = [];
    network((req) => {
      sent.push(`${req.method} ${req.url.replace("https://platform.test/ocpi/", "")}`);
      // A list is asked for at the module's own URL.
      return envelope(/\/(sender|receiver)\/[a-z]+$/.test(new URL(req.url).pathname) ? [] : {});
    });
    const theirs = theirRoles.map((role) => ({ ...emspThem, role }));
    const { party } = ocpi({
      baseUrl: "https://us.test/ocpi",
      ocpiVersion,
      identities: roles.map((role) => ({ ...cpoUs, role })),
      blockInvalidRequests: false,
      retry: { attempts: 1 },
      registry: connected("platform", cpoUs, theirs, { endpoints, version: ocpiVersion, hub: theirRoles.includes("HUB") }),
    });
    return { as: (role: Role) => party({ ...emspThem, role }), party, sent };
  };

  test("without a role, a call looks for the party in the roles its operation goes to", async () => {
    const them = { country_code: "NL", party_id: "EMS" };
    // In one role, every call finds it: a GET on both sides goes to the side that role is on.
    const cpo = serving("2.2.1", ["EMSP"], ["CPO"], sides("tokens", "locations"));
    await readOf(cpo.party(them).locations.getLocation({ location_id: "L1" }));
    await readOf(cpo.party(them).tokens.getToken({ token_uid: "T1" }));
    assert.deepEqual(cpo.sent, ["GET sender/locations/L1", "GET receiver/tokens/IN/CPO/T1"]);
    // In two roles, a call on one side finds the role on it, and a GET on both sides needs the role.
    const both = serving("2.2.1", ["CPO", "EMSP"], ["CPO", "EMSP"], sides("locations"));
    await readOf(both.party(them).locations.listLocations());
    await readOf(both.party({ ...them, role: "EMSP" }).locations.getLocation({ location_id: "L1" }));
    assert.deepEqual(both.sent, ["GET sender/locations?limit=20", "GET receiver/locations/IN/CPO/L1"]);
    await assert.rejects(
      both.party(them).locations.getLocation({ location_id: "L1" }),
      (err: unknown) =>
        hasCode("missing_party")(err) &&
        err.message === "getLocation: NL-EMS is CPO and EMSP; give the role you mean, as party({ country_code, party_id, role })",
    );
    // A hub itself is found in its role too.
    const hub = serving("2.2.1", ["CPO"], ["HUB"], sides("locations"));
    await readOf(hub.party(them).locations.listLocations());
    assert.deepEqual(hub.sent, ["GET sender/locations?limit=20"]);
    const unknown = (err: unknown) => hasCode("unknown_party")(err) && err.message === "NL-XXX is on no platform connected to IN-CPO";
    await assert.rejects(cpo.party({ ...them, party_id: "XXX" }).locations.listLocations(), unknown);
  });

  test("without a role, a party on two platforms in the roles of the operation needs one", async () => {
    network(() => envelope([]));
    const endpoints = sides("locations");
    const registry = connected("a", cpoUs, [{ ...emspThem, role: "CPO" }], { endpoints });
    const a = (await registry.getPlatformById("a")) as Platform;
    await registry.savePlatform({ ...a, id: "b", incomingToken: "from-b" });
    await registry.saveParties("b", [{ ...emspThem, role: "NAP", status: "CONNECTED", last_updated: a.last_updated }]);
    const { party } = ocpi({ baseUrl: "https://us.test/ocpi", ocpiVersion: "2.2.1", identities: [{ ...cpoUs, role: "EMSP" }], registry });
    await assert.rejects(
      party({ country_code: "NL", party_id: "EMS" }).locations.listLocations(),
      (err: unknown) => hasCode("missing_party")(err) && err.message.startsWith("listLocations: NL-EMS is CPO and NAP, on different platforms"),
    );
    await readOf(party({ ...emspThem, role: "NAP" }).locations.listLocations());
  });

  test("a name on both sides goes by the role the party is called in", async () => {
    // A CPO is asked for its own.
    const cpo = serving("2.2.1", ["EMSP"], ["CPO"], sides("locations"));
    await readOf(cpo.as("CPO").locations.getLocation({ location_id: "L1" }));
    await readOf(cpo.as("CPO").locations.getEvse({ location_id: "L1", evse_uid: "E1" }));
    await readOf(cpo.as("CPO").locations.getConnector({ location_id: "L1", evse_uid: "E1", connector_id: "1" }));
    assert.deepEqual(cpo.sent, ["GET sender/locations/L1", "GET sender/locations/L1/E1", "GET sender/locations/L1/E1/1"]);
    // An eMSP is asked for its copy of ours, under its owner, which is our identity.
    const emsp = serving("2.2.1", ["CPO"], ["EMSP"], sides("locations"));
    await readOf(emsp.as("EMSP").locations.getLocation({ location_id: "L1" }));
    await readOf(emsp.as("EMSP").locations.getEvse({ location_id: "L1", evse_uid: "E1" }));
    await readOf(emsp.as("EMSP").locations.getConnector({ location_id: "L1", evse_uid: "E1", connector_id: "1" }));
    assert.deepEqual(emsp.sent, ["GET receiver/locations/IN/CPO/L1", "GET receiver/locations/IN/CPO/L1/E1", "GET receiver/locations/IN/CPO/L1/E1/1"]);
    // Two companies that are both a CPO and an eMSP: the role says which of the two is meant.
    const both = serving("2.2.1", ["CPO", "EMSP"], ["CPO", "EMSP"], sides("locations"));
    await readOf(both.as("CPO").locations.getLocation({ location_id: "L1" }));
    await readOf(both.as("EMSP").locations.getLocation({ location_id: "L1" }));
    assert.deepEqual(both.sent, ["GET sender/locations/L1", "GET receiver/locations/IN/CPO/L1"]);
  });

  test("a role on neither side leaves it to what the platform lists, and then to our own roles; with neither, the call is refused before anything is sent", async () => {
    const [sender, receiver] = sides("locations") as [Endpoint, Endpoint];
    for (const [endpoint, path] of [
      [sender, "sender/locations/L1"],
      [receiver, "receiver/locations/IN/CPO/L1"],
    ] as const) {
      const one = serving("2.2.1", ["CPO", "EMSP"], ["HUB"], [endpoint]);
      await readOf(one.as("HUB").locations.getLocation({ location_id: "L1" }));
      assert.deepEqual(one.sent, [`GET ${path}`]);
    }
    // A hub that lists both: the call goes to the side we are not on.
    const ours = serving("2.2.1", ["CPO"], ["HUB"], [sender, receiver]);
    await readOf(ours.as("HUB").locations.getLocation({ location_id: "L1" }));
    assert.deepEqual(ours.sent, ["GET receiver/locations/IN/CPO/L1"]);
    const unsaid = (err: unknown) =>
      hasCode("missing_party")(err) &&
      err.message.startsWith(
        "getLocation is on both sides of locations, and the role HUB does not say which: call the party in the role you mean, CPO for its own object or EMSP or NSP for its copy of yours",
      );
    const both = serving("2.2.1", ["CPO", "EMSP"], ["HUB"], [sender, receiver]);
    await assert.rejects(both.as("HUB").locations.getLocation({ location_id: "L1" }), unsaid);
    // A name on one side needs none of this.
    await readOf(both.as("HUB").locations.listLocations());
    assert.deepEqual(both.sent, ["GET sender/locations?limit=20"]);
    // A platform that lists neither side.
    const none = serving("2.2.1", ["CPO"], ["HUB"], []);
    await assert.rejects(none.as("HUB").locations.getLocation({ location_id: "L1" }), hasCode("no_endpoint"));
  });

  test("the role a party has on the market is no hindrance: what counts is that the platform lists the side", async () => {
    const { as, sent } = serving("2.2.1", ["CPO"], ["OTHER"], [{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/receiver/cdrs" }]);
    await readOf(as("OTHER").cdrs.postCdr(cdr("IN", "CPO")));
    assert.deepEqual(sent, ["POST receiver/cdrs"]);
    await assert.rejects(
      as("OTHER").tokens.listTokens(),
      (err: unknown) => hasCode("no_endpoint")(err) && /platform has no tokens sender endpoint/.test(err.message),
    );
  });

  test("OCPI 2.3.0: the same for the names on both sides of Bookings and Payments", async () => {
    const cpo = serving("2.3.0", ["CPO"], ["EMSP"], sides("bookings", "payments"));
    await readOf(cpo.as("EMSP").bookings.getBookingLocation({ booking_location_id: "B1" }));
    // A CPO is the Payments receiver, so it reads a terminal from the provider's sender.
    await readOf(cpo.as("EMSP").payments.getTerminal({ terminal_id: "T1" }));
    // Nobody can announce the provider's role, so the one its party is called in says nothing of the side.
    const provider = serving("2.3.0", ["CPO"], ["CPO"], sides("payments"));
    await readOf(provider.as("CPO").payments.getTerminal({ terminal_id: "T1" }));
    assert.deepEqual(provider.sent, ["GET sender/payments/terminals/T1"]);
    const emsp = serving("2.3.0", ["EMSP"], ["CPO"], sides("bookings"));
    await readOf(emsp.as("CPO").bookings.getBookingLocation({ booking_location_id: "B1" }));
    assert.deepEqual(cpo.sent, ["GET receiver/bookings/IN/CPO/booking_locations/B1", "GET sender/payments/terminals/T1"]);
    assert.deepEqual(emsp.sent, ["GET sender/bookings/booking_locations/B1"]);
  });
});

describe("what a call sends", () => {
  test("a platform's URL is called as it announced it: a trailing slash stays when nothing follows it", async () => {
    const sent: string[] = [];
    const server = calling(
      [
        { identifier: "tokens", role: "SENDER", url: "https://platform.test/ocpi/tokens/" },
        { identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs/" },
      ],
      (req) => {
        sent.push(`${req.method} ${req.url} ${req.headers.get("Content-Type")}`);
        return envelope([]);
      },
    );
    const platform = server.party(emspThem);
    await readOf(platform.tokens.listTokens());
    await readOf(platform.cdrs.postCdr(cdr("IN", "CPO")));
    // Only what has a body names a type for it.
    assert.deepEqual(sent, ["GET https://platform.test/ocpi/tokens/?limit=20 null", "POST https://platform.test/ocpi/cdrs/ application/json"]);
  });

  test("an id a URL cannot carry is refused, and nothing is sent", async () => {
    let sent = 0;
    const server = calling([{ identifier: "sessions", role: "RECEIVER", url: "https://platform.test/ocpi/sessions" }], () => {
      sent += 1;
      return envelope();
    });
    for (const session_id of [".", ".."]) {
      await assert.rejects(
        server.party(emspThem).sessions.getSession({ session_id }),
        (err: unknown) => err instanceof OcpikitError && err.code === "invalid_param",
      );
    }
    assert.equal(sent, 0);
  });

  test("a CDR is not posted under a party that is not one of ours for the platform", async () => {
    let sent = 0;
    const server = calling([{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }], () => {
      sent += 1;
      return envelope();
    });
    await assert.rejects(
      server.party(emspThem).cdrs.postCdr(cdr("DE", "OTH")),
      (err: unknown) => hasCode("foreign_party")(err) && err.message.includes("DE-OTH is not IN-CPO"),
    );
    await readOf(server.party(emspThem).cdrs.postCdr(cdr("in", "cpo")));
    assert.equal(sent, 1);
  });

  test("an object is sent under its own id, and a token of another type than RFID says so in the URL", async () => {
    const urls: string[] = [];
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry: connected("platform", emspUs, [cpoThem], { endpoints: [{ identifier: "tokens", role: "RECEIVER", url: "https://platform.test/ocpi/tokens" }] }),
    });
    network((req) => {
      urls.push(req.url.replace("https://platform.test/ocpi/tokens/NL/EMS/", ""));
      return envelope();
    });
    const { tokens } = server.party(cpoThem);
    const patch = { valid: false, last_updated: token.last_updated };
    // A PATCH names what it changes; the object it carries may not name another.
    await assert.rejects(
      tokens.patchToken({ token_uid: "OTHER" }, { ...patch, uid: token.uid }),
      (err: unknown) => hasCode("invalid_param")(err) && err.message === "patchToken: the object's uid is not the token_uid given",
    );
    assert.deepEqual(urls, []);
    await readOf(tokens.putToken(token));
    await readOf(tokens.putToken({ ...token, type: "APP_USER" }));
    await readOf(tokens.patchToken({ token_uid: token.uid, type: "APP_USER" }, patch));
    await readOf(tokens.patchToken({ token_uid: "0102ab" }, patch));
    assert.deepEqual(urls, ["0102AB", "0102AB?type=APP_USER", "0102AB?type=APP_USER", "0102ab"]);
  });

  test("a PUT takes its object, and before it only what the object does not say", async () => {
    const urls: string[] = [];
    const server = calling([{ identifier: "locations", role: "RECEIVER", url: "https://platform.test/ocpi/locations" }], (req) => {
      urls.push(req.url.replace("https://platform.test/ocpi/locations/IN/CPO/", ""));
      return envelope();
    });
    const { locations } = server.party(emspThem);
    const evse = { uid: "3256" } as unknown as v221.EVSE;
    const connector = { id: "1" } as unknown as v221.Connector;
    await readOf(locations.putLocation(location("LOC1")));
    await readOf(locations.putEvse({ location_id: "LOC1" }, evse));
    await readOf(locations.putConnector({ location_id: "LOC1", evse_uid: "3256" }, connector));
    assert.deepEqual(urls, ["LOC1", "LOC1/3256", "LOC1/3256/1"]);
    // An object without its id cannot be sent.
    await assert.rejects(locations.putEvse({ location_id: "LOC1" }, {} as v221.EVSE), hasCode("missing_param"));
    // What the last argument is not: options, spelled wrong, or one argument too many.
    const loose = locations.putLocation as unknown as (...args: unknown[]) => Promise<void>;
    for (const args of [
      [location("LOC1"), { timeout: 5 }],
      [{ location_id: "LOC1" }, location("LOC1")],
      [location("LOC1"), {}, {}],
    ]) {
      await assert.rejects(loose(...args), (err: unknown) => hasCode("invalid_param")(err) && /its last argument is its options/.test(err.message));
    }
    const byId = locations.getEvse as unknown as (...args: unknown[]) => Promise<void>;
    for (const params of ["LOC1", 1, ["LOC1", "3256"]]) {
      await assert.rejects(byId(params), (err: unknown) => hasCode("invalid_param")(err) && /its parameters are one object/.test(err.message));
    }
    assert.equal(urls.length, 3);
  });

  test("an endpoint with a query keeps it after the operation's path", async () => {
    const urls: string[] = [];
    const server = calling([{ identifier: "locations", role: "RECEIVER", url: "https://platform.test/ocpi/locations/?tenant=acme" }], (req) => {
      urls.push(req.url);
      return envelope();
    });
    const { locations } = server.party(emspThem);
    await readOf(locations.putLocation(location("LOC1")));
    await readOf(locations.putEvse({ location_id: "LOC1" }, { uid: "3256" } as unknown as v221.EVSE));
    assert.deepEqual(urls, [
      "https://platform.test/ocpi/locations/IN/CPO/LOC1?tenant=acme",
      "https://platform.test/ocpi/locations/IN/CPO/LOC1/3256?tenant=acme",
    ]);
  });

  test("an option that is not what it says is refused before anything runs, and so is a call whose signal has aborted", async () => {
    let ran = 0;
    const counting: ClientMiddleware = (_call, next) => {
      ran++;
      return next();
    };
    const counted = { beforeCall: [() => void ran++], calls: [counting], logging: () => void ran++ };
    const server = calling(
      [{ identifier: "locations", role: "RECEIVER", url: "https://platform.test/ocpi/locations" }],
      () => assert.fail("nothing is sent"),
      counted,
    );
    const { putLocation } = server.party(emspThem).locations;
    const refused = (message: string) => (err: unknown) => hasCode("invalid_param")(err) && err.message === message;
    for (const signal of [{}, "abort", new AbortController()]) {
      await assert.rejects(putLocation(location("LOC1"), { signal: signal as AbortSignal }), refused("putLocation: signal must be an AbortSignal"));
    }
    for (const toParty of [{ country_code: "IN" }, { country_code: "IN", party_id: "" }, { country_code: "IN", party_id: 7 }, "IN-OTH"]) {
      await assert.rejects(
        putLocation(location("LOC1"), { toParty: toParty as never }),
        refused("putLocation: toParty must be a party's { country_code, party_id }"),
      );
    }
    for (const identity of [{ country_code: "IN" }, { country_code: "IN", party_id: "" }, "IN-CPO"]) {
      assert.throws(() => server.party(emspThem, { identity: identity as never }), refused("an identity is named by { country_code, party_id }"));
    }
    const reason = new Error("given up");
    await assert.rejects(putLocation(location("LOC1"), { signal: AbortSignal.abort(reason) }), (err: unknown) => err === reason);
    // No hook, no middleware and no log line ran.
    assert.equal(ran, 0);
  });

  test("an object is checked once its URL can be made: a call that fails for its URL sends nothing, and no event says the object", async () => {
    const endpoints: Endpoint[] = [
      { identifier: "locations", role: "RECEIVER", url: "https://platform.test/ocpi/locations" },
      { identifier: "commands", role: "SENDER", url: "https://platform.test/ocpi/commands" },
    ];
    for (const blockInvalidRequests of [true, false]) {
      const server = calling(endpoints, () => assert.fail("nothing is sent"), { blockInvalidRequests });
      const flagged: string[] = [];
      server.client.on("object.flagged", (e) => void flagged.push(e.operation ?? ""));
      const { locations, commands } = server.party(emspThem);
      await assert.rejects(locations.putEvse({} as never, { uid: "E1" } as v221.EVSE), hasCode("missing_param"));
      await assert.rejects(commands.postCommandResult("not a url", { result: "MAYBE" } as unknown as v221.CommandResult), hasCode("invalid_param"));
      assert.deepEqual(flagged, [], `blockInvalidRequests: ${blockInvalidRequests}`);
    }
  });

  test("a call that sends an object is not sent without one", async () => {
    let calls = 0;
    network(() => envelope(undefined, { headers: { "X-Calls": String(++calls) } }));
    const registry = connected("platform", emspUs, [cpoThem], {
      endpoints: [{ identifier: "commands", role: "RECEIVER", url: "https://platform.test/ocpi/commands" }],
    });
    const { commands } = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry }).party(cpoThem);
    // As a value of type any can be.
    await assert.rejects(commands.sendStartSession(undefined as never), hasCode("invalid_param"));
    assert.equal(calls, 0);
  });

  test("a push that is redirected is not delivered: only a GET follows one, with httpsOnly off", async () => {
    const seen: string[] = [];
    const endpoints: Endpoint[] = [{ identifier: "tokens", role: "RECEIVER", url: "http://platform.test/ocpi/tokens" }];
    const registry = connected("platform", emspUs, [cpoThem], { endpoints });
    const server = ocpi({ baseUrl: "http://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], httpsOnly: false, registry });
    network((req) => {
      seen.push(`${req.method} ${req.redirect}`);
      return req.method === "GET" ? envelope(token) : new Response(null, { status: 301, headers: { Location: "http://platform.test/ocpi/tokens/" } });
    });
    const { tokens } = server.party(cpoThem);
    const moved = await outcomeOf(tokens.putToken(token), "refused");
    assert.deepEqual([moved.httpStatus, moved.ocpiStatus, moved.headers.get("Location")], [301, undefined, "http://platform.test/ocpi/tokens/"]);
    await readOf(tokens.getToken({ token_uid: "0102AB" }));
    assert.deepEqual(seen, ["PUT manual", "GET follow"]);
  });

  test("postCdr answers where the platform keeps the CDR, and getCdr is sent there", async () => {
    const sent: string[] = [];
    let location: string | undefined = "https://platform.test/kept/opaque-123";
    const server = calling([{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }], (req) => {
      sent.push(`${req.method} ${req.url}`);
      return req.method === "POST" ? envelope(undefined, { headers: location ? { Location: location } : {} }) : envelope(cdr("IN", "CPO"));
    });
    const cdrs = server.party(emspThem).cdrs;
    // OCPI defines no structure for the URL: it is whatever the receiver says.
    const url = await dataOf(cdrs.postCdr(cdr("IN", "CPO")));
    assert.equal(url, "https://platform.test/kept/opaque-123");
    assert.equal((await dataOf(cdrs.getCdr(url ?? ""))).id, "CDR1");
    // A relative Location is read against the URL posted to; none at all is no URL, and no error: the CDR was taken.
    location = "kept/7";
    assert.equal(await dataOf(cdrs.postCdr(cdr("IN", "CPO"))), "https://platform.test/ocpi/kept/7");
    location = undefined;
    assert.equal(await dataOf(cdrs.postCdr(cdr("IN", "CPO"))), undefined);
    // Our token for the platform goes to the platform's host only.
    await readOf(cdrs.getCdr("https://elsewhere.test/kept/9?x=1"));
    assert.deepEqual(sent, [
      "POST https://platform.test/ocpi/cdrs",
      "GET https://platform.test/kept/opaque-123",
      "POST https://platform.test/ocpi/cdrs",
      "POST https://platform.test/ocpi/cdrs",
      "GET https://platform.test/kept/9?x=1",
    ]);
    // What getCdr takes is that URL, not an id.
    for (const given of ["", "http://[", { cdr_id: "CDR1" }]) {
      await assert.rejects(cdrs.getCdr(given as string), (err: unknown) => err instanceof OcpikitError && err.code === "invalid_param");
    }
    assert.equal(sent.length, 5);
  });

  test("a URL the platform gave is read without URL.parse, which Node 22.0 does not have", async () => {
    const sent: string[] = [];
    const server = calling([{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }], (req) => {
      sent.push(req.url);
      return envelope(cdr("IN", "CPO"));
    });
    const { parse } = URL;
    Reflect.deleteProperty(URL, "parse");
    try {
      await readOf(server.party(emspThem).cdrs.getCdr("https://platform.test/kept/1"));
    } finally {
      Object.defineProperty(URL, "parse", { value: parse, writable: true, configurable: true });
    }
    assert.deepEqual(sent, ["https://platform.test/kept/1"]);
  });

  test("a command's or charging profile's result is posted to the response_url the platform gave", async () => {
    const sent: string[] = [];
    const platform = (config: Parameters<typeof calling>[2] = {}) =>
      calling(
        [
          { identifier: "commands", role: "SENDER", url: "https://platform.test/ocpi/commands" },
          { identifier: "chargingprofiles", role: "SENDER", url: "https://platform.test/ocpi/chargingprofiles" },
        ],
        async (req) => {
          sent.push(`${req.method} ${req.url} ${await req.text()} ${req.headers.get("Authorization")} to ${req.headers.get("OCPI-to-party-id")}`);
          return envelope();
        },
        config,
      ).party(emspThem);
    const token = auth("to-platform");
    // OCPI defines no structure for the URL: it is whatever the platform sent, query and all.
    await readOf(platform().commands.postCommandResult("https://platform.test/cb?job=88213&sig=9f2c", { result: "ACCEPTED" }));
    await readOf(platform().chargingprofiles.postChargingProfileResult("https://platform.test/ocpi/chargingprofiles/response/p-1", { result: "ACCEPTED" }));
    // Our token for the platform goes to the platform's host only.
    await readOf(platform().commands.postCommandResult("https://elsewhere.test/cb/7", { result: "REJECTED" }));
    assert.deepEqual(sent, [
      `POST https://platform.test/cb?job=88213&sig=9f2c {"result":"ACCEPTED"} ${token} to EMS`,
      `POST https://platform.test/ocpi/chargingprofiles/response/p-1 {"result":"ACCEPTED"} ${token} to EMS`,
      `POST https://platform.test/cb/7 {"result":"REJECTED"} ${token} to EMS`,
    ]);
    // What the call takes first is that URL; a result that is not valid is not sent.
    const results = platform({ blockInvalidRequests: true }).commands;
    for (const given of ["", "http://[", "cmd-1", "/cb/7", { result: "ACCEPTED" }]) {
      await assert.rejects(
        results.postCommandResult(given as string, { result: "ACCEPTED" }),
        (err: unknown) => err instanceof OcpikitError && err.code === "invalid_param" && err.message.includes("response_url"),
      );
    }
    await assert.rejects(
      results.postCommandResult("https://platform.test/cb/8", { result: "MAYBE" } as unknown as v221.CommandResult),
      hasCode("invalid_object"),
    );
    assert.equal(sent.length, 3);

    // A platform that lists no place for results still gets them: each request says where. Its host is then that of its versions URL.
    const bare = (versionsUrl?: string) =>
      ocpi({
        baseUrl: "https://cpo.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [cpoUs],
        retry: { attempts: 1 },
        registry: registered([], { versionsUrl }),
      }).party(emspThem).commands;
    network((req) => {
      sent.push(`${req.method} ${req.url}`);
      return envelope();
    });
    await readOf(bare("https://platform.test/ocpi/versions").postCommandResult("https://other.test/cb/9", { result: "ACCEPTED" }));
    assert.equal(sent[3], "POST https://platform.test/cb/9");
    // One with its versions, its modules and its callbacks on different hosts has each called where it is: it announced them all.
    const spread = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered([{ identifier: "tokens", role: "SENDER", url: "https://modules.test/tokens" }], { versionsUrl: "https://platform.test/versions" }),
    }).party(emspThem).commands;
    await readOf(spread.postCommandResult("https://modules.test/results/77", { result: "ACCEPTED" }));
    assert.equal(sent.pop(), "POST https://modules.test/results/77");
    await assert.rejects(
      bare().postCommandResult("https://platform.test/cb/9", { result: "ACCEPTED" }),
      (err: unknown) => err instanceof OcpikitError && err.code === "no_endpoint",
    );
    assert.equal(sent.length, 4);
  });
});

describe("what a call returns", () => {
  test("a 200 answer that is not JSON, not an OCPI envelope, or a list that is not a list, is unreadable, by its own rule", async () => {
    let answer = "";
    const url = "https://platform.test/ocpi/2.2.1/locations";
    const registry = connected("platform", emspUs, [cpoThem], { endpoints: [{ identifier: "locations", role: "SENDER", url }] });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry });
    network(() => new Response(answer));
    const notJson = { path: "", rule: "not_json", message: "the response is not JSON" };
    const noEnvelope = { path: "", rule: "no_envelope", message: "the response is not an OCPI envelope" };
    const bodies: [string, typeof notJson][] = [
      ["<html>maintenance</html>", notJson],
      ["", notJson],
      ['{"status_code":1000', notJson],
      ["null", noEnvelope],
      ["[]", noEnvelope],
      ["1000", noEnvelope],
      ['{"data":{}}', noEnvelope],
      ['{"status_code":"1000","data":{}}', noEnvelope],
    ];
    for (const [body, issue] of bodies) {
      answer = body;
      const unreadable = await outcomeOf(server.party(cpoThem).locations.getLocation({ location_id: "L1" }), "unreadable");
      assert.deepEqual([unreadable.httpStatus, unreadable.ocpiStatus, unreadable.data], [200, undefined, undefined], answer);
      assert.deepEqual(unreadable.issues, [issue], answer);
    }
    // An HTTP error is a refusal, whatever its body.
    network(() => new Response("<html>not here</html>", { status: 404 }));
    const refused = await outcomeOf(server.party(cpoThem).locations.getLocation({ location_id: "L1" }), "refused");
    assert.deepEqual([refused.httpStatus, refused.ocpiStatus, refused.message, refused.issues], [404, undefined, undefined, []]);
    network(() => new Response(answer));
    answer = JSON.stringify({ status_code: 1000, timestamp: "2026-10-26T10:00:00Z", data: { not: "a list" } });
    const list = await outcomeOf(server.party(cpoThem).locations.listLocations(), "unreadable");
    assert.deepEqual(
      [list.issues, list.page, list.timestamp],
      [[{ path: "", rule: "not_a_list", message: "a list response must carry a list, not object" }], undefined, "2026-10-26T10:00:00Z"],
    );
  });

  test("an object of another company makes the answer unreadable, and is no error of yours: what you sent was taken", async () => {
    const theirs = { ...location("LOC1"), country_code: "IN", party_id: "CPO" };
    const registry = connected("platform", emspUs, [cpoThem], {
      endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
    });
    const { locations } = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry }).party(cpoThem);
    const wrong = async (object: object, status = 200, status_code = 1000) => {
      const answer = JSON.stringify({ data: object, status_code, timestamp: "2026-10-26T10:00:00Z" });
      network(() => new Response(answer, { status }));
      const unreadable = await outcomeOf(locations.getLocation({ location_id: "LOC1" }), "unreadable");
      assert.deepEqual([unreadable.httpStatus, unreadable.ocpiStatus, unreadable.data], [status, status_code, undefined]);
      return unreadable.issues.filter((i) => i.rule === "owner").map((i) => i.path);
    };
    assert.deepEqual(await wrong({ ...theirs, party_id: "VIC" }), ["party_id"]);
    // With the statuses it came with: any HTTP 2xx and OCPI 1xxx is a success.
    assert.deepEqual(await wrong({ ...theirs, party_id: "VIC" }, 201, 1900), ["party_id"]);
    // Codes that are no text would read as another company's once made text.
    assert.deepEqual(await wrong({ ...theirs, party_id: ["VIC"] }), ["party_id"]);
    network(() => envelope([theirs, { ...theirs, id: "LOC2", party_id: ["VIC"] }, { ...theirs, id: "LOC3", party_id: undefined }]));
    const { data, page } = await readOf(locations.listLocations());
    // One that does not say whose it is claims nothing of anybody.
    assert.deepEqual([data.map((l) => String(l.id)), page.rejected.map((r) => String(r.item.id))], [["LOC1", "LOC3"], ["LOC2"]]);
  });

  test("a success answer without the object asked for is unreadable", async () => {
    const server = calling([{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }], () => envelope());
    const unreadable = await outcomeOf(server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1"), "unreadable");
    assert.deepEqual([unreadable.httpStatus, unreadable.ocpiStatus, unreadable.data], [200, 1000, undefined]);
    assert.deepEqual(unreadable.issues, [{ path: "", rule: "no_data", message: "the response to getCdr carries no data" }]);
  });

  test("a call and a list each come back as one of five outcomes, and only an answer that was read carries data", async () => {
    let answer: () => Response | Promise<Response> = () => envelope();
    const endpoints: Endpoint[] = [
      { identifier: "tokens", role: "SENDER", url: "https://platform.test/ocpi/tokens" },
      { identifier: "locations", role: "RECEIVER", url: "https://platform.test/ocpi/locations" },
    ];
    const them = calling(endpoints, () => answer()).party(emspThem);
    const one = () => them.tokens.authorizeToken({ token_uid: "0102AB" });
    const many = () => them.tokens.listTokens();
    const strange = { ...token, uid: CiString.of("0102AC"), whitelist: "SOMETIMES" } as unknown as v221.Token;
    const said = (got: ClientResult<unknown, ListPage<unknown> | undefined>) => [got.outcome, got.data !== undefined, got.page !== undefined];

    answer = () => envelope({ allowed: "ALLOWED", token });
    assert.deepEqual(said(await one()), ["valid", true, false]);
    answer = () => envelope([token]);
    assert.deepEqual(said(await many()), ["valid", true, true]);
    // Invalid keeps the data as it came, with what is wrong with it; a list's issues name their object.
    answer = () => envelope({ allowed: "MAYBE", token });
    const doubtful = await outcomeOf(one(), "invalid");
    assert.deepEqual([doubtful.data.allowed, doubtful.issues.map((i) => `${i.path} ${i.rule}`)], ["MAYBE", ["allowed enum"]]);
    answer = () => envelope([token, strange]);
    const listed = await outcomeOf(many(), "invalid");
    assert.deepEqual([listed.data.length, listed.issues.map((i) => `${i.item} ${i.path} ${i.rule}`)], [2, ["1 whitelist enum"]]);
    for (const [why, outcome] of [
      [() => new Response("<html>"), "unreadable"],
      [() => Response.json({ status_code: 2004, status_message: "Unknown token", timestamp: "2026-10-26T10:00:00Z" }, { status: 404 }), "refused"],
      [() => Promise.reject(new TypeError("fetch failed")), "unreachable"],
    ] as const) {
      answer = why;
      assert.deepEqual(
        [said(await one()), said(await many())],
        [
          [outcome, false, false],
          [outcome, false, false],
        ],
      );
    }
    // A push has no data, and an answer with some for it changes nothing.
    answer = () => envelope({ said: "thanks" });
    const pushed = await outcomeOf(them.locations.putLocation(location("LOC1")), "valid");
    assert.deepEqual([pushed.data, pushed.page, pushed.issues], [undefined, undefined, []]);
  });

  test("every 1xxx status code is a success: a platform may answer with a custom one", async () => {
    let status_code = 1900;
    const server = calling([{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }], () =>
      Response.json({ status_code, status_message: "queued", timestamp: "2026-10-26T00:00:00Z" }, { headers: { Location: "/ocpi/cdrs/7" } }),
    );
    const post = () => server.party(emspThem).cdrs.postCdr(cdr("IN", "CPO"));
    const stored = await outcomeOf(post(), "valid");
    assert.deepEqual([stored.data, stored.ocpiStatus, stored.message], ["https://platform.test/ocpi/cdrs/7", 1900, "queued"]);
    for (status_code of [999, 2900]) assert.equal((await outcomeOf(post(), "refused")).ocpiStatus, status_code);
  });

  test("a refusal carries the platform's status message, never its body", async () => {
    let answer: () => Response = () => new Response('{"error":"db password is hunter2"}', { status: 500 });
    const server = calling([{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }], () => answer());
    const said = async () => {
      const result = await server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1");
      assert.ok(!inspect(result, { depth: 6 }).includes("hunter2"), inspect(result));
      return [result.outcome, result.httpStatus, result.ocpiStatus, result.message, result.issues.map((i) => i.message)];
    };
    assert.deepEqual(await said(), ["refused", 500, undefined, undefined, []]);
    answer = () => new Response('{"token":"hunter2","url":"https://platform.test/versions"}');
    assert.deepEqual(await said(), ["unreadable", 200, undefined, undefined, ["the response is not an OCPI envelope"]]);
    answer = () => new Response('{"status_code":2001,"status_message":"Unknown CDR","hint":"hunter2"}', { status: 400 });
    assert.deepEqual(await said(), ["refused", 400, 2001, "Unknown CDR", []]);
  });

  test("a platform that does not answer is unreachable, with what went wrong as its cause", async () => {
    let calls = 0;
    let fail: (req: Request) => Promise<Response> = () => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 203.0.113.7:443") });
    };
    const server = calling(
      [{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }],
      (req) => {
        calls += 1;
        return fail(req);
      },
      { retry: { attempts: 2, delayMs: 0 }, timeoutMs: 40 },
    );
    const error = () => outcomeOf(server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1"), "unreachable");
    const down = await error();
    assert.equal(down.message, "platform.test did not answer: GET https://platform.test/ocpi/cdrs/CDR1: fetch failed: connect ECONNREFUSED 203.0.113.7:443");
    assert.deepEqual(
      [down.httpStatus, down.ocpiStatus, down.headers, down.timestamp, down.data, down.page, down.issues],
      [undefined, undefined, undefined, undefined, undefined, undefined, []],
    );
    assert.ok(down.cause instanceof TypeError);
    assert.equal(calls, 2);
    // A host with several addresses, as localhost has, gives a cause with a code and no text.
    fail = () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new AggregateError([]), { code: "ECONNREFUSED" }) });
    };
    assert.match((await error()).message, /: fetch failed: ECONNREFUSED$/);
    // Too slow is the same error: the request is given up after the timeout.
    fail = (req) =>
      new Promise((_resolve, reject) => {
        // The timeout's own timer does not keep Node running; an open connection would, so this stands in for one.
        const open = setTimeout(() => undefined, 5_000);
        req.signal.addEventListener("abort", () => {
          clearTimeout(open);
          reject(req.signal.reason);
        });
      });
    const slow = await error();
    assert.equal(slow.message, "platform.test did not answer: GET https://platform.test/ocpi/cdrs/CDR1: no answer within 40 ms");
    assert.equal((slow.cause as Error).name, "TimeoutError");
    assert.equal(slow.httpStatus, undefined);
    // One call may wait longer, or less long, than the others.
    const hurried = await outcomeOf(server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1", { timeoutMs: 5 }), "unreachable");
    assert.match(hurried.message, /no answer within 5 ms/);
    for (const timeoutMs of [0, 1.5, -1, 2 ** 31]) {
      await assert.rejects(server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1", { timeoutMs }), hasCode("invalid_param"));
    }
    fail = () => Promise.resolve(new Response("", { status: 404 }));
    for (const timeoutMs of [1000, 2 ** 31 - 1]) {
      await outcomeOf(server.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1", { timeoutMs }), "refused");
    }
  });

  test("an answer reaches your code as it came, invalid with its issues, and with an event that says them", async () => {
    const tokens = [
      { ...token, uid: "A" },
      { ...token, uid: "B", whitelist: "SOMETIMES" },
      { ...token, uid: "C" },
    ];
    const list = calling([{ identifier: "tokens", role: "SENDER", url: "https://platform.test/ocpi/tokens" }], () => envelope(tokens));
    const flagged: string[] = [];
    list.client.on("object.flagged", (e) => {
      flagged.push(...e.issues.map((i) => `${i.path} ${i.rule}`));
      assert.deepEqual([e.platformId, e.module, e.side, e.operation, e.object], ["platform", "tokens", "sender", "listTokens", "Token"]);
    });
    const listed = await outcomeOf(list.party(emspThem).tokens.listTokens(), "invalid");
    assert.deepEqual([listed.data.map((t) => `${t.uid} ${t.whitelist}`), listed.page.rejected], [["A ALLOWED", "B SOMETIMES", "C ALLOWED"], []]);
    // In the result each issue names the index of its object, and its path is the object's; the event has the page's path.
    assert.deepEqual(listed.issues, [{ path: "whitelist", rule: "enum", message: "is not one of the values OCPI lists", value: "SOMETIMES", item: 1 }]);
    assert.deepEqual(flagged, ["[1].whitelist enum"]);
    // So does one object asked for by itself.
    const one = calling([{ identifier: "cdrs", role: "RECEIVER", url: "https://platform.test/ocpi/cdrs" }], () => envelope(cdr("IN", "CPO")));
    const events: unknown[] = [];
    one.client.on("object.flagged", ({ time: _time, issues, ...event }) => void events.push({ ...event, cost: issues.filter((i) => i.path === "total_cost") }));
    const got = await outcomeOf(one.party(emspThem).cdrs.getCdr("https://platform.test/ocpi/cdrs/CDR1"), "invalid");
    assert.deepEqual(got.data, cdr("IN", "CPO"));
    assert.deepEqual(
      got.issues.filter((i) => i.path === "total_cost"),
      [{ path: "total_cost", rule: "required", message: "is required" }],
    );
    const about = {
      version: "2.2.1",
      platformId: "platform",
      party: { country_code: "NL", party_id: "EMS" },
      module: "cdrs",
      side: "receiver",
      operation: "getCdr",
    };
    const cost = [{ path: "total_cost", rule: "required", message: "is required" }];
    assert.deepEqual(events, [{ type: "object.flagged", ...about, direction: "incoming", object: "CDR", cost }]);
  });
});

describe("parties and routing headers", () => {
  test("a national access point has locations of its own and takes those of others: it is on both sides", async () => {
    const nap: Party = { ...emspUs, role: "NAP" };
    const put: string[] = [];
    const none = { getEvse: unused, getConnector: unused };
    const receiver = {
      ...none,
      putLocation: (req: { params: { location_id: string } }) => void put.push(req.params.location_id),
      getLocation: unused,
      patchLocation: unused,
      putEvse: unused,
      patchEvse: unused,
      putConnector: unused,
      patchConnector: unused,
    };
    const sender = {
      ...none,
      listLocations: () => ({ items: [], total: 0 }),
      getLocation: () => location("LOC1", { country_code: "NL", party_id: CiString.of("EMS") }),
    };
    const server = ocpi({
      baseUrl: "https://nap.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [nap],
      registry: connected("platform", nap, [cpoThem]),
      handlers: { locations: { sender, receiver } } as never,
    });
    const send = (server: Ocpi, path: string, body?: object) =>
      server.fetch(
        new Request(`https://nap.test/ocpi/2.2.1${path}`, { method: body ? "PUT" : "GET", headers: byPlatform, body: body && JSON.stringify(body) }),
      );
    const { data } = (await (await send(server, "")).json()) as { data: { endpoints: Endpoint[] } };
    assert.deepEqual(
      data.endpoints.map((e) => `${e.identifier} ${e.role}`),
      ["credentials SENDER", "locations SENDER", "locations RECEIVER", "hubclientinfo RECEIVER"],
    );
    assert.deepEqual(await statusesOf(send(server, "/locations/IN/CPO/LOC1", location("LOC1"))), [200, 1000]);
    assert.deepEqual(await statusesOf(send(server, "/locations/LOC1")), [200, 1000]);
    // An eMSP takes a national access point's own locations, unless a CPO with its codes is on a platform of its own.
    const registry = connected("platform", emspUs, [{ ...cpoThem, role: "NAP" }]);
    const eMSP = ocpi({
      baseUrl: "https://nap.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs],
      registry,
      handlers: { locations: { receiver } } as never,
    });
    assert.deepEqual(await statusesOf(send(eMSP, "/locations/IN/CPO/LOC2", location("LOC2"))), [200, 1000]);
    const direct = { ...((await registry.getPlatformById("platform")) as Platform), id: "direct", incomingToken: "from-direct" };
    await registry.savePlatform(direct);
    await registry.saveParties("direct", [{ ...cpoThem, status: "CONNECTED", last_updated: direct.last_updated }]);
    assert.deepEqual(await statusesOf(send(eMSP, "/locations/IN/CPO/LOC3", location("LOC3"))), [404, 2001]);
    assert.deepEqual(put, ["LOC1", "LOC2"]);
  });

  test("the party a call is for must be one the platform announced, unless the platform is a hub", async () => {
    const addressed: (string | null)[] = [];
    const list = async (platform: Partial<Platform>, toParty?: { country_code: string; party_id: string }) => {
      const server = calling(
        [{ identifier: "tokens", role: "SENDER", url: "https://platform.test/ocpi/tokens" }],
        (req) => {
          addressed.push(req.headers.get("OCPI-to-party-id"));
          return envelope([]);
        },
        {},
        platform,
      );
      await readOf(server.party({ country_code: "nl", party_id: "ems", role: "EMSP" }).tokens.listTokens({}, { toParty }));
    };
    await assert.rejects(
      list({}, { country_code: "XX", party_id: "NOP" }),
      (err: unknown) => hasCode("foreign_party")(err) && err.message.includes("XX-NOP is not one of the parties of platform"),
    );
    assert.deepEqual(addressed, []);
    await list({});
    await list({}, { country_code: "nl", party_id: "ems" });
    await list({ hub: true }, { country_code: "xx", party_id: "nop" });
    assert.deepEqual(addressed, ["EMS", "EMS", "NOP"]);
  });

  test("a party is named by its codes, and its role if one is given, and must be on a platform of ours", async () => {
    const server = calling([], () => envelope([]));
    for (const wrong of [undefined, {}, { country_code: "NL" }, { ...emspThem, role: "" }, { ...emspThem, role: 7 }, { ...emspThem, party_id: 7 }]) {
      assert.throws(() => server.party(wrong as never), hasCode("invalid_param"));
    }
    // A role in small letters is that role, and one that OCPI does not have is refused: "is on no platform" would send it again later, for ever.
    await assert.rejects(server.party({ ...emspThem, role: "eMSP" as Role }).locations.listLocations(), hasCode("no_endpoint"));
    assert.throws(
      () => server.party({ ...emspThem, role: "MSP" as Role }),
      (err: unknown) => hasCode("invalid_param")(err) && err.message === "a party's role is one of CPO, EMSP, HUB, NAP, NSP, OTHER, SCSP, and not MSP",
    );
    const unknown = (err: unknown) => hasCode("unknown_party")(err) && err.message === "NL-EMS CPO is on no platform connected to IN-CPO";
    await assert.rejects(server.party({ ...emspThem, role: "CPO" }).locations.listLocations(), unknown);
    // The platform is there, and lists no such module.
    await assert.rejects(server.party(emspThem).tokens.listTokens(), hasCode("no_endpoint"));
  });

  test("Hub Client Info is called and answered without routing headers, as OCPI says for its configuration modules", async () => {
    const sent: Record<string, string | null> = {};
    const outgoing = calling(
      [
        { identifier: "hubclientinfo", role: "SENDER", url: "https://platform.test/ocpi/hubclientinfo" },
        { identifier: "tokens", role: "SENDER", url: "https://platform.test/ocpi/tokens" },
      ],
      (req) => {
        sent[new URL(req.url).pathname.split("/").pop() ?? ""] = req.headers.get("OCPI-from-party-id") ?? req.headers.get("OCPI-to-party-id");
        return envelope([]);
      },
    );
    // Only a hub tells a party of another: that side has the push alone, which a hub of yours sends.
    assert.deepEqual(Object.keys(outgoing.party(emspThem).hubclientinfo), ["listClientInfos", "putClientInfo"]);
    await readOf(outgoing.party(emspThem).hubclientinfo.listClientInfos());
    await readOf(outgoing.party(emspThem).tokens.listTokens());
    assert.deepEqual(sent, { hubclientinfo: null, tokens: "CPO" });

    const clientInfo = { country_code: "NL", party_id: "EMS", role: "EMSP", status: "CONNECTED", last_updated: "2026-10-26T10:00:00Z" };
    const incoming = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      // Only a hub sends its Hub Client Info.
      registry: registered([], { hub: true, hub_party_id: "NLEMS" }),
      handlers: {
        hubclientinfo: { receiver: { getClientInfo: () => clientInfo as unknown as v221.ClientInfo, putClientInfo: unused } },
        locations: { sender: { listLocations: () => ({ items: [], total: 0 }), getLocation: unused, getEvse: unused, getConnector: unused } },
      },
    });
    const details = (await (await incoming.fetch(new Request("https://cpo.test/ocpi/2.2.1", { headers: byPlatform }))).json()) as {
      data: { endpoints: { identifier: string; url: string }[] };
    };
    const url = (module: string) => details.data.endpoints.find((e) => e.identifier === module)?.url ?? "";
    const info = await incoming.fetch(new Request(`${url("hubclientinfo")}/NL/EMS`, { headers: byPlatform }));
    const list = await incoming.fetch(new Request(url("locations"), { headers: byPlatform }));
    assert.deepEqual([info.status, info.headers.get("OCPI-from-party-id"), info.headers.get("OCPI-to-party-id")], [200, null, null]);
    assert.deepEqual([list.status, list.headers.get("OCPI-from-party-id"), list.headers.get("OCPI-to-party-id")], [200, "CPO", "EMS"]);
  });

  test("an identity with two roles: its calls say who they are from all the same", async () => {
    const from: (string | null)[] = [];
    const server = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emspUs, { ...emspUs, role: "NSP" }],
      retry: { attempts: 1 },
      registry: connected("platform", emspUs, [cpoThem], {
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://platform.test/ocpi/locations" }],
      }),
    });
    network((req) => {
      from.push(req.headers.get("OCPI-from-country-code"), req.headers.get("OCPI-from-party-id"));
      return envelope(location("L1"));
    });
    await readOf(server.party(cpoThem).locations.getLocation({ location_id: "L1" }));
    assert.deepEqual(from, ["NL", "EMS"]);
  });

  test("an error answer of a functional module carries the routing headers, swapped, as a success does", async () => {
    const incoming = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [cpoUs],
      registry: registered(),
      handlers: {
        locations: {
          sender: {
            listLocations: () => ({ items: [], total: 0 }),
            getLocation: (req) => {
              if (req.params.location_id === "BROKEN") throw new Error("database down");
              throw OcpiError.notFound();
            },
            getEvse: unused,
            getConnector: unused,
          },
        },
      },
    });
    const details = (await (await incoming.fetch(new Request("https://cpo.test/ocpi/2.2.1", { headers: byPlatform }))).json()) as {
      data: { endpoints: { identifier: string; url: string }[] };
    };
    const locations = details.data.endpoints.find((e) => e.identifier === "locations")?.url ?? "";
    const answerOf = async (id: string, headers: Record<string, string>) => {
      const res = await incoming.fetch(new Request(`${locations}/${id}`, { headers }));
      return [...(await statusesOf(res)), res.headers.get("OCPI-from-party-id"), res.headers.get("OCPI-to-party-id")];
    };
    const routed = { ...byPlatform, "OCPI-from-country-code": "NL", "OCPI-from-party-id": "EMS", "OCPI-to-country-code": "IN", "OCPI-to-party-id": "CPO" };
    assert.deepEqual(await answerOf("NOPE", routed), [404, 2003, "CPO", "EMS"]);
    assert.deepEqual(await answerOf("BROKEN", routed), [200, 3000, "CPO", "EMS"]);
    // Without routing headers, the parties are each side's only one.
    assert.deepEqual(await answerOf("NOPE", byPlatform), [404, 2003, "CPO", "EMS"]);
    // A request refused for the party it names is answered from us, to nobody.
    assert.deepEqual(await answerOf("NOPE", { ...routed, "OCPI-from-party-id": "XXX" }), [200, 2001, "CPO", null]);
    // One that names a party of ours this platform is not connected to is refused as well.
    assert.deepEqual(await answerOf("NOPE", { ...routed, "OCPI-to-party-id": "XXX" }), [200, 2001, "CPO", "EMS"]);
    // Half a pair of headers says nothing.
    assert.deepEqual(await answerOf("NOPE", { ...byPlatform, "OCPI-from-party-id": "XXX" }), [404, 2003, "CPO", "EMS"]);
  });
});

describe("the ids of a request", () => {
  test("a request refused for its token is answered with its ids, before any middleware runs", async () => {
    let reached = 0;
    const server = plainSender({
      requests: [
        async (_req, next) => {
          reached++;
          return next();
        },
      ],
    });
    // No token, or one nobody holds.
    for (const headers of [ids, { ...ids, Authorization: "Token bm9ib2R5" }]) {
      const refused = await server.fetch(new Request(`${locationsOf}/LOC1`, { headers }));
      assert.deepEqual([refused.status, refused.headers.get("X-Request-ID"), refused.headers.get("X-Correlation-ID")], [401, "req-1", "corr-1"]);
    }
    assert.equal(reached, 0);
  });

  test("req has an id of each kind when the request brought none", async () => {
    const seen: ServerRequest[] = [];
    const server = plainSender({
      requests: [
        (req, next) => {
          seen.push(req);
          return next();
        },
      ],
    });
    const uuid = /^[0-9a-f-]{36}$/;
    const none: Record<string, string>[] = [{}, { "X-Request-ID": "", "X-Correlation-ID": "" }];
    for (const without of none) {
      const res = await server.fetch(new Request(locationsOf, { headers: { ...byPlatform, ...without } }));
      const req = seen.pop();
      assert.match(req?.requestId ?? "", uuid);
      assert.match(req?.correlationId ?? "", uuid);
      assert.deepEqual([res.headers.get("X-Request-ID"), res.headers.get("X-Correlation-ID")], [req?.requestId, req?.correlationId]);
      assert.notEqual(req?.requestId, req?.correlationId);
    }
  });
});
