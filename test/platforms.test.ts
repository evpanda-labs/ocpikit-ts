// Platforms and their parties, as the registry keeps them: for one identity of
// ours a party is on one platform, nothing is deleted, and a hub is known by
// its credentials, its parties by those and its Hub Client Info.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import type { Endpoint, OcpiEvent, Party, Platform, PlatformRegistry, Role, v221 } from "../src/index.ts";
import { PlatformError } from "../src/index.ts";
import type { Ocpi, Setup, TestRegistry } from "./stand-ins.ts";
import { auth, connected, envelope, hasCode, network, ocpi, onEvery, readOf, rows, standIns, statusesOf, testRegistry, unused, written } from "./stand-ins.ts";

standIns();

const identity = (country_code: string, party_id: string, role: Role): Party => ({
  country_code,
  party_id,
  role,
  business_details: { name: party_id },
});
/** A party as credentials name it. */
const party = (role: string, country_code: string, party_id: string) => ({ role, country_code, party_id, business_details: { name: party_id } });
const emspEms = identity("NL", "EMS", "EMSP");
const cpoAcme = identity("IN", "ACM", "CPO");
const acme: Party = { country_code: "IN", party_id: "ACM", role: "CPO" };
const volt: Party = { country_code: "IN", party_id: "VLT", role: "CPO" };
/** The Authorization header of a token, as a platform sends it. */
const authorized = (token: string | undefined) => ({ Authorization: auth(token ?? "") });
const eventsOf = (server: Ocpi): OcpiEvent[] => {
  const events: OcpiEvent[] = [];
  onEvery(server, (e) => void events.push(e));
  return events;
};

/** Servers that reach each other by host: emsp.test, a.test, b.test. */
const servers = new Map<string, Ocpi>();
const serverAt = (host: string, identities: Party[], registry = testRegistry(), config: Partial<Setup> = {}) => {
  const setup = { baseUrl: `https://${host}/ocpi`, ocpiVersion: "2.2.1", identities, registry, retry: { attempts: 1, delayMs: 0 }, ...config };
  const server = ocpi(setup as Setup<"2.2.1">);
  servers.set(host, server);
  return { server, registry };
};
beforeEach(() => {
  servers.clear();
  network((req) => servers.get(new URL(req.url).host)?.fetch(req) ?? new Response("nobody here", { status: 502 }));
});

describe("the memory registry", () => {
  test("finds a platform by id, by the token it sends, and by a party for one of our identities", async () => {
    const registry = connected("a", emspEms, [acme, volt]);
    const a = (await registry.getPlatformById("a")) as Platform;
    await registry.savePlatform({ ...a, id: "b", incomingToken: "from-b", identity: { country_code: "NL", party_id: "TWO" } });
    await registry.saveParties("b", [{ ...acme, status: "CONNECTED", last_updated: a.last_updated }]);
    assert.equal((await registry.getPlatformByToken("from-b"))?.id, "b");
    assert.equal(await registry.getPlatformByToken("to-a"), undefined);
    const found = async (p: Party, party_id: string) => (await registry.getPlatformByParty(p, { country_code: "NL", party_id }))?.id;
    // One party, on a platform for each identity of ours it is connected to.
    assert.deepEqual([await found(acme, "EMS"), await found(acme, "TWO")], ["a", "b"]);
    assert.deepEqual([await found({ ...acme, role: "EMSP" }, "EMS"), await found(volt, "TWO"), await found(acme, "NOT")], [undefined, undefined, undefined]);
  });

  test("does not find a platform by a party that ended there, nor one that is SUSPENDED", async () => {
    const registry = connected("a", emspEms, [acme, volt]);
    const [row] = (await registry.listParties("a")).filter((p) => p.party_id === "ACM") as [Party];
    await registry.saveParties("a", [{ ...row, status: "SUSPENDED" }]);
    assert.equal(await registry.getPlatformByParty(acme, emspEms), undefined);
    assert.equal((await registry.getPlatformByParty(volt, emspEms))?.id, "a");
    await registry.savePlatform({ ...((await registry.getPlatformById("a")) as Platform), status: "SUSPENDED" });
    assert.equal(await registry.getPlatformByParty(volt, emspEms), undefined);
  });

  test("gives copies, as a database does: changing one changes nothing in the registry", async () => {
    const registry = connected("a", emspEms, [acme], { endpoints: [{ identifier: "locations", role: "SENDER", url: "https://a.test/locations" }] });
    for (const platform of [await registry.getPlatformById("a"), await registry.getPlatformByToken("from-a"), ...(await registry.listPlatforms())]) {
      platform?.endpoints.splice(0);
    }
    for (const row of await registry.listParties("a")) row.status = "SUSPENDED";
    assert.equal((await registry.getPlatformById("a"))?.endpoints.length, 1);
    assert.deepEqual(await rows(registry, "a"), ["IN-ACM CPO CONNECTED"]);
  });
});

