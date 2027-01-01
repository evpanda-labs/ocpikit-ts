// The hooks right around a handler and right around a call: when each runs and
// when it does not, what it receives, what it may refuse and change, and the
// two functions that limit one to some operations. Middleware, further out, is
// in middleware.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ClientMiddleware, Endpoint, HookResponse, OcpiEvent, OcpiRequest, Party, ServerMiddleware } from "../src/index.ts";
import { CiString, DateTime, Decimal, memoryPlatformRegistry, notImplemented, OcpiError, UrlString, v221, v230 } from "../src/index.ts";
import type { Setup } from "./stand-ins.ts";
import { auth, connected, dataOf, hasCode, network, ocpi, readOf, standIns, statusesOf, unused, written } from "./stand-ins.ts";

standIns();

const business_details = { name: "Example" };
const usCpo: Party = { country_code: "IN", party_id: "ACM", role: "CPO", business_details };
const us: Party[] = [usCpo, { ...usCpo, role: "EMSP" }];
const emsp: Party = { country_code: "NL", party_id: "EMS", role: "EMSP" };
const theirCpo: Party = { ...emsp, role: "CPO" };
const hubRow: Party = { country_code: "NL", party_id: "HBX", role: "HUB" };
const url = (path: string) => `https://them.test/ocpi/${path}`;
const endpoints: Endpoint[] = [
  { identifier: "locations", role: "SENDER", url: url("locations") },
  { identifier: "tariffs", role: "RECEIVER", url: url("tariffs") },
  { identifier: "cdrs", role: "RECEIVER", url: url("cdrs") },
  { identifier: "commands", role: "SENDER", url: url("commands") },
  { identifier: "hubclientinfo", role: "SENDER", url: url("clientinfo") },
];
const last_updated = DateTime.of("2026-10-26T10:00:00Z");

const location = (id: string, more: Partial<v221.Location> = {}): v221.Location => ({
  country_code: "IN",
  party_id: CiString.of("ACM"),
  id: CiString.of(id),
  publish: true,
  address: "Main Road 1",
  city: "Pune",
  country: "IND",
  coordinates: { latitude: "18.520430", longitude: "73.856743" },
  time_zone: "Asia/Kolkata",
  last_updated,
  ...more,
});
/** A location of theirs, as they push it. */
const theirs = (id: string, more: Partial<v221.Location> = {}) => location(id, { country_code: "NL", party_id: CiString.of("EMS"), ...more });
const tariff: v221.Tariff = {
  country_code: "IN",
  party_id: CiString.of("ACM"),
  id: CiString.of("T1"),
  currency: "INR",
  elements: [{ price_components: [{ type: "ENERGY", price: Decimal.of("15.00"), step_size: 1 }] }],
  last_updated,
};
const cdr = (party: Pick<v221.CDR, "country_code" | "party_id">): v221.CDR => ({
  ...party,
  id: CiString.of("CDR1"),
  start_date_time: DateTime.of("2026-10-26T09:00:00Z"),
  end_date_time: last_updated,
  cdr_token: { country_code: "NL", party_id: CiString.of("EMS"), uid: CiString.of("U1"), type: "RFID", contract_id: CiString.of("NL-EMS-C1") },
  auth_method: "WHITELIST",
  cdr_location: {
    id: CiString.of("LOC1"),
    address: "Main Road 1",
    city: "Pune",
    country: "IND",
    coordinates: { latitude: "18.520430", longitude: "73.856743" },
    evse_uid: CiString.of("E1"),
    evse_id: CiString.of("IN*ACM*E1"),
    connector_id: CiString.of("1"),
    connector_standard: "IEC_62196_T2",
    connector_format: "SOCKET",
    connector_power_type: "AC_3_PHASE",
  },
  currency: "INR",
  charging_periods: [{ start_date_time: DateTime.of("2026-10-26T09:00:00Z"), dimensions: [{ type: "ENERGY", volume: Decimal.of("10.5") }] }],
  total_cost: { excl_vat: Decimal.of("157.50") },
  total_energy: Decimal.of("10.5"),
  total_time: Decimal.of("1"),
  last_updated,
});

type Sender = v221.LocationsSender;
const locations = (more: Partial<Sender> = {}): Sender => ({
  listLocations: () => ({ items: [location("LOC1"), location("LOC2")], total: 5 }),
  getLocation: (req) => location(String(req.params.location_id)),
  getEvse: unused,
  getConnector: unused,
  ...more,
});
/** What handlers were called with, by operation. */
const handled: [string, OcpiRequest, unknown][] = [];
const noted = (req: { operation: string }, body?: unknown): void => void handled.push([req.operation, req as OcpiRequest, body]);
const receiver: v221.LocationsReceiver = {
  getLocation: unused,
  getEvse: unused,
  getConnector: unused,
  putLocation: noted,
  putEvse: noted,
  putConnector: noted,
  patchLocation: noted,
  patchEvse: noted,
  patchConnector: noted,
};

/** A company that is a CPO and an eMSP, connected to another that is too. */
const both = (more: Partial<Setup<"2.2.1">> = {}, sender: Partial<Sender> = {}) => {
  handled.length = 0;
  return ocpi({
    baseUrl: "https://us.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: us,
    registry: connected("them", usCpo, [emsp, theirCpo], { endpoints }),
    handlers: { locations: { sender: locations(sender), receiver }, cdrs: { receiver: { getCdr: unused, postCdr: noted } } },
    ...more,
  });
};

/** A request of theirs: a GET, or a PUT when it has a body. */
const request = (path: string, body?: unknown, init: RequestInit = {}) =>
  new Request(`https://us.test/ocpi/2.2.1/${path}`, {
    method: body === undefined ? "GET" : "PUT",
    body: body === undefined ? undefined : JSON.stringify(body),
    ...init,
    headers: { Authorization: auth("from-them"), ...(init.headers as Record<string, string>) },
  });
const envelope = (data?: unknown, headers: Record<string, string> = {}) => Response.json({ status_code: 1000, data, timestamp: last_updated }, { headers });
const sent = async (res: Response | Promise<Response>) =>
  (await (await res).clone().json()) as { data?: unknown; status_code: number; status_message?: string };

