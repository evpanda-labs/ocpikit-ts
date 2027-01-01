// The security fixes, each held by a test: who a platform may act for, what
// it can make this server fetch, registry failures, and size limits.
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { createServer } from "node:http";
import { describe, test } from "node:test";
import { inspect } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { TABLES } from "../src/core/versions.ts";
import type {
  ClientMiddleware,
  Endpoint,
  Issue,
  OcpiEvent,
  OcpiResponse,
  Party,
  Platform,
  PlatformRegistry,
  Role,
  ServerMiddleware,
  v221,
} from "../src/index.ts";
import { memoryPlatformRegistry, notImplemented, OcpiError, OcpikitError, PlatformError } from "../src/index.ts";
import { checkedDispatcher, tokenCandidates, unsafeUrl } from "../src/shared/protocol.ts";
import type { Ocpi, Setup, TestRegistry } from "./stand-ins.ts";
import {
  auth,
  connected,
  dataOf,
  envelope,
  hasCode,
  network,
  ocpi,
  onEvery,
  outcomeOf,
  readOf,
  resolving,
  standIns,
  statusesOf,
  testRegistry,
  unused,
  written,
} from "./stand-ins.ts";

standIns();

const bd = { name: "x" };
const emsp: Party = { country_code: "NL", party_id: "EMS", role: "EMSP", business_details: bd };
const cpo: Party = { country_code: "IN", party_id: "ACM", role: "CPO" };
/** The CPO as its credentials name it. */
const cpoRole = { ...cpo, business_details: bd };

/** The platform p, registered with our eMSP, with these parties: it sends the token "in", and we send it "out". */
const registered = (parties: Party[], more: Partial<Platform> = {}): TestRegistry =>
  connected("p", emsp, parties, { incomingToken: "in", outgoingToken: "out", ...more });

// A Locations receiver whose methods record the party a request came from.
const seen: string[] = [];
const receiver: Record<string, unknown> = {};
for (const op of TABLES["2.2.1"].locations?.receiver?.operations ?? []) {
  receiver[op.name] = (req: { fromParty?: { country_code: string; party_id: string } }) => {
    seen.push(`${req.fromParty?.country_code}-${req.fromParty?.party_id}`);
  };
}

// Objects with issues are let through, here and below: who may send an object is decided whether or not it is valid.
function emspServer(registry: PlatformRegistry, config: Partial<Setup<"2.2.1">> = {}) {
  return ocpi({
    baseUrl: "https://emsp.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: [emsp],
    blockInvalidRequests: false,
    ...config,
    registry,
    handlers: { locations: { receiver } } as never,
  });
}

