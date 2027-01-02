// A hub of ours: three real servers on one network, a CPO, an eMSP and the
// hub between them. On each connection the hub has two sets of parties, the
// platform's own and those the platform reaches through the hub, and ocpikit
// checks both; what it forwards, broadcasts or merges is the hub's own code.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import type { ClientResult, Endpoint, Party, PlatformRegistry, VersionNumber, v221 } from "../src/index.ts";
import { createOcpiClient, createOcpiServer, memoryPlatformRegistry, OcpiError } from "../src/index.ts";
import type { Ocpi, Setup } from "./stand-ins.ts";
import { auth, connected, hasCode, location, network, ocpi, readOf, rows, standIns, statusesOf, unused, written } from "./stand-ins.ts";

standIns();

type Codes = Pick<Party, "country_code" | "party_id">;
const company = (country_code: string, party_id: string, role: Party["role"]): Party => ({
  country_code,
  party_id,
  role,
  business_details: { name: `${party_id} Ltd` },
});
const cpoUs = company("IN", "CPO", "CPO");
const emspUs = company("NL", "EMS", "EMSP");
const hubUs = company("DE", "HUB", "HUB");
const codes = ({ country_code, party_id }: Codes): Codes => ({ country_code, party_id });
const same = (a: Codes, b: Codes): boolean => a.country_code === b.country_code && a.party_id === b.party_id;

/** What a forwarded call gives the request it answers: the partner's object, or OCPI's error for the hub. */
const forwarded = <T>(result: ClientResult<T, unknown>): T => {
  if (result.outcome === "valid" || result.outcome === "invalid") return result.data;
  throw OcpiError.forwarded(result);
};

/** The servers, by host, and every request between them: host, method, path, and the routing headers. */
const servers = new Map<string, Ocpi<"2.2.1">>();
const sent: string[] = [];
beforeEach(() => {
  servers.clear();
  sent.length = 0;
  network((req) => {
    const url = new URL(req.url);
    const party = (side: "from" | "to") => `${req.headers.get(`OCPI-${side}-country-code`) ?? ""}-${req.headers.get(`OCPI-${side}-party-id`) ?? ""}`;
    sent.push(`${url.host} ${req.method} ${url.pathname} ${party("from")} > ${party("to")}`);
    return servers.get(url.host)?.fetch(req) ?? new Response("nobody here", { status: 502 });
  });
});
/** The requests sent to one host, past the registration. */
const sentTo = (host: string, path: RegExp = /\/locations/): string[] => sent.filter((s) => s.startsWith(`${host} `) && path.test(s));

function serverAt(host: string, identity: Party, version: VersionNumber, handlers: object, registry: PlatformRegistry) {
  const setup = { baseUrl: `https://${host}/ocpi`, ocpiVersion: version, identities: [identity], registry, retry: { attempts: 1, delayMs: 0 }, handlers };
  const server = ocpi(setup as Setup<"2.2.1">);
  servers.set(host, server);
  return server;
}

type Req = { toParty: Party; fromParty: Codes | undefined; params: Record<string, string> };
const locationsReceiver = (kept: Map<string, v221.Location>) => ({
  getLocation: unused,
  putLocation: (req: Req, body: v221.Location) => void kept.set(`${req.params.country_code}-${req.params.party_id} ${req.params.location_id}`, body),
  patchLocation: unused,
  getEvse: unused,
  putEvse: unused,
  patchEvse: unused,
  getConnector: unused,
  putConnector: unused,
  patchConnector: unused,
});

/**
 * The hub's own code: a request for a party goes on to it, as from the party
 * that sent it; a push for the hub goes to every other party (Broadcast
 * Push); a list for the hub is every CPO's (GET All via Hubs).
 */