/** The events of these two types: a refusal and its reason, or what failed. */
const troubles = (server: { on: ReturnType<typeof both>["on"] }): string[] => {
  const seen: string[] = [];
  const note = (e: OcpiEvent) =>
    e.type === "request.refused" ? seen.push(`refused ${e.reason} ${e.message}`) : e.type === "handler.failed" && seen.push(`failed ${e.error}`);
  server.on("*", (e) => void note(e));
  return seen;
};

describe("hooks around a handler", () => {
  test("run in the order of each list, one after the other, inside middleware and right around the handler", async () => {
    const order: string[] = [];
    const slow = (name: string) => async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(name);
    };
    const quick = (name: string) => () => void order.push(name);
    const around: ServerMiddleware = async (_req, next) => {
      order.push("middleware in");
      const answer = await next();
      order.push("middleware out");
      return answer;
    };
    const { getLocation } = locations();
    const server = both(
      {
        logging: () => void order.push("log"),
        requests: [around],
        beforeHandle: [slow("before 1"), v221.only("cdrs", quick("not for this one")), quick("before 2")],
        afterHandle: [slow("after 1"), v221.only("listLocations", quick("not for this one")), quick("after 2")],
      },
      {
        getLocation: (req) => {
          order.push("handler");
          return getLocation(req);
        },
      },
    );
    assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1"))), [200, 1000]);
    assert.deepEqual(order, ["middleware in", "before 1", "before 2", "handler", "after 1", "after 2", "middleware out", "log"]);
  });

  test("get what the handler gets, with the operation and the object: the very object the handler is given", async () => {
    const seen: Record<string, unknown>[] = [];
    const note = (req: object) => void seen.push({ ...req });
    const server = both({ beforeHandle: [note], afterHandle: [note] });
    await server.fetch(request("locations/NL/EMS/LOC1", theirs("LOC1"), { headers: { "X-Request-ID": "R1", "X-Correlation-ID": "C1" } }));
    const [[operation, req, body] = []] = handled;
    assert.equal(operation, "putLocation");
    const [before, after] = seen;
    assert.deepEqual(before, { ...req, body });
    assert.equal(before?.body, body);
    assert.equal(before?.values, req?.values);
    const { response, ...rest } = after ?? {};
    assert.deepEqual(rest, before);
    assert.deepEqual(response, { httpStatus: 200, ocpiStatus: 1000, message: "Success", headers: new Headers(), data: undefined });
    assert.ok(!("body" in (req as object)), "the handler has the object as its second argument");
    // An operation without an object has none.
    await server.fetch(request("locations/LOC1"));
    assert.deepEqual([seen[2]?.operation, seen[2]?.body, seen[2]?.params], ["getLocation", undefined, { location_id: "LOC1" }]);
  });

  test("beforeHandle refuses with an OcpiError: the hooks after it and the handler do not run, and middleware sees the answer", async () => {
    const seen: unknown[] = [];
    const server = both({
      requests: [
        async (_req, next) => {
          const answer = await next();
          seen.push(answer.ocpiStatus, answer.message);
          return answer;
        },
      ],
      beforeHandle: [
        v221.only("putLocation", async (req) => {
          if (!req.body.evses?.length) throw OcpiError.invalid("evses: must have at least one");
        }),
        () => void seen.push("the next hook"),
      ],
      afterHandle: [() => void seen.push("afterHandle")],
    });
    const events = troubles(server);
    const res = await server.fetch(request("locations/NL/EMS/LOC1", theirs("LOC1")));
    assert.deepEqual([...(await statusesOf(res)), (await sent(res)).status_message], [200, 2001, "evses: must have at least one"]);
    assert.deepEqual(seen, [2001, "evses: must have at least one"]);
    assert.equal(handled.length, 0);
    assert.deepEqual(events, ["refused invalid_request evses: must have at least one"]);
    assert.deepEqual(written.error, []);
    // OCPI's own code for what is not there, as when a handler says so.
    const hiding = both({ beforeHandle: [() => Promise.reject(OcpiError.notFound())] });
    assert.deepEqual(await statusesOf(hiding.fetch(request("locations/LOC1"))), [404, 2003]);
  });

  test("a hook that fails is answered 3000 without its error, before the handler and after it", async () => {
    const failing = () => {
      throw new Error("db.internal is down");
    };
    for (const hooks of [{ beforeHandle: [failing] }, { afterHandle: [failing] }]) {
      written.error.length = 0;
      const server = both(hooks);
      const events = troubles(server);
      const res = await server.fetch(request("locations/NL/EMS/LOC1", theirs("LOC1")));
      assert.deepEqual([...(await statusesOf(res)), (await sent(res)).status_message], [200, 3000, "Internal error"]);
      assert.deepEqual(events, ["failed db.internal is down"]);
      assert.equal(written.error.length, 1);
      assert.equal(handled.length, "afterHandle" in hooks ? 1 : 0);
    }
  });

  test("an object with issues, or of someone else, does not reach beforeHandle, but one with issues does under blockInvalidRequests: false", async () => {
    const seen: string[][] = [];
    const beforeHandle: v221.BeforeHandle[] = [(req) => void seen.push(req.issues.map((issue) => issue.path))];
    const { time_zone: _, ...incomplete } = theirs("LOC1");
    const server = both({ beforeHandle });
    assert.deepEqual(await statusesOf(server.fetch(request("locations/NL/EMS/LOC1", incomplete))), [200, 2001]);
    assert.deepEqual(await statusesOf(server.fetch(request("locations/NL/OTH/LOC1", { ...theirs("LOC1"), party_id: "OTH" }))), [404, 2001]);
    assert.deepEqual(await statusesOf(server.fetch(request("locations?limit=none"))), [200, 2001]);
    assert.deepEqual(seen, []);
    assert.deepEqual(await statusesOf(both({ beforeHandle, blockInvalidRequests: false }).fetch(request("locations/NL/EMS/LOC1", incomplete))), [200, 1000]);
    assert.deepEqual(seen, [["time_zone"]]);
  });

  test("req.values goes from middleware to each hook and to the handler", async () => {
    const add = (what: string) => (req: Pick<OcpiRequest, "values">) => void req.values.set("way", [...((req.values.get("way") as string[]) ?? []), what]);
    const ways: unknown[] = [];
    const server = both({
      requests: [
        (req, next) => {
          add("middleware")(req);
          return next();
        },
      ],
      beforeHandle: [add("one"), add("two")],
      afterHandle: [add("three"), (req) => void ways.push(req.values.get("way"))],
    });
    await server.fetch(request("locations/NL/EMS/LOC1", theirs("LOC1")));
    assert.deepEqual(ways, [["middleware", "one", "two", "three"]]);
    // The handler ran before the third, and the four share one map.
    assert.deepEqual(handled[0]?.[1].values.get("way"), ways[0]);
  });

  test("afterHandle runs only when the handler succeeded", async () => {
    let ran = 0;
    const answering = (getLocation: () => unknown, listLocations: () => unknown = unused) =>
      both({ afterHandle: [() => void ran++] }, { getLocation, listLocations } as never);
    const gone = () => {
      throw OcpiError.notFound();
    };
    assert.deepEqual(await statusesOf(answering(gone).fetch(request("locations/LOC1"))), [404, 2003]);
    assert.deepEqual(await statusesOf(answering(unused).fetch(request("locations/LOC1"))), [200, 3000]);
    // Nothing where OCPI has an object, and a list that is no page.
    assert.deepEqual(await statusesOf(answering(() => undefined).fetch(request("locations/LOC1"))), [200, 3000]);
    assert.deepEqual(await statusesOf(answering(unused, () => [location("LOC1")]).fetch(request("locations"))), [200, 3000]);
    assert.equal(ran, 0);
    assert.deepEqual(await statusesOf(answering(() => location("LOC1")).fetch(request("locations/LOC1"))), [200, 1000]);
    assert.equal(ran, 1);
  });

  test("the data and the headers afterHandle leaves are what is sent, and the next hook sees them", async () => {
    const seen: unknown[] = [];
    const server = both({
      afterHandle: [
        v221.only("getLocation", (req) => {
          req.response.data = { ...req.response.data, city: "Mumbai" };
          req.response.headers.set("X-Region", "west");
          req.response.headers.set("OCPI-from-party-id", "HUB");
          // The statuses stay a success's.
          Object.assign(req.response, { httpStatus: 500, ocpiStatus: 3000, message: "Changed" });
        }),
        v221.only("getLocation", (req) => void seen.push(req.response.data.city, req.response.headers.get("X-Region"))),
      ],
    });
    const res = await server.fetch(request("locations/LOC1"));
    const { data, status_message } = await sent(res);
    assert.deepEqual([...(await statusesOf(res)), status_message, (data as v221.Location).city], [200, 1000, "Success", "Mumbai"]);
    assert.deepEqual([res.headers.get("X-Region"), res.headers.get("OCPI-from-party-id"), res.headers.get("OCPI-to-party-id")], ["west", "HUB", "EMS"]);
    assert.deepEqual(seen, ["Mumbai", "west"]);
  });

  test("what afterHandle leaves is validated like a handler's result, and never another company's", async () => {
    const leaving = (data: unknown, more: Partial<Setup<"2.2.1">> = {}) =>
      both({ afterHandle: [(req) => void Object.assign(req.response, { data })], ...more });
    const { city: _, ...incomplete } = location("LOC1");
    for (const [path, data, error] of [
      ["locations/LOC1", incomplete, /getLocation returned an invalid object: city/],
      ["locations/LOC1", location("LOC1", { party_id: CiString.of("OTH") }), /returned an object of IN-OTH/],
      ["locations/LOC1", undefined, /an afterHandle hook left the answer to getLocation without its object/],
      ["locations", [incomplete], /listLocations returned an invalid object: \[0\]\.city/],
      ["locations", { items: [], total: 0 }, /an afterHandle hook left the answer to listLocations without its list/],
      ["locations", null, /without its list/],
    ] as const) {
      const server = leaving(data);
      const events = troubles(server);
      assert.deepEqual(await statusesOf(server.fetch(request(path))), [200, 3000], String(error));
      assert.match(events.join(), error);
    }
    const flagged: string[] = [];
    const server = leaving(incomplete, { blockInvalidResponses: false });
    server.on("object.flagged", (e) => void flagged.push(`${e.direction} ${e.object}`));
    assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1"))), [200, 1000]);
    assert.deepEqual(flagged, ["outgoing Location"]);
    // Whose it is counts whatever the settings.
    const other = leaving(location("LOC1", { party_id: CiString.of("OTH") }), { blockInvalidResponses: false });
    assert.deepEqual(await statusesOf(other.fetch(request("locations/LOC1"))), [200, 3000]);
  });

  test("headers a hook puts in place of the answer's are refused like data of another kind: the platform always gets an answer", async () => {
    for (const headers of [{ "X-Region": "west" }, { "X Region": "west" }, { "X-City": "\u092a\u0941\u0923\u0947" }, null]) {
      const server = both({ afterHandle: [(req) => void Object.assign(req.response, { headers })] });
      const events = troubles(server);
      assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1"))), [200, 3000]);
      assert.deepEqual(events, ["failed an afterHandle hook replaced the headers of the answer to getLocation: set them with headers.set()"]);
      // An operation that answers with nothing has headers too.
      assert.deepEqual(await statusesOf(server.fetch(request("locations/NL/EMS/LOC1", theirs("LOC1")))), [200, 3000]);
    }
  });

  test("a request has one event that says why it was not handled, whatever a middleware makes of the answer", async () => {
    const again: ServerMiddleware = async (_req, next) => {
      const answer = await next();
      if (answer.ocpiStatus !== 1000) throw new OcpiError(3000, "Busy", 503);
      return answer;
    };
    const eventsOf = async (hook: () => never) => {
      const server = both({ requests: [again], beforeHandle: [hook] });
      const events = troubles(server);
      assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1"))), [503, 3000]);
      return events;
    };
    assert.deepEqual(await eventsOf(unused), ["failed not used in this test"]);
    const refusing = () => {
      throw OcpiError.invalid("no");
    };
    assert.deepEqual(await eventsOf(refusing), ["refused invalid_request no"]);
  });

  test("the parties a hook gets are its own copies: the answer goes to who asked", async () => {
    const changing = ({ fromParty, toParty }: Pick<OcpiRequest, "fromParty" | "toParty">) => {
      for (const party of [fromParty, toParty]) Object.assign(party ?? {}, { party_id: "BAD" });
    };
    const res = await both({ beforeHandle: [changing] }).fetch(request("locations/LOC1"));
    assert.deepEqual([res.headers.get("OCPI-to-party-id"), res.headers.get("OCPI-from-party-id")], ["EMS", "ACM"]);
  });

  test("afterHandle gets the objects of a page. Leaving some out changes neither the total nor where the next page starts", async () => {
    const seen: unknown[] = [];
    const server = both({
      afterHandle: [
        v221.only("listLocations", ({ response }) => {
          seen.push(response.headers.get("X-Total-Count"), response.data.length);
          response.data = response.data.filter((l) => String(l.id) !== "LOC1");
        }),
      ],
    });
    const res = await server.fetch(request("locations?limit=2"));
    assert.deepEqual(
      ((await sent(res)).data as v221.Location[]).map((l) => l.id),
      ["LOC2"],
    );
    assert.deepEqual([...seen, res.headers.get("X-Total-Count")], ["5", 2, "5"]);
    assert.match(res.headers.get("Link") ?? "", /offset=2&limit=2/);
  });

  test("an operation that answers with nothing has no data, whatever a hook leaves there, and a posted CDR's URL is in the headers", async () => {
    let stored: string | null | undefined;
    const server = both({
      afterHandle: [
        (req) => {
          if (req.operation === "postCdr") stored = req.response.headers.get("Location");
          Object.assign(req.response, { data: { id: "LEFT" }, httpStatus: 500, ocpiStatus: 3000, message: "Changed" });
        },
      ],
    });
    const res = await server.fetch(request("cdrs", cdr({ country_code: "NL", party_id: CiString.of("EMS") }), { method: "POST" }));
    const { timestamp: _, ...body } = (await sent(res)) as Record<string, unknown>;
    // Nor does a hook change the statuses: throwing an OcpiError is how one says no.
    assert.deepEqual([res.status, body], [200, { status_code: 1000, status_message: "Success" }]);
    assert.equal(stored, "https://us.test/ocpi/2.2.1/cdrs/CDR1");
    assert.equal(res.headers.get("Location"), stored);
  });

  test("afterHandle may still refuse with an OcpiError: that is the answer, and the handler has done its work", async () => {
    const server = both({ afterHandle: [() => Promise.reject(new OcpiError(3000, "The queue is full", 503))] });
    const events = troubles(server);
    const res = await server.fetch(request("locations/NL/EMS/LOC1", theirs("LOC1")));
    assert.deepEqual([...(await statusesOf(res)), (await sent(res)).status_message], [503, 3000, "The queue is full"]);
    assert.equal(handled.length, 1);
    // As when a handler throws one: the request was not refused before it.
    assert.deepEqual(events, []);
  });

  test("a call made in a hook belongs to the request: it carries its correlation id", async () => {
    const ids: (string | null)[] = [];
    network((req) => {
      ids.push(req.headers.get("X-Correlation-ID"));
      return envelope();
    });
    const server = both({
      beforeHandle: [async () => void (await server.party(emsp).tariffs.putTariff(tariff))],
      afterHandle: [async () => void (await server.party(emsp).tariffs.putTariff(tariff))],
    });
    await server.fetch(request("locations/LOC1", undefined, { headers: { "X-Correlation-ID": "C1" } }));
    assert.deepEqual(ids, ["C1", "C1"]);
  });

  test("run only when a handler of yours does: not for versions, credentials or what is notImplemented", async () => {
    const ran: string[] = [];
    const note = (req: { operation: string }) => void ran.push(req.operation);
    const commands: v221.CommandsReceiver = {
      sendStartSession: notImplemented,
      sendStopSession: notImplemented,
      sendReserveNow: notImplemented,
      sendCancelReservation: notImplemented,
      sendUnlockConnector: () => ({ result: "ACCEPTED", timeout: 30 }),
    };
    const server = both({ handlers: { commands: { receiver: commands } }, beforeHandle: [note], afterHandle: [note] });
    const get = (path: string) => server.fetch(new Request(`https://us.test/ocpi/${path}`, { headers: { Authorization: auth("from-them") } }));
    for (const path of ["versions", "2.2.1", "2.2.1/credentials"]) assert.deepEqual(await statusesOf(get(path)), [200, 1000], path);
    const response_url = "https://them.test/results/1";
    const post = (command: string, body: object) =>
      sent(server.fetch(request(`commands/${command}`, { response_url, location_id: "LOC1", ...body }, { method: "POST" })));
    assert.deepEqual((await post("STOP_SESSION", { session_id: "S1" })).data, { result: "NOT_SUPPORTED", timeout: 0 });
    assert.deepEqual(ran, []);
    assert.deepEqual((await post("UNLOCK_CONNECTOR", { evse_uid: "E1", connector_id: "1" })).data, { result: "ACCEPTED", timeout: 30 });
    assert.deepEqual(ran, ["sendUnlockConnector", "sendUnlockConnector"]);
  });

  test("a hub's Hub Client Info: they run around a handler of yours and not without one, and what beforeHandle refuses is not kept", async () => {
    const info = { country_code: "NL", party_id: "NEW", role: "CPO", status: "CONNECTED", last_updated };
    const push = async (more: Partial<Setup<"2.2.1">>) => {
      const registry = connected("them", usCpo, [hubRow], { hub: true, hub_party_id: "NLHBX" });
      const statuses = await statusesOf(both({ registry, ...more }).fetch(request("hubclientinfo/NL/NEW", info)));
      return [...statuses, (await registry.listParties("them")).some((p) => p.party_id === "NEW")];
    };
    const handlers: Setup<"2.2.1">["handlers"] = { hubclientinfo: { receiver: { getClientInfo: unused, putClientInfo: noted } } };
    const refusing = [v221.only("putClientInfo", () => Promise.reject(OcpiError.invalid()))];
    assert.deepEqual(await push({ handlers }), [200, 1000, true]);
    assert.equal(handled.length, 1);
    assert.deepEqual(await push({ handlers, beforeHandle: refusing }), [200, 2001, false]);
    assert.deepEqual(await push({ beforeHandle: refusing }), [200, 1000, true]);
  });
});