function putLocation(server: Ocpi, country: string, party: string, headers: Record<string, string> = {}) {
  return server.fetch(
    new Request(`https://emsp.test/ocpi/2.2.1/locations/${country}/${party}/LOC1`, {
      method: "PUT",
      headers: { Authorization: auth("in"), "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ country_code: country, party_id: party, id: "LOC1" }),
    }),
  );
}

describe("who a platform may act for", () => {
  test("credentials with issues are refused, whatever the settings, so no platform registers without parties", async () => {
    for (const blockInvalidRequests of [true, false]) {
      const registry = memoryPlatformRegistry();
      const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry, blockInvalidRequests });
      const { token, platformId } = await server.createInvite();
      const res = await server.fetch(
        new Request("https://emsp.test/ocpi/2.2.1/credentials", {
          method: "POST",
          headers: { Authorization: auth(token), "Content-Type": "application/json" },
          body: JSON.stringify({ token: "t", url: "https://evil.test/versions", roles: [] }),
        }),
      );
      assert.deepEqual(await statusesOf(res), [200, 2001]);
      assert.equal((await registry.getPlatformById(platformId))?.status, "PENDING");
    }
  });

  test("a platform's own claim to be a hub does not let it write another party's objects", async () => {
    assert.deepEqual(await statusesOf(putLocation(emspServer(registered([cpo])), "NL", "OTH")), [404, 2001]);
    assert.deepEqual(await statusesOf(putLocation(emspServer(registered([{ ...cpo, role: "HUB" }])), "NL", "OTH")), [404, 2001]);
    assert.deepEqual(await statusesOf(putLocation(emspServer(registered([])), "NL", "OTH")), [404, 2001]);
  });

  test("a platform with another company's codes, in another role, may not change that company's objects", async () => {
    // NL-ACM is a CPO elsewhere. This one says it is NL-ACM too, as a navigation provider, a hub, or both.
    for (const roles of [["NSP"], ["HUB"], ["NSP", "HUB", "EMSP"]] as Role[][]) {
      const server = emspServer(registered(roles.map((role) => ({ ...cpo, role }))));
      assert.deepEqual(await statusesOf(putLocation(server, "IN", "ACM")), [404, 2001], roles.join());
    }
    assert.deepEqual(await statusesOf(putLocation(emspServer(registered([cpo, { ...cpo, role: "EMSP" }])), "IN", "ACM")), [200, 1000]);
  });

  test("a party of ours that a platform lists as its own is left out, with a warning", async () => {
    const both: Party[] = [emsp, { ...emsp, role: "CPO" }];
    const registry = memoryPlatformRegistry();
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: both, registry });
    const { token, platformId } = await server.createInvite();
    network((req) => {
      const credentials = { identifier: "credentials", role: "SENDER", url: "https://evil.test/credentials" };
      return envelope(req.url.endsWith("/versions") ? [{ version: "2.2.1", url: "https://evil.test/2.2.1" }] : { version: "2.2.1", endpoints: [credentials] });
    });
    const body = JSON.stringify({
      token: "t",
      url: "https://evil.test/versions",
      roles: [
        { country_code: "nl", party_id: "ems", role: "CPO", business_details: bd },
        { ...cpoRole, country_code: "in", party_id: "acm" },
      ],
    });
    const res = server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "POST", headers: { Authorization: auth(token) }, body }));
    assert.deepEqual(await statusesOf(res), [200, 1000]);
    assert.deepEqual(
      (await registry.listParties(platformId)).map((p) => `${p.country_code}-${p.party_id}`),
      ["IN-ACM"],
    );
    assert.equal(written.warn.filter((line) => line.includes("a party of ours")).length, 1);
  });

  test("a platform that registered as a hub may act for other parties, but not for one another platform of ours has", async () => {
    const registry = registered([{ ...cpo, party_id: "HBX", role: "HUB" }], { hub: true, hub_party_id: "INHBX" });
    const server = emspServer(registry);
    assert.deepEqual(await statusesOf(putLocation(server, "NL", "OTH")), [200, 1000]);
    assert.deepEqual(await statusesOf(putLocation(server, "IN", "ACM")), [200, 1000]);
    // Acme connects with us directly: from then on the hub does not speak for it.
    const direct = (await connected("acme", emsp, [cpo]).getPlatformById("acme")) as Platform;
    await registry.savePlatform(direct);
    await registry.saveParties("acme", [{ ...cpo, status: "CONNECTED", last_updated: direct.last_updated }]);
    const [http, code] = await statusesOf(putLocation(server, "IN", "ACM"));
    assert.ok(http !== 200 || code !== 1000, `${http} ${code}`);
    const named = await statusesOf(putLocation(server, "IN", "ACM", { "OCPI-from-country-code": "IN", "OCPI-from-party-id": "ACM" }));
    assert.deepEqual(named, [200, 2001]);
  });

  test("a hub does not act for the company it is connected to, in a role that company has", async () => {
    const hub = { hub: true, hub_party_id: "INHBX" };
    const parties: Party[] = [{ ...cpo, party_id: "HBX", role: "HUB" }];
    const own = { "OCPI-from-country-code": "NL", "OCPI-from-party-id": "EMS" };
    const both: Party[] = [{ ...emsp, role: "CPO" }, emsp];
    const server = emspServer(connected("p", emsp, parties, { incomingToken: "in", ...hub }), { identities: both });
    assert.deepEqual(await statusesOf(putLocation(server, "NL", "EMS")), [404, 2001]);
    assert.deepEqual(await statusesOf(putLocation(server, "NL", "EMS", own)), [200, 2001]);
    // As an eMSP alone we have no locations: these are of a CPO behind the hub with our codes.
    assert.deepEqual(await statusesOf(putLocation(emspServer(registered(parties, hub)), "NL", "EMS", own)), [200, 1000]);
  });

  test("OCPI 2.3.0: on the side of Payments that OCPI names no role for, a hub does not act for a party of another platform either", async () => {
    const us: Party = { ...emsp, role: "CPO" };
    const registry = connected("hub", us, [{ ...cpo, party_id: "HBX", role: "HUB" }], { hub: true, hub_party_id: "INHBX", version: "2.3.0" });
    const pay: Party = { country_code: "IN", party_id: "PAY", role: "OTHER" };
    const direct = (await connected("pay", us, [pay], { version: "2.3.0" }).getPlatformById("pay")) as Platform;
    await registry.savePlatform(direct);
    await registry.saveParties("pay", [{ ...pay, status: "CONNECTED", last_updated: direct.last_updated }]);
    const posted: (string | undefined)[] = [];
    const unused = (): never => assert.fail("not used in this test");
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.3.0",
      identities: [us],
      registry,
      handlers: {
        payments: {
          receiver: {
            getTerminal: unused,
            postTerminal: (req) => void posted.push(req.fromParty?.party_id),
            getFinancialAdviceConfirmation: unused,
            postFinancialAdviceConfirmation: unused,
          },
        },
      },
    });
    const post = (party_id: string) =>
      server.fetch(
        new Request("https://cpo.test/ocpi/2.3.0/payments/terminals", {
          method: "POST",
          headers: { Authorization: auth("from-hub"), "OCPI-from-country-code": "IN", "OCPI-from-party-id": party_id },
          body: JSON.stringify({ terminal_id: "T1", last_updated: direct.last_updated }),
        }),
      );
    assert.deepEqual(await statusesOf(post("PAY")), [200, 2001]);
    assert.deepEqual(await statusesOf(post("OTH")), [200, 1000]);
    assert.deepEqual(posted, ["OTH"]);
  });

  test("a posted CDR names its owner in the body: it must be one of the calling platform's parties", async () => {
    const posted: string[] = [];
    const cdrs = { postCdr: (_req: unknown, cdr: { party_id: string }) => void posted.push(cdr.party_id), getCdr: () => undefined };
    const serving = (hub = false) =>
      ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [emsp],
        registry: registered([cpo], { hub }),
        blockInvalidRequests: false,
        handlers: { cdrs: { receiver: cdrs } } as never,
      });
    const post = (server: ReturnType<typeof serving>, country: string, party: string) =>
      server.fetch(
        new Request("https://emsp.test/ocpi/2.2.1/cdrs", {
          method: "POST",
          headers: { Authorization: auth("in"), "Content-Type": "application/json" },
          body: JSON.stringify({ country_code: country, party_id: party, id: "CDR1" }),
        }),
      );
    assert.deepEqual(await statusesOf(post(serving(), "DE", "VIC")), [200, 2001]);
    assert.deepEqual(await statusesOf(post(serving(), "in", "acm")), [200, 1000]);
    assert.deepEqual(await statusesOf(post(serving(true), "DE", "VIC")), [200, 1000]);
    assert.deepEqual(posted, ["acm", "VIC"]);
    // One that does not say whose it is is refused, and told so.
    const unowned = await post(serving(), 5 as unknown as string, "ACM");
    const { status_code, status_message } = (await unowned.json()) as { status_code: number; status_message: string };
    assert.deepEqual([status_code, status_message], [2001, "The body does not say whose it is: country_code and party_id must be text"]);
    assert.deepEqual(posted, ["acm", "VIC"]);
  });

  test("a CDR is read at its id alone, and with its owner before its id: one handler, and an owner in the URL must be one of the calling platform's parties", async () => {
    const asked: unknown[] = [];
    const getCdr = (req: { operation: string; params: Record<string, string> }) => {
      asked.push([req.operation, req.params]);
      return { id: req.params.cdr_id };
    };
    const serving = (hub = false) =>
      ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [emsp],
        registry: registered([cpo], { hub }),
        blockInvalidResponses: false,
        handlers: { cdrs: { receiver: { postCdr: () => undefined, getCdr } } } as never,
      });
    const get = (server: ReturnType<typeof serving>, path: string) =>
      server.fetch(new Request(`https://emsp.test/ocpi/2.2.1/cdrs/${path}`, { headers: { Authorization: auth("in") } }));
    assert.deepEqual(await statusesOf(get(serving(), "CDR1")), [200, 1000]);
    assert.deepEqual(await statusesOf(get(serving(), "IN/ACM/CDR1")), [200, 1000]);
    // Codes are compared without regard to case, and the handler gets them in capitals, as in fromParty.
    assert.deepEqual(await statusesOf(get(serving(), "in/acm/CDR1")), [200, 1000]);
    // Someone else's CDR is answered as OCPI answers a URL of someone else's object, and the handler is not asked.
    assert.deepEqual(await statusesOf(get(serving(), "DE/VIC/CDR1")), [404, 2001]);
    assert.deepEqual(await statusesOf(get(serving(true), "DE/VIC/CDR1")), [200, 1000]);
    // Two values after the CDRs URL are neither form.
    assert.equal((await get(serving(), "IN/CDR1")).status, 404);
    assert.deepEqual(asked, [
      ["getCdr", { cdr_id: "CDR1" }],
      ["getCdr", { country_code: "IN", party_id: "ACM", cdr_id: "CDR1" }],
      ["getCdr", { country_code: "IN", party_id: "ACM", cdr_id: "CDR1" }],
      ["getCdr", { country_code: "DE", party_id: "VIC", cdr_id: "CDR1" }],
    ]);
  });

  test("an owner that is not text is nobody's: it does not get past the checks when objects with issues are let through", async () => {
    const taken: string[] = [];
    const never = (name: string) => () => void taken.push(name);
    const started = () => {
      taken.push("sendStartSession");
      return { result: "ACCEPTED", timeout: 30 };
    };
    const noOthers = { sendReserveNow: notImplemented, sendCancelReservation: notImplemented, sendUnlockConnector: notImplemented };
    const handlers = {
      locations: { receiver },
      cdrs: { receiver: { postCdr: never("postCdr"), getCdr: never("getCdr") } },
    };
    const send = async (server: Ocpi<"2.2.1">, method: string, path: string, body: unknown) =>
      statusesOf(
        server.fetch(new Request(`https://emsp.test/ocpi/2.2.1/${path}`, { method, headers: { Authorization: auth("in") }, body: JSON.stringify(body) })),
      );
    const loose = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emsp],
      blockInvalidRequests: false,
      registry: registered([cpo]),
      handlers: handlers as never,
    });
    const victim = { country_code: "IN", party_id: ["VIC"], id: "LOC1" };
    assert.deepEqual(await send(loose, "PUT", "locations/IN/ACM/LOC1", victim), [200, 2001]);
    assert.deepEqual(await send(loose, "POST", "cdrs", { ...victim, id: "CDR1" }), [200, 2001]);
    assert.deepEqual(await send(loose, "POST", "cdrs", { id: "CDR1" }), [200, 2001]);
    // The same with the rule of a field turned off, and for the token of a command.
    const cpoSide = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [{ ...emsp, role: "CPO" }],
      blockInvalidRequests: false,
      registry: registered([{ ...cpo, role: "EMSP" }]),
      handlers: { commands: { receiver: { ...noOthers, sendStartSession: started, sendStopSession: started } } } as never,
    });
    const command = { response_url: "https://p.test/r", location_id: "L1", token: { country_code: "IN", party_id: ["VIC"], uid: "T1" } };
    assert.deepEqual(await send(cpoSide, "POST", "commands/START_SESSION", command), [200, 2001]);
    assert.deepEqual(taken, []);
  });

  test("a receiver never hands one company's object to another: a handler that looks it up by its id alone is told so", async () => {
    const other: Party = { country_code: "DE", party_id: "VIC", role: "CPO" };
    const cdr = { country_code: "IN", party_id: "ACM", id: "CDR1", cdr_token: { uid: "secret-card" } };
    const asking = (parties: Party[], path = "CDR1", more: Partial<Platform> = {}, registry = registered(parties, more)) => {
      const handlers = { cdrs: { receiver: { postCdr: () => undefined, getCdr: () => cdr } } } as never;
      const server = ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [emsp],
        registry,
        blockInvalidResponses: false,
        handlers,
      });
      return server.fetch(new Request(`https://emsp.test/ocpi/2.2.1/cdrs/${path}`, { headers: { Authorization: auth("in") } }));
    };
    assert.deepEqual(await statusesOf(asking([cpo])), [200, 1000]);
    const refused = await asking([other]);
    assert.ok(!(await refused.clone().text()).includes("secret-card"));
    assert.deepEqual(await statusesOf(refused), [200, 3000]);
    assert.deepEqual(await statusesOf(asking([other], "DE/VIC/CDR1")), [200, 3000]);
    // A hub may ask for one of a party behind it, but not of a company you are connected with directly.
    const throughHub = { hub: true, hub_party_id: "NLHUB" };
    assert.deepEqual(await statusesOf(asking([], "CDR1", throughHub)), [200, 1000]);
    const both = registered([], throughHub);
    const direct = connected("direct", emsp, [cpo]);
    for (const platform of await direct.listPlatforms()) {
      await both.savePlatform(platform);
      await both.saveParties(platform.id, await direct.listParties(platform.id));
    }
    assert.deepEqual(await statusesOf(asking([], "CDR1", {}, both)), [200, 3000]);
  });

  test("what a platform lists must be its own, as what it pushes: another company's object is left out, with the reason", async () => {
    const endpoints: Endpoint[] = ["locations", "cdrs"].map(
      (identifier) => ({ identifier, role: "SENDER", url: `https://p.test/ocpi/${identifier}` }) as Endpoint,
    );
    const object = (party_id: string, id = "X1") => ({ country_code: "in", party_id, id });
    const reasons: string[] = [];
    const list = async (registry: PlatformRegistry, answer: unknown, config: Partial<Setup<"2.2.1">> = {}, them: Party = cpo) => {
      network(() => envelope(answer));
      const server = emspServer(registry, config);
      server.client.on("object.flagged", (e) => void reasons.push(...e.issues.filter((i) => i.rule === "owner").map((i) => i.message)));
      const { data, page } = await readOf(server.party(them).locations.listLocations());
      return [data.map((item) => item.party_id), page.rejected.map((r) => (r.item as { party_id: string }).party_id)];
    };
    // The party asked, another of the platform's in the role that has locations, one in another role, and a stranger.
    const two = registered([cpo, { ...cpo, party_id: "TWO" }, { ...cpo, party_id: "APP", role: "EMSP" }], { endpoints });
    const all = ["ACM", "TWO", "APP", "VIC", "VIC"].map((party) => object(party));
    assert.deepEqual(await list(two, all), [
      ["ACM", "TWO"],
      ["APP", "VIC", "VIC"],
    ]);
    assert.deepEqual(
      [...new Set(reasons)],
      [
        "must be a party the platform speaks for: in-APP is not a party of the platform with the role CPO or NAP",
        "must be a party the platform speaks for: in-VIC is not a party of the platform with the role CPO or NAP",
      ],
    );
    // A hub lists what the parties behind it have, but not those of a company we are connected with directly, nor ours.
    const hub: Party = { country_code: "NL", party_id: "HUB", role: "HUB" };
    const both = memoryPlatformRegistry();
    const [direct, behind] = [registered([cpo]), connected("hub", emsp, [hub], { hub: true, hub_party_id: "NLHUB", endpoints })];
    for (const registry of [direct, behind]) {
      for (const platform of await registry.listPlatforms()) {
        await both.savePlatform(platform);
        await both.saveParties(platform.id, await registry.listParties(platform.id));
      }
    }
    assert.deepEqual(await list(both, [object("ACM"), object("TWO")], {}, hub), [["TWO"], ["ACM"]]);
    // Our own copy at the platform is ours: what it answers for it is not looked at.
    network(() => envelope({ ...emsp, id: "CDR1" }));
    const atReceiver = registered([cpo], { endpoints: [{ identifier: "cdrs", role: "RECEIVER", url: "https://p.test/ocpi/cdrs" }] });
    assert.equal((await dataOf(emspServer(atReceiver).party(cpo).cdrs.getCdr("https://p.test/ocpi/cdrs/1"))).id, "CDR1");
  });

  test("a value in the URL is checked as the type OCPI gives it, unless blockInvalidRequests is off", async () => {
    const put = async (id: string, config: Partial<Setup<"2.2.1">>) => {
      const server = emspServer(registered([cpo]), config);
      const body = JSON.stringify({ country_code: "IN", party_id: "ACM", id });
      const url = `https://emsp.test/ocpi/2.2.1/locations/IN/ACM/${encodeURIComponent(id)}`;
      return statusesOf(server.fetch(new Request(url, { method: "PATCH", headers: { Authorization: auth("in") }, body })));
    };
    for (const id of ["\0", "x".repeat(37), "ü"]) {
      assert.deepEqual(await put(id, { blockInvalidRequests: true }), [200, 2001]);
      assert.deepEqual(await put(id, { blockInvalidRequests: false }), [200, 1000]);
    }
    assert.deepEqual(
      await statusesOf(putLocation(emspServer(registered([cpo])), "IN", "ACM", { "OCPI-from-country-code": "\xb5\xff", "OCPI-from-party-id": "ACM" })),
      [200, 2001],
    );
  });

  test("the ids in a Bookings URL are CiStrings, as OCPI 2.3.0's tables give them", async () => {
    const asked: string[] = [];
    const bookingLocation = { country_code: "IN", party_id: "ACM", id: "BL1", location_id: "LOC1", last_updated: "2026-12-30T00:00:00Z" };
    const get = async (id: string, blockInvalidRequests: boolean) => {
      const server = ocpi({
        baseUrl: "https://cpo.test/ocpi",
        ocpiVersion: "2.3.0",
        identities: [cpoRole],
        registry: connected("p", cpo, [emsp], { incomingToken: "in", version: "2.3.0" }),
        blockInvalidRequests,
        handlers: {
          bookings: {
            sender: {
              listBookingLocations: unused,
              getBookingLocation: (req: { params: { booking_location_id: string } }) => {
                asked.push(req.params.booking_location_id);
                return bookingLocation;
              },
              getCalendar: unused,
              listBookings: unused,
              postBooking: unused,
            },
          },
        } as never,
      });
      const url = `https://cpo.test/ocpi/2.3.0/bookings/booking_locations/${encodeURIComponent(id)}`;
      return statusesOf(server.fetch(new Request(url, { headers: { Authorization: auth("in") } })));
    };
    for (const id of ["\0", "ü"]) {
      assert.deepEqual(await get(id, true), [200, 2001]);
      assert.deepEqual(await get(id, false), [200, 1000]);
    }
    assert.deepEqual(await get("BL1", true), [200, 1000]);
    assert.deepEqual(asked, ["\0", "ü", "BL1"]);
  });

  test("a body naming only one of country_code and party_id must still match the URL", async () => {
    const server = emspServer(registered([cpo]));
    const patch = (body: Record<string, string>) =>
      server.fetch(
        new Request("https://emsp.test/ocpi/2.2.1/locations/IN/ACM/LOC1", {
          method: "PATCH",
          headers: { Authorization: auth("in"), "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    assert.deepEqual(await statusesOf(patch({ party_id: "VIC" })), [200, 2001]);
    assert.deepEqual(await statusesOf(patch({ country_code: "DE" })), [200, 2001]);
    assert.deepEqual(await statusesOf(patch({ party_id: "acm" })), [200, 1000]);
  });

  test("an object goes under its own id: the id in the body must be the one the URL ends with", async () => {
    const server = emspServer(registered([cpo]));
    const put = async (path: string, method: string, body: Record<string, string>) => {
      const url = `https://emsp.test/ocpi/2.2.1/locations/IN/ACM/${path}`;
      const res = await server.fetch(new Request(url, { method, headers: { Authorization: auth("in") }, body: JSON.stringify(body) }));
      return [...(await statusesOf(res)), ((await res.json()) as { status_message: string }).status_message];
    };
    assert.deepEqual(await put("LOC1", "PUT", { id: "LOC2" }), [200, 2001, "id in the body must match the URL"]);
    assert.deepEqual(await put("LOC1", "PATCH", { id: "LOC2" }), [200, 2001, "id in the body must match the URL"]);
    assert.deepEqual(await put("LOC1/E1", "PUT", { uid: "E2" }), [200, 2001, "uid in the body must match the URL"]);
    assert.deepEqual(await put("LOC1/E1/1", "PUT", { id: "2" }), [200, 2001, "id in the body must match the URL"]);
    // Ids are compared without regard to case, and the EVSE's evse_id is not its uid.
    assert.deepEqual(await put("LOC1", "PUT", { id: "loc1" }), [200, 1000, "Success"]);
    assert.deepEqual(await put("LOC1/E1", "PUT", { uid: "E1", evse_id: "NL*EMS*E9" }), [200, 1000, "Success"]);
  });

  test("a refusal by your middleware is not taken for a party that is not the platform's", async () => {
    const reasons: string[] = [];
    const blocking: ServerMiddleware = () => Promise.reject(new OcpiError(2000, "Suspended", 403));
    const server = emspServer(registered([cpo]), { requests: [blocking] });
    server.on("request.refused", (e) => void reasons.push(e.reason));
    assert.deepEqual(await statusesOf(putLocation(server, "IN", "ACM")), [403, 2000]);
    assert.deepEqual(await statusesOf(putLocation(server, "DE", "VIC")), [404, 2001]);
    assert.deepEqual(reasons, ["invalid_request", "not_owner"]);
  });

  test("OCPI-from must name one of the platform's parties", async () => {
    const server = emspServer(registered([cpo]));
    const res = await putLocation(server, "IN", "ACM", { "OCPI-from-country-code": "NL", "OCPI-from-party-id": "VIC" });
    assert.deepEqual(await statusesOf(res), [200, 2001]);
    seen.length = 0;
    assert.deepEqual(await statusesOf(putLocation(server, "IN", "ACM", { "OCPI-from-country-code": "IN", "OCPI-from-party-id": "ACM" })), [200, 1000]);
    assert.deepEqual(seen, ["IN-ACM"]);
  });

  test("the routing headers name a party by a country code and a party id, also a hub's, which may name any party: who is calling rests on them", async () => {
    const server = emspServer(registered([{ ...cpo, party_id: "HBX", role: "HUB" }], { hub: true, hub_party_id: "INHBX" }));
    for (const [direction, country, party] of [
      ["from", "NETHERLANDS AND MORE", "!!"],
      ["from", "XX", "ACM"],
      ["from", "IN", "ACME"],
      ["to", "NL", "E-S"],
    ] as const) {
      const res = await putLocation(server, "IN", "ACM", { [`OCPI-${direction}-country-code`]: country, [`OCPI-${direction}-party-id`]: party });
      const { status_message } = (await res.clone().json()) as { status_message: string };
      assert.deepEqual(
        [...(await statusesOf(res)), status_message],
        [200, 2001, `OCPI-${direction}-country-code and OCPI-${direction}-party-id must be a country code and a party id`],
      );
      // The answer does not repeat them.
      if (direction === "from") assert.deepEqual([res.headers.get("OCPI-to-country-code"), res.headers.get("OCPI-to-party-id")], [null, null]);
    }
    seen.length = 0;
    assert.deepEqual(await statusesOf(putLocation(server, "IN", "ACM", { "OCPI-from-country-code": "in", "OCPI-from-party-id": "acm" })), [200, 1000]);
    assert.deepEqual(seen, ["IN-ACM"]);
  });

  test("when we register, credentials the platform answers with errors are refused, and the platform is SUSPENDED, without tokens", async () => {
    const registry = testRegistry();
    network((req) => {
      const path = new URL(req.url).pathname;
      if (path === "/versions") return envelope([{ version: "2.2.1", url: "https://cpo.test/2.2.1" }]);
      if (path === "/2.2.1")
        return envelope({ version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: "https://cpo.test/credentials" }] });
      return envelope({ token: "t", url: "https://cpo.test/versions", roles: [] });
    });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry });
    await assert.rejects(server.acceptInvite({ versionsUrl: "https://cpo.test/versions", token: "x" }), hasCode("platform_error"));
    const [kept, ...others] = (await registry.listPlatforms()) as [Platform];
    assert.deepEqual([kept.status, kept.incomingToken, kept.outgoingToken, others.length], ["SUSPENDED", undefined, undefined, 0]);
    assert.deepEqual(await registry.listParties(kept.id), []);
  });
});