function hubHandlers(hub: () => Ocpi<"2.2.1">) {
  const parties = [cpoUs, emspUs];
  return {
    locations: {
      sender: {
        listLocations: async (req: Req) => {
          const items: v221.Location[] = [];
          for (const party of parties.filter((p) => p.role === "CPO")) {
            items.push(...forwarded(await hub().party(party).locations.listLocations({}, { fromParty: req.fromParty })));
          }
          // What no platform has sent: an object of a party the hub does not reach.
          if (hubFaults.foreign) items.push(location("LOC9", { party_id: "OTH" } as never));
          return { items, total: items.length };
        },
        getLocation: async (req: Req) => {
          if (req.params.location_id === "ELSE") return location("ELSE", { party_id: "OTH" } as never);
          return forwarded(
            await hub()
              .party(req.toParty)
              .locations.getLocation({ location_id: req.params.location_id ?? "" }, { fromParty: req.fromParty }),
          );
        },
        getEvse: unused,
        getConnector: unused,
      },
      receiver: {
        ...locationsReceiver(new Map()),
        putLocation: async (req: Req, body: v221.Location) => {
          if (!same(req.toParty, hubUs)) {
            forwarded(await hub().party(req.toParty).locations.putLocation(body, { fromParty: req.fromParty }));
            return;
          }
          // Broadcast Push: from the hub itself, to every party but the one that sent it.
          for (const party of parties.filter((p) => !req.fromParty || !same(p, req.fromParty))) {
            forwarded(await hub().party(party).locations.putLocation(body));
          }
        },
      },
    },
  };
}
const hubFaults = { foreign: false };

/** The three servers, registered: the CPO and the eMSP each take the hub's invite. */
async function threeParties(version: VersionNumber = "2.2.1", { sync = true } = {}) {
  hubFaults.foreign = false;
  const [hubRegistry, cpoRegistry, emspRegistry] = [memoryPlatformRegistry(), memoryPlatformRegistry(), memoryPlatformRegistry()];
  const [cpoKept, emspKept] = [new Map<string, v221.Location>(), new Map<string, v221.Location>()];
  const hub: Ocpi<"2.2.1"> = serverAt(
    "hub.test",
    hubUs,
    version,
    hubHandlers(() => hub),
    hubRegistry,
  );
  const cpoSender = {
    listLocations: () => ({ items: [location("LOC1")], total: 1 }),
    getLocation: (req: Req) => {
      if (req.params.location_id !== "LOC1") throw OcpiError.notFound();
      return location("LOC1");
    },
    getEvse: unused,
    getConnector: unused,
  };
  const cpo = serverAt("cpo.test", cpoUs, version, { locations: { sender: cpoSender, receiver: locationsReceiver(cpoKept) } }, cpoRegistry);
  const emsp = serverAt("emsp.test", emspUs, version, { locations: { receiver: locationsReceiver(emspKept) } }, emspRegistry);
  const atCpo = await cpo.acceptInvite(await hub.createInvite());
  const atEmsp = await emsp.acceptInvite(await hub.createInvite());
  // The CPO registered first, when the hub reached nobody: it reads the hub's list again.
  if (sync) await cpo.syncParties(atCpo.id);
  sent.length = 0;
  return { hub, cpo, emsp, hubRegistry, cpoRegistry, emspRegistry, cpoKept, emspKept, atCpo, atEmsp };
}