describe("hooks around a call", () => {
  /** Notes each operation it is asked for. */
  const noting = (ran: string[]) => (call: { operation: string }) => void ran.push(call.operation);

  test("run in the order of each list, one after the other, outside your middleware", async () => {
    const order: string[] = [];
    network(() => {
      order.push("sent");
      return envelope();
    });
    const slow = (name: string) => async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(name);
    };
    const quick = (name: string) => () => void order.push(name);
    const around: ClientMiddleware = async (_call, next) => {
      order.push("middleware in");
      const answer = await next();
      order.push("middleware out");
      return answer;
    };
    const { party } = both({
      logging: () => void order.push("log"),
      calls: [around],
      beforeCall: [slow("before 1"), v221.onlyCalls("cdrs", quick("not for this one")), quick("before 2")],
      afterCall: [slow("after 1"), v221.onlyCalls("postCdr", quick("not for this one")), quick("after 2")],
    });
    await readOf(party(emsp).tariffs.putTariff(tariff));
    assert.deepEqual(order, ["before 1", "before 2", "middleware in", "sent", "middleware out", "log", "after 1", "after 2"]);
  });

  test("get the call as middleware does, without the token, and with the answer after it", async () => {
    network(() => envelope(theirs("LOC1"), { "X-Served-By": "them" }));
    const seen: Record<string, unknown>[] = [];
    let inMiddleware: object = {};
    const note = (call: object) => void seen.push({ ...call });
    const { party } = both({
      beforeCall: [note],
      afterCall: [note],
      calls: [
        (call, next) => {
          inMiddleware = { ...call, headers: new Headers(call.headers) };
          return next();
        },
      ],
    });
    const got = await dataOf(party(theirCpo).locations.getLocation({ location_id: "LOC1" }, { correlationId: "C1" }));
    const [before, after] = seen;
    assert.deepEqual(before, inMiddleware);
    assert.ok(before?.headers instanceof Headers);
    assert.equal(before.headers.get("Authorization"), null);
    const { response, ...call } = after ?? {};
    assert.deepEqual(call, inMiddleware);
    const { httpStatus, ocpiStatus, headers, data } = response as HookResponse<unknown>;
    assert.deepEqual([httpStatus, ocpiStatus, headers.get("X-Served-By")], [200, 1000, "them"]);
    assert.deepEqual(data, got);
    // The platform's message is there when it sent one, and the field is not when it did not.
    assert.equal("message" in (response as object), false);
    network(() => Response.json({ status_code: 1000, status_message: "Welcome", data: theirs("LOC1"), timestamp: last_updated }));
    await readOf(party(theirCpo).locations.getLocation({ location_id: "LOC1" }));
    assert.equal((seen.at(-1) as { response: HookResponse<unknown> }).response.message, "Welcome");
  });

  test("what beforeCall throws stops the call as it is: nothing is sent or logged, and the hooks after it do not run", async () => {
    let reached = 0;
    network(() => {
      reached++;
      return envelope();
    });
    const own = new Error("a test tariff");
    const { party } = both({
      calls: [
        (_call, next) => {
          reached++;
          return next();
        },
      ],
      beforeCall: [
        v221.onlyCalls("putTariff", (call) => {
          if (call.body.id === "T1") throw own;
        }),
        () => void reached++,
      ],
      afterCall: [() => void reached++],
    });
    await assert.rejects(party(emsp).tariffs.putTariff(tariff), (err: unknown) => err === own);
    assert.deepEqual([reached, written.info], [0, []]);
  });

  test("an object with issues, or one that is not yours, reaches neither beforeCall nor middleware, but one with issues does under blockInvalidRequests: false", async () => {
    network(() => envelope());
    const ran: string[] = [];
    let middleware = 0;
    const bad = { ...tariff, elements: [] };
    const { party } = both({
      beforeCall: [noting(ran)],
      calls: [
        (_call, next) => {
          middleware++;
          return next();
        },
      ],
    });
    await assert.rejects(party(emsp).tariffs.putTariff(bad), hasCode("invalid_object"));
    await assert.rejects(party(emsp).tariffs.putTariff({ ...tariff, party_id: CiString.of("OTH") }), hasCode("foreign_party"));
    assert.deepEqual([ran, middleware], [[], 0]);
    await readOf(
      both({ beforeCall: [noting(ran)], blockInvalidRequests: false })
        .party(emsp)
        .tariffs.putTariff(bad),
    );
    assert.deepEqual(ran, ["putTariff"]);
  });

  test("beforeCall changes nothing of the call: neither the object nor the headers", async () => {
    let body: unknown;
    let header: string | null = "not sent yet";
    network(async (req) => {
      header = req.headers.get("X-Hook");
      body = await req.json();
      return envelope();
    });
    const { party } = both({
      beforeCall: [
        (call) => {
          Object.assign(call.body as object, { currency: "EUR" });
          (call.headers as Headers).set("X-Hook", "1");
        },
      ],
    });
    await readOf(party(emsp).tariffs.putTariff({ ...tariff }));
    assert.deepEqual([(body as v221.Tariff).currency, header], ["INR", null]);
  });

  test("afterCall runs only when the outcome is valid or invalid: not for a refusal, no answer, or one that cannot be read", async () => {
    const ran: string[] = [];
    const { party } = both({ afterCall: [noting(ran)], retry: { attempts: 1 } });
    const { getLocation, listLocations } = party(theirCpo).locations;
    const outcomes: string[] = [];
    const call = async <R extends { outcome: string }>(answer: () => Response | Promise<Response>, made: Promise<R> | (() => Promise<R>)) => {
      network(answer);
      outcomes.push((await (typeof made === "function" ? made() : made)).outcome);
    };
    await call(
      () => Response.json({ status_code: 2003, timestamp: last_updated }, { status: 404 }),
      () => getLocation({ location_id: "LOC1" }),
    );
    await call(
      () => Promise.reject(new Error("no route")),
      () => getLocation({ location_id: "LOC1" }),
    );
    await call(
      () => envelope(),
      () => getLocation({ location_id: "LOC1" }),
    );
    // An object of another company, alone or as the list's only one: the list is read, with it rejected.
    await call(
      () => envelope({ ...theirs("LOC1"), party_id: "OTH" }),
      () => getLocation({ location_id: "LOC1" }),
    );
    await call(
      () => new Response("<html>"),
      () => listLocations(),
    );
    assert.deepEqual(outcomes.splice(0), ["refused", "unreachable", "unreadable", "unreadable", "unreadable"]);
    assert.deepEqual(ran, []);
    for (const answer of [theirs("LOC1"), { id: "LOC1" }])
      await call(
        () => envelope(answer),
        () => getLocation({ location_id: "LOC1" }),
      );
    await call(
      () => envelope([{ ...theirs("LOC1"), party_id: "OTH" }]),
      () => listLocations(),
    );
    assert.deepEqual(outcomes, ["valid", "invalid", "valid"]);
    assert.deepEqual(ran, ["getLocation", "getLocation", "listLocations"]);
  });

  test("afterCall gets the objects of a page, also those with issues but not the rejected ones, and what a middleware answered in place of the platform", async () => {
    const seen: string[][] = [];
    const noteIds: v221.AfterCall = v221.onlyCalls("listLocations", (call) => void seen.push(call.response.data.map((l) => String(l.id))));
    const list = [theirs("LOC1"), { id: "LOC2" }, theirs("LOC3"), { ...theirs("LOC4"), party_id: "OTH" }];
    network(() => envelope(list));
    const { data, page } = await readOf(
      both({ afterCall: [noteIds] })
        .party(theirCpo)
        .locations.listLocations(),
    );
    assert.deepEqual([data.length, page.rejected.length], [3, 1]);
    const answering: ClientMiddleware = async (_call, next) => ({ ...(await next()), data: [theirs("LOC9")] });
    await readOf(
      both({ afterCall: [noteIds], calls: [answering] })
        .party(theirCpo)
        .locations.listLocations(),
    );
    assert.deepEqual(seen, [["LOC1", "LOC2", "LOC3"], ["LOC9"]]);
  });

  test("a call that answers with nothing has no data in afterCall, and where a posted CDR is kept is in its headers", async () => {
    const seen: unknown[] = [];
    network((req) => envelope({ said: "by a chatty platform" }, req.method === "POST" ? { Location: "/ocpi/cdrs/1" } : {}));
    const { party } = both({ afterCall: [({ response }) => void seen.push(response.data, response.headers.get("Location"))] });
    assert.equal(await dataOf(party(emsp).tariffs.putTariff(tariff)), undefined);
    assert.equal(await dataOf(party(emsp).cdrs.postCdr(cdr(usCpo as never))), "https://them.test/ocpi/cdrs/1");
    assert.deepEqual(seen, [undefined, null, undefined, "/ocpi/cdrs/1"]);
  });

  test("what afterCall puts in the answer's place is not what the call answers with, and what it throws is thrown by the call", async () => {
    network((req) => envelope(req.url.endsWith("LOC1") ? theirs("LOC1") : [theirs("LOC1")], { "X-Total-Count": "1" }));
    const { locations: replaced } = both({ afterCall: [(call) => void Object.assign(call.response, { data: "replaced", headers: new Headers() })] }).party(
      theirCpo,
    );
    assert.equal((await dataOf(replaced.getLocation({ location_id: "LOC1" }))).city, "Pune");
    const { data: items, page } = await readOf(replaced.listLocations());
    assert.deepEqual([items.length, page.total], [1, 1]);
    // Nor does a header it sets reach the call and the answer that a middleware has kept.
    const kept: Headers[] = [];
    const keeping: ClientMiddleware = async (call, next) => {
      const answer = await next();
      kept.push(call.headers, answer.headers);
      return answer;
    };
    const marking: v221.AfterCall = (call) => {
      for (const headers of [call.headers as Headers, call.response.headers]) headers.set("X-Seen", "1");
    };
    await readOf(
      both({ calls: [keeping], afterCall: [marking] })
        .party(theirCpo)
        .locations.getLocation({ location_id: "LOC1" }),
    );
    assert.deepEqual(
      kept.map((headers) => headers.get("X-Seen")),
      [null, null],
    );
    const own = new Error("the disk is full");
    const { locations: failing } = both({ afterCall: [() => Promise.reject(own)] }).party(theirCpo);
    await assert.rejects(failing.getLocation({ location_id: "LOC1" }), (err: unknown) => err === own);
    await assert.rejects(failing.listLocations(), (err: unknown) => err === own);
  });

  test("run once for a call, however often its GET is tried again and its page asked for again", async () => {
    const urls: string[] = [];
    const asked: (string | null)[] = [];
    const ran: string[] = [];
    const total = { value: 4 };
    let failures = 1;
    network((req) => {
      urls.push(req.url);
      asked.push(req.headers.get("OCPI-to-party-id"));
      if (failures-- > 0) return new Response("", { status: 503 });
      const offset = Number(new URL(req.url).searchParams.get("offset") ?? "0");
      const Link = `<${url(`locations?offset=${offset + 2}`)}>; rel="next"`;
      return envelope([theirs(`LOC${offset + 1}`)], { "X-Total-Count": String(total.value), ...(offset + 2 < total.value ? { Link } : {}) });
    });
    const { party } = both({
      retry: { delayMs: 0 },
      beforeCall: [
        (call) => {
          ran.push(`before ${call.url}`);
          // Its own copy: the page asked for again goes to the same party.
          Object.assign(call.toParty ?? {}, { party_id: "BAD" });
        },
      ],
      afterCall: [(call) => void ran.push(`after ${call.url}`)],
    });
    const { listLocations } = party(theirCpo).locations;
    const { page } = await readOf(listLocations());
    assert.deepEqual([urls.length, ran.length], [2, 2]);
    // An object left the list, so the second page is asked for again, one place earlier.
    total.value = 3;
    ran.length = 0;
    await readOf(listLocations({ next: page.next }));
    assert.deepEqual(urls.slice(2), [url("locations?offset=2"), url("locations?offset=1")]);
    assert.deepEqual([...new Set(asked)], ["EMS"]);
    assert.deepEqual(ran, [`before ${url("locations?offset=2")}`, `after ${url("locations?offset=1")}`]);
  });

  test("run for a call to a URL the platform gave, too", async () => {
    network(() => envelope());
    const ran: string[] = [];
    const { party } = both({ beforeCall: [noting(ran)], afterCall: [noting(ran)] });
    await readOf(party(emsp).commands.postCommandResult(UrlString.of(url("results/1")), { result: "ACCEPTED" }));
    assert.deepEqual(ran, ["postCommandResult", "postCommandResult"]);
  });

  test("what a server calls itself, in a handshake and to read a hub's parties, runs none, and no middleware of the client's", async () => {
    const ran: string[] = [];
    const make = (name: string, identities: Party[]) =>
      ocpi({
        baseUrl: `https://${name}.test/ocpi`,
        ocpiVersion: "2.2.1",
        identities,
        registry: memoryPlatformRegistry(),
        beforeCall: [noting(ran)],
        afterCall: [noting(ran)],
        beforeHandle: [noting(ran)],
        afterHandle: [noting(ran)],
      });
    const a = make("a", us);
    const b = make("b", [{ country_code: "NL", party_id: "EMS", role: "EMSP", business_details }]);
    network((req) => (new URL(req.url).host === "a.test" ? a : b).fetch(req));
    await b.acceptInvite(await a.createInvite());
    assert.deepEqual(ran, []);
    const asked: string[] = [];
    network((req) => {
      asked.push(new URL(req.url).pathname);
      return envelope([]);
    });
    const registry = connected("them", usCpo, [hubRow], { hub: true, hub_party_id: "NLHBX", endpoints });
    const aroundCalls: string[] = [];
    const calls: ClientMiddleware[] = [
      (call, next) => {
        aroundCalls.push(call.operation);
        return next();
      },
    ];
    await both({ registry, beforeCall: [noting(ran)], afterCall: [noting(ran)], calls }).syncParties("them");
    assert.deepEqual([asked.length, ran, aroundCalls], [1, [], []]);
  });
});