describe("a party is on one platform for an identity", () => {
  test("a platform that registers with a party another platform has is refused, and may register once that one ended", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms], connected("acme-old", emspEms, [acme]));
    const events = eventsOf(server);
    const { platformId, ...invite } = await server.createInvite();
    const theirs = serverAt("a.test", [cpoAcme]);
    await assert.rejects(theirs.server.acceptInvite(invite), (err: Error) => {
      // The platform learns that it is refused, not which other platform has the party.
      return /IN-ACM CPO is already connected another way/.test(err.message) && !err.message.includes("acme-old");
    });
    const error = "IN-ACM CPO is already on platform acme-old: unregister that one first";
    assert.deepEqual(
      events.flatMap((e) => (e.type === "handshake.failed" ? [[e.platformId, e.version, e.error]] : [])),
      [[platformId, "2.2.1", error]],
    );
    assert.equal(written.warn.filter((w) => w.includes("a platform's credentials were refused")).length, 1);
    assert.deepEqual([await rows(registry, "acme-old"), await rows(registry, platformId)], [["IN-ACM CPO CONNECTED"], []]);
    assert.equal((await registry.getPlatformById(platformId))?.status, "PENDING");

    // Unregistered, its party is free, and the same invite works.
    await server.unregister("acme-old");
    await theirs.server.acceptInvite(invite);
    assert.deepEqual([await rows(registry, "acme-old"), await rows(registry, platformId)], [["IN-ACM CPO SUSPENDED"], ["IN-ACM CPO CONNECTED"]]);
    assert.equal((await registry.getPlatformByParty(acme, emspEms))?.id, platformId);
  });

  test("so is one whose invite we accept: it is told, and what is left is a SUSPENDED platform", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms], connected("acme-old", emspEms, [acme]));
    const theirs = serverAt("a.test", [cpoAcme]);
    const { platformId, ...invite } = await theirs.server.createInvite();
    await assert.rejects(server.acceptInvite(invite, { name: "Acme" }), (err: unknown) => {
      return hasCode("party_taken")(err) && /IN-ACM CPO is already on platform acme-old/.test(err.message);
    });
    const [left] = (await registry.listPlatforms()).filter((p) => p.id !== "acme-old") as [Platform];
    assert.deepEqual(
      [left.name, left.status, left.incomingToken, left.outgoingToken, await rows(registry, left.id)],
      ["Acme", "SUSPENDED", undefined, undefined, []],
    );
    assert.equal((await theirs.registry.getPlatformById(platformId))?.status, "SUSPENDED");

    await server.unregister("acme-old");
    const platform = await server.acceptInvite(await theirs.server.createInvite());
    assert.equal(platform.status, "REGISTERED");
    assert.deepEqual(await rows(registry, platform.id), ["IN-ACM CPO CONNECTED"]);
  });

  test("the role is part of what a party is: a company's CPO and its eMSP may be on two platforms, or both on one", async () => {
    const { server, registry } = serverAt("emsp.test", [identity("NL", "US0", "OTHER")]);
    const cpo = serverAt("a.test", [identity("NL", "EXA", "CPO")]);
    const emsp = serverAt("b.test", [identity("NL", "EXA", "EMSP")]);
    const one = await server.acceptInvite(await cpo.server.createInvite());
    const two = await server.acceptInvite(await emsp.server.createInvite());
    assert.deepEqual([await rows(registry, one.id), await rows(registry, two.id)], [["NL-EXA CPO CONNECTED"], ["NL-EXA EMSP CONNECTED"]]);

    const both = serverAt("emsp.test", [identity("NL", "US0", "OTHER")]);
    const exa = serverAt("a.test", [identity("NL", "EXA", "CPO"), identity("NL", "EXA", "EMSP")]);
    const { id } = await both.server.acceptInvite(await exa.server.createInvite());
    assert.deepEqual(await rows(both.registry, id), ["NL-EXA CPO CONNECTED", "NL-EXA EMSP CONNECTED"]);
  });

  test("another identity of ours may be connected to the same party: a platform each, and a call says which", async () => {
    const [one, two] = [identity("NL", "ONE", "EMSP"), identity("NL", "TWO", "EMSP")];
    const { server, registry } = serverAt("emsp.test", [one, two]);
    const theirs = serverAt("a.test", [cpoAcme], undefined, {
      handlers: { locations: { sender: { listLocations: () => ({ items: [], total: 0 }), getLocation: unused, getEvse: unused, getConnector: unused } } },
    });
    // Neither is the default, so each invite says who it is for.
    await assert.rejects(server.createInvite(), hasCode("missing_identity"));
    await assert.rejects(server.createInvite({ identity: { country_code: "NL", party_id: "NOT" } }), hasCode("unknown_identity"));
    const ids: string[] = [];
    for (const { country_code, party_id } of [one, two]) {
      const { platformId, ...invite } = await server.createInvite({ identity: { country_code, party_id } });
      await theirs.server.acceptInvite(invite);
      ids.push(platformId);
    }
    for (const id of ids) assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED"]);
    const from: (string | null)[] = [];
    const reached = globalThis.fetch;
    network((req) => {
      from.push(req.headers.get("OCPI-from-party-id"));
      return reached(req);
    });
    assert.throws(() => server.party(acme), hasCode("missing_identity"));
    for (const ours of [one, two]) await readOf(server.party(acme, { identity: ours }).locations.listLocations());
    assert.deepEqual(from, ["ONE", "TWO"]);
  });

  test("an update we ask for keeps the platform and leaves out only the party another platform has", async () => {
    let ours = [cpoAcme];
    const theirs = serverAt("a.test", [], undefined, { identities: () => ours });
    const us = identity("NL", "US0", "OTHER");
    const { server, registry } = serverAt("emsp.test", [us], connected("other", us, [{ ...acme, role: "EMSP" }]));
    const { platformId, ...invite } = await theirs.server.createInvite({ identity: cpoAcme });
    const { id } = await server.acceptInvite(invite);
    ours = [cpoAcme, identity("IN", "ACM", "EMSP")];
    const events = eventsOf(server);
    // Both sides have new tokens by now, so refusing would cut the platform off.
    assert.equal((await server.updateCredentials(id)).status, "REGISTERED");
    assert.deepEqual([await rows(registry, id), await rows(registry, "other")], [["IN-ACM CPO CONNECTED"], ["IN-ACM EMSP CONNECTED"]]);
    assert.deepEqual(
      events.flatMap((e) => (e.type === "party.refused" ? [[e.platformId, e.party?.party_id, e.role, e.heldBy]] : [])),
      [[id, "ACM", "EMSP", "other"]],
    );
    // An update the platform asks for is refused, and the tokens stay as they were.
    await assert.rejects(theirs.server.updateCredentials(platformId), /IN-ACM EMSP is already connected another way/);
    const kept = await theirs.registry.getPlatformById(platformId);
    assert.equal((await registry.getPlatformById(id))?.incomingToken, kept?.outgoingToken);
  });
});

test("a role that no handler serves is said once for a list, and at each announcement for a function's identities, which may have changed", async () => {
  const theirs = serverAt("a.test", [cpoAcme]);
  const reached = globalThis.fetch;
  network((req) => {
    // Only what has a body names a type for it.
    assert.equal(req.headers.get("Content-Type"), ["POST", "PUT"].includes(req.method) ? "application/json" : null);
    return reached(req);
  });
  // Every warning counts: an exchange where all is well has no other.
  written.warn.length = 0;
  const said = () => {
    const lines = written.warn.splice(0);
    assert.ok(
      lines.every((w) => w === "ocpikit: no handler serves the EMSP role of NL-EMS"),
      lines.join("; "),
    );
    return lines.length;
  };
  for (const [identities, first] of [
    [[emspEms], 1],
    [() => [emspEms], 0],
  ] as const) {
    const { server } = serverAt("emsp.test", [], undefined, { identities: identities as Setup["identities"] });
    assert.equal(said(), first);
    const { id } = await server.acceptInvite(await theirs.server.createInvite(), { identity: emspEms });
    assert.equal(said(), 1 - first);
    await server.updateCredentials(id);
    assert.equal(said(), 1 - first);
    await server.unregister(id);
  }
});

test("an update started while a request is answered is part of it: its calls carry the request's correlation id", async () => {
  const theirs = serverAt("a.test", [cpoAcme]);
  let renew = async () => {};
  const postCdr = async () => void (await renew());
  const { server } = serverAt("emsp.test", [emspEms], undefined, {
    blockInvalidRequests: false,
    handlers: { cdrs: { receiver: { postCdr, getCdr: unused } } } as never,
  });
  const { platformId, ...invite } = await theirs.server.createInvite();
  const { id } = await server.acceptInvite(invite);
  const token = (await theirs.registry.getPlatformById(platformId))?.outgoingToken;
  renew = async () => void (await server.updateCredentials(id));
  const reached = globalThis.fetch;
  const ids = new Set<string | null>();
  network((req) => {
    ids.add(req.headers.get("X-Correlation-ID"));
    return reached(req);
  });
  const body = JSON.stringify({ country_code: "IN", party_id: "ACM", id: "CDR1" });
  const headers = { ...authorized(token), "X-Correlation-ID": "one-flow" };
  assert.deepEqual(await statusesOf(server.fetch(new Request("https://emsp.test/ocpi/2.2.1/cdrs", { method: "POST", headers, body }))), [200, 1000]);
  assert.deepEqual([...ids], ["one-flow"]);
});