describe("credentials that go half right", () => {
  const versions = [{ version: "2.2.1", url: "https://cpo.test/2.2.1" }];
  const details = { version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: "https://cpo.test/credentials" }] };
  /** The platform's answers; its credentials are what answer gives. */
  const platform = (answer: unknown, calls: string[]) => async (req: Request) => {
    const { pathname } = new URL(req.url);
    const sent = Buffer.from(req.headers.get("Authorization")?.slice(6) ?? "", "base64").toString();
    if (pathname === "/versions") return envelope(versions);
    if (pathname === "/2.2.1") return envelope(details);
    calls.push(`${req.method} ${pathname} ${sent}`);
    return envelope(req.method === "DELETE" ? undefined : answer);
  };
  const half = { token: "theirs-2", url: "https://cpo.test/versions", roles: [{ ...cpo }] };

  test("an update keeps the tokens of an answer with another mistake: the platform has them already", async () => {
    const registry = registered([cpo], { versionsUrl: "https://cpo.test/versions" });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry });
    network(platform(half, []));
    await assert.rejects(server.updateCredentials("p"), (err: unknown) => err instanceof PlatformError && err.issues[0]?.path === "roles[0].business_details");
    const kept = await registry.getPlatformById("p");
    assert.deepEqual([kept?.status, kept?.outgoingToken, kept?.incomingToken === "in"], ["REGISTERED", "theirs-2", false]);
    // Nothing changed when there is no token to use.
    network(platform({ ...half, token: "" }, []));
    await assert.rejects(server.updateCredentials("p"), PlatformError);
    assert.deepEqual(await registry.getPlatformById("p"), kept);
  });

  test("a registration that cannot be kept is ended on the platform's side too", async () => {
    const calls: string[] = [];
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: memoryPlatformRegistry() });
    network(platform(half, calls));
    await assert.rejects(server.acceptInvite({ versionsUrl: "https://cpo.test/versions", token: "invite" }), PlatformError);
    assert.deepEqual(calls, ["POST /credentials invite", "DELETE /credentials theirs-2"]);
  });

  test("a platform whose versions cannot be read is told so while it still waits", async () => {
    // It never answers: only the call's signal ends it.
    let tries = 0;
    globalThis.fetch = (_url, init) => {
      tries += 1;
      return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    };
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: memoryPlatformRegistry(), timeoutMs: 200 });
    const { token } = await server.createInvite();
    const body = JSON.stringify({ token: "t", url: "https://cpo.test/versions", roles: [cpoRole] });
    const res = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "POST", headers: { Authorization: auth(token) }, body }));
    assert.deepEqual(await statusesOf(res), [200, 3001]);
    // Tried once, not three times: each try waits timeoutMs while the platform waits for its answer.
    assert.equal(tries, 1);
  });

  test("a POST of credentials by a platform that is registered is answered 405, whatever its body holds", async () => {
    const server = emspServer(registered([cpo]), { blockInvalidRequests: true });
    for (const body of ["{}", "not JSON", JSON.stringify(half)]) {
      const res = server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "POST", headers: { Authorization: auth("in") }, body }));
      assert.deepEqual(await statusesOf(res), [405, 2000]);
    }
  });

  test("version details that cannot be used are named", async () => {
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: memoryPlatformRegistry() });
    const accept = () => server.acceptInvite({ versionsUrl: "https://cpo.test/versions", token: "x" });
    network(() => envelope([{ version: "2.2.1", url: "/ocpi/2.2.1" }]));
    await assert.rejects(accept(), (err: unknown) => err instanceof PlatformError && err.message.includes("no full URL for 2.2.1"));
    network((req) =>
      envelope(req.url.endsWith("/versions") ? versions : { endpoints: [...details.endpoints, { identifier: "tariffs", url: "https://cpo.test/t" }] }),
    );
    await assert.rejects(accept(), (err: unknown) => err instanceof PlatformError && err.message.includes("an endpoint (tariffs) without"));
  });
});