describe("a hub of ours: registration", () => {
  for (const version of ["2.2.1", "2.3.0"] as const) {
    test(`is a hub to each platform, which reads from it the parties it reaches (${version})`, async () => {
      const { hub, cpo, hubRegistry, cpoRegistry, emspRegistry, atCpo, atEmsp } = await threeParties(version, { sync: false });
      assert.deepEqual([atCpo.hub, atCpo.hub_party_id, atEmsp.hub, atEmsp.hub_party_id], [true, "DEHUB", true, "DEHUB"]);
      // The hub reached nobody when the CPO registered. OCPI 2.3.0 has no role HUB, and a hub's roles are what it reaches: it gave itself, as OTHER.
      const hubAlone = version === "2.2.1" ? ["DE-HUB HUB CONNECTED"] : ["DE-HUB HUB CONNECTED", "DE-HUB OTHER CONNECTED"];
      assert.deepEqual(await rows(cpoRegistry, atCpo.id), hubAlone);
      await cpo.syncParties(atCpo.id);
      assert.deepEqual(await rows(cpoRegistry, atCpo.id), [...hubAlone, "NL-EMS EMSP CONNECTED"]);
      assert.deepEqual(await rows(emspRegistry, atEmsp.id), ["DE-HUB HUB CONNECTED", "IN-CPO CPO CONNECTED"]);
      // The hub has each platform's own party, and each reaches the other's.
      const [toCpo, toEmsp] = [await hubRegistry.getPlatformByParty(cpoUs, hubUs), await hubRegistry.getPlatformByParty(emspUs, hubUs)];
      assert.ok(toCpo && toEmsp);
      assert.deepEqual(await rows(hubRegistry, toCpo.id), ["IN-CPO CPO CONNECTED"]);

      // The hub's credentials now: OCPI 2.2.1's role HUB, or 2.3.0's hub_party_id and the parties reached.
      const platform = await emspRegistry.getPlatformById(atEmsp.id);
      const answer = await hub.fetch(
        new Request(`https://hub.test/ocpi/${version}/credentials`, { headers: { Authorization: auth(platform?.outgoingToken ?? "") } }),
      );
      const { data } = (await answer.json()) as { data: { hub_party_id?: string; roles: Party[] } };
      const announced = data.roles.map((r) => `${r.country_code}-${r.party_id} ${r.role} ${r.business_details?.name}`);
      if (version === "2.2.1") assert.deepEqual([data.hub_party_id, announced], [undefined, ["DE-HUB HUB HUB Ltd"]]);
      else assert.deepEqual([data.hub_party_id, announced], ["DEHUB", ["IN-CPO CPO CPO Ltd"]]);

      // Every side of its modules, but the Hub Client Info it is pushed: it sends that one.
      const listed = (platform?.endpoints ?? []).map((e: Endpoint) => `${e.identifier} ${e.role}`).filter((e) => !e.startsWith("credentials"));
      assert.deepEqual(listed.sort(), ["hubclientinfo SENDER", "locations RECEIVER", "locations SENDER"]);
    });
  }

  test("the Hub Client Info it sends: the parties reached, SUSPENDED ones too, by their time, a page at a time", async () => {
    const { emsp, hubRegistry } = await threeParties();
    const list = (query: object) => emsp.party(hubUs).hubclientinfo.listClientInfos(query);
    const { data, page } = await readOf(list({}));
    assert.deepEqual(
      data.map(({ country_code, party_id, role, status }) => ({ country_code, party_id, role, status })),
      [{ country_code: "IN", party_id: "CPO", role: "CPO", status: "CONNECTED" }],
    );
    assert.equal(page.total, 1);
    const at = data[0]?.last_updated ?? "";
    // date_from is inclusive, date_to is not.
    assert.equal((await readOf(list({ date_from: at }))).data.length, 1);
    assert.equal((await readOf(list({ date_to: at }))).data.length, 0);
    assert.equal((await readOf(list({ offset: 1 }))).data.length, 0);
    // A party without a status or a time in the registry is CONNECTED, and changed now.
    const toCpo = await hubRegistry.getPlatformByParty(cpoUs, hubUs);
    await hubRegistry.saveParties(toCpo?.id ?? "", [{ ...codes(cpoUs), role: "CPO" }]);
    const [bare] = (await readOf(list({}))).data;
    assert.equal(bare?.status, "CONNECTED");
    assert.ok(Date.parse(bare?.last_updated ?? "") > Date.parse(at));
    // A party that is SUSPENDED is listed as SUSPENDED, as OCPI never deletes a ClientInfo, and is not reached any more.
    const later = "2027-01-02T12:00:00Z";
    await hubRegistry.saveParties(toCpo?.id ?? "", [{ ...cpoUs, status: "SUSPENDED", last_updated: later }]);
    assert.deepEqual(
      (await readOf(list({ date_from: later }))).data.map(({ country_code, party_id, status }) => `${country_code}-${party_id} ${status}`),
      ["IN-CPO SUSPENDED"],
    );
    const gone = await emsp.party(hubUs).locations.listLocations({}, { toParty: codes(cpoUs) });
    assert.deepEqual([gone.outcome, gone.ocpiStatus], ["refused", 4001]);
  });

  test("a platform that is no hub has no Hub Client Info sender, and may not push ClientInfo", async () => {
    const { cpo, hubRegistry, emspRegistry, atEmsp } = await threeParties();
    // The CPO does not list it: the hub reads the CPO's parties from its credentials.
    const toCpo = await hubRegistry.getPlatformByParty(cpoUs, hubUs);
    assert.ok(!(toCpo?.endpoints ?? []).some((e) => e.identifier === "hubclientinfo" && e.role === "SENDER"));
    const toHub = await emspRegistry.getPlatformById(atEmsp.id);
    assert.ok(!(toHub?.endpoints ?? []).some((e) => e.identifier === "hubclientinfo" && e.role === "RECEIVER"));
    await assert.rejects(
      cpo.party(hubUs).hubclientinfo.putClientInfo({ ...codes(emspUs), role: "EMSP", status: "CONNECTED", last_updated: "2027-01-02T10:00:00Z" } as never),
      (err: Error) => hasCode("invalid_param")(err) && err.message === "putClientInfo: only a hub sends ClientInfo, and IN-CPO is not one",
    );
  });

  test("pushes ClientInfo to a platform: the URL is the party's, with no routing headers", async () => {
    const { hub, cpoRegistry, atCpo } = await threeParties("2.2.1", { sync: false });
    const info = { ...codes(emspUs), role: "EMSP", status: "SUSPENDED", last_updated: "2027-01-02T10:00:00Z" };
    await readOf(hub.party(cpoUs).hubclientinfo.putClientInfo(info as v221.ClientInfo));
    assert.deepEqual(sentTo("cpo.test", /hubclientinfo/), ["cpo.test PUT /ocpi/2.2.1/hubclientinfo/NL/EMS - > -"]);
    assert.ok((await rows(cpoRegistry, atCpo.id)).includes("NL-EMS EMSP SUSPENDED"));
  });
});