describe("nothing is deleted", () => {
  test("a platform either side ends is SUSPENDED without its tokens, with its parties, and a new invite makes a new platform", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const theirs = serverAt("a.test", [cpoAcme]);
    const { platformId, ...invite } = await theirs.server.createInvite();
    const { id } = await server.acceptInvite(invite);
    const before = (await registry.getPlatformById(id)) as Platform;

    await server.unregister(id);
    for (const [side, ended, their] of [
      [registry, id, "IN-ACM CPO"],
      [theirs.registry, platformId, "NL-EMS EMSP"],
    ] as const) {
      const platform = (await side.getPlatformById(ended)) as Platform;
      assert.deepEqual([platform.status, platform.incomingToken, platform.outgoingToken], ["SUSPENDED", undefined, undefined]);
      assert.ok(platform.versionsUrl && platform.version && platform.endpoints.length > 0);
      assert.deepEqual(await rows(side, ended), [`${their} SUSPENDED`]);
    }
    const res = await server.fetch(new Request("https://emsp.test/ocpi/versions", { headers: authorized(before.incomingToken) }));
    assert.equal(res.status, 401);
    await assert.rejects(server.party(acme).locations.getLocation({ location_id: "L" }), hasCode("unknown_party"));
    await assert.rejects(theirs.server.party({ country_code: "NL", party_id: "EMS", role: "EMSP" }).tokens.listTokens(), hasCode("unknown_party"));
    for (const again of [server.updateCredentials(id), server.unregister(id)]) await assert.rejects(again, hasCode("not_registered"));

    const invited = await server.createInvite();
    await theirs.server.acceptInvite(invited);
    assert.notEqual(invited.platformId, id);
    assert.deepEqual([await rows(registry, id), await rows(registry, invited.platformId)], [["IN-ACM CPO SUSPENDED"], ["IN-ACM CPO CONNECTED"]]);
  });

  test("a platform saved as SUSPENDED by hand is refused, tokens or not", async () => {
    const { server } = serverAt("emsp.test", [emspEms], connected("acme", emspEms, [acme], { status: "SUSPENDED" }));
    assert.equal((await server.fetch(new Request("https://emsp.test/ocpi/versions", { headers: authorized("from-acme") }))).status, 401);
    await assert.rejects(server.party(acme).locations.getLocation({ location_id: "L" }), hasCode("unknown_party"));
  });

  test("a party its platform no longer lists may do nothing: not write, not be named, not be called", async () => {
    const endpoints: Endpoint[] = [{ identifier: "locations", role: "SENDER", url: "https://acme.test/ocpi/locations" }];
    const registry = connected("acme", emspEms, [acme, volt], { endpoints });
    await registry.saveParties("acme", [{ ...volt, status: "SUSPENDED", last_updated: "2026-10-26T10:00:00Z" }]);
    const cdrs = { postCdr: () => undefined, getCdr: unused };
    const { server } = serverAt("emsp.test", [emspEms], registry, { blockInvalidRequests: false, handlers: { cdrs: { receiver: cdrs } } as never });
    const post = async (party_id: string, headers: Record<string, string> = {}) => {
      const body = JSON.stringify({ country_code: "IN", party_id, id: "CDR1" });
      const res = await server.fetch(
        new Request("https://emsp.test/ocpi/2.2.1/cdrs", { method: "POST", headers: { ...authorized("from-acme"), ...headers }, body }),
      );
      return [...(await statusesOf(res)), res.headers.get("OCPI-to-party-id")];
    };
    // The only party left is who a request without routing headers is from.
    assert.deepEqual(await post("ACM"), [200, 1000, "ACM"]);
    assert.deepEqual(await post("VLT"), [200, 2001, "ACM"]);
    assert.deepEqual(await post("ACM", { "OCPI-from-country-code": "IN", "OCPI-from-party-id": "VLT" }), [200, 2001, null]);
    await assert.rejects(server.party(volt).locations.getLocation({ location_id: "L" }), hasCode("unknown_party"));
    await assert.rejects(server.party(acme).locations.listLocations({}, { toParty: volt }), hasCode("foreign_party"));
  });

  test("an acceptance that fails before the platform was sent our credentials keeps nothing", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const invite = { versionsUrl: "https://a.test/ocpi/versions", token: "their-token" };
    // Nobody answers there, and then somebody who does not know the token.
    await assert.rejects(server.acceptInvite(invite));
    serverAt("a.test", [cpoAcme]);
    await assert.rejects(server.acceptInvite(invite));
    assert.deepEqual(await registry.listPlatforms(), []);
  });

  test("nor does one that stops at a credentials URL we do not call", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms], testRegistry(), { httpsOnly: true });
    const sent: string[] = [];
    network((req) => {
      sent.push(req.method);
      if (req.url.endsWith("/versions")) return envelope([{ version: "2.2.1", url: "https://a.test/2.2.1" }]);
      return envelope({ version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: "http://a.test/credentials" }] });
    });
    await assert.rejects(server.acceptInvite({ versionsUrl: "https://a.test/versions", token: "their-token" }), hasCode("unsafe_url"));
    assert.deepEqual([sent, await registry.listPlatforms()], [["GET", "GET"], []]);
  });

  test("nor does one whose version details list no credentials endpoint", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const sent: string[] = [];
    network((req) => {
      sent.push(`${req.method} ${req.headers.get("Content-Type")}`);
      if (req.url.endsWith("/versions")) return envelope([{ version: "2.2.1", url: "https://a.test/2.2.1" }]);
      return envelope({ version: "2.2.1", endpoints: [{ identifier: "locations", role: "SENDER", url: "https://a.test/locations" }] });
    });
    await assert.rejects(server.acceptInvite({ versionsUrl: "https://a.test/versions", token: "their-token" }), {
      code: "no_endpoint",
      message: /lists no credentials endpoint for OCPI 2\.2\.1$/,
    });
    // A request without a body names no type for one.
    assert.deepEqual([sent, await registry.listPlatforms()], [["GET null", "GET null"], []]);
  });

  test("one that fails after that is kept, SUSPENDED and without tokens, and touches no other platform", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const theirs = serverAt("a.test", [cpoAcme]);
    const ours = await server.createInvite({ name: "Ours" });
    // Its answer to our credentials cannot be used.
    const reached = globalThis.fetch;
    network((req) => (req.method === "POST" ? envelope({ token: "t" }) : reached(req)));
    await assert.rejects(server.acceptInvite(await theirs.server.createInvite(), { name: "Theirs" }), hasCode("platform_error"));
    const kept = (await registry.listPlatforms()).map((p) => [p.name, p.status, p.incomingToken !== undefined, p.outgoingToken]);
    assert.deepEqual(kept.sort(), [
      ["Ours", "PENDING", true, undefined],
      ["Theirs", "SUSPENDED", false, undefined],
    ]);
    globalThis.fetch = reached;
    await theirs.server.acceptInvite(ours);
    assert.equal((await registry.getPlatformById(ours.platformId))?.status, "REGISTERED");
  });

  test("a platform that ends the connection before our update reaches it is not sent one", async () => {
    const theirs = serverAt("a.test", [cpoAcme]);
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { platformId, ...invite } = await theirs.server.createInvite();
    const { id } = await server.acceptInvite(invite);
    const reached = globalThis.fetch;
    const sent: string[] = [];
    network(async (req) => {
      if (new URL(req.url).host === "a.test") sent.push(req.method);
      const answer = await reached(req);
      if (req.url === "https://a.test/ocpi/2.2.1") await theirs.server.unregister(platformId);
      return answer;
    });
    await assert.rejects(server.updateCredentials(id), hasCode("not_registered"));
    assert.deepEqual([sent, (await registry.getPlatformById(id))?.status], [["GET", "GET"], "SUSPENDED"]);
  });

  test("a platform that ends the connection while we update it stays ended, whether our update fails or not", async () => {
    for (const answered of [true, false]) {
      const theirs = serverAt("a.test", [cpoAcme]);
      const { server, registry } = serverAt("emsp.test", [emspEms]);
      const { id } = await server.acceptInvite(await theirs.server.createInvite());
      const token = (await registry.getPlatformById(id))?.incomingToken;
      const reached = globalThis.fetch;
      network(async (req) => {
        if (req.method !== "PUT") return reached(req);
        // It has both our tokens at this moment, the one before the update and the new one.
        const answer = await reached(req.clone());
        const { token: renewed } = (await req.json()) as { token: string };
        const ending = (sent?: string) =>
          server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "DELETE", headers: authorized(sent) }));
        assert.deepEqual(await statusesOf(ending(token)), [401, 2000]);
        assert.deepEqual(await statusesOf(ending(renewed)), [200, 1000]);
        return answered ? answer : new Response("", { status: 405 });
      });
      await assert.rejects(server.updateCredentials(id), answered ? hasCode("not_registered") : hasCode("platform_error"));
      const kept = await registry.getPlatformById(id);
      assert.deepEqual([kept?.status, kept?.incomingToken, kept?.outgoingToken], ["SUSPENDED", undefined, undefined]);
      assert.deepEqual(await rows(registry, id), ["IN-ACM CPO SUSPENDED"]);
      globalThis.fetch = reached;
    }
  });

  test("one that renews its credentials while our own update runs keeps what it was given, when ours then fails", async () => {
    const theirs = serverAt("a.test", [cpoAcme]);
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { platformId, ...invite } = await theirs.server.createInvite();
    const { id } = await server.acceptInvite(invite);
    const reached = globalThis.fetch;
    // It updates once we have read its endpoints: our own update goes on with the tokens as they are then.
    let updated = false;
    network(async (req) => {
      const answer = await reached(req);
      if (!updated && req.url === "https://a.test/ocpi/2.2.1") {
        updated = true;
        await theirs.server.updateCredentials(platformId);
      }
      return answer;
    });
    assert.equal((await server.updateCredentials(id)).status, "REGISTERED");
    assert.ok(updated);
    const [ours, its] = [await registry.getPlatformById(id), await theirs.registry.getPlatformById(platformId)];
    assert.deepEqual([ours?.incomingToken, ours?.outgoingToken], [its?.outgoingToken, its?.incomingToken]);
    // And while it has our PUT, which it then fails.
    network(async (req) => {
      if (req.method !== "PUT" || new URL(req.url).host !== "a.test") return reached(req);
      const { token } = (await req.json()) as { token: string };
      const body = JSON.stringify({ token: "renewed", url: "https://a.test/ocpi/versions", roles: [party("CPO", "IN", "ACM")] });
      const res = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "PUT", headers: authorized(token), body }));
      assert.deepEqual(await statusesOf(res), [200, 1000]);
      return new Response("", { status: 500 });
    });
    // Its versions are read with the token it renewed, so this stand-in lets that one in.
    const getPlatformByToken = theirs.registry.getPlatformByToken.bind(theirs.registry);
    theirs.registry.getPlatformByToken = (token) => getPlatformByToken(token === "renewed" ? String(its?.incomingToken) : token);
    await assert.rejects(server.updateCredentials(id), hasCode("platform_error"));
    assert.deepEqual([(await registry.getPlatformById(id))?.status, (await registry.getPlatformById(id))?.outgoingToken], ["REGISTERED", "renewed"]);
  });

  test("a registration that announces many parties asks the registry about one of them at a time, and keeps them in their order", async () => {
    const registry = testRegistry();
    let running = 0;
    let most = 0;
    let asked = 0;
    const getPlatformByParty = registry.getPlatformByParty.bind(registry);
    registry.getPlatformByParty = async (...args) => {
      asked += 1;
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return getPlatformByParty(...args);
    };
    const { server } = serverAt("emsp.test", [emspEms], registry);
    network((req) => {
      if (req.url.endsWith("/versions")) return envelope([{ version: "2.2.1", url: "https://a.test/2.2.1" }]);
      return envelope({ version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: "https://a.test/credentials" }] });
    });
    const { platformId, token } = await server.createInvite();
    const ids = Array.from({ length: 30 }, (_, i) => `P${String(i).padStart(2, "0")}`);
    const body = JSON.stringify({ token: "theirs", url: "https://a.test/versions", roles: ids.map((id) => party("CPO", "IN", id)) });
    const res = server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "POST", headers: authorized(token), body }));
    assert.deepEqual(await statusesOf(res), [200, 1000]);
    assert.ok(asked >= ids.length, `${asked} asked`);
    assert.equal(most, 1);
    assert.deepEqual(
      (await registry.listParties(platformId)).map((p) => p.party_id),
      ids,
    );
  });

  test("two registrations with one invite, sent at the same moment: one is kept, whole", async () => {
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    network((req) => {
      if (req.url.endsWith("/versions")) return envelope([{ version: "2.2.1", url: "https://a.test/2.2.1" }]);
      return envelope({ version: "2.2.1", endpoints: [{ identifier: "credentials", role: "SENDER", url: "https://a.test/credentials" }] });
    });
    const { platformId, token } = await server.createInvite();
    const post = (theirs: string, party_id: string) => {
      const body = JSON.stringify({ token: theirs, url: "https://a.test/versions", roles: [party("CPO", "IN", party_id)] });
      return server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "POST", headers: authorized(token), body }));
    };
    const answers = await Promise.all([post("one", "ONE"), post("two", "TWO")]);
    assert.deepEqual(await Promise.all(answers.map((res) => statusesOf(res))), [
      [200, 1000],
      [200, 2000],
    ]);
    assert.deepEqual([(await registry.getPlatformById(platformId))?.outgoingToken, await rows(registry, platformId)], ["one", ["IN-ONE CPO CONNECTED"]]);
  });

  test("two platforms that announce one party at the same moment: one is kept, also with a registry that takes its time", async () => {
    const registry = testRegistry();
    const slow = new Proxy(registry, {
      get:
        (target, name) =>
        async (...args: unknown[]) => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return (target[name as keyof PlatformRegistry] as (...given: unknown[]) => unknown)(...args);
        },
    });
    const { server } = serverAt("emsp.test", [emspEms], slow);
    const [one, two] = [serverAt("a.test", [cpoAcme]), serverAt("b.test", [cpoAcme])];
    const [first, second] = [await server.createInvite(), await server.createInvite()];
    const done = await Promise.allSettled([one.server.acceptInvite(first), two.server.acceptInvite(second)]);
    assert.deepEqual(done.map((d) => d.status).sort(), ["fulfilled", "rejected"]);
    const all = await Promise.all((await registry.listPlatforms()).map(({ id }) => rows(registry, id)));
    assert.deepEqual(all.flat(), ["IN-ACM CPO CONNECTED"]);
  });

  test("a platform whose invite we accept and one that registers with ours, announcing one party at the same moment: one is kept", async () => {
    const registry = testRegistry();
    // A registry that takes its time between reading a party and answering, as a database's round trip does.
    const slow: TestRegistry = {
      ...registry,
      getPlatformByParty: async (party, identity) => {
        const found = await registry.getPlatformByParty(party, identity);
        await new Promise((resolve) => setTimeout(resolve, 20));
        return found;
      },
    };
    const { server } = serverAt("emsp.test", [emspEms], slow);
    const [one, two] = [serverAt("a.test", [cpoAcme]), serverAt("b.test", [cpoAcme])];
    const done = await Promise.allSettled([server.acceptInvite(await one.server.createInvite()), two.server.acceptInvite(await server.createInvite())]);
    assert.deepEqual(done.map((d) => d.status).sort(), ["fulfilled", "rejected"]);
    const all = await Promise.all((await registry.listPlatforms()).map(({ id }) => rows(registry, id)));
    assert.deepEqual(
      all.flat().filter((row) => row.endsWith("CONNECTED")),
      ["IN-ACM CPO CONNECTED"],
    );
  });

  test("a platform connected to a company you no longer list is refused as one that is not registered, and may end its connection", async () => {
    let listed = [emspEms];
    const { server, registry } = serverAt("emsp.test", [], connected("acme", emspEms, [acme]), { identities: () => listed });
    const events = eventsOf(server);
    listed = [];
    const ask = (method: string, path = "credentials") =>
      server.fetch(new Request(`https://emsp.test/ocpi/2.2.1/${path}`, { method, headers: authorized("from-acme") }));
    const refused = await ask("GET");
    assert.deepEqual(await statusesOf(refused), [401, 2000]);
    assert.equal(
      ((await refused.json()) as { status_message: string }).status_message,
      "The token belongs to a connection to a company this server no longer serves",
    );
    assert.deepEqual(await statusesOf(ask("GET", "")), [401, 2000]);
    assert.deepEqual(
      events.map((e) => (e.type === "request.refused" ? `${e.type} ${e.reason} ${e.platformId}` : e.type)),
      ["request.refused not_registered acme", "request.refused not_registered acme"],
    );
    // It is your configuration, not a failure: a warning says what to do, and no error is written.
    assert.deepEqual(
      [written.warn, written.error],
      [Array(2).fill("ocpikit: a platform is connected to a company that is not one of your identities: its requests are refused"), []],
    );
    assert.deepEqual(await statusesOf(ask("DELETE")), [200, 1000]);
    assert.equal((await registry.getPlatformById("acme"))?.status, "SUSPENDED");
  });

  test("a platform that renews its credentials while your identities cannot be read is told of our error, and you why", async () => {
    let listed: () => Party[] = () => [emspEms];
    const theirs = serverAt("a.test", [cpoAcme]);
    const { server, registry } = serverAt("emsp.test", [], undefined, { identities: () => listed() });
    const { platformId, ...invite } = await server.createInvite({ identity: emspEms });
    const { id } = await theirs.server.acceptInvite(invite);
    const before = await registry.getPlatformById(platformId);
    const events = eventsOf(server);
    listed = () => {
      throw new Error("no database");
    };
    await assert.rejects(theirs.server.updateCredentials(id), hasCode("platform_error"));
    assert.deepEqual(await registry.getPlatformById(platformId), before);
    assert.ok(events.every((e) => e.type !== "platform.updated"));
    assert.equal(written.error.filter((w) => w.includes("the parties for a request could not be read")).length, 1);
  });

  test("but not while your identities cannot be read: that is our error, and it may ask again", async () => {
    let down = true;
    const identities = () => {
      if (down) throw new Error("no database");
      return [];
    };
    const { server, registry } = serverAt("emsp.test", [], connected("acme", emspEms, [acme]), { identities });
    const end = () => statusesOf(server.fetch(new Request("https://emsp.test/ocpi/2.2.1/credentials", { method: "DELETE", headers: authorized("from-acme") })));
    assert.deepEqual(await end(), [200, 3000]);
    assert.equal((await registry.getPlatformById("acme"))?.status, "REGISTERED");
    down = false;
    assert.deepEqual(await end(), [200, 1000]);
    assert.equal((await registry.getPlatformById("acme"))?.status, "SUSPENDED");
  });

  test("a side that is not one of the identity's is not there for its platforms, and the event says which operation was asked for", async () => {
    const locations = { listLocations: unused, getLocation: unused, getEvse: unused, getConnector: unused };
    const handlers = { locations: { sender: locations } } as never;
    const { server } = serverAt("emsp.test", [cpoAcme, emspEms], connected("volt", emspEms, [volt]), { handlers });
    const events = eventsOf(server);
    const ask = new Request("https://emsp.test/ocpi/2.2.1/locations/L1", { headers: authorized("from-volt") });
    assert.deepEqual(await statusesOf(server.fetch(ask)), [404, 2000]);
    assert.deepEqual(
      events.map((e) => (e.type === "request.refused" ? [e.reason, e.module, e.operation, e.platformId] : e.type)),
      [["unknown_endpoint", "locations", "getLocation", "volt"]],
    );
  });
});