describe("the four lists", () => {
  test("a request runs the server's hooks only, and a call the client's only", async () => {
    network(() => envelope());
    const ran: string[] = [];
    const { fetch, party } = both({
      beforeHandle: [(req) => void ran.push(`beforeHandle ${req.operation}`)],
      afterHandle: [(req) => void ran.push(`afterHandle ${req.operation}`)],
      beforeCall: [(call) => void ran.push(`beforeCall ${call.operation}`)],
      afterCall: [(call) => void ran.push(`afterCall ${call.operation}`)],
    });
    await fetch(request("locations/LOC1"));
    await readOf(party(emsp).tariffs.putTariff(tariff));
    assert.deepEqual(ran, ["beforeHandle getLocation", "afterHandle getLocation", "beforeCall putTariff", "afterCall putTariff"]);
  });

  test("are read when the client and the server are made: a hook added to a list later does not run", async () => {
    network(() => envelope());
    const lists: Required<Pick<Setup<"2.2.1">, "beforeHandle" | "afterHandle" | "beforeCall" | "afterCall">> = {
      beforeHandle: [],
      afterHandle: [],
      beforeCall: [],
      afterCall: [],
    };
    const server = both(lists);
    for (const list of Object.values(lists)) list.push(unused);
    assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1"))), [200, 1000]);
    await readOf(server.party(emsp).tariffs.putTariff(tariff));
  });
});