describe("a hub of ours: requests and calls", () => {
  test("forwards a push from one party to another: each side sees the party that sent it", async () => {
    const { cpo, emspKept } = await threeParties();
    await readOf(cpo.party(emspUs).locations.putLocation(location("LOC1")));
    assert.deepEqual(sent, [
      "hub.test PUT /ocpi/2.2.1/locations/IN/CPO/LOC1 IN-CPO > NL-EMS",
      "emsp.test PUT /ocpi/2.2.1/locations/IN/CPO/LOC1 IN-CPO > NL-EMS",
    ]);
    assert.deepEqual([...emspKept.keys()], ["IN-CPO LOC1"]);
  });

  test("forwards a GET, and the answer comes back from the party asked", async () => {
    const { emsp } = await threeParties();
    const found = await readOf(emsp.party(cpoUs).locations.getLocation({ location_id: "LOC1" }));
    assert.equal(found.data.id, "LOC1");
    assert.deepEqual([found.headers.get("OCPI-from-party-id"), found.headers.get("OCPI-to-party-id")], ["CPO", "EMS"]);
    assert.deepEqual(sentTo("cpo.test"), ["cpo.test GET /ocpi/2.2.1/locations/LOC1 NL-EMS > IN-CPO"]);
    // The party's own error comes back as it was: a location that does not exist.
    const missing = await emsp.party(cpoUs).locations.getLocation({ location_id: "LOC2" });
    assert.deepEqual([missing.outcome, missing.httpStatus, missing.ocpiStatus], ["refused", 404, 2003]);
  });

  test("broadcasts a push for the hub itself, from the hub, with the URL of the object's owner", async () => {
    const { cpo, emspKept, cpoKept } = await threeParties();
    await readOf(cpo.party(hubUs).locations.putLocation(location("LOC2")));
    assert.deepEqual(sent, [
      "hub.test PUT /ocpi/2.2.1/locations/IN/CPO/LOC2 IN-CPO > DE-HUB",
      "emsp.test PUT /ocpi/2.2.1/locations/IN/CPO/LOC2 DE-HUB > NL-EMS",
    ]);
    assert.deepEqual([[...emspKept.keys()], cpoKept.size], [["IN-CPO LOC2"], 0]);
  });

  test("lists for the hub itself what the parties reached have (GET All via Hubs), and nothing of a party it does not reach", async () => {
    const { emsp, hub } = await threeParties();
    const failed: string[] = [];
    hub.on("handler.failed", (e) => void failed.push(e.error));
    const all = await readOf(emsp.party(hubUs).locations.listLocations());
    assert.deepEqual(
      all.data.map((l) => `${l.country_code}-${l.party_id} ${l.id}`),
      ["IN-CPO LOC1"],
    );
    assert.deepEqual(sentTo("cpo.test"), ["cpo.test GET /ocpi/2.2.1/locations NL-EMS > IN-CPO"]);
    hubFaults.foreign = true;
    const refused = await emsp.party(hubUs).locations.listLocations();
    assert.deepEqual([refused.outcome, refused.ocpiStatus], ["refused", 3000]);
    assert.deepEqual(failed, [
      "listLocations returned an object of IN-OTH, and this platform is connected to DE-HUB: answer with req.toParty's, or of a party the platform reaches through it",
    ]);
    // And asked for one party, an object of another.
    const other = await emsp.party(cpoUs).locations.getLocation({ location_id: "ELSE" });
    assert.deepEqual([other.outcome, other.ocpiStatus], ["refused", 3000]);
    assert.equal(failed[1], "getLocation returned an object of IN-OTH, and the request is for IN-CPO: answer with req.toParty's");
    assert.equal(written.error.length, 2);
  });

  test("answers OCPI-to naming a party it does not reach with 4001, an unknown receiver", async () => {
    const { emsp, hubRegistry } = await threeParties();
    const unknown = await emsp.party(hubUs).locations.listLocations({}, { toParty: { country_code: "FR", party_id: "OTH" } });
    assert.deepEqual(
      [unknown.outcome, unknown.ocpiStatus, unknown.message],
      ["refused", 4001, "Unknown receiver: OCPI-to names FR-OTH, which this platform does not reach through DE-HUB"],
    );
    // A party it reaches, in a role that is not on that side: the eMSP has no locations of its own.
    const toCpo = await hubRegistry.getPlatformByParty(cpoUs, hubUs);
    const headers = {
      Authorization: auth(toCpo?.incomingToken ?? ""),
      "OCPI-from-country-code": "IN",
      "OCPI-from-party-id": "CPO",
      "OCPI-to-country-code": "NL",
      "OCPI-to-party-id": "EMS",
    };
    const res = await servers.get("hub.test")?.fetch(new Request("https://hub.test/ocpi/2.2.1/locations", { headers }));
    assert.deepEqual(await statusesOf(res as Response), [200, 4001]);
  });

  test("calls as a party it reaches, and never as one it does not", async () => {
    const { hub, cpo, emspKept, hubRegistry } = await threeParties();
    const emspId = (await hubRegistry.getPlatformByParty(emspUs, hubUs))?.id ?? "";
    await readOf(hub.party(emspUs).locations.putLocation(location("LOC3"), { fromParty: codes(cpoUs) }));
    assert.deepEqual(sentTo("emsp.test"), ["emsp.test PUT /ocpi/2.2.1/locations/IN/CPO/LOC3 IN-CPO > NL-EMS"]);
    assert.deepEqual([...emspKept.keys()], ["IN-CPO LOC3"]);
    const refusedWith = (message: string) => (err: Error) => hasCode("foreign_party")(err) && err.message === message;
    await assert.rejects(
      hub.party(emspUs).locations.putLocation(location("LOC3"), { fromParty: { country_code: "IN", party_id: "OTH" } }),
      refusedWith(`putLocation: fromParty IN-OTH is not a party that platform ${emspId} reaches through DE-HUB`),
    );
    // A party the platform has itself is not one it reaches through the hub.
    await assert.rejects(hub.party(emspUs).locations.putLocation(location("LOC3"), { fromParty: codes(emspUs) }), hasCode("foreign_party"));
    // As the hub itself, only the objects of parties the platform reaches.
    await assert.rejects(
      hub.party(emspUs).locations.putLocation(location("LOC4", { party_id: "OTH" } as never)),
      refusedWith(`putLocation: IN-OTH is not DE-HUB, the identity this platform is connected to, nor a party that platform ${emspId} reaches through it`),
    );
    // As a party reached, only that party's own.
    await assert.rejects(
      hub.party(emspUs).locations.putLocation(location("LOC4", { party_id: "OTH" } as never), { fromParty: codes(cpoUs) }),
      refusedWith("putLocation: IN-OTH is not IN-CPO, the party this call is from"),
    );
    // Any other company of yours speaks for itself alone.
    await assert.rejects(
      cpo.party(emspUs).locations.putLocation(location("LOC5"), { fromParty: codes(emspUs) }),
      refusedWith("putLocation: fromParty NL-EMS is not IN-CPO, the identity this platform is connected to"),
    );
    await readOf(cpo.party(emspUs).locations.putLocation(location("LOC5"), { fromParty: codes(cpoUs) }));
    await assert.rejects(
      cpo.party(emspUs).locations.putLocation(location("LOC5"), { fromParty: "IN-CPO" } as never),
      (err: Error) => hasCode("invalid_param")(err) && err.message === "putLocation: fromParty must be a party's { country_code, party_id }",
    );
  });
});

