// Our identities come from the configuration, are announced in each credentials
// exchange, and one of them is what a platform is connected to. A CMS with an
// identity for each CPO, a company with several, the checks on the identities
// given, and the tokens that are only for registration.
import assert from "node:assert/strict";
import { before, beforeEach, describe, test } from "node:test";
import type { Party, Platform, PlatformRegistry, Role, v221 } from "../src/index.ts";
import { CiString, Decimal, memoryPlatformRegistry } from "../src/index.ts";
import type { Ocpi, Setup } from "./stand-ins.ts";
import { auth, connected, envelope, hasCode, location, network, ocpi, readOf, rows, standIns, statusesOf, testRegistry, unused, written } from "./stand-ins.ts";

standIns();

const identity = (country_code: string, party_id: string, name: string, role: Role): Party => ({
  country_code,
  party_id,
  role,
  business_details: { name },
});
const emspUs = identity("NL", "EMS", "Example eMSP", "EMSP");
const emspThem: Party = { country_code: "NL", party_id: "EMS", role: "EMSP" };
const cpoUs = identity("IN", "CPO", "Example CPO", "CPO");
const cpoThem: Party = { country_code: "IN", party_id: "CPO", role: "CPO" };
/** The two as credentials name them. */
const emspRole = { ...emspThem, business_details: { name: "Example eMSP" } };
const cpoRole = { ...cpoThem, business_details: { name: "Example CPO" } };
/** Locations handlers that answer nothing: what counts is that the module is served. */
const locationsSender = { listLocations: unused, getLocation: unused, getEvse: unused, getConnector: unused };

/** The Authorization header the platform with this id sends to the server. */
async function tokenOf(registry: PlatformRegistry, id: string): Promise<string> {
  const platform = await registry.getPlatformById(id);
  return auth(platform?.incomingToken ?? "");
}