describe("only and onlyCalls", () => {
  type Named = { module: string; operation: string };
  /** Of these requests, the operations a hook is run for. */
  const runsFor = (limit: unknown, names: string | string[]) => {
    const ran: string[] = [];
    const hook = (limit as (names: string | string[], hook: (subject: Named) => void) => (subject: Named) => void)(names, (s) => void ran.push(s.operation));
    for (const [module, operation] of [
      ["locations", "getLocation"],
      ["locations", "putLocation"],
      ["cdrs", "postCdr"],
      ["tariffs", "putTariff"],
    ] as const)
      hook({ module, operation });
    return ran.join(" ");
  };

  test("a hook runs for the modules and the operations named, one or a list", () => {
    for (const limit of [v221.only, v221.onlyCalls, v230.only, v230.onlyCalls]) {
      assert.equal(runsFor(limit, "postCdr"), "postCdr");
      assert.equal(runsFor(limit, "locations"), "getLocation putLocation");
      assert.equal(runsFor(limit, ["putTariff", "locations"]), "getLocation putLocation putTariff");
      assert.equal(runsFor(limit, ["locations", "getLocation"]), "getLocation putLocation");
      assert.equal(runsFor(limit, "tokens"), "");
    }
  });

  test("a name the version does not have, or that is never yours, is refused: such a hook would never run", () => {
    const refused = (limit: unknown, names: unknown, message: RegExp, hook: unknown = () => undefined) =>
      assert.throws(
        () => (limit as (names: unknown, hook: unknown) => unknown)(names, hook),
        (err: unknown) => hasCode("invalid_config")(err) && message.test(err.message),
      );
    refused(v221.only, "location", /^only: OCPI 2\.2\.1 has no module or operation that you serve named location$/);
    refused(v221.onlyCalls, ["postCdr", "postCDR"], /^onlyCalls: OCPI 2\.2\.1 has no module or operation that you call named postCDR$/);
    // What ocpikit answers and sends itself.
    for (const name of ["credentials", "versions", "getVersions", "postCredentials"]) refused(v221.only, name, /has no module or operation/);
    // Only a hub serves Hub Client Info's list, and only a hub pushes it.
    refused(v221.only, "listClientInfos", /that you serve/);
    refused(v221.onlyCalls, "putClientInfo", /that you call/);
    assert.ok(v221.only("putClientInfo", () => undefined) && v221.onlyCalls("listClientInfos", () => undefined));
    // Payments and bookings came with OCPI 2.3.0.
    refused(v221.only, "payments", /OCPI 2\.2\.1/);
    assert.ok(v230.only(["payments", "postBooking"], () => undefined));
    refused(v221.only, [], /^only: name at least one module or operation$/);
    refused(v221.only, undefined, /^only: OCPI 2\.2\.1 has no module/);
    refused(v221.only, "postCdr", /^only: its second argument, the hook, must be a function$/, "audit");
  });

  test("the types: the operation says what the object and the answer are, and what could not work does not compile", () => {
    // The compiler checks this test (npm run typecheck). Nothing here is run.
    const check = (server: Pick<Setup<"2.2.1">, "beforeHandle" | "afterHandle">, client: Pick<Setup<"2.2.1">, "beforeCall" | "afterCall">) => [server, client];
    const later = (keep: (received: v221.CDR) => void) => {
      check(
        {
          beforeHandle: [
            v221.only("postCdr", (req) => keep(req.body)),
            v221.only("locations", (req) => {
              if (req.operation === "putLocation") return void req.body.evses?.length;
              // @ts-expect-error a PATCH need not carry every field, and a GET carries no object
              req.body.city.length;
            }),
            v221.only(["postCdr", "putSession"], (req) => void req.body.currency.length),
            v221.only("getToken", (req) => void [req.params.token_uid.length, req.query.type?.length, req.body satisfies undefined]),
            (req) => {
              if (req.operation === "postCdr") keep(req.body);
              // @ts-expect-error there is no answer yet
              req.response;
            },
          ],
          afterHandle: [
            v221.only("getLocation", (req) => void req.response.data.city.length),
            v221.only("listCdrs", (req) => req.response.data.forEach(keep)),
            v221.only("postCdr", (req) => void [req.response.data satisfies undefined, req.body.id]),
            // The one answer that is a plain value, not an object.
            v221.only("putChargingPreferences", (req) => {
              req.response.data satisfies v221.ChargingPreferencesResponse;
              req.response.data = "ACCEPTED";
            }),
          ],
        },
        {
          beforeCall: [
            v221.onlyCalls("postCdr", (call) => keep(call.body)),
            v221.onlyCalls("hubclientinfo", (call) => void (call.operation satisfies "listClientInfos")),
          ],
          afterCall: [
            v221.onlyCalls("listLocations", (call) => void call.response.data[0]?.city),
            v221.onlyCalls("authorizeToken", (call) => void call.response.data.allowed),
            v221.onlyCalls("putChargingPreferences", (call) => void (call.response.data satisfies v221.ChargingPreferencesResponse)),
            v221.onlyCalls("listCdrs", (call) => call.response.data.forEach(keep)),
          ],
        },
      );
      // On their own, with the type that says which list they are for.
      const audit: v221.AfterHandle = (req) => void [req.platform.id, req.operation, req.response.ocpiStatus.toFixed()];
      const audited: v221.AfterHandle = v221.only("postCdr", (req) => audit(req));
      // One that says none runs before, and does after too.
      const euroOnly = v221.only("postCdr", (req) => void req.body.currency);
      check({ beforeHandle: [euroOnly], afterHandle: [euroOnly, audit, audited] }, {});
      const terminals: v230.BeforeHandle = v230.only("postTerminal", (req) => void req.body.terminal_id);
      const v23: Pick<Setup<"2.3.0">, "beforeHandle"> = { beforeHandle: [terminals] };

      // @ts-expect-error no such module
      v221.only("location", () => undefined);
      // @ts-expect-error OCPI 2.2.1 has no payments
      v221.only("payments", () => undefined);
      // @ts-expect-error a CDR has no evses
      v221.only("postCdr", (req) => void req.body.evses);
      v221.only("postCdr", (req) => {
        // @ts-expect-error the object is not to be changed
        req.body.currency = "EUR";
      });
      // @ts-expect-error a hook answers with nothing: its result would go nowhere
      v221.only("postCdr", (req) => ({ ...req.body }));
      // @ts-expect-error a header is set in middleware
      v221.onlyCalls("postCdr", (call) => call.headers.set("X-Key", "1"));
      // @ts-expect-error a hook that reads the answer cannot run before there is one
      check({ beforeHandle: [audit] }, {});
      // @ts-expect-error a request's hook is not a call's
      check({}, { beforeCall: [euroOnly] });
      // @ts-expect-error a call's hook is not a request's
      check({ beforeHandle: [v221.onlyCalls("postCdr", () => undefined)] }, {});
      // @ts-expect-error a hook of the other version
      check({ beforeHandle: [terminals] }, {});
      const changes: v221.AfterHandle = v221.only("listLocations", (req) => {
        req.response.data = [];
        // @ts-expect-error data of another kind
        req.response.data = 4;
      });
      const reads: v221.AfterCall = v221.onlyCalls("listLocations", (call) => {
        // @ts-expect-error the answer to a call is only read
        call.response.data = [];
        // @ts-expect-error and so are its objects: they are what the call answers with
        for (const location of call.response.data) location.city = "Mumbai";
      });
      const inPlace: v221.AfterHandle = v221.only("getLocation", (req) => {
        // @ts-expect-error it may be the handler's own copy: another object is put in its place
        req.response.data.city = "Mumbai";
      });
      check({ afterHandle: [inPlace] }, {});
      check({ afterHandle: [changes] }, { afterCall: [reads] });
      return v23;
    };
    void later;
  });
});