describe("a hub of ours: configuration", () => {
  test("a hub has no other role, and needs a registry that lists what it reaches", async () => {
    const registry = connected("emsp", hubUs, [emspUs]);
    const { listConnectedClients: _, ...without } = registry;
    const settings = { ocpiVersion: "2.2.1" as const, registry: without };
    assert.throws(
      () => createOcpiClient({ ...settings, identities: [hubUs] }),
      (err: Error) => hasCode("invalid_config")(err) && err.message === "config.registry has no listConnectedClients, which a hub needs: DE-HUB is one",
    );
    assert.throws(
      () => createOcpiClient({ ...settings, identities: [{ ...hubUs, role: "CPO" }, hubUs] }),
      (err: Error) => hasCode("invalid_config")(err) && err.message === "config.identities[1]: DE-HUB is a HUB and also CPO: a hub has no other role",
    );
    // With a function, when the hub is used.
    const client = createOcpiClient({ ...settings, identities: () => [hubUs] });
    await assert.rejects(
      client.party(emspUs, { identity: hubUs }).locations.putLocation(location("LOC1"), { fromParty: codes(cpoUs) }),
      (err: Error) => hasCode("invalid_config")(err) && err.message === "config.registry has no listConnectedClients, which a hub needs: DE-HUB is one",
    );
    // A request for a party behind the hub is our error, told in the log.
    const server = createOcpiServer({ ...settings, baseUrl: "https://hub.test/ocpi", identities: () => [hubUs] });
    const headers = { Authorization: auth("from-emsp"), "OCPI-to-country-code": "IN", "OCPI-to-party-id": "CPO" };
    assert.deepEqual(await statusesOf(server.fetch(new Request("https://hub.test/ocpi/2.2.1/hubclientinfo", { headers }))), [200, 3000]);
  });

  test("the Hub Client Info sender is ocpikit's own", () => {
    assert.throws(
      () =>
        createOcpiServer({
          baseUrl: "https://hub.test/ocpi",
          ocpiVersion: "2.2.1",
          identities: [hubUs],
          registry: memoryPlatformRegistry(),
          handlers: { hubclientinfo: { sender: { listClientInfos: unused } } } as never,
        }),
      /ocpikit serves the hubclientinfo sender side itself/,
    );
  });
});