describe("a CMS with an identity for each CPO", () => {
  const db: Record<string, v221.Location[]> = {
    ACM: [location("A1", { party_id: CiString.of("ACM") }), location("A2", { party_id: CiString.of("ACM") })],
    VLT: [location("V1", { party_id: CiString.of("VLT") })],
  };
  // The CMS's own table of CPOs, read whenever an identity is needed.
  const cpos = [identity("IN", "ACM", "Acme", "CPO"), identity("IN", "VLT", "Volt", "CPO")];
  const seen: string[] = [];
  const registry = memoryPlatformRegistry();
  const cms = ocpi({
    baseUrl: "https://cms.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: async () => cpos,
    registry,
    handlers: {
      locations: {
        sender: {
          ...locationsSender,
          // One handler for every CPO: the request says which one is asked.
          listLocations(req) {
            const cpo = req.toParty?.party_id ?? "?";
            seen.push(`${cpo} by ${req.fromParty?.party_id}`);
            const items = db[cpo] ?? [];
            return { items: items.slice(req.query.offset, req.query.offset + req.query.limit), total: items.length };
          },
        },
      },
    },
  });
  const emspRegistry = memoryPlatformRegistry();
  const emsp = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry: emspRegistry });
  const connect = () => network((req) => (new URL(req.url).host === "emsp.test" ? emsp : cms).fetch(req));
  /** The CMS's platform for each CPO, and the eMSP's. */
  const ids: Record<string, { theirs: string; ours: string }> = {};
  const connectTo = async (party_id: string) => {
    const { platformId, ...invite } = await cms.createInvite({ name: `${party_id} to the eMSP`, identity: { country_code: "IN", party_id } });
    ids[party_id] = { theirs: platformId, ours: (await emsp.acceptInvite(invite)).id };
  };
  beforeEach(connect);
  before(async () => {
    connect();
    for (const { party_id } of cpos) await connectTo(party_id);
  });

  test("the same eMSP connects to each CPO: a platform for each, on both sides", async () => {
    for (const party_id of ["ACM", "VLT"]) {
      const { theirs, ours } = ids[party_id] as { theirs: string; ours: string };
      assert.deepEqual((await registry.getPlatformById(theirs))?.identity, { country_code: "IN", party_id });
      assert.deepEqual([await rows(registry, theirs), await rows(emspRegistry, ours)], [["NL-EMS EMSP CONNECTED"], [`IN-${party_id} CPO CONNECTED`]]);
    }
  });

  test("the eMSP reads each CPO's objects by naming it, and no other's", async () => {
    seen.length = 0;
    const got: string[] = [];
    for (const party_id of ["ACM", "VLT"]) {
      const { data: items } = await readOf(emsp.party({ country_code: "IN", party_id, role: "CPO" }).locations.listLocations());
      got.push(...items.map((l) => `${l.party_id}/${l.id}`));
    }
    assert.deepEqual(got, ["ACM/A1", "ACM/A2", "VLT/V1"]);
    assert.deepEqual(seen, ["ACM by EMS", "VLT by EMS"]);
  });

  test("one connection asks for its own CPO: a request that names another is refused", async () => {
    const headers = { Authorization: await tokenOf(registry, ids.ACM?.theirs ?? ""), "OCPI-to-country-code": "IN", "OCPI-to-party-id": "VLT" };
    const res = await cms.fetch(new Request("https://cms.test/ocpi/2.2.1/locations", { headers }));
    assert.deepEqual(await statusesOf(res), [200, 2001]);
    assert.match(((await res.json()) as { status_message: string }).status_message, /IN-VLT/);
  });

  test("the CMS says which CPO an invite or a call is for: with several there is no default", async () => {
    await assert.rejects(cms.createInvite(), hasCode("missing_identity"));
    await assert.rejects(cms.acceptInvite({ versionsUrl: "https://x.test/versions", token: "t" }), hasCode("missing_identity"));
    assert.throws(() => cms.party(emspThem), hasCode("missing_identity"));
    const asVolt = cms.party(emspThem, { identity: { country_code: "in", party_id: "vlt" } });
    await assert.rejects(asVolt.locations.putLocation(location("V1", { party_id: CiString.of("VLT") })), hasCode("no_endpoint"));
    const nobody = cms.party(emspThem, { identity: { country_code: "IN", party_id: "NOT" } });
    await assert.rejects(nobody.locations.putLocation(location("N1", { party_id: CiString.of("NOT") })), hasCode("unknown_identity"));
  });

  test("a CPO added to the table can be connected at once, without a new server", async () => {
    cpos.push(identity("IN", "ZAP", "Zap", "CPO"));
    db.ZAP = [location("Z1", { party_id: CiString.of("ZAP") })];
    await connectTo("ZAP");
    const { data: items } = await readOf(emsp.party({ country_code: "IN", party_id: "ZAP", role: "CPO" }).locations.listLocations());
    assert.deepEqual(
      items.map((l) => l.id),
      ["Z1"],
    );
  });
});