describe("what a platform can make this server fetch", () => {
  const credentialsFrom = async (answer: () => Response, config: Partial<Setup<"2.2.1">> = {}) => {
    network(answer);
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", registry: memoryPlatformRegistry(), ...config, identities: [emsp] });
    const { token } = await server.createInvite();
    const res = await server.fetch(
      new Request("https://emsp.test/ocpi/2.2.1/credentials", {
        method: "POST",
        headers: { Authorization: auth(token), "Content-Type": "application/json" },
        body: JSON.stringify({ token: "t", url: "http://169.254.169.254/latest/meta-data", roles: [cpoRole] }),
      }),
    );
    return { statuses: await statusesOf(res), message: ((await res.json()) as { status_message: string }).status_message };
  };

  test("an internal address is not called while httpsOnly is on, the default", async () => {
    let called = false;
    const answer = await credentialsFrom(() => {
      called = true;
      return new Response("secret");
    });
    assert.equal(called, false);
    assert.deepEqual(answer.statuses, [200, 3001]);
  });

  test("what the platform's URL answered never comes back to it", async () => {
    const answer = await credentialsFrom(() => new Response("AccessKeyId=AKIAEXAMPLE"), { httpsOnly: false });
    assert.deepEqual(answer.statuses, [200, 3001]);
    assert.doesNotMatch(answer.message, /AKIA/);
  });

  test("a platform's answer in the handshake never reaches an event or an error: it may hold a token", async () => {
    const base = "https://cpo.test/ocpi";
    let credentialsAnswer = new Response("");
    network((req) => {
      if (req.url === `${base}/versions`) return envelope([{ version: "2.2.1", url: `${base}/2.2.1` }]);
      if (req.url === `${base}/2.2.1`) {
        return envelope({ version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: `${base}/2.2.1/credentials` }] });
      }
      return credentialsAnswer;
    });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", registry: memoryPlatformRegistry(), identities: [emsp] });
    const failures: string[] = [];
    server.on("handshake.failed", (e) => void failures.push(e.error));
    // The platform answers with its credentials, but outside the OCPI envelope.
    credentialsAnswer = new Response(JSON.stringify({ token: "SECRET-TOKEN-C", url: `${base}/versions`, roles: [cpoRole] }));
    await assert.rejects(server.acceptInvite({ versionsUrl: `${base}/versions`, token: "a" }), (err: unknown) => {
      return err instanceof PlatformError && !err.message.includes("SECRET-TOKEN-C");
    });
    assert.equal(failures.length, 1);
    assert.ok(!failures[0]?.includes("SECRET-TOKEN-C"));
  });

  test("a platform's versions or version details that are not what OCPI says are the platform's error", async () => {
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", registry: memoryPlatformRegistry(), identities: [emsp] });
    const accept = () => server.acceptInvite({ versionsUrl: "https://cpo.test/ocpi/versions", token: "a" });
    for (const versions of [undefined, { not: "a list" }]) {
      network(() => envelope(versions));
      await assert.rejects(accept(), (err: unknown) => err instanceof PlatformError && err.message.includes("no list"));
    }
    for (const versions of [[], [null], [{ version: "2.2.1" }]]) {
      network(() => envelope(versions));
      await assert.rejects(accept(), (err: unknown) => err instanceof OcpiError && err.ocpiStatus === 3002);
    }
    const url = "https://cpo.test/ocpi/details";
    const credentials = { identifier: "credentials", role: "SENDER", url: "https://cpo.test/ocpi/credentials" };
    const locations = { identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" };
    const bad = [
      undefined,
      {},
      { endpoints: "none" },
      { endpoints: [credentials, null] },
      { endpoints: [credentials, { ...locations, identifier: undefined }] },
      { endpoints: [credentials, { ...locations, role: undefined }] },
      { endpoints: [credentials, { ...locations, url: "/ocpi/locations" }] },
    ];
    for (const details of bad) {
      network((req) => envelope(req.url === url ? details : [{ version: "2.2.1", url }]));
      await assert.rejects(accept(), (err: unknown) => err instanceof PlatformError && err.message.includes("version details"), JSON.stringify(details));
    }
  });

  test("redirects are not followed while httpsOnly is on, and are when it is off", async () => {
    let redirect = "";
    network((req) => {
      redirect = req.redirect;
      return new Response("", { status: 302, headers: { Location: "http://169.254.169.254/" } });
    });
    const redirectWith = async (httpsOnly: boolean | undefined) => {
      const server = ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        registry: memoryPlatformRegistry(),
        identities: [emsp],
        httpsOnly,
      });
      await assert.rejects(server.acceptInvite({ versionsUrl: "https://cpo.test/versions", token: "x" }), PlatformError);
      return redirect;
    };
    assert.deepEqual([await redirectWith(undefined), await redirectWith(false)], ["manual", "follow"]);
  });

  test("unsafeUrl refuses http, localhost and private, loopback, link-local and reserved addresses", () => {
    for (const url of ["https://cpo.example.com/ocpi/versions", "https://8.8.8.8/x", "https://[2001:db8::1]/x"]) assert.equal(unsafeUrl(url), undefined, url);
    for (const url of [
      "http://cpo.example.com/x",
      "https://localhost/x",
      "https://api.localhost/x",
      "https://127.0.0.1/x",
      "https://2130706433/x",
      "https://10.1.2.3/x",
      "https://172.20.0.1/x",
      "https://192.168.1.1/x",
      "https://169.254.169.254/x",
      "https://100.64.0.1/x",
      "https://0.0.0.0/x",
      "https://[::1]/x",
      "https://[::ffff:127.0.0.1]/x",
      "https://localhost./x",
      "https://api.localhost./x",
      "https://127.0.0.1./x",
      "https://192.0.0.192/x",
      "https://[::127.0.0.1]/x",
      "https://[64:ff9b::10.0.0.1]/x",
      "https://[2002:7f00:1::]/x",
      "https://[ff02::1]/x",
      "https://[fd00::1]/x",
      "https://[fe80::1]/x",
      "https://user:password@cpo.example.com/x",
    ]) {
      assert.ok(unsafeUrl(url), url);
    }
  });

  test("each reserved range of IPv4 ends where it ends: the addresses next to it are public", () => {
    const reserved = [
      ["0.0.0.0", "0.255.255.255"],
      ["10.0.0.0", "10.255.255.255"],
      ["100.64.0.0", "100.127.255.255"],
      ["127.0.0.0", "127.255.255.255"],
      ["169.254.0.0", "169.254.255.255"],
      ["172.16.0.0", "172.31.255.255"],
      ["192.0.0.0", "192.0.0.255"],
      ["192.168.0.0", "192.168.255.255"],
      ["198.18.0.0", "198.19.255.255"],
      ["224.0.0.0", "255.255.255.255"],
    ];
    const number = (address: string) => address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
    const address = (n: number) => [24, 16, 8, 0].map((bits) => Math.floor(n / 2 ** bits) % 256).join(".");
    for (const [first = "", last = ""] of reserved) {
      for (const inside of [first, last]) assert.equal(unsafeUrl(`https://${inside}/x`), "its address is private or reserved", inside);
      for (const n of [number(first) - 1, number(last) + 1]) {
        if (n >= 0 && n < 2 ** 32) assert.equal(unsafeUrl(`https://${address(n)}/x`), undefined, address(n));
      }
    }
    // A name is no address, whatever it begins with.
    for (const host of ["10.example.com", "127.0.0.1.example.com"]) assert.equal(unsafeUrl(`https://${host}/x`), undefined, host);
  });

  test("calling a platform at an unsafe URL fails with unsafe_url", async () => {
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: memoryPlatformRegistry() });
    await assert.rejects(
      server.acceptInvite({ versionsUrl: "https://10.0.0.5/versions", token: "x" }),
      (err: unknown) => err instanceof OcpikitError && err.code === "unsafe_url",
    );
  });

  test("a host name is looked up: one that resolves to a private or reserved address is refused before anything is sent, and with httpsOnly off none is looked up", async () => {
    const looked: string[] = [];
    const lookup = dns.lookup;
    Object.assign(dns, {
      lookup: (host: string, options: object) => {
        looked.push(host);
        return (lookup as (host: string, options: object) => Promise<unknown>)(host, options);
      },
    });
    try {
      let fetched = 0;
      network(() => {
        fetched += 1;
        return envelope({ id: "LOC1" });
      });
      const at = (url: string, config: Partial<Setup<"2.2.1">> = {}) =>
        emspServer(registered([cpo], { endpoints: [{ identifier: "locations", role: "SENDER", url }] }), { blockInvalidResponses: false, ...config });
      const refusedFor = (address: string) => (err: unknown) =>
        err instanceof OcpikitError && err.code === "unsafe_url" && err.message.includes(`its host name resolves to ${address}, a private or reserved address`);
      // A name of its own in each case: what a name resolves to is kept for a minute.
      for (const [host, address] of [
        ["ten.resolving.test", "10.0.0.5"],
        ["unique-local.resolving.test", "fd00::1"],
        ["mapped.resolving.test", "::ffff:127.0.0.1"],
      ] as const) {
        resolving(host, address);
        await assert.rejects(at(`https://${host}/ocpi/locations`).party(cpo).locations.getLocation({ location_id: "LOC1" }), refusedFor(address));
      }
      resolving("invite.resolving.test", "192.168.1.20");
      const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: memoryPlatformRegistry() });
      await assert.rejects(server.acceptInvite({ versionsUrl: "https://invite.resolving.test/ocpi/versions", token: "x" }), refusedFor("192.168.1.20"));
      assert.equal(fetched, 0);
      assert.deepEqual(looked, ["ten.resolving.test", "unique-local.resolving.test", "mapped.resolving.test", "invite.resolving.test"]);
      // A public address is called.
      await readOf(at("https://public.resolving.test/ocpi/locations").party(cpo).locations.getLocation({ location_id: "LOC1" }));
      assert.deepEqual([fetched, looked.at(-1)], [1, "public.resolving.test"]);
      // With httpsOnly off, as in local development, nothing is looked up.
      looked.length = 0;
      resolving("local.resolving.test", "127.0.0.1");
      await readOf(at("http://local.resolving.test/ocpi/locations", { httpsOnly: false }).party(cpo).locations.getLocation({ location_id: "LOC1" }));
      assert.deepEqual([fetched, looked], [2, []]);
    } finally {
      Object.assign(dns, { lookup });
    }
  });

  test("with httpsOnly every fetch connects through the dispatcher that checks each address it connects to; without it, fetch's own", async () => {
    const dispatchers: unknown[] = [];
    globalThis.fetch = async (input, init) => {
      dispatchers.push(init && "dispatcher" in init ? init.dispatcher : "none");
      const url = String(input);
      if (url.endsWith("/versions")) return envelope([{ version: "2.2.1", url: url.replace("/versions", "/2.2.1") }]);
      if (url.endsWith("/2.2.1"))
        return envelope({ version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: url.replace("/2.2.1", "/credentials") }] });
      return envelope({ id: "LOC1" });
    };
    for (const [httpsOnly, expected] of [
      [true, checkedDispatcher],
      [false, "none"],
    ] as const) {
      dispatchers.length = 0;
      const scheme = httpsOnly ? "https" : "http";
      const server = emspServer(registered([cpo], { endpoints: [{ identifier: "locations", role: "SENDER", url: `${scheme}://cpo.test/ocpi/locations` }] }), {
        httpsOnly,
        blockInvalidResponses: false,
      });
      await readOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" }));
      // The handshake's calls too.
      await server.acceptInvite({ versionsUrl: `${scheme}://cpo.test/ocpi/versions`, token: "x" }).catch(() => undefined);
      assert.ok(dispatchers.length >= 3, `${dispatchers.length} calls`);
      assert.ok(
        dispatchers.every((d) => d === expected),
        String(httpsOnly),
      );
    }
  });
});