// A hub, answered by hand, so that each test sets what it says. test/hub.test.ts has ocpikit as the hub.

interface Hub {
  version: "2.2.1" | "2.3.0";
  roles: unknown[];
  hub_party_id?: string;
  /** What its Hub Client Info lists, two a page. Without it the hub does not have the module. */
  clientInfos?: unknown[];
  /** The X-Total-Count it gives, when that is not how many it lists. */
  total?: number;
  /** Runs before a page is answered. */
  onPage?: (offset: number) => Promise<unknown>;
  /** The token we gave it last. */
  ourToken?: string;
  calls: string[];
}
const hubRole = party("HUB", "NL", "HBX");
const hubParty: Party = { country_code: "NL", party_id: "HBX", role: "HUB" };
const info = (role: string, country_code: string, party_id: string, status = "CONNECTED", last_updated = "2026-10-01T10:00:00Z") => ({
  country_code,
  party_id,
  role,
  status,
  last_updated,
});

/** Puts the hub on the network at hub.test. */
function onNetwork(hub: Hub): Hub {
  const base = "https://hub.test/ocpi";
  network(async (req) => {
    const url = new URL(req.url);
    hub.calls.push(`${req.method} ${url.pathname}`);
    if (url.host !== "hub.test") return servers.get(url.host)?.fetch(req) ?? new Response("nobody here", { status: 502 });
    if (url.pathname === "/ocpi/versions") return envelope([{ version: hub.version, url: `${base}/details` }]);
    if (url.pathname === "/ocpi/details") {
      const endpoints: Endpoint[] = [
        { identifier: "credentials", role: "SENDER", url: `${base}/credentials` },
        { identifier: "locations", role: "SENDER", url: `${base}/locations` },
      ];
      if (hub.clientInfos) endpoints.push({ identifier: "hubclientinfo", role: "SENDER", url: `${base}/hubclientinfo` });
      return envelope({ version: hub.version, endpoints });
    }
    if (url.pathname === "/ocpi/credentials") {
      if (req.method === "DELETE") return envelope();
      hub.ourToken = ((await req.json()) as { token: string }).token;
      return envelope(credentialsOf(hub));
    }
    if (url.pathname === "/ocpi/hubclientinfo" && hub.clientInfos) {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      await hub.onPage?.(offset);
      const more = offset + 2 < hub.clientInfos.length;
      return envelope(hub.clientInfos.slice(offset, offset + 2), {
        headers: {
          "X-Total-Count": String(hub.total ?? hub.clientInfos.length),
          ...(more ? { Link: `<${base}/hubclientinfo?offset=${offset + 2}>; rel="next"` } : {}),
        },
      });
    }
    return envelope([]);
  });
  return hub;
}
const credentialsOf = (hub: Hub) => ({
  token: "to-the-hub",
  url: "https://hub.test/ocpi/versions",
  ...(hub.hub_party_id ? { hub_party_id: hub.hub_party_id } : {}),
  roles: hub.roles,
});
const hubInvite = { versionsUrl: "https://hub.test/ocpi/versions", token: "invite-token" };