describe("a company with several identities", () => {
  const business_details = { name: "Example Company", website: "https://example.com" };
  const ours: Party[] = [
    { country_code: "NL", party_id: "OPR", role: "CPO", business_details },
    { country_code: "NL", party_id: "PRV", role: "EMSP", business_details },
    { country_code: "NL", party_id: "EXA", role: "CPO", business_details },
    { country_code: "NL", party_id: "EXA", role: "EMSP", business_details },
    { country_code: "NL", party_id: "NAV", role: "NSP", business_details },
  ];
  const platform = (id: string, party_id: string): Platform => ({
    id,
    identity: { country_code: "NL", party_id },
    hub: false,
    status: "REGISTERED",
    incomingToken: id,
    outgoingToken: "t",
    version: "2.2.1",
    endpoints: [],
    last_updated: "2026-10-26T10:00:00Z",
  });
  const registry = memoryPlatformRegistry([
    platform("sees-cpo", "OPR"),
    platform("sees-emsp", "PRV"),
    platform("sees-both", "EXA"),
    platform("sees-nsp", "NAV"),
  ]);
  const server = ocpi({
    baseUrl: "https://exa.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: () => ours,
    registry,
    handlers: { locations: { sender: locationsSender }, commands: { sender: { postCommandResult: unused } } },
  });
  const get = async (id: string, path: string) =>
    server.fetch(new Request(`https://exa.test/ocpi/2.2.1${path}`, { headers: { Authorization: await tokenOf(registry, id) } }));
  const details = async (id: string) =>
    ((await (await get(id, "")).json()) as { data: { endpoints: { identifier: string; role: string; url: string }[] } }).data.endpoints
      .filter((e) => e.identifier !== "hubclientinfo")
      .map((e) => `${e.identifier} ${e.role} ${e.url}`);
  // OCPI: "If there is only one Credentials endpoint, it is advised to use SENDER".
  const credentials = "credentials SENDER https://exa.test/ocpi/2.2.1/credentials";
  const locations = "locations SENDER https://exa.test/ocpi/2.2.1/locations";
  const commands = "commands SENDER https://exa.test/ocpi/2.2.1/commands";

  test("each platform's version details list only the modules of the identity it is connected to", async () => {
    assert.deepEqual(await details("sees-cpo"), [credentials, locations]);
    assert.deepEqual(await details("sees-emsp"), [credentials, commands]);
    assert.deepEqual(await details("sees-both"), [credentials, locations, commands]);
    assert.equal((await get("sees-emsp", "/locations")).status, 404);
  });

  test("an invited platform's version details list the modules of the identity its invite is for", async () => {
    const { platformId } = await server.createInvite({ identity: { country_code: "NL", party_id: "OPR" } });
    assert.deepEqual(await details(platformId), [credentials, locations]);
  });

  test("versions and credentials answer whatever the identity's role, an NSP's too", async () => {
    assert.deepEqual(await details("sees-nsp"), [credentials]);
    assert.deepEqual(await statusesOf(get("sees-nsp", "/credentials")), [200, 1000]);
  });

  test("a platform's credentials object carries its identity as OCPI's roles, one for each, with the business details", async () => {
    const body = (await (await get("sees-both", "/credentials")).json()) as { data: { url: string; roles: unknown[] } };
    assert.equal(body.data.url, "https://exa.test/ocpi/versions");
    assert.deepEqual(
      body.data.roles,
      ["CPO", "EMSP"].map((role) => ({ role, country_code: "NL", party_id: "EXA", business_details })),
    );
  });

  test("a function's identities are read for each request: a change counts at once, and updateCredentials tells the platform", async () => {
    const emspRegistry = memoryPlatformRegistry();
    const emsp = ocpi({ baseUrl: "https://emsp.test/ocpi", ocpiVersion: "2.2.1", identities: [emspUs], registry: emspRegistry });
    network((req) => (new URL(req.url).host === "exa.test" ? server : emsp).fetch(req));
    const now = (...roles: Role[]) => {
      ours.splice(5, ours.length, ...roles.map((role): Party => ({ country_code: "NL", party_id: "CHG", role, business_details })));
    };
    now("CPO");
    const { platformId, ...invite } = await server.createInvite({ identity: { country_code: "NL", party_id: "CHG" } });
    const { id } = await emsp.acceptInvite(invite);
    assert.deepEqual(await rows(emspRegistry, id), ["NL-CHG CPO CONNECTED"]);
    now("CPO", "EMSP");
    assert.ok((await details(platformId)).includes(commands));
    await server.updateCredentials(platformId);
    assert.deepEqual(await rows(emspRegistry, id), ["NL-CHG CPO CONNECTED", "NL-CHG EMSP CONNECTED"]);
    // A party no longer announced stays, SUSPENDED. This time the platform asks: its PUT is answered with ours as they are then.
    now("EMSP");
    await emsp.updateCredentials(id);
    assert.deepEqual(await rows(emspRegistry, id), ["NL-CHG CPO SUSPENDED", "NL-CHG EMSP CONNECTED"]);
    await assert.rejects(emsp.party({ country_code: "NL", party_id: "CHG", role: "CPO" }).locations.listLocations(), hasCode("unknown_party"));
  });

  test("a response_url reaches the commands sender, whatever the identity", () => {
    assert.equal(server.responseUrl("commands", "cmd-1"), "https://exa.test/ocpi/2.2.1/commands/cmd-1");
    assert.throws(() => server.responseUrl("chargingprofiles", "p-1"), hasCode("no_endpoint"));
  });
});