describe("a hub of ours: what no platform may do", () => {
  test("take the hub's own codes, in any role: a CPO that announces them is left without them", async () => {
    const { hub, hubRegistry, emspKept } = await threeParties();
    const sender = { listLocations: unused, getLocation: unused, getEvse: unused, getConnector: unused };
    const squatter = serverAt("squat.test", company("DE", "HUB", "CPO"), "2.2.1", { locations: { sender } }, memoryPlatformRegistry());
    const invite = await hub.createInvite();
    const atSquatter = await squatter.acceptInvite(invite);
    await squatter.syncParties(atSquatter.id);
    assert.deepEqual(await rows(hubRegistry, invite.platformId), []);
    const pushed = await squatter.party(emspUs).locations.putLocation(location("FAKE", { country_code: "DE", party_id: "HUB" } as never));
    assert.deepEqual([pushed.outcome, pushed.ocpiStatus], ["refused", 2001]);
    assert.equal(emspKept.size, 0);
  });

  test("speak for the hub's own codes from a platform that is a hub", async () => {
    const { hub, hubRegistry } = await threeParties();
    const at = "2027-01-02T10:00:00Z";
    await hubRegistry.savePlatform({
      id: "other-hub",
      identity: codes(hubUs),
      hub: true,
      hub_party_id: "FROHB",
      status: "REGISTERED",
      incomingToken: "from-other-hub",
      outgoingToken: "to-other-hub",
      version: "2.2.1",
      endpoints: [],
      last_updated: at,
    });
    await hubRegistry.saveParties("other-hub", [{ country_code: "FR", party_id: "OHB", role: "HUB", status: "CONNECTED", last_updated: at }]);
    const headers = {
      Authorization: auth("from-other-hub"),
      "Content-Type": "application/json",
      "OCPI-from-country-code": "DE",
      "OCPI-from-party-id": "HUB",
      "OCPI-to-country-code": "DE",
      "OCPI-to-party-id": "HUB",
    };
    const body = JSON.stringify(location("FAKE", { country_code: "DE", party_id: "HUB" } as never));
    const res = await hub.fetch(new Request("https://hub.test/ocpi/2.2.1/locations/DE/HUB/FAKE", { method: "PUT", headers, body }));
    assert.deepEqual(await statusesOf(res), [200, 2001]);
  });

  test("be told of a party it does not reach, by a hub of ours", async () => {
    const { hub, atCpo, hubRegistry } = await threeParties("2.2.1", { sync: false });
    const toCpo = await hubRegistry.getPlatformByParty(cpoUs, hubUs);
    const info = (party: Codes) => ({ ...codes(party), role: "CPO", status: "CONNECTED", last_updated: "2027-01-02T10:00:00Z" }) as v221.ClientInfo;
    for (const party of [{ country_code: "FR", party_id: "OTH" }, cpoUs]) {
      await assert.rejects(
        hub.party(cpoUs).hubclientinfo.putClientInfo(info(party)),
        (err: Error) =>
          hasCode("foreign_party")(err) &&
          err.message === `putClientInfo: ${party.country_code}-${party.party_id} is not a party that platform ${toCpo?.id} reaches through DE-HUB`,
      );
    }
    // The eMSP, in a role it does not have, is refused too.
    await assert.rejects(hub.party(cpoUs).hubclientinfo.putClientInfo(info(emspUs)), hasCode("foreign_party"));
    void atCpo;
  });

  test("OCPI 2.3.0: keep a platform it could not answer, when the hub's clients could not be read", async () => {
    const base = memoryPlatformRegistry();
    let fail = true;
    const hubRegistry: PlatformRegistry = {
      ...base,
      listConnectedClients: (id) => {
        if (!fail) return base.listConnectedClients?.(id) ?? [];
        fail = false;
        throw new Error("the database is busy");
      },
    };
    const sender = { listLocations: unused, getLocation: unused, getEvse: unused, getConnector: unused };
    const hub = serverAt("hub.test", hubUs, "2.3.0", { locations: { sender } }, hubRegistry);
    const cpo = serverAt("cpo.test", cpoUs, "2.3.0", { locations: { sender } }, memoryPlatformRegistry());
    const invite = await hub.createInvite();
    await assert.rejects(cpo.acceptInvite(invite), /answered 3000/);
    assert.equal((await base.getPlatformById(invite.platformId))?.status, "PENDING");
    // The same invite works once the registry does.
    assert.equal((await cpo.acceptInvite(invite)).status, "REGISTERED");
  });

  test("OCPI 2.3.0: list a hub among the hub's clients, as 2.3.0 has no role HUB", async () => {
    const at = "2026-10-26T10:00:00Z";
    const base = { hub: false, status: "REGISTERED" as const, version: "2.3.0" as const, endpoints: [], last_updated: at, identity: codes(hubUs) };
    const registry = memoryPlatformRegistry(
      [
        { ...base, id: "emsp", incomingToken: "from-emsp", outgoingToken: "to-emsp" },
        { ...base, id: "other-hub", hub: true, hub_party_id: "FROHB", incomingToken: "from-other-hub", outgoingToken: "to-other-hub" },
        { ...base, id: "cpo", incomingToken: "from-cpo", outgoingToken: "to-cpo" },
      ],
      {
        emsp: [{ ...codes(emspUs), role: "EMSP", status: "CONNECTED", last_updated: at }],
        "other-hub": [{ country_code: "FR", party_id: "OHB", role: "HUB", status: "CONNECTED", last_updated: at }],
        cpo: [{ ...codes(cpoUs), role: "CPO", status: "CONNECTED", last_updated: at }],
      },
    );
    const server = createOcpiServer({ baseUrl: "https://hub.test/ocpi", ocpiVersion: "2.3.0", identities: [hubUs], registry });
    const res = await server.fetch(new Request("https://hub.test/ocpi/2.3.0/hubclientinfo", { headers: { Authorization: auth("from-emsp") } }));
    const { data, status_code } = (await res.json()) as { data: { party_id: string; role: string }[]; status_code: number };
    assert.deepEqual([status_code, data.map((c) => `${c.party_id} ${c.role}`)], [1000, ["CPO CPO"]]);
  });
});