describe("registry failures", () => {
  const failing: PlatformRegistry = {
    ...memoryPlatformRegistry(),
    getPlatformByToken: () => Promise.reject(new Error("connect ECONNREFUSED db.internal:5432 password=hunter2")),
  };

  test("a registry that fails answers 500 without its error", async () => {
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: failing });
    const res = await server.fetch(new Request("https://emsp.test/ocpi/versions", { headers: { Authorization: auth("x") } }));
    assert.equal(res.status, 500);
    assert.doesNotMatch(await res.text(), /hunter2|db\.internal/);
  });
});

describe("size limits", () => {
  test("a request body larger than maxBodyBytes is refused with 413", async () => {
    const server = emspServer(registered([cpo]), { maxBodyBytes: 64 });
    const big = JSON.stringify({ country_code: "IN", party_id: "ACM", id: "LOC1", name: "x".repeat(200) });
    const send = (body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = {}) =>
      server.fetch(
        new Request("https://emsp.test/ocpi/2.2.1/locations/IN/ACM/LOC1", {
          method: "PUT",
          headers: { Authorization: auth("in"), "Content-Type": "application/json", ...headers },
          body,
          duplex: "half",
        }),
      );
    assert.equal((await send(big)).status, 413);
    // Streamed, without a Content-Length to go by.
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(big));
        c.close();
      },
    });
    assert.equal((await send(stream)).status, 413);
  });

  test("a request body that stops coming is not waited for: 408 once timeoutMs is up", async () => {
    const server = emspServer(registered([cpo]), { timeoutMs: 50 });
    const stalled = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"id":'));
      },
    });
    // The wait for the body does not hold the process open by itself: this does, for the test.
    const alive = setTimeout(() => undefined, 5_000);
    const res = await server.fetch(
      new Request("https://emsp.test/ocpi/2.2.1/locations/IN/ACM/LOC1", {
        method: "PUT",
        headers: { Authorization: auth("in") },
        body: stalled,
        duplex: "half",
      }),
    );
    clearTimeout(alive);
    assert.deepEqual(await statusesOf(res), [408, 2001]);
    assert.match(((await res.json()) as { status_message: string }).status_message, /did not arrive within 50 ms/);
  });

  test("a request body of empty chunks without end is not read: a stream made in code can hand them over forever", async () => {
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(0));
      },
    });
    const res = await emspServer(registered([cpo])).fetch(
      new Request("https://emsp.test/ocpi/2.2.1/locations/IN/ACM/LOC1", {
        method: "PUT",
        headers: { Authorization: auth("in") },
        body: endless,
        duplex: "half",
      }),
    );
    assert.deepEqual(await statusesOf(res), [413, 2001]);
  });

  test("a body of more than a million values is not read: they take far more time and memory than their bytes", async () => {
    const values = (count: number) => `{"id":"LOC1","x":[${"0,".repeat(count)}0]}`;
    const put = (body: string) =>
      emspServer(registered([cpo])).fetch(
        new Request("https://emsp.test/ocpi/2.2.1/locations/IN/ACM/LOC1", { method: "PUT", headers: { Authorization: auth("in") }, body }),
      );
    const refused = await put(values(1_000_001));
    assert.deepEqual(await statusesOf(refused), [413, 2001]);
    assert.match(await refused.text(), /holds more than 1000000 values/);
    assert.deepEqual(await statusesOf(put(values(10_000))), [200, 1000]);
    network(() => new Response(`{"status_code":1000,"data":${values(1_000_001)}}`));
    const endpoints = [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }] as const;
    const many = await outcomeOf(
      emspServer(registered([cpo], { endpoints: [...endpoints] }))
        .party(cpo)
        .locations.getLocation({ location_id: "LOC1" }),
      "unreadable",
    );
    assert.deepEqual(many.issues, [{ path: "", rule: "too_large", message: "the response holds more than 1000000 values" }]);
  });

  test("a body that nests deeper than the call stack holds is refused before it is parsed, and what a text holds in quotes does not count", async () => {
    const nested = (levels: number) => `{"name":"${"[".repeat(500)}\\"${"{".repeat(500)}","x":${"[".repeat(levels)}${"]".repeat(levels)}}`;
    const patch = (body: string) => {
      const server = emspServer(registered([cpo]), { blockInvalidRequests: false });
      return server.fetch(new Request("https://emsp.test/ocpi/2.2.1/locations/IN/ACM/LOC1", { method: "PATCH", headers: { Authorization: auth("in") }, body }));
    };
    assert.deepEqual(await statusesOf(patch(nested(99))), [200, 1000]);
    for (const levels of [100, 2000, 100_000]) {
      const refused = await patch(nested(levels));
      assert.deepEqual(await statusesOf(refused), [413, 2001]);
      assert.match(await refused.text(), /nests more than 100 levels deep/);
    }
    network(() => new Response(`{"status_code":1000,"data":${nested(2000)}}`));
    const registry = registered([cpo], { endpoints: [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }] });
    const deep = await outcomeOf(emspServer(registry).party(cpo).locations.getLocation({ location_id: "LOC1" }), "unreadable");
    assert.deepEqual(deep.issues, [{ path: "", rule: "too_large", message: "the response nests more than 100 levels deep" }]);
  });

  test("a platform that never answers is given up after timeoutMs, also when memory was collected meanwhile", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const http = createServer(() => undefined);
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(http.address() as { port: number }).port}/locations`;
    const collecting = setInterval(collect, 50);
    try {
      const server = emspServer(registered([cpo], { endpoints: [{ identifier: "locations", role: "SENDER", url }] }), {
        httpsOnly: false,
        timeoutMs: 1000,
        retry: { attempts: 1 },
      });
      const answer = server.party(cpo).locations.getLocation({ location_id: "LOC1" });
      const late = new Promise((resolve) => setTimeout(resolve, 4000, "still waiting").unref());
      const result = await Promise.race([answer, late.then((said) => assert.fail(String(said)))]);
      assert.match((await outcomeOf(result, "unreachable")).message, /no answer within 1000 ms/);
    } finally {
      clearInterval(collecting);
      http.closeAllConnections();
      http.close();
    }
  });

  test("an answer from a platform larger than maxBodyBytes is unreadable, and not asked for again", async () => {
    let calls = 0;
    const registry = registered([cpo], { endpoints: [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }] });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], maxBodyBytes: 100, registry });
    network(() => {
      calls += 1;
      return envelope({ id: "LOC1", name: "x".repeat(500) });
    });
    const large = await outcomeOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" }), "unreadable");
    assert.deepEqual([large.httpStatus, large.ocpiStatus, large.headers.get("Content-Type")], [200, undefined, "application/json"]);
    assert.deepEqual(large.issues, [{ path: "", rule: "too_large", message: "the response is larger than 100 bytes" }]);
    assert.equal(calls, 1);
  });

  test("an answer larger than maxBodyBytes in a handshake ends it, and is not asked for again", async () => {
    let calls = 0;
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], maxBodyBytes: 100, registry: memoryPlatformRegistry() });
    network(() => {
      calls += 1;
      return envelope([{ version: "2.2.1", url: `https://cpo.test/${"x".repeat(500)}` }]);
    });
    await assert.rejects(server.acceptInvite({ versionsUrl: "https://cpo.test/versions", token: "invite" }), {
      name: "PlatformError",
      message: "cpo.test answered HTTP 200: the response is larger than 100 bytes",
    });
    assert.equal(calls, 1);
  });
});