describe("the identities we announce", () => {
  const exa = identity("NL", "EXA", "Example Operator", "CPO");
  const config = { baseUrl: "https://exa.test/ocpi", ocpiVersion: "2.2.1" } as const;
  const making = (identities: unknown, registry = memoryPlatformRegistry()) => ocpi({ ...config, identities, registry } as Setup<"2.2.1">);

  test("codes may be written in lower case, and a list changed afterwards changes nothing", async () => {
    const given = [{ ...exa, country_code: "nl", party_id: "exa" }];
    const registry = memoryPlatformRegistry();
    const server = making(given, registry);
    given.length = 0;
    const { platformId } = await server.createInvite();
    assert.deepEqual((await registry.getPlatformById(platformId))?.identity, { country_code: "NL", party_id: "EXA" });
  });

  test("what a function gives is checked when it is asked, and a request it fails for is answered as our error", async () => {
    // A hub in another role too.
    const both = () => [exa, { ...exa, role: "HUB" }];
    await assert.rejects(making(both).createInvite({ identity: exa }), hasCode("invalid_identities"));
    const headers = { Authorization: auth("from-x") };
    for (const identities of [both, () => Promise.reject(new Error("database down"))]) {
      const server = making(identities, connected("x", exa, [emspThem]));
      const res = await server.fetch(new Request("https://exa.test/ocpi/2.2.1", { headers }));
      assert.deepEqual(await statusesOf(res), [200, 3000]);
      assert.ok(!(await res.text()).includes("database down"));
      assert.ok(written.error.length > 0);
    }
    // A function that gives none has none of yours: the platform is refused as one that is not registered, as it is when its company is gone.
    const none = making(() => undefined, connected("x", exa, [emspThem]));
    assert.deepEqual(await statusesOf(none.fetch(new Request("https://exa.test/ocpi/2.2.1", { headers }))), [401, 2000]);
  });

  test("a function that gives no list, or things that are no identity in it, has none of yours", async () => {
    for (const given of [undefined, null, exa, [], [null, "NL-EXA"]]) {
      await assert.rejects(making(() => given).createInvite({ identity: exa }), hasCode("unknown_identity"), JSON.stringify(given));
    }
    assert.ok((await making(() => [null, exa]).createInvite({ identity: exa })).token);
    // One party twice, in the same role, is a mistake; the same codes in two roles are one company.
    await assert.rejects(making(() => [exa, exa]).createInvite({ identity: exa }), /NL-EXA CPO is listed twice/);
    assert.ok((await making(() => [exa, { ...exa, role: "EMSP" }]).createInvite({ identity: exa })).token);
  });

  test("what a function gives may be a database's row or an instance of a class", async () => {
    class Company {
      country_code = exa.country_code;
      party_id = exa.party_id;
      role = exa.role;
      business_details = exa.business_details;
    }
    for (const given of [new Company(), Object.assign(Object.create(null) as Party, exa)]) {
      const server = making(() => [given]);
      assert.ok((await server.createInvite({ identity: exa })).token);
    }
  });

  test("an invite without its two parts is refused, by name", async () => {
    network(() => assert.fail("nothing is sent"));
    // httpsOnly: false lets any URL be called, so it is not what stops a versions URL that is not one.
    const server = ocpi({ ...config, identities: [exa], registry: memoryPlatformRegistry(), httpsOnly: false });
    for (const wrong of [
      undefined,
      { versions_url: "https://cpo.test/versions", token: "t" },
      { versionsUrl: "https://cpo.test/versions" },
      { versionsUrl: "", token: "t" },
      { versionsUrl: "cpo.test/versions", token: "t" },
      { versionsUrl: "http://[", token: "t" },
    ]) {
      await assert.rejects(server.acceptInvite(wrong as never), (err: unknown) => hasCode("invalid_param")(err) && /versionsUrl, token/.test(err.message));
    }
  });

  test("an identity the configuration does not have stops a handshake before anything is sent or kept", async () => {
    network(() => assert.fail("nothing is sent"));
    for (const identities of [[exa], () => [exa], () => []]) {
      const registry = testRegistry();
      const server = making(identities, registry);
      const invite = { versionsUrl: "https://cpo.test/versions", token: "t" };
      await assert.rejects(server.acceptInvite(invite, { identity: { country_code: "NL", party_id: "OTH" } }), hasCode("unknown_identity"));
      assert.deepEqual(await registry.listPlatforms(), []);
    }
  });

  test("an identity option that is not { country_code, party_id } is refused by name, and nothing is sent or saved", async () => {
    network(() => assert.fail("nothing is sent"));
    const registry = testRegistry();
    const server = making([exa], registry);
    const invite = { versionsUrl: "https://cpo.test/versions", token: "t" };
    for (const identity of [{ country_code: "NL" }, { country_code: "NL", party_id: "" }, { country_code: "NL", party_id: 7 }, "NL-EXA", null]) {
      const options = { identity: identity as never };
      await assert.rejects(server.createInvite(options), (err: unknown) => hasCode("invalid_param")(err) && /an identity is named by/.test(err.message));
      await assert.rejects(
        server.acceptInvite(invite, options),
        (err: unknown) => hasCode("invalid_param")(err) && /an identity is named by/.test(err.message),
      );
    }
    assert.deepEqual(await registry.listPlatforms(), []);
    // No options, or null, mean none: the one company you have.
    assert.equal((await server.createInvite(null as never)).platformId.length > 0, true);
  });
});