describe("a hub's parties", () => {
  test("OCPI 2.2.1: its own from its credentials, the rest from Hub Client Info, every page, with the status it gives", async () => {
    const hub = onNetwork({
      version: "2.2.1",
      roles: [hubRole],
      clientInfos: [
        info("CPO", "IN", "ACM"),
        info("CPO", "IN", "VLT", "OFFLINE"),
        info("CPO", "IN", "ZAP", "PLANNED"),
        // Us, whom a hub lists among its parties like any other, and one with an error.
        info("EMSP", "NL", "EMS"),
        info("CPO", "IN", "BAD", "SLEEPING"),
      ],
      calls: [],
    });
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const platform = await server.acceptInvite(hubInvite);
    const { id } = platform;
    assert.deepEqual([platform.hub, platform.status, platform.hub_party_id], [true, "REGISTERED", "NLHBX"]);
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED", "IN-VLT CPO OFFLINE", "IN-ZAP CPO PLANNED", "NL-HBX HUB CONNECTED"]);
    assert.equal(hub.calls.filter((c) => c === "GET /ocpi/hubclientinfo").length, 3);
    // The hub's own time for them, and no business details, which Hub Client Info does not carry.
    assert.deepEqual(
      (await registry.listParties(id)).find((p) => p.party_id === "VLT"),
      info("CPO", "IN", "VLT", "OFFLINE"),
    );
    assert.equal((await registry.getPlatformByParty({ ...acme, party_id: "ZAP" }, emspEms))?.id, id);
    assert.equal(written.warn.filter((w) => w.includes("1 of a hub's parties was left out: it has issues")).length, 1);
  });

  test("parties with issues are left out with one warning for their page, which counts them", async () => {
    const hub = onNetwork({
      version: "2.2.1",
      roles: [hubRole],
      clientInfos: [info("CPO", "IN", "ZAP", "SLEEPING"), info("CPO", "IN", "BAD", "SLEEPING"), info("CPO", "IN", "ACM"), info("CPO", "IN", "VLT", "NAPPING")],
      calls: [],
    });
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { id } = await server.acceptInvite(hubInvite);
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED", "NL-HBX HUB CONNECTED"]);
    assert.equal(hub.calls.filter((c) => c === "GET /ocpi/hubclientinfo").length, 2);
    assert.deepEqual(
      written.warn.filter((w) => w.includes("of a hub's parties")).map((w) => w.split("\n")[0]),
      ["ocpikit: 2 of a hub's parties were left out: they have issues", "ocpikit: 1 of a hub's parties was left out: it has issues"],
    );
  });

  test("a page of Hub Client Info with more issues than a page may have is not read on: syncParties throws, and the parties stay as they were", async () => {
    onNetwork({ version: "2.2.1", roles: [hubRole], clientInfos: [info("CPO", "IN", "ACM")], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { id } = await server.acceptInvite(hubInvite);
    const before = await rows(registry, id);
    // Three thousand empty entries: each has an issue for each of the five fields it lacks.
    network(() => envelope(Array(3_000).fill({}), { headers: { "X-Total-Count": "3000" } }));
    await assert.rejects(server.syncParties(id), (err: unknown) => err instanceof PlatformError && /more than 10000 issues/.test(err.message));
    assert.deepEqual(await rows(registry, id), before);
  });

  test("OCPI 2.3.0: hub_party_id names its own, and its credentials list the others with their business details", async () => {
    const hub = onNetwork({
      version: "2.3.0",
      hub_party_id: "NLHBX",
      roles: [party("CPO", "IN", "ACM"), party("CPO", "IN", "VLT"), party("EMSP", "NL", "EMS")],
      clientInfos: [info("CPO", "IN", "ACM", "OFFLINE")],
      calls: [],
    });
    const { server, registry } = serverAt("emsp.test", [emspEms], undefined, { ocpiVersion: "2.3.0" });
    const { id, hub_party_id } = await server.acceptInvite(hubInvite);
    assert.equal(hub_party_id, "NLHBX");
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO OFFLINE", "IN-VLT CPO CONNECTED", "NL-HBX HUB CONNECTED"]);
    const listed = await registry.listParties(id);
    assert.deepEqual(listed.map((p) => p.business_details?.name).sort(), ["ACM", "VLT", undefined]);
    // The hub lists us among them, as it does any other party.
    assert.deepEqual(
      written.warn.filter((w) => w.includes("a party of ours")),
      [],
    );
    // Its credentials say nothing of who is online: what Hub Client Info said stands, with its time, also while that cannot be read.
    hub.onPage = () => Promise.reject(new TypeError("fetch failed"));
    await server.updateCredentials(id);
    const acm = (rows: Party[]) => rows.find((p) => p.party_id === "ACM");
    assert.equal(acm(listed)?.status, "OFFLINE");
    assert.deepEqual(acm(await registry.listParties(id)), acm(listed));
  });

  test("a hub without Hub Client Info registers all the same", async () => {
    onNetwork({ version: "2.2.1", roles: [hubRole], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { id, hub, hub_party_id } = await server.acceptInvite(hubInvite);
    assert.deepEqual([hub, hub_party_id], [true, "NLHBX"]);
    assert.deepEqual(await rows(registry, id), ["NL-HBX HUB CONNECTED"]);
    assert.deepEqual(
      written.warn.filter((w) => w.includes("hub")),
      [],
    );
    await assert.rejects(server.syncParties(id), hasCode("no_endpoint"));
  });

  test("a platform is a hub when its credentials say so as it registers, and an ordinary one that says it later stays one", async () => {
    const hub = onNetwork({ version: "2.2.1", roles: [party("CPO", "IN", "ACM")], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { id, hub: isHub } = await server.acceptInvite(hubInvite);
    assert.equal(isHub, false);
    hub.roles = [party("CPO", "IN", "ACM"), hubRole];
    await server.updateCredentials(id);
    const kept = await registry.getPlatformById(id);
    assert.deepEqual([kept?.hub, kept?.hub_party_id], [false, "NLHBX"]);
    assert.equal(written.warn.filter((w) => w.includes("registered as an ordinary one now says it is a hub")).length, 1);
    // What it routes for a party it does not list is refused.
    const from = { "OCPI-from-country-code": "IN", "OCPI-from-party-id": "VLT" };
    const cdrs = { postCdr: () => undefined, getCdr: unused };
    const again = serverAt("emsp.test", [emspEms], registry, { handlers: { cdrs: { receiver: cdrs } } as never });
    const res = again.server.fetch(new Request("https://emsp.test/ocpi/2.2.1/cdrs/CDR1", { headers: { ...authorized(kept?.incomingToken), ...from } }));
    assert.deepEqual(await statusesOf(res), [200, 2001]);
  });

  test("a party behind it that another platform has is left out, with a warning, and the others stay", async () => {
    onNetwork({ version: "2.2.1", roles: [hubRole], clientInfos: [info("CPO", "IN", "ACM"), info("CPO", "IN", "VLT")], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms], connected("acme", emspEms, [acme]));
    const events = eventsOf(server);
    const { id } = await server.acceptInvite(hubInvite);
    assert.deepEqual([await rows(registry, id), await rows(registry, "acme")], [["IN-VLT CPO CONNECTED", "NL-HBX HUB CONNECTED"], ["IN-ACM CPO CONNECTED"]]);
    assert.equal(written.warn.filter((w) => w.includes("each is already on another platform")).length, 1);
    assert.deepEqual(
      events.flatMap((e) => (e.type === "party.refused" ? [`${e.party?.party_id} ${e.heldBy}`] : [])),
      ["ACM acme"],
    );
    // Once that platform ended, the party is there for the hub.
    await server.unregister("acme");
    assert.deepEqual((await server.syncParties(id)).map((p) => p.party_id).sort(), ["ACM", "HBX", "VLT"]);
  });

  test("a hub whose own party another platform has does not register", async () => {
    onNetwork({ version: "2.2.1", roles: [hubRole], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms], connected("hub-old", emspEms, [hubParty], { hub: true, hub_party_id: "NLHBX" }));
    await assert.rejects(server.acceptInvite(hubInvite), hasCode("party_taken"));
    assert.deepEqual((await registry.listPlatforms()).map((p) => p.status).sort(), ["REGISTERED", "SUSPENDED"]);
  });

  test("a hub that registers with us is read once it has our answer, and again when it does not let us in yet", async () => {
    let refusals = 1;
    const hub = onNetwork({ version: "2.2.1", roles: [hubRole], clientInfos: [info("CPO", "IN", "ACM")], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms], undefined, { retry: { attempts: 3, delayMs: 0 } });
    hub.onPage = async () => {
      if (refusals-- > 0) throw new TypeError("fetch failed");
    };
    const { token, platformId: id } = await server.createInvite();
    const post = new Request("https://emsp.test/ocpi/2.2.1/credentials", {
      method: "POST",
      headers: authorized(token),
      body: JSON.stringify(credentialsOf(hub)),
    });
    assert.deepEqual(await statusesOf(server.fetch(post)), [200, 1000]);
    assert.deepEqual(await rows(registry, id), ["NL-HBX HUB CONNECTED"]);
    for (let i = 0; i < 100 && (await rows(registry, id)).length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED", "NL-HBX HUB CONNECTED"]);
  });

  test("a hub that registers with us and never lets us in is asked as often as retry says, and that is said once", async () => {
    let asked = 0;
    const hub = onNetwork({ version: "2.2.1", roles: [hubRole], clientInfos: [info("CPO", "IN", "ACM")], calls: [] });
    const attempts = 3;
    const { server, registry } = serverAt("emsp.test", [emspEms], undefined, { retry: { attempts, delayMs: 0 } });
    hub.onPage = () => {
      asked += 1;
      return Promise.reject(new TypeError("fetch failed"));
    };
    const { token, platformId: id } = await server.createInvite();
    const post = new Request("https://emsp.test/ocpi/2.2.1/credentials", {
      method: "POST",
      headers: authorized(token),
      body: JSON.stringify(credentialsOf(hub)),
    });
    assert.deepEqual(await statusesOf(server.fetch(post)), [200, 1000]);
    const said = () => written.warn.filter((w) => w.includes("a hub's parties could not be read")).length;
    for (let i = 0; i < 200 && said() === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    // Each reading of the list is a GET, which is itself tried as often.
    assert.deepEqual([said(), asked], [1, attempts * attempts]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual([said(), asked], [1, attempts * attempts]);
    assert.deepEqual(await rows(registry, id), ["NL-HBX HUB CONNECTED"]);
  });

  test("a list that cannot be read leaves the hub registered, and says how to read it later", async () => {
    const hub = onNetwork({ version: "2.2.1", roles: [hubRole], clientInfos: [info("CPO", "IN", "ACM")], calls: [] });
    hub.onPage = () => Promise.reject(new TypeError("fetch failed"));
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { id, status } = await server.acceptInvite(hubInvite);
    assert.equal(status, "REGISTERED");
    assert.equal(written.warn.filter((w) => w.includes("a hub's parties could not be read")).length, 1);
    hub.onPage = undefined;
    await server.syncParties(id);
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED", "NL-HBX HUB CONNECTED"]);
  });

  test("a party its whole list no longer has is SUSPENDED, at the hub's own time, so it counts again when the hub names it", async () => {
    const hub = onNetwork({
      version: "2.2.1",
      roles: [hubRole],
      clientInfos: [info("CPO", "IN", "ACM"), info("CPO", "IN", "VLT"), info("CPO", "IN", "ZAP")],
      calls: [],
    });
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { id } = await server.acceptInvite(hubInvite);
    // As after an update of the credentials: the platform is newer than its own party's row.
    await registry.savePlatform({ ...((await registry.getPlatformById(id)) as Platform), last_updated: "2026-12-31T00:00:00Z" });
    hub.clientInfos = [info("CPO", "IN", "ACM"), info("CPO", "IN", "ZAP", "SLEEPING")];
    await server.syncParties(id);
    // Volt is gone. Zap is still listed, whatever is wrong with its status, and the hub's own party is not Hub Client Info's to list.
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED", "IN-VLT CPO SUSPENDED", "IN-ZAP CPO CONNECTED", "NL-HBX HUB CONNECTED"]);
    const volt = async () => (await registry.listParties(id)).find((p) => p.party_id === "VLT");
    assert.deepEqual(await volt(), info("CPO", "IN", "VLT", "SUSPENDED"));
    assert.equal(written.warn.filter((w) => w.includes("list was not complete")).length, 0);
    assert.equal((await registry.getPlatformById(id))?.status, "REGISTERED");
    hub.clientInfos = [info("CPO", "IN", "ACM"), info("CPO", "IN", "VLT"), info("CPO", "IN", "ZAP")];
    await server.syncParties(id);
    assert.equal((await volt())?.status, "CONNECTED");
  });

  for (const [what, cut] of [
    ["is empty", { clientInfos: [] }],
    ["has fewer parties than it says", { clientInfos: [info("CPO", "IN", "ACM")], total: 2 }],
    ["has an entry that names no party", { clientInfos: [info("CPO", "IN", "ACM"), { ...info("CPO", "IN", "VLT"), party_id: undefined }] }],
  ] as [string, Partial<Hub>][]) {
    test(`a list that ${what} suspends nobody, and says so`, async () => {
      const hub = onNetwork({ version: "2.2.1", roles: [hubRole], clientInfos: [info("CPO", "IN", "ACM"), info("CPO", "IN", "VLT")], calls: [] });
      const { server, registry } = serverAt("emsp.test", [emspEms]);
      const { id } = await server.acceptInvite(hubInvite);
      const before = await rows(registry, id);
      Object.assign(hub, cut);
      await server.syncParties(id);
      assert.deepEqual(await rows(registry, id), before);
      assert.equal(written.warn.filter((w) => w.includes("list was not complete")).length, 1);
    });
  }

  test("a party only its credentials name stays, though its Hub Client Info never had it", async () => {
    onNetwork({
      version: "2.3.0",
      hub_party_id: "NLHBX",
      roles: [party("CPO", "IN", "ACM"), party("CPO", "IN", "VLT")],
      clientInfos: [info("CPO", "IN", "ACM")],
      calls: [],
    });
    const { server, registry } = serverAt("emsp.test", [emspEms], undefined, { ocpiVersion: "2.3.0" });
    const { id } = await server.acceptInvite(hubInvite);
    await server.syncParties(id);
    const all = ["IN-ACM CPO CONNECTED", "IN-VLT CPO CONNECTED", "NL-HBX HUB CONNECTED"];
    assert.deepEqual(await rows(registry, id), all);
    // Also after an update that says the same, whose time is another.
    await new Promise((done) => setTimeout(done, 2));
    await server.updateCredentials(id);
    await server.syncParties(id);
    assert.deepEqual(await rows(registry, id), all);
  });

  test("syncParties is for a registered hub", async () => {
    const { server } = serverAt("emsp.test", [emspEms], connected("acme", emspEms, [acme]));
    await assert.rejects(server.syncParties("acme"), hasCode("invalid_param"));
    await assert.rejects(server.syncParties("nobody"), hasCode("unknown_platform"));
    const { platformId } = await server.createInvite();
    await assert.rejects(server.syncParties(platformId), { code: "not_registered", message: `platform ${platformId} is not registered: it is PENDING` });
  });

  test("OCPI 2.3.0: a hub without Hub Client Info lists the parties behind it in its credentials alone, so one it drops is SUSPENDED", async () => {
    const hub = onNetwork({ version: "2.3.0", hub_party_id: "NLHBX", roles: [party("CPO", "IN", "ACM"), party("CPO", "IN", "VLT")], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms], undefined, { ocpiVersion: "2.3.0" });
    const { id } = await server.acceptInvite(hubInvite);
    hub.roles = [party("CPO", "IN", "ACM")];
    await server.updateCredentials(id);
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED", "IN-VLT CPO SUSPENDED", "NL-HBX HUB CONNECTED"]);
  });

  test("OCPI 2.3.0: a hub that does not say hub_party_id is taken for an ordinary platform", async () => {
    onNetwork({ version: "2.3.0", roles: [party("CPO", "IN", "ACM")], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms], undefined, { ocpiVersion: "2.3.0" });
    const { id, hub, hub_party_id } = await server.acceptInvite(hubInvite);
    assert.deepEqual([hub, hub_party_id], [false, undefined]);
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO CONNECTED"]);
  });

  test("a call is for the party it names, behind the hub or not, and toParty puts another in OCPI-to", async () => {
    const to: string[] = [];
    network((req) => {
      const url = new URL(req.url);
      to.push(`${req.method} ${url.pathname.split("/")[2]} ${req.headers.get("OCPI-to-party-id")} from ${req.headers.get("OCPI-from-party-id")}`);
      return envelope(url.pathname.endsWith("/locations") ? [] : url.pathname.includes("commands") ? { result: "ACCEPTED", timeout: 1 } : {});
    });
    const at = (identifier: string, role: "SENDER" | "RECEIVER"): Endpoint => ({ identifier, role, url: `https://hub.test/ocpi/${identifier}` });
    const endpoints = [at("locations", "SENDER"), at("tokens", "RECEIVER"), at("commands", "RECEIVER")];
    const registry = connected("hub-x", emspEms, [hubParty, acme], { hub: true, hub_party_id: "NLHBX", endpoints });
    const { server } = serverAt("emsp.test", [emspEms], registry, { blockInvalidRequests: false });
    const token = { country_code: "NL", party_id: "EMS", uid: "T1" } as v221.Token;
    const behind = server.party(acme);
    // What the hub answers is not the point here, only where each call goes.
    await behind.locations.getLocation({ location_id: "LOC1" });
    await behind.locations.listLocations();
    await behind.commands.sendStartSession({ token } as v221.StartSession);
    await behind.tokens.putToken(token);
    // What is for everyone goes to the hub itself, which sends it on.
    await server.party(hubParty).tokens.putToken(token);
    await server.party(hubParty).locations.listLocations({}, { toParty: { country_code: "DE", party_id: "NEW" } });
    assert.deepEqual(to, [
      "GET locations ACM from EMS",
      "GET locations ACM from EMS",
      "POST commands ACM from EMS",
      "PUT tokens ACM from EMS",
      "PUT tokens HBX from EMS",
      "GET locations NEW from EMS",
    ]);
    // Its own list does not name Volt, so there is no platform to reach it through.
    await assert.rejects(server.party(volt).locations.listLocations(), hasCode("unknown_party"));
  });

  test("ended, its parties are SUSPENDED at the hub's own time, so what it says after registering again counts", async () => {
    const hub = onNetwork({ version: "2.2.1", roles: [hubRole], clientInfos: [info("CPO", "IN", "ACM")], calls: [] });
    const { server, registry } = serverAt("emsp.test", [emspEms]);
    const { id } = await server.acceptInvite(hubInvite);
    await server.unregister(id);
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO SUSPENDED", "NL-HBX HUB SUSPENDED"]);
    assert.equal((await registry.listParties(id)).find((p) => p.party_id === "ACM")?.last_updated, "2026-10-01T10:00:00Z");
    // It registers again as a new platform, and its parties come with it.
    hub.clientInfos = undefined;
    const again = await server.acceptInvite(hubInvite);
    const push = new Request("https://emsp.test/ocpi/2.2.1/hubclientinfo/IN/ACM", {
      method: "PUT",
      headers: authorized(hub.ourToken),
      body: JSON.stringify(info("CPO", "IN", "ACM", "CONNECTED", "2026-10-02T10:00:00Z")),
    });
    assert.deepEqual(await statusesOf(server.fetch(push)), [200, 1000]);
    assert.deepEqual(await rows(registry, again.id), ["IN-ACM CPO CONNECTED", "NL-HBX HUB CONNECTED"]);
    assert.deepEqual(await rows(registry, id), ["IN-ACM CPO SUSPENDED", "NL-HBX HUB SUSPENDED"]);
  });
});

describe("what a hub pushes about its parties", () => {
  const hubRegistry = () => connected("hub-x", emspEms, [hubParty], { hub: true, hub_party_id: "NLHBX", last_updated: "2026-10-26T10:00:00Z" });
  const pushTo = async (server: Ocpi, method: "PUT" | "GET", path: string, body?: unknown, token = "from-hub-x") => {
    const res = await server.fetch(
      new Request(`https://emsp.test/ocpi/2.2.1/hubclientinfo/${path}`, {
        method,
        headers: authorized(token),
        body: body === undefined ? null : JSON.stringify(body),
      }),
    );
    return { status: res.status, ...((await res.json()) as { status_code: number; status_message?: string; data?: unknown }) };
  };

  test("is kept and can be read back without a handler of yours, and the endpoint answers a hub only", async () => {
    const registry = hubRegistry();
    const { server } = serverAt("emsp.test", [emspEms], registry);
    const planned = info("CPO", "IN", "ACM", "PLANNED");
    assert.equal((await pushTo(server, "PUT", "IN/ACM", planned)).status_code, 1000);
    assert.deepEqual(await rows(registry, "hub-x"), ["IN-ACM CPO PLANNED", "NL-HBX HUB CONNECTED"]);
    assert.deepEqual((await pushTo(server, "GET", "in/acm")).data, planned);
    assert.equal((await pushTo(server, "GET", "IN/VLT")).status, 404);

    const listed = async (server: Ocpi, token: string) => {
      const res = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1", { headers: authorized(token) }));
      return ((await res.json()) as { data: { endpoints: Endpoint[] } }).data.endpoints.filter((e) => e.identifier === "hubclientinfo");
    };
    // Listed for every platform: which one is a hub is known only once it has read this and registered.
    const receiver = [{ identifier: "hubclientinfo", role: "RECEIVER", url: "https://emsp.test/ocpi/2.2.1/hubclientinfo" }];
    assert.deepEqual(await listed(server, "from-hub-x"), receiver);
    const regular = serverAt("emsp.test", [emspEms], connected("acme", emspEms, [acme]));
    assert.deepEqual(await listed(regular.server, "from-acme"), receiver);
    assert.equal((await pushTo(regular.server, "PUT", "IN/ACM", planned, "from-acme")).status, 404);
    assert.deepEqual(await rows(regular.registry, "acme"), ["IN-ACM CPO CONNECTED"]);
  });

  test("a party in two roles is read back in the one that changed last", async () => {
    const registry = hubRegistry();
    const { server } = serverAt("emsp.test", [emspEms], registry);
    const asCpo = info("CPO", "IN", "ACM", "CONNECTED", "2026-10-02T10:00:00Z");
    const asEmsp = info("EMSP", "IN", "ACM", "OFFLINE", "2026-10-03T10:00:00Z");
    assert.equal((await pushTo(server, "PUT", "IN/ACM", asCpo)).status_code, 1000);
    assert.equal((await pushTo(server, "PUT", "IN/ACM", asEmsp)).status_code, 1000);
    assert.deepEqual(await rows(registry, "hub-x"), ["IN-ACM CPO CONNECTED", "IN-ACM EMSP OFFLINE", "NL-HBX HUB CONNECTED"]);
    assert.deepEqual((await pushTo(server, "GET", "IN/ACM")).data, asEmsp);
    // And the other way round, whatever order they were pushed in.
    assert.equal((await pushTo(server, "PUT", "IN/ACM", { ...asCpo, last_updated: "2026-10-04T10:00:00Z" })).status_code, 1000);
    assert.deepEqual((await pushTo(server, "GET", "IN/ACM")).data, { ...asCpo, last_updated: "2026-10-04T10:00:00Z" });
  });

  test("reaches a handler of yours too, after it is kept", async () => {
    const registry = hubRegistry();
    const got: string[] = [];
    const { server } = serverAt("emsp.test", [emspEms], registry, {
      handlers: {
        hubclientinfo: {
          receiver: {
            async putClientInfo(req: { platform: Platform }, body: v221.ClientInfo) {
              got.push(`${req.platform.id} ${body.party_id} ${body.status}`, ...(await rows(registry, req.platform.id)));
            },
            getClientInfo: unused,
          },
        },
      } as never,
    });
    assert.equal((await pushTo(server, "PUT", "IN/ACM", info("CPO", "IN", "ACM", "OFFLINE"))).status_code, 1000);
    assert.deepEqual(got, ["hub-x ACM OFFLINE", "IN-ACM CPO OFFLINE", "NL-HBX HUB CONNECTED"]);
    // Yours takes the place of the one ocpikit serves: the version details list it once.
    const details = await server.fetch(new Request("https://emsp.test/ocpi/2.2.1", { headers: authorized("from-hub-x") }));
    const { endpoints } = ((await details.json()) as { data: { endpoints: Endpoint[] } }).data;
    assert.equal(endpoints.filter((e) => e.identifier === "hubclientinfo").length, 1);
  });

  test("an older message never replaces a newer one, but what its credentials said is not the hub's last word", async () => {
    const registry = hubRegistry();
    const { server } = serverAt("emsp.test", [emspEms], registry);
    await pushTo(server, "PUT", "IN/ACM", info("CPO", "IN", "ACM", "CONNECTED", "2026-10-03T10:00:00Z"));
    assert.equal((await pushTo(server, "PUT", "IN/ACM", info("CPO", "IN", "ACM", "OFFLINE", "2026-10-02T10:00:00Z"))).status_code, 1000);
    assert.deepEqual(await rows(registry, "hub-x"), ["IN-ACM CPO CONNECTED", "NL-HBX HUB CONNECTED"]);
    // From its credentials (OCPI 2.3.0), at our time of the exchange: later than when the party last changed at the hub.
    const { last_updated } = (await registry.getPlatformById("hub-x")) as Platform;
    const announced: Party = { ...volt, status: "CONNECTED", last_updated };
    await registry.saveParties("hub-x", [announced]);
    await pushTo(server, "PUT", "IN/VLT", info("CPO", "IN", "VLT", "OFFLINE", "2026-10-02T10:00:00Z"));
    assert.equal((await registry.listParties("hub-x")).find((p) => p.party_id === "VLT")?.status, "OFFLINE");
  });

  test("a party another platform has is refused, and one with issues, whatever the settings; about us it is taken and not kept", async () => {
    for (const blockInvalidRequests of [true, false]) {
      const registry = connected("acme", emspEms, [acme]);
      await registry.savePlatform((await hubRegistry().getPlatformById("hub-x")) as Platform);
      const { server } = serverAt("emsp.test", [emspEms], registry, { blockInvalidRequests });
      const taken = await pushTo(server, "PUT", "IN/ACM", info("CPO", "IN", "ACM"));
      assert.deepEqual([taken.status, taken.status_code, taken.status_message], [200, 2000, "IN-ACM CPO is already connected another way"]);
      assert.equal((await pushTo(server, "PUT", "IN/VLT", info("CPO", "IN", "VLT", "SLEEPING"))).status_code, 2001);
      assert.equal((await pushTo(server, "PUT", "NL/EMS", info("EMSP", "NL", "EMS"))).status_code, 1000);
      assert.deepEqual([await rows(registry, "hub-x"), await rows(registry, "acme")], [[], ["IN-ACM CPO CONNECTED"]]);
    }
  });

  test("one that comes while its list is being read is not undone by the list", async () => {
    const registry = hubRegistry();
    const hub = onNetwork({
      version: "2.2.1",
      roles: [hubRole],
      clientInfos: [info("CPO", "IN", "ACM"), info("CPO", "IN", "VLT"), info("CPO", "IN", "ZAP")],
      calls: [],
    });
    const { server } = serverAt("emsp.test", [emspEms], registry);
    await registry.savePlatform({
      ...((await registry.getPlatformById("hub-x")) as Platform),
      endpoints: [{ identifier: "hubclientinfo", role: "SENDER", url: "https://hub.test/ocpi/hubclientinfo" }],
    });
    // Kept from before, newer than the list says: the list is how things are now, so it counts.
    await pushTo(server, "PUT", "IN/ACM", info("CPO", "IN", "ACM", "OFFLINE", "2026-10-09T10:00:00Z"));
    hub.onPage = async (offset) => {
      if (offset !== 2) return;
      await pushTo(server, "PUT", "IN/ZAP", info("CPO", "IN", "ZAP", "OFFLINE", "2026-10-10T10:00:00Z"));
      // One that joins now, too late for the list.
      await pushTo(server, "PUT", "IN/NEW", info("CPO", "IN", "NEW", "CONNECTED", "2026-10-10T10:00:00Z"));
    };
    await server.syncParties("hub-x");
    assert.deepEqual(await rows(registry, "hub-x"), [
      "IN-ACM CPO CONNECTED",
      "IN-NEW CPO CONNECTED",
      "IN-VLT CPO CONNECTED",
      "IN-ZAP CPO OFFLINE",
      "NL-HBX HUB CONNECTED",
    ]);
  });
});