describe("tokens stay between ocpikit, the platform and the registry", () => {
  /** A registry that notes every token it is given to keep. */
  const noting = (tokens: Set<string>, registry = memoryPlatformRegistry()): PlatformRegistry => ({
    ...registry,
    savePlatform(platform) {
      for (const token of [platform.incomingToken, platform.outgoingToken]) if (token) tokens.add(token);
      return registry.savePlatform(platform);
    },
  });

  test("no handler, middleware, event, error, returned platform, call's result or console line ever holds one", async () => {
    const tokens = new Set<string>();
    const seen: { where: string; text: string }[] = [];
    // What logging it would print, whichever way it is logged.
    const look = (where: string, what: unknown): void => {
      const cause = what instanceof Error ? inspect(what.cause, { depth: 12 }) : "";
      seen.push({ where, text: `${inspect(what, { depth: 12 })}${JSON.stringify(what)}${cause}` });
    };
    const quiet = { info: console.info, warn: console.warn, error: console.error };
    for (const level of ["info", "warn", "error"] as const) console[level] = (...line: unknown[]) => look(`console.${level}`, line);
    const make = (host: string, identity: Party) => {
      const answer = (req: unknown) => {
        look("handler", req);
        return { items: [], total: 0 };
      };
      const failing = (req: unknown) => {
        look("handler", req);
        throw new Error("boom");
      };
      const server = ocpi({
        baseUrl: `https://${host}/ocpi`,
        ocpiVersion: "2.2.1",
        identities: [identity],
        retry: { attempts: 1 },
        registry: noting(tokens),
        handlers: { locations: { sender: { listLocations: answer, getLocation: failing, getEvse: failing, getConnector: failing } } } as never,
        beforeHandle: [(req) => look("request in beforeHandle", req)],
        afterHandle: [(req) => look("request in afterHandle", req)],
        beforeCall: [(call) => look("call in beforeCall", call)],
        afterCall: [(call) => look("call in afterCall", call)],
        calls: [
          async (call, next) => {
            look("call in middleware", call);
            const res = await next();
            // Looked at again: nothing may be added to it on the way.
            look("call after next", call);
            look("its answer in middleware", res);
            return res;
          },
        ],
        requests: [
          async (req, next) => {
            look("request in middleware", req);
            const res = await next();
            look("request after next", req);
            look("our answer in middleware", res);
            return res;
          },
        ],
      });
      onEvery(server, (event) => look(`event ${event.type}`, event));
      return server;
    };
    const a = make("a.test", { ...cpo, role: "CPO", business_details: bd } as Party);
    const b = make("b.test", emsp);
    // Which calls the platform refuses, repeating the token it was sent in its message, a header and the timestamp, or does not answer, with it in the cause.
    let refusing: "none" | "writes" | "all" | "down" | "garbled" = "none";
    network((req) => {
      if (refusing === "none" || (refusing === "writes" && req.method === "GET")) return (new URL(req.url).host === "a.test" ? a : b).fetch(req);
      const sent = Buffer.from((req.headers.get("Authorization") ?? "").slice(6), "base64").toString();
      if (refusing === "down") throw new TypeError("fetch failed", { cause: new Error(`connect refused for ${sent}`) });
      const headers = { "X-Echo": sent, Link: `<https://a.test/${sent}>; rel="next"` };
      if (refusing === "garbled") return new Response(`<html>${sent}</html>`, { headers });
      return new Response(JSON.stringify({ status_code: 2001, status_message: `unknown token ${sent}`, timestamp: sent }), { status: 401, headers });
    });
    const tried = async (what: string, run: () => Promise<unknown>): Promise<void> => {
      await run().then(
        (value) => {
          look(`what ${what} returns`, value);
          // A result's headers, which inspect may not show whole.
          const { headers } = (value ?? {}) as { headers?: unknown };
          if (headers instanceof Headers) look(`what ${what} returns`, [...headers]);
        },
        (err: unknown) => look(`what ${what} throws`, err),
      );
    };
    try {
      const invite = await a.createInvite();
      let id = "";
      await tried("acceptInvite", async () => {
        const platform = await b.acceptInvite(invite);
        id = platform.id;
        return platform;
      });
      await tried("a call", () => b.party(cpo).locations.getLocation({ location_id: "L" }));
      await tried("a list", () => b.party(cpo).locations.listLocations());
      await tried("updateCredentials", () => b.updateCredentials(id));
      // Reading credentials, and sending ones with errors.
      for (const token of [...tokens]) {
        const headers = { Authorization: auth(token), "Content-Type": "application/json" };
        await a.fetch(new Request("https://a.test/ocpi/2.2.1/credentials", { headers }));
        await a.fetch(new Request("https://a.test/ocpi/2.2.1/credentials", { method: "PUT", headers, body: JSON.stringify({ token, url: 7 }) }));
      }
      refusing = "writes";
      await tried("a refused updateCredentials", () => b.updateCredentials(id));
      refusing = "all";
      await tried("a refused call", () => b.party(cpo).locations.getLocation({ location_id: "L" }));
      await tried("a refused list", () => b.party(cpo).locations.listLocations());
      refusing = "garbled";
      await tried("an unreadable call", () => b.party(cpo).locations.getLocation({ location_id: "L" }));
      refusing = "down";
      await tried("an unreachable call", () => b.party(cpo).locations.getLocation({ location_id: "L" }));
      refusing = "none";
      await tried("unregister", () => b.unregister(id));
    } finally {
      Object.assign(console, quiet);
    }
    // The invite's token, one each way from registering, one each way from the update, and the refused update's.
    assert.equal(tokens.size, 6);
    const holds = (text: string) => [...tokens].some((token) => text.includes(token) || text.includes(Buffer.from(token).toString("base64")));
    assert.deepEqual([...new Set(seen.filter((s) => holds(s.text)).map((s) => s.where))], []);
    // The hunt looked everywhere it should.
    const places = new Set(seen.map((s) => s.where.replace(/^event .*/, "event")));
    for (const place of [
      "handler",
      "event",
      "console.info",
      "console.error",
      "request in middleware",
      "our answer in middleware",
      "call after next",
      "its answer in middleware",
      "request in beforeHandle",
      "request in afterHandle",
      "call in beforeCall",
      "call in afterCall",
      "what acceptInvite returns",
      "what updateCredentials returns",
      "what a refused updateCredentials throws",
      "what a call returns",
      "what a list returns",
      "what a refused call returns",
      "what a refused list returns",
      "what an unreadable call returns",
      "what an unreachable call returns",
    ]) {
      assert.ok(places.has(place), `${place} was not looked at`);
    }
  });

  /** Middleware that writes down each answer whole. */
  const noted =
    (answers: string[]): ClientMiddleware =>
    async (_call, next) => {
      const answer = await next();
      answers.push(`${inspect(answer, { depth: 12 })}${JSON.stringify([answer, [...answer.headers]])}`);
      return answer;
    };

  test("a platform that repeats our token, as it is or as the header carried it, does not give it to your code", async () => {
    const secret = "ab?/secret";
    const sent = Buffer.from(secret).toString("base64");
    assert.ok(sent.includes("/"));
    const seenByMiddleware: string[] = [];
    const registry = registered([cpo], {
      outgoingToken: secret,
      endpoints: [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }],
    });
    const server = emspServer(registry, { calls: [noted(seenByMiddleware)] });
    for (const said of [secret, `Token ${sent}`]) {
      // As JSON.stringify writes it, and as PHP's json_encode does.
      for (const text of [said, said.replaceAll("/", "\\/")]) {
        network(() => new Response(`{"status_code":2001,"status_message":"unknown: ${text}"}`));
        const refused = await outcomeOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" }), "refused");
        assert.match(refused.message ?? "", /^unknown: (Token )?\[token\]/);
      }
    }
    assert.equal(seenByMiddleware.length, 4);
    assert.ok(seenByMiddleware.every((body) => body.includes("[token]") && !body.includes("secret")));
  });

  test("a platform that repeats our token in an answer that failed by its HTTP status, or a token JSON has to escape, does not give it to your code", async () => {
    // The second is a token OCPI allows and JSON has to escape.
    for (const secret of ["SECRET-OUT-TOKEN", 'se"cr\\et']) {
      const seenByMiddleware: string[] = [];
      const registry = registered([cpo], {
        outgoingToken: secret,
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }],
      });
      const server = emspServer(registry, { retry: { attempts: 1 }, calls: [noted(seenByMiddleware)] });
      const said = (status: number, code: number) => new Response(JSON.stringify({ status_code: code, status_message: `bad token ${secret}` }), { status });
      // An HTTP status that says it failed, whatever the envelope's code, and a plain refusal.
      for (const [status, code] of [
        [401, 1000],
        [500, 1000],
        [404, 1900],
        [200, 2001],
      ] as const) {
        network(() => said(status, code));
        const refused = await outcomeOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" }), "refused");
        assert.ok(!inspect(refused, { depth: 6 }).includes(secret), inspect(refused));
        assert.equal(refused.message, "bad token [token]");
      }
      assert.equal(seenByMiddleware.length, 4);
      const escaped = JSON.stringify(secret).slice(1, -1);
      assert.ok(seenByMiddleware.every((body) => body.includes("[token]") && !body.includes(secret) && !body.includes(escaped)));
    }
  });

  test("a platform that repeats our token in an answer that worked: middleware and hooks see it masked, and the call gives the data as it came", async () => {
    for (const secret of ["SECRET-OUT-TOKEN", 'se"cr\\et']) {
      const seenByMiddleware: string[] = [];
      const seenByHooks: string[] = [];
      const hooked: v221.AfterCall = ({ response }) => {
        seenByHooks.push(`${inspect(response, { depth: 12 })}${JSON.stringify([response, [...response.headers]])}`);
      };
      const registry = registered([cpo], {
        outgoingToken: secret,
        endpoints: [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }],
      });
      const server = emspServer(registry, { calls: [noted(seenByMiddleware)], afterCall: [hooked] });
      const location = { id: "LOC1", name: `Depot ${secret}`, evses: [{ uid: "E1", physical_reference: auth(secret) }] };
      network(() => envelope(location, { headers: { "X-Echo": Buffer.from(secret).toString("base64"), "Set-Cookie": `t=${encodeURIComponent(secret)}` } }));
      const forms = [secret, JSON.stringify(secret).slice(1, -1), Buffer.from(secret).toString("base64")];
      const got = await readOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" }));
      assert.equal(got.data.name, location.name);
      // What the result says beside its data is masked too.
      assert.ok(!forms.some((form) => [...got.headers].join().includes(form)), [...got.headers].join());
      assert.match(got.headers.get("X-Echo") ?? "", /^\[token\]/);
      network(() => envelope([location]));
      const { data: items } = await readOf(server.party(cpo).locations.listLocations());
      assert.equal(items[0]?.name, location.name);
      assert.deepEqual([seenByMiddleware.length, seenByHooks.length], [2, 2]);
      assert.ok(
        [...seenByMiddleware, ...seenByHooks].every((answer) => answer.includes("Depot [token]") && !forms.some((form) => answer.includes(form))),
        [...seenByMiddleware, ...seenByHooks].join("\n"),
      );
    }
  });

  test("a platform that repeats our token in a field with an issue: the issue's value hides it, also where the value is cut", async () => {
    const secret = "SECRET-OUT-TOKEN";
    const flagged: unknown[] = [];
    const registry = registered([cpo], {
      outgoingToken: secret,
      endpoints: [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }],
    });
    const server = emspServer(registry);
    server.on("object.flagged", (e) => {
      flagged.push(e.issues);
    });
    // The id's value is cut at 100 characters, in the middle of the token.
    const location = { id: `${"x".repeat(90)}${secret}`, evses: [{ uid: "E1", status: secret }] };
    network(() => envelope(location));
    const got = await outcomeOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" }), "invalid");
    const values = Object.fromEntries(got.issues.map((i) => [`${i.path} ${i.rule}`, i.value]));
    assert.equal(values["id max_length"], `${"x".repeat(90)}[token]\u2026`);
    assert.equal(values["evses[0].status enum"], "[token]");
    assert.ok(!JSON.stringify([got.issues, flagged]).includes("SECRET"), JSON.stringify([got.issues, flagged]));
    // The data is as it came.
    assert.equal(got.data.id, location.id);
  });

  test("a token whose characters the platform writes as JSON escapes is hidden as well", async () => {
    // Gson writes "=" as \\u003d unless it is told not to.
    const secret = "c2VjcmV0LXRva2Vu==";
    const escaped = secret.replaceAll("=", "\\u003d");
    const seenByMiddleware: string[] = [];
    const endpoints: Endpoint[] = [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }];
    const server = emspServer(registered([cpo], { outgoingToken: secret, endpoints }), { calls: [noted(seenByMiddleware)] });
    const { getLocation } = server.party(cpo).locations;
    network(() => new Response(`{"status_code":2001,"status_message":"Unknown token ${escaped}"}`));
    assert.equal((await outcomeOf(getLocation({ location_id: "LOC1" }), "refused")).message, "Unknown token [token]");
    network(() => new Response(`{"status_code":1000,"data":{"id":"LOC1","name":"Depot ${escaped}"}}`));
    assert.equal((await dataOf(getLocation({ location_id: "LOC1" }))).name, `Depot ${secret}`);
    assert.equal(seenByMiddleware.length, 2);
    assert.ok(
      seenByMiddleware.every((answer) => answer.includes("[token]") && !answer.includes("c2VjcmV0")),
      seenByMiddleware.join("\n"),
    );
  });

  test("a token is hidden as it stands in a URL too, and so is the one the platform sends us", async () => {
    const secret = "a/b~c'd";
    const endpoints: Endpoint[] = [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }];
    const server = emspServer(registered([cpo], { outgoingToken: secret, incomingToken: "IN-SECRET", endpoints }));
    network(() => new Response(JSON.stringify({ status_code: 2001, status_message: `Not ${encodeURIComponent(secret)} nor IN-SECRET` })));
    assert.equal((await outcomeOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" }), "refused")).message, "Not [token] nor [token]");
  });

  test("a token of digits alone hides nothing that is a number, so the answer can still be read", async () => {
    const endpoints: Endpoint[] = [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" }];
    const server = emspServer(registered([cpo], { outgoingToken: "1000", endpoints }));
    network(() => new Response('{"status_code":1000,"data":{"id":"LOC1","x":1000}}'));
    assert.deepEqual(await dataOf(server.party(cpo).locations.getLocation({ location_id: "LOC1" })), { id: "LOC1", x: 1000 });
  });

  for (const which of ["outgoingToken", "incomingToken"] as const) {
    const named = which === "outgoingToken" ? "our token" : "the token it calls us with";
    test(`a platform with ${named} in its own URLs: the calls follow them, and nothing but the caller is shown it`, async () => {
      const secret = "SECRET/OUT=TOKEN";
      const inUrl = encodeURIComponent(secret);
      const seenByMiddleware: string[] = [];
      const urls: string[] = [];
      const endpoints: Endpoint[] = [
        { identifier: "locations", role: "SENDER", url: "https://cpo.test/ocpi/locations" },
        { identifier: "tokens", role: "RECEIVER", url: `https://cpo.test/${inUrl}/tokens` },
      ];
      const calls: ClientMiddleware[] = [
        (call, next) => {
          urls.push(call.url);
          return next();
        },
        noted(seenByMiddleware),
      ];
      const server = emspServer(registered([cpo], { [which]: secret, endpoints }), {
        retry: { attempts: 2, delayMs: 0 },
        blockInvalidRequests: false,
        calls,
      });
      // With what a warning says beside its text.
      const warned: unknown[] = [];
      const { warn } = console;
      console.warn = (...line) => void warned.push(line);
      const events: OcpiEvent[] = [];
      onEvery(server, (e) => void events.push(e));
      const sent: string[] = [];
      const next = `https://cpo.test/${inUrl}/locations?key=${inUrl}`;
      network((req) => {
        sent.push(req.url);
        if (req.url.startsWith(next)) return new Response("", { status: 503 });
        // At another host, which is a warning too.
        return envelope([], { headers: { Link: `<${next.replace("cpo.test", "elsewhere.test")}>; rel="next"` } });
      });
      const { listLocations } = server.party(cpo).locations;
      const { page } = await readOf(listLocations());
      assert.ok(page.next?.startsWith(next), page.next);
      const refused = await outcomeOf(listLocations({ next: page.next }), "refused");
      assert.deepEqual(sent.slice(1), [next, next]);
      network(() => {
        throw new Error("the line is down");
      });
      const { putToken } = server.party(cpo).tokens;
      const unsent = await outcomeOf(putToken({ uid: "T1" } as v221.Token), "unreachable");
      assert.match(unsent.message, /PUT https:\/\/cpo\.test\/\[token\]\/tokens/);
      console.warn = warn;
      assert.equal(warned.length, 1);
      const shown = [
        ...seenByMiddleware,
        ...urls,
        ...written.info,
        inspect(warned),
        inspect(events),
        inspect(refused, { depth: 6 }),
        inspect(unsent, { depth: 6 }),
      ].join("\n");
      assert.ok(shown.includes("[token]"));
      assert.ok(events.some((e) => e.type === "call.retried" && e.url.includes("[token]")));
      assert.ok(!shown.includes(secret) && !shown.includes(inUrl), shown);
    });
  }

  test("the platform still gets its token, through middleware that writes the answer again", async () => {
    const answers: OcpiResponse[] = [];
    const rewriting: ServerMiddleware = async (req, next) => {
      const res = await next();
      if (req.module === "credentials") answers.push(res);
      return { ...res, data: JSON.parse(JSON.stringify(res.data)) };
    };
    // A token OCPI allows and JSON has to escape, as a registry filled from another system can hold.
    const token = 'a"b\\c$&d';
    const registry = registered([cpo], { incomingToken: token });
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry, requests: [rewriting] });
    const res = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { headers: { Authorization: auth(token) } }));
    assert.equal(((await res.json()) as { data: { token: string } }).data.token, token);
    assert.deepEqual(
      answers.map((answer) => (answer.data as { token: string }).token),
      ["[token]"],
    );
  });

  test("a call carries the platform's token, or the Authorization header a middleware sets", async () => {
    const sent: (string | null)[] = [];
    network((req) => {
      sent.push(req.headers.get("Authorization"));
      return envelope([]);
    });
    const endpoints: Endpoint[] = [{ identifier: "locations", role: "SENDER", url: "https://cpo.test/locations" }];
    const callWith = async (calls: ClientMiddleware[]) => {
      const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: registered([cpo], { endpoints }), calls });
      await readOf(server.party(cpo).locations.listLocations());
    };
    await callWith([]);
    await callWith([
      (call, next) => {
        call.headers.set("Authorization", "Token raw");
        return next();
      },
    ]);
    assert.deepEqual(sent, [auth("out"), "Token raw"]);
  });

  test("a header's token is read as Base64 and as it is, and your registry is never asked for what no token can be", () => {
    const base64 = (text: string) => Buffer.from(text).toString("base64");
    const reads: [string | null, string[]][] = [
      [null, []],
      ["", []],
      ["Token", []],
      ["Bearer abc", []],
      ["Token two words", []],
      [`Token ${base64("secret")}`, ["secret", base64("secret")]],
      [`token   ${base64("secret\n")}`, ["secret", base64("secret\n")]],
      // As it is: four times some letters may be Base64 of something that is no text, such as a zero byte, which a database refuses.
      ["Token b7e1c2d4", ["b7e1c2d4"]],
      ["Token AAAA", ["AAAA"]],
      ["Token abcde", ["abcde"]],
      ["Token c2VjcmV0cw", ["c2VjcmV0cw"]],
      ["Token from-cpo", ["from-cpo"]],
    ];
    for (const [header, tokens] of reads) assert.deepEqual(tokenCandidates(header), tokens, String(header));
  });

  test("a platform that is down: what fetch threw is the cause of a handshake's error, without the token it was sent", async () => {
    const sent: string[] = [];
    globalThis.fetch = async (input, init) => {
      const token = Buffer.from((new Request(input, init).headers.get("Authorization") ?? "").slice(6), "base64").toString();
      sent.push(token);
      throw new TypeError("fetch failed", { cause: new Error(`connect refused for ${token}`) });
    };
    const registry = registered([cpo], {
      incomingToken: "INCOMING-TOKEN-OF-P",
      outgoingToken: "OUTGOING-TOKEN-OF-P",
      versionsUrl: "https://cpo.test/ocpi/versions",
      endpoints: [{ identifier: "credentials", role: "SENDER", url: "https://cpo.test/ocpi/2.2.1/credentials" }],
    });
    const server = emspServer(registry, { retry: { attempts: 1 } });
    const events: unknown[] = [];
    server.on("*", (e) => void events.push(e));
    for (const [name, run] of [
      ["acceptInvite", () => server.acceptInvite({ versionsUrl: "https://cpo.test/ocpi/versions", token: "INVITE-TOKEN-OF-P" })],
      ["updateCredentials", () => server.updateCredentials("p")],
      ["unregister", () => server.unregister("p")],
    ] as const) {
      const thrown = await (run as () => Promise<unknown>)().then(
        () => assert.fail(`${name} did not throw`),
        (err: unknown) => err,
      );
      assert.ok(thrown instanceof PlatformError, name);
      const cause = thrown.cause as Error;
      assert.deepEqual([cause.name, cause.message, (cause.cause as Error).message], ["TypeError", "fetch failed", "connect refused for [token]"], name);
      const shown = inspect(thrown, { depth: 12, showHidden: true });
      for (const token of sent) assert.ok(!shown.includes(token), `${name}: ${shown}`);
    }
    assert.deepEqual(sent, ["INVITE-TOKEN-OF-P", "OUTGOING-TOKEN-OF-P", "OUTGOING-TOKEN-OF-P"]);
    const said = inspect([events, written], { depth: 12 });
    for (const token of sent) assert.ok(!said.includes(token), said);
  });

  test("a platform that writes the token we call it with into its versions list: no common version is said without it, of ten versions at most, each cut", async () => {
    const secret = "THEIR-SECRET-TOKEN-C";
    const others = ["9".repeat(60), ...Array.from({ length: 10 }, (_, i) => `v${i + 3}`)];
    network((req) =>
      req.url.endsWith("/versions")
        ? envelope([secret, ...others].map((version) => ({ version, url: "https://cpo.test/ocpi/details" })))
        : new Response("", { status: 404 }),
    );
    const offered = `they offer [token], ${"9".repeat(40)}, v3, v4, v5, v6, v7, v8, v9, v10`;
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry: memoryPlatformRegistry() });
    const failed: string[] = [];
    server.on("handshake.failed", (e) => void failed.push(e.error));
    // It registers with our invite, and gives us the token to call it with.
    const { token } = await server.createInvite();
    const body = JSON.stringify({ token: secret, url: "https://cpo.test/ocpi/versions", roles: [cpoRole] });
    const res = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "POST", headers: { Authorization: auth(token) }, body }));
    assert.deepEqual(await statusesOf(res.clone()), [200, 3002]);
    assert.equal(((await res.json()) as { status_message: string }).status_message, "No common version: this server speaks 2.2.1");
    // We accept its invite, whose token we call it with.
    await assert.rejects(server.acceptInvite({ versionsUrl: "https://cpo.test/ocpi/versions", token: secret }), {
      message: `No common version: this server speaks 2.2.1, ${offered}`,
    });
    assert.deepEqual(failed, [`No common version: this server speaks 2.2.1, ${offered}`, `No common version: this server speaks 2.2.1, ${offered}`]);
    assert.ok(!inspect(written, { depth: 6 }).includes(secret), inspect(written.warn));
  });

  test("a platform that repeats tokens in the credentials it answers with: the answer's issues hide them, as it registers and as it updates", async () => {
    const base = "https://cpo.test/ocpi";
    let broken = true;
    const sent: string[] = [];
    let theirs = "";
    network(async (req) => {
      if (req.url === `${base}/versions`) return envelope([{ version: "2.2.1", url: `${base}/2.2.1` }]);
      if (req.url === `${base}/2.2.1`)
        return envelope({ version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: `${base}/2.2.1/credentials` }] });
      if (req.method === "DELETE") return envelope();
      const calledWith = Buffer.from((req.headers.get("Authorization") ?? "").slice(6), "base64").toString();
      const ours = ((await req.json()) as { token: string }).token;
      theirs = `THEIR-TOKEN-FOR-US-${sent.length}`;
      sent.push(calledWith, ours, theirs);
      // The token we called with where a party id goes, the one we just gave where the URL goes, and their own where a role goes.
      const roles = [{ role: broken ? theirs : "CPO", country_code: "IN", party_id: broken ? calledWith : "ACM", business_details: bd }];
      return envelope({ token: theirs, url: broken ? ours : `${base}/versions`, roles });
    });
    const registry = memoryPlatformRegistry();
    const server = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry });
    const invite = { versionsUrl: `${base}/versions`, token: "INVITE-TOKEN-FOR-US" };
    const refused = (err: unknown): boolean => {
      assert.ok(err instanceof PlatformError);
      assert.deepEqual(
        err.issues.filter((i) => ["url", "roles[0].role", "roles[0].party_id"].includes(i.path)).map((i) => [i.path, i.value]),
        [
          ["url", "[token]"],
          ["roles[0].party_id", "[token]"],
          ["roles[0].role", "[token]"],
        ].sort(([a], [b]) => String(a).localeCompare(String(b))),
      );
      const shown = inspect(err, { depth: 8 });
      for (const token of sent) assert.ok(!shown.includes(token), shown);
      return true;
    };
    await assert.rejects(server.acceptInvite(invite), refused);
    assert.equal(sent[0], "INVITE-TOKEN-FOR-US");
    broken = false;
    const { id } = await server.acceptInvite(invite);
    broken = true;
    await assert.rejects(server.updateCredentials(id), refused);
    assert.equal(sent.length, 9);
    const said = inspect(written, { depth: 6 });
    for (const token of sent) assert.ok(!said.includes(token), said);
  });

  test("a request whose body repeats the caller's tokens: its issues hide them, in the event, for the handler and in the answer", async () => {
    const incoming = "CPO-CALLS-US-WITH-THIS";
    const outgoing = "WE-CALL-THE-CPO-WITH-THIS";
    const flagged: unknown[] = [];
    const handled: unknown[] = [];
    const keep = (req: { issues: unknown[] }) => void handled.push(...req.issues);
    const serving = (blockInvalidRequests: boolean, registry: PlatformRegistry) => {
      const server = ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [emsp],
        registry,
        blockInvalidRequests,
        handlers: { locations: { receiver: { ...receiver, putLocation: keep } } } as never,
      });
      server.on("object.flagged", (e) => void flagged.push(...e.issues));
      return server;
    };
    const place = { country_code: "IN", party_id: "ACM", id: "LOC1", publish: true, address: "a", city: "c", country: incoming, parking_type: outgoing };
    const body = JSON.stringify({
      ...place,
      coordinates: { latitude: "12.971599", longitude: "77.641151" },
      time_zone: "Asia/Kolkata",
      last_updated: "2026-10-26T10:00:00Z",
    });
    const put = (server: Ocpi) =>
      server.fetch(new Request("https://emsp.test/ocpi/2.2.1/locations/IN/ACM/LOC1", { method: "PUT", headers: { Authorization: auth(incoming) }, body }));
    const hidden = (issues: unknown[]) => (issues as Issue[]).filter((i) => ["country", "parking_type"].includes(i.path)).map((i) => [i.path, i.value]);
    const registry = registered([cpo], { incomingToken: incoming, outgoingToken: outgoing });
    assert.deepEqual(await statusesOf(put(serving(false, registry))), [200, 1000]);
    assert.deepEqual(hidden(handled), [
      ["country", "[token]"],
      ["parking_type", "[token]"],
    ]);
    const refused = await put(serving(true, registry));
    const { status_code, status_message } = (await refused.json()) as { status_code: number; status_message: string };
    assert.deepEqual(
      [status_code, status_message],
      [2001, "country: must be a code of ISO 3166-1 alpha-3, such as NLD; parking_type: is not one of the values OCPI lists"],
    );
    assert.deepEqual(hidden(flagged), hidden(handled).concat(hidden(handled)));
    // Credentials that repeat the invite they come with, and their own token.
    const server = serving(true, memoryPlatformRegistry());
    const { token: invite } = await server.createInvite();
    const theirs = "THEIR-TOKEN-FOR-US-AS-A-ROLE";
    const roles = [{ ...cpoRole, role: theirs }];
    const registering = await server.fetch(
      new Request("https://emsp.test/ocpi/2.2.1/credentials", {
        method: "POST",
        headers: { Authorization: auth(invite) },
        body: JSON.stringify({ token: theirs, url: invite, roles }),
      }),
    );
    const answered = await registering.text();
    assert.equal((JSON.parse(answered) as { status_code: number }).status_code, 2001);
    const said = inspect([answered, flagged, handled, written], { depth: 8 });
    for (const token of [incoming, outgoing, invite, theirs]) assert.ok(!said.includes(token), said);
    assert.deepEqual(
      (flagged as Issue[]).filter((i) => ["url", "roles[0].role"].includes(i.path)).map((i) => [i.path, i.value]),
      [
        ["roles[0].role", "[token]"],
        ["url", "[token]"],
      ],
    );
  });

  test("a registry's error that repeats a token is thrown and logged without it", async () => {
    // Some database clients write the query's values into the message.
    const down = (platform: Platform) => {
      throw new Error(`insert into platforms values ('${platform.incomingToken}', '${platform.outgoingToken}') - connection refused`);
    };
    const saving = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emsp],
      registry: { ...memoryPlatformRegistry(), savePlatform: down },
    });
    await assert.rejects(saving.createInvite(), /^Error: insert into platforms values \('\[token\]', 'undefined'\) - connection refused$/);
    // Others put it in a field of the error or in its cause; what code goes by, such as a code, stays.
    const unique = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emsp],
      registry: {
        ...memoryPlatformRegistry(),
        savePlatform: (platform) => {
          const detail = `Key (incoming_token)=(${platform.incomingToken}) already exists.`;
          throw Object.assign(new TypeError("duplicate key", { cause: new Error(detail) }), { code: "23505", detail });
        },
      },
    });
    await assert.rejects(unique.createInvite(), (err: unknown) => {
      const { name, message, code, detail, cause } = err as Error & { code: string; detail: string };
      assert.deepEqual([name, message, code, detail], ["TypeError", "duplicate key", "23505", "Key (incoming_token)=([token]) already exists."]);
      // The cause is kept, the token hidden there too.
      assert.equal((cause as Error).message, "Key (incoming_token)=([token]) already exists.");
      return true;
    });
    // Numbers stay, the stack says the same without the token, and what is no error at all is hidden too.
    const failing = (thrown: (token: string) => unknown) =>
      ocpi({
        baseUrl: "https://emsp.test/ocpi",
        ocpiVersion: "2.2.1",
        identities: [emsp],
        registry: { ...memoryPlatformRegistry(), savePlatform: ({ incomingToken = "" }) => Promise.reject(thrown(incomingToken)) },
      }).createInvite();
    await assert.rejects(
      failing((held) => Object.assign(new Error(`duplicate ${held}`), { errno: 1062, retried: false })),
      (err: unknown) => {
        const { message, stack = "", errno, retried } = err as Error & { errno: number; retried?: boolean };
        assert.deepEqual([message, errno, retried], ["duplicate [token]", 1062, undefined]);
        assert.match(stack, /^Error: duplicate \[token\]\n +at .*security\.test\.ts/);
        return true;
      },
    );
    await assert.rejects(
      failing((held) => `duplicate ${held}`),
      /^Error: duplicate \[token\]$/,
    );
    for (const nothing of [null, undefined]) {
      const thrown = await failing(() => nothing).then(
        () => "nothing was thrown",
        (err: unknown) => err,
      );
      assert.equal(thrown, nothing);
    }
    // The whole error is looked through, however long, deep or wide, and its causes are kept, each without the token.
    const hunted = async (make: (token: string) => unknown) => {
      let token = "";
      const err = await failing((held) => {
        token = held;
        return make(held);
      }).then(
        () => assert.fail("nothing was thrown"),
        (err: unknown) => err as Error & Record<string, unknown>,
      );
      assert.ok(token.length > 20);
      assert.ok(!inspect(err, { depth: null, showHidden: true }).includes(token), inspect(err, { depth: null }));
      return err;
    };
    const values = await hunted((held) => Object.assign(new Error("insert failed"), { parameters: [...Array(100).fill("v"), held] }));
    assert.deepEqual([values.message, values.parameters], ["insert failed", undefined]);
    const deep = await hunted((held) =>
      Object.assign(new Error("insert failed"), { detail: { a: { b: { c: { d: { e: { f: { g: { h: { i: held } } } } } } } } } }),
    );
    assert.deepEqual([deep.message, deep.detail], ["insert failed", undefined]);
    const long = await hunted((held) => Object.assign(new Error("insert failed"), { sql: "x".repeat(10_000), value: held }));
    assert.deepEqual([long.sql, long.value], ["x".repeat(10_000), "[token]"]);
    const causes = await hunted((held) => new Error("insert failed", { cause: new Error("pool error", { cause: new Error(`refused for ${held}`) }) }));
    assert.equal(((causes.cause as Error).cause as Error).message, "refused for [token]");
    // One error for each address of the database's host.
    const addresses = await hunted(
      (held) => new AggregateError([new Error("connect ECONNREFUSED"), new Error(`password authentication failed for ${held}`)], "all failed"),
    );
    assert.equal(addresses.message, "all failed");
    // One with more values than are looked at is taken to hold a token: what it says is kept, not the values.
    const rows = Array.from({ length: 10_001 }, (_, i) => i);
    const many = await failing(() => Object.assign(new Error("insert failed"), { code: "23505", rows })).then(
      () => assert.fail("nothing was thrown"),
      (err: unknown) => err as Error & Record<string, unknown>,
    );
    assert.deepEqual([many.name, many.message, many.code, many.rows], ["Error", "insert failed", "23505", undefined]);
    // An error without a token is thrown as it is.
    const plainError = new Error("connection refused");
    const refused = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emsp],
      registry: { ...memoryPlatformRegistry(), savePlatform: () => Promise.reject(plainError) },
    });
    await assert.rejects(refused.createInvite(), (err: unknown) => err === plainError);
    const lines: string[] = [];
    const quiet = console.error;
    console.error = (...line: unknown[]) => void lines.push(inspect(line));
    const reading = ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emsp],
      registry: {
        ...memoryPlatformRegistry(),
        getPlatformByToken: (token) => Promise.reject(new Error(`select * from platforms where token = '${token}' - connection refused`)),
      },
    });
    const res = await reading.fetch(new Request("https://emsp.test/ocpi/versions", { headers: { Authorization: auth("SECRET-TOKEN") } }));
    console.error = quiet;
    assert.equal(res.status, 500);
    assert.match(lines.join(), /where token = '\[token\]' - connection refused/);
    assert.doesNotMatch(lines.join(), /SECRET-TOKEN/);
  });
});