describe("tokens only for registration", () => {
  // The handshake is the same in both versions, but for what each version's objects and URLs hold.
  for (const version of ["2.2.1", "2.3.0"] as const) {
    describe(`OCPI ${version}`, () => {
      test("an invited platform is PENDING, with its name, the identity it is for, the invite's token and no parties yet", async () => {
        const registry = memoryPlatformRegistry();
        const server = ocpi({ baseUrl: "https://cpo.test/ocpi", ocpiVersion: version, identities: [cpoUs], registry });
        const { platformId: id, token, versionsUrl } = await server.createInvite({ name: "An eMSP" });
        assert.equal(versionsUrl, "https://cpo.test/ocpi/versions");
        const { last_updated, ...kept } = (await registry.getPlatformById(id)) ?? {};
        const forUs = { country_code: "IN", party_id: "CPO" };
        assert.deepEqual(kept, { id, name: "An eMSP", identity: forUs, hub: false, status: "PENDING", incomingToken: token, endpoints: [] });
        assert.ok(Math.abs(Date.now() - Date.parse(last_updated ?? "")) < 5_000, last_updated);
        assert.deepEqual(await registry.listParties(id), []);
      });

      test("an invite's token reads versions and posts credentials, nothing else", async () => {
        const registry = memoryPlatformRegistry();
        const server = ocpi({
          baseUrl: "https://cpo.test/ocpi",
          ocpiVersion: version,
          identities: [cpoUs],
          registry,
          handlers: { locations: { sender: locationsSender } },
        });
        const { token } = await server.createInvite();
        const call = (method: string, path: string) =>
          server.fetch(new Request(`https://cpo.test/ocpi${path}`, { method, headers: { Authorization: auth(token) } }));
        assert.deepEqual(await statusesOf(call("GET", "/versions")), [200, 1000]);
        assert.deepEqual(await statusesOf(call("GET", `/${version}`)), [200, 1000]);
        for (const [method, path, status, message] of [
          ["GET", `/${version}/locations`, 401, /only for registration/],
          ["GET", `/${version}/credentials`, 401, /only for registration/],
          // OCPI: updating or deleting credentials answers 405 while the client is not registered.
          ["PUT", `/${version}/credentials`, 405, /Not registered/],
          ["DELETE", `/${version}/credentials`, 405, /Not registered/],
        ] as const) {
          const res = await call(method, path);
          assert.equal(res.status, status, `${method} ${path}`);
          assert.match(((await res.json()) as { status_message: string }).status_message, message);
        }
      });

      test("a platform that registers is told what is wrong with its API: 3001, 3002 or 3003", async () => {
        const registry = memoryPlatformRegistry();
        const server = ocpi({
          baseUrl: "https://cpo.test/ocpi",
          ocpiVersion: version,
          identities: [cpoUs],
          registry,
          retry: { delayMs: 0 },
        });
        const events: unknown[] = [];
        const { token, platformId } = await server.createInvite();
        server.on("*", ({ time: _time, ...event }) => {
          if (/^(platform|handshake)\./.test(event.type)) events.push(event);
        });
        const post = () =>
          server.fetch(
            new Request(`https://cpo.test/ocpi/${version}/credentials`, {
              method: "POST",
              headers: { Authorization: auth(token) },
              body: JSON.stringify({ token: "theirs", url: "https://emsp.test/versions", roles: [emspRole] }),
            }),
          );
        const api = (versions: unknown, endpoints: unknown) =>
          network((req) => {
            const data = new URL(req.url).pathname === "/versions" ? versions : { version: `${version}`, endpoints };
            return envelope(data);
          });
        const offered = [{ version: `${version}`, url: `https://emsp.test/${version}` }];
        const locations = { identifier: "locations", role: "RECEIVER", url: "https://emsp.test/locations" };
        network(() => new Response("down", { status: 502 }));
        assert.deepEqual(await statusesOf(post()), [200, 3001]);
        api([{ version: "2.1.1", url: "https://emsp.test/2.1.1" }], []);
        const noVersion = await post();
        assert.deepEqual(await statusesOf(noVersion), [200, 3002]);
        assert.equal(((await noVersion.json()) as { status_message: string }).status_message, `No common version: this server speaks ${version}`);
        api(offered, [locations]);
        assert.deepEqual(await statusesOf(post()), [200, 3003]);
        // You are told more than the platform is: what its URL answered stays here.
        const failed = { type: "handshake.failed", platformId, version: `${version}` };
        assert.deepEqual(events.splice(0), [
          { ...failed, error: "emsp.test answered HTTP 502: the response is not an OCPI envelope" },
          { ...failed, error: `No common version: this server speaks ${version}, they offer 2.1.1` },
          { ...failed, error: `Your version details for ${version} list no credentials endpoint` },
        ]);
        assert.equal(written.warn.filter((w) => w.includes("a platform's credentials could not be used")).length, 3);
        assert.equal((await registry.getPlatformById(platformId))?.status, "PENDING");
        // The endpoint of Credentials may come without a role: it has none.
        api(offered, [locations, { identifier: "credentials", url: "https://emsp.test/credentials" }]);
        const res = await post();
        assert.deepEqual(await statusesOf(res), [200, 1000]);
        assert.deepEqual(events.splice(0), [{ type: "platform.registered", platformId, version: `${version}`, direction: "incoming" }]);
      });

      test("a credentials URL that is a valid URI but that nothing can call is answered 3001", async () => {
        for (const httpsOnly of [true, false]) {
          const server = ocpi({
            baseUrl: "https://cpo.test/ocpi",
            ocpiVersion: version,
            identities: [cpoUs],
            registry: memoryPlatformRegistry(),
            retry: { delayMs: 0 },
            httpsOnly,
          });
          const failures: string[] = [];
          server.on("handshake.failed", (e) => void failures.push(e.error));
          const { token } = await server.createInvite();
          network(() => new Response("never asked", { status: 500 }));
          for (const url of ["https://", "https://emsp.test:99999/versions"]) {
            const answer = server.fetch(
              new Request(`https://cpo.test/ocpi/${version}/credentials`, {
                method: "POST",
                headers: { Authorization: auth(token) },
                body: JSON.stringify({ token: "theirs", url, roles: [emspRole] }),
              }),
            );
            assert.deepEqual(await statusesOf(answer), [200, 3001], `${url}, httpsOnly ${httpsOnly}`);
          }
          assert.equal(failures.length, 2);
        }
      });

      test("an invite's token registers once: of two POSTs that overlap, the one the platform still waits for is kept", async () => {
        const registry = memoryPlatformRegistry();
        // The platform's API: its first versions answer is slow (a cold start), the next ones are not.
        let release = (): void => undefined;
        const slow = new Promise<void>((resolve) => {
          release = resolve;
        });
        let versionReads = 0;
        network(async (req) => {
          if (new URL(req.url).pathname === "/versions") {
            if (versionReads++ === 0) await slow;
            return envelope([{ version: `${version}`, url: `https://emsp.test/${version}` }]);
          }
          return envelope({
            version: `${version}`,
            endpoints: [{ identifier: "credentials", role: "SENDER", url: `https://emsp.test/${version}/credentials` }],
          });
        });
        const server = ocpi({ baseUrl: "https://cpo.test/ocpi", ocpiVersion: version, identities: [cpoUs], registry });
        const events: string[] = [];
        server.on("platform.registered", (e) => void events.push(e.type));
        server.on("handshake.failed", (e) => void events.push(`${e.type} ${e.platformId === platformId} ${e.version}: ${e.error}`));
        const { token, platformId } = await server.createInvite();
        const post = () =>
          server.fetch(
            new Request(`https://cpo.test/ocpi/${version}/credentials`, {
              method: "POST",
              headers: { Authorization: auth(token) },
              body: JSON.stringify({ token: "tok-b", url: "https://emsp.test/versions", roles: [emspRole] }),
            }),
          );
        // The platform gives up on its first POST, which still waits for its versions, and posts again.
        const first = post();
        const second = await post();
        release();
        const abandoned = await first;
        assert.deepEqual(await statusesOf(second), [200, 1000]);
        assert.deepEqual(await statusesOf(abandoned), [200, 2000]);
        // What we keep is the token the platform received.
        const answered = ((await second.json()) as { data: { token: string } }).data.token;
        assert.equal((await registry.getPlatformById(platformId))?.incomingToken, answered);
        assert.deepEqual(events, ["platform.registered", `handshake.failed true ${version}: a later credentials request replaced this one`]);
        // The invite's token is used up.
        assert.equal((await post()).status, 401);
      });

      test("while our registration is in flight, our new token is only for registration; then it is not", async () => {
        const registry = testRegistry();
        let server: Ocpi;
        const during: number[] = [];
        // The platform: answers its versions and, on our POST, calls us back with the token we sent.
        network(async (req) => {
          const path = new URL(req.url).pathname;
          if (path === "/versions") return envelope([{ version: `${version}`, url: `https://cpo.test/${version}` }]);
          if (path === `/${version}`)
            return envelope({ version: `${version}`, endpoints: [{ identifier: "credentials", role: "SENDER", url: "https://cpo.test/credentials" }] });
          const ours = ((await req.json()) as { token: string }).token;
          const headers = { Authorization: auth(ours) };
          during.push((await server.fetch(new Request("https://emsp.test/ocpi/versions", { headers }))).status);
          during.push((await server.fetch(new Request(`https://emsp.test/ocpi/${version}/commands/x`, { method: "POST", headers }))).status);
          assert.deepEqual(
            (await registry.listPlatforms()).map((p) => p.status),
            ["PENDING"],
          );
          return envelope({ token: "theirs", url: "https://cpo.test/versions", roles: [cpoRole] });
        });
        server = ocpi({
          baseUrl: "https://emsp.test/ocpi",
          ocpiVersion: version,
          identities: [emspUs],
          registry,
          handlers: { commands: { sender: { postCommandResult: unused } } },
        });
        const platform = await server.acceptInvite({ versionsUrl: "https://cpo.test/versions", token: "token-a" });
        assert.deepEqual(during, [200, 401]);
        assert.equal(platform.status, "REGISTERED");
        assert.equal((await registry.getPlatformById(platform.id))?.outgoingToken, "theirs");
      });
    });
  }
});