describe("OcpiError.forwarded", () => {
  const answer = { issues: [], timestamp: undefined, headers: new Headers(), data: undefined, page: undefined };
  const refused = (httpStatus: number, ocpiStatus: number | undefined, message?: string) =>
    OcpiError.forwarded({ ...answer, outcome: "refused", httpStatus, ocpiStatus, message });
  const gave = (err: OcpiError) => [err.ocpiStatus, err.httpStatus, err.message];

  test("passes on the party's own error, and uses OCPI's hub codes for what went wrong on the way", () => {
    assert.deepEqual(gave(refused(404, 2003, "Unknown location")), [2003, 404, "Unknown location"]);
    assert.deepEqual(gave(refused(200, 3001)), [3001, 200, ""]);
    assert.deepEqual(gave(refused(200, 4001, "Unknown receiver")), [4001, 200, "Unknown receiver"]);
    assert.deepEqual(gave(refused(401, 2000)), [4003, 200, "Connection problem: the receiving party is not connected"]);
    assert.deepEqual(gave(refused(500, undefined)), [4000, 200, "The receiving party answered HTTP 500"]);
    assert.deepEqual(gave(refused(502, 1000)), [4000, 200, "The receiving party answered HTTP 502"]);
    const unreachable = (cause: unknown) =>
      OcpiError.forwarded({ ...answer, headers: undefined, outcome: "unreachable", httpStatus: undefined, ocpiStatus: undefined, message: "no answer", cause });
    assert.deepEqual(gave(unreachable(new DOMException("late", "TimeoutError"))), [4002, 200, "Timeout on forwarded request"]);
    assert.deepEqual(gave(unreachable(new Error("ECONNREFUSED"))), [4003, 200, "Connection problem: the receiving party is not connected"]);
    assert.deepEqual(gave(OcpiError.forwarded({ ...answer, outcome: "unreadable", httpStatus: 200, ocpiStatus: 1000, message: undefined })), [
      4000,
      200,
      "The receiving party's answer could not be used",
    ]);
    assert.throws(() => OcpiError.forwarded({ ...answer, outcome: "valid", httpStatus: 200, ocpiStatus: 1000, message: undefined }), TypeError);
  });
});