describe("bodies OCPI makes optional or lets vary", () => {
  const registry = connected("cpo", emspUs, [cpoThem]);
  const received: unknown[] = [];
  const token = {
    country_code: "NL",
    party_id: "EMS",
    uid: "0102AB",
    type: "RFID",
    contract_id: "NL-EMS-C1",
    issuer: "Example eMSP",
    valid: true,
    whitelist: "ALWAYS",
    last_updated: "2026-10-26T10:00:00Z",
  } as v221.Token;
  const server = ocpi({
    baseUrl: "https://emsp.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: [emspUs],
    registry,
    handlers: {
      tokens: {
        sender: {
          listTokens: unused,
          authorizeToken(_req, locations) {
            received.push(locations);
            return { allowed: "ALLOWED", token };
          },
        },
      },
      chargingprofiles: {
        sender: {
          postChargingProfileResult(req, result) {
            received.push({ result, issues: req.issues, ref: req.params.ref });
          },
          putActiveChargingProfile: unused,
        },
      },
    },
  });
  const headers = { Authorization: auth("from-cpo") };

  test("an authorization request may come without a body", async () => {
    received.length = 0;
    const res = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1/tokens/0102AB/authorize", { method: "POST", headers }));
    assert.deepEqual(await statusesOf(res), [200, 1000]);
    assert.deepEqual(received, [undefined]);
  });

  test("a charging profile result is checked and read as the object it is", async () => {
    received.length = 0;
    const body =
      '{"result":"ACCEPTED","profile":{"start_date_time":"2026-10-26T10:00:00Z","charging_profile":{"charging_rate_unit":"W","charging_profile_period":[{"start_period":0,"limit":11000.5}]}},"extra":1}';
    const res = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1/chargingprofiles/response/p-1", { method: "POST", headers, body }));
    assert.deepEqual(await statusesOf(res), [200, 1000]);
    const [got] = received as {
      result: { profile: { charging_profile: { charging_profile_period: { limit: unknown }[] } } };
      issues: { path: string; rule: string }[];
      ref: string;
    }[];
    assert.ok(got?.result.profile.charging_profile.charging_profile_period[0]?.limit instanceof Decimal);
    assert.equal(String(got?.result.profile.charging_profile.charging_profile_period[0]?.limit), "11000.5");
    assert.deepEqual(got?.issues, []);
    assert.equal(got?.ref, "p-1");
  });

  test("a result posted without a ref has none: the handler's params leave it out", async () => {
    received.length = 0;
    for (const path of ["/chargingprofiles/response", "/chargingprofiles/response/"]) {
      const res = await server.fetch(new Request(`https://emsp.test/ocpi/2.2.1${path}`, { method: "POST", headers, body: '{"result":"ACCEPTED"}' }));
      assert.deepEqual(await statusesOf(res), [200, 1000]);
    }
    assert.deepEqual(
      (received as { ref?: string }[]).map((r) => r.ref),
      [undefined, undefined],
    );
  });
});
