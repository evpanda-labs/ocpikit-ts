// What runs around every request a server answers and around every call a
// client makes: logging, authentication, and two lists of middleware that
// never see each other's. Then what is settled before middleware runs: which
// operation a request is for, and whose objects an answer may hold.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type {
  Authentication,
  ClientCall,
  ClientMiddleware,
  Endpoint,
  LogLine,
  Next,
  OcpiRequest,
  OcpiResponse,
  Party,
  Platform,
  ServerMiddleware,
  ServerRequest,
  v221,
} from "../src/index.ts";
import { CiString, DateTime, Decimal, memoryPlatformRegistry, OcpiError, PlatformError } from "../src/index.ts";
import type { Setup } from "./stand-ins.ts";
import { auth, connected, hasCode, network, ocpi, outcomeOf, readOf, standIns, statusesOf, unused, written } from "./stand-ins.ts";

standIns();

const business_details = { name: "Example" };
const cpoUs: Party = { country_code: "IN", party_id: "CPO", role: "CPO", business_details };
const emsp: Party = { country_code: "NL", party_id: "EMS", role: "EMSP" };
const endpoints: Endpoint[] = [
  { identifier: "tokens", role: "SENDER", url: "https://emsp.test/tokens" },
  { identifier: "tariffs", role: "RECEIVER", url: "https://emsp.test/tariffs" },
];
const last_updated = DateTime.of("2026-10-26T10:00:00Z");

const location = (id: string, party = "CPO"): v221.Location => ({
  country_code: "IN",
  party_id: CiString.of(party),
  id: CiString.of(id),
  publish: true,
  address: "Main Road 1",
  city: "Pune",
  country: "IND",
  coordinates: { latitude: "18.520430", longitude: "73.856743" },
  time_zone: "Asia/Kolkata",
  last_updated,
});
const tariff: v221.Tariff = {
  country_code: "IN",
  party_id: CiString.of("CPO"),
  id: CiString.of("T1"),
  currency: "INR",
  elements: [{ price_components: [{ type: "ENERGY", price: Decimal.of("15.00"), step_size: 1 }] }],
  last_updated,
};

type GetLocation = v221.LocationsSender["getLocation"];

/** A CPO connected to one eMSP. Its getLocation is the one given. */
const cpo = (more: Partial<Setup<"2.2.1">> = {}, getLocation: GetLocation = (req) => location(String(req.params.location_id))) =>
  ocpi({
    baseUrl: "https://cpo.test/ocpi",
    ocpiVersion: "2.2.1",
    identities: [cpoUs],
    registry: connected("emsp", cpoUs, [emsp], { endpoints }),
    handlers: { locations: { sender: { listLocations: () => ({ items: [], total: 0 }), getLocation, getEvse: unused, getConnector: unused } } },
    ...more,
  });

/** A request the eMSP sends: a GET of one location, unless it is said to be another. */
const request = (path = "locations/LOC1", init: RequestInit = {}) =>
  new Request(`https://cpo.test/ocpi/2.2.1/${path}`, { ...init, headers: { Authorization: auth("from-emsp"), ...(init.headers as Record<string, string>) } });

/** An answer of a platform. */
const envelope = (data?: unknown, status_code = 1000, status = 200) =>
  Response.json({ status_code, ...(status_code === 1000 ? {} : { status_message: "Not today" }), data, timestamp: last_updated }, { status });

/** Middleware that looks at each request or call, and lets it go on. */
const noting =
  <T>(look: (subject: T) => void) =>
  (subject: T, next: Next): Promise<OcpiResponse> => {
    look(subject);
    return next();
  };

const message = async (res: Response) => ((await res.clone().json()) as { status_message?: string }).status_message;

describe("server middleware", () => {
  test("runs after authentication and inside logging, in the order of the list, around the handler", async () => {
    const order: string[] = [];
    const step =
      (name: string): ServerMiddleware =>
      async (_req, next) => {
        order.push(`${name} in`);
        const answer = await next();
        order.push(`${name} out`);
        return answer;
      };
    const server = cpo(
      {
        logging: () => void order.push("log"),
        authentication: () => {
          order.push("authentication");
          return "emsp";
        },
        requests: [step("a"), step("b")],
      },
      () => {
        order.push("handler");
        return location("LOC1");
      },
    );
    assert.deepEqual(await statusesOf(server.fetch(request())), [200, 1000]);
    assert.deepEqual(order, ["authentication", "a in", "b in", "handler", "b out", "a out", "log"]);
  });

  test("sees who is calling and which operation it is, without the token and before the body is read", async () => {
    let seen: ServerRequest | undefined;
    const server = cpo({
      requests: [
        (req, next) => {
          seen = req;
          return next();
        },
      ],
    });
    await server.fetch(request("locations/LOC1?x=1", { headers: { "X-Request-ID": "R1", "X-Correlation-ID": "C1", "X-Trace": "T1" } }));
    assert.ok(seen);
    const { platform, headers, values, ...rest } = seen;
    assert.deepEqual(rest, {
      toParty: { country_code: "IN", party_id: "CPO", role: "CPO" },
      fromParty: { country_code: "NL", party_id: "EMS" },
      module: "locations",
      operation: "getLocation",
      params: { location_id: "LOC1" },
      method: "GET",
      url: "https://cpo.test/ocpi/2.2.1/locations/LOC1?x=1",
      requestId: "R1",
      correlationId: "C1",
    });
    assert.deepEqual([platform.id, "incomingToken" in platform, "outgoingToken" in platform], ["emsp", false, false]);
    assert.deepEqual([headers.get("X-Trace"), headers.get("Authorization"), values.size], ["T1", null, 0]);
  });

  test("a request refused before it (an unknown token, an unknown URL) does not reach it", async () => {
    let ran = 0;
    const server = cpo({ requests: [noting(() => void ran++)] });
    assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1", { headers: { Authorization: auth("wrong") } }))), [401, 2000]);
    assert.deepEqual(await statusesOf(server.fetch(request("nothing/here"))), [404, 2000]);
    // A URL that is no endpoint is refused first, also without a token.
    assert.deepEqual(await statusesOf(server.fetch(new Request("https://cpo.test/ocpi/2.2.1/nothing/here"))), [404, 2000]);
    assert.equal(ran, 0);
  });

  test("next() resolves with every answer: a refusal, a body that is not JSON, and a handler that failed", async () => {
    const seen: [number, number | undefined, string | undefined][] = [];
    const noted: ServerMiddleware = async (_req, next) => {
      const answer = await next();
      seen.push([answer.httpStatus, answer.ocpiStatus, answer.message]);
      return answer;
    };
    const server = cpo({ requests: [noted, noted] }, (req) => {
      if (String(req.params.location_id) === "GONE") throw OcpiError.notFound();
      throw new Error("the database is down");
    });
    assert.deepEqual(await statusesOf(server.fetch(request("locations/GONE"))), [404, 2003]);
    assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1"))), [200, 3000]);
    assert.deepEqual(await statusesOf(server.fetch(request("credentials", { method: "PUT", body: "{" }))), [400, 2001]);
    // Each step sees the same answer, and what a handler threw stays here.
    const [gone, , failed, , notJson] = seen;
    assert.equal(seen.length, 6);
    assert.deepEqual(
      [gone?.slice(0, 2), failed, notJson?.slice(0, 2)],
      [
        [404, 2003],
        [200, 3000, "Internal error"],
        [400, 2001],
      ],
    );
  });

  test("refuses by throwing an OcpiError, before the body is read or the handler asked", async () => {
    let asked = 0;
    const server = cpo({ requests: [() => Promise.reject(new OcpiError(2000, "Too many requests", 429))] }, () => {
      asked++;
      return location("LOC1");
    });
    const reasons: string[] = [];
    server.on("request.refused", (e) => void reasons.push(e.reason));
    const refused = await server.fetch(request());
    assert.deepEqual([...(await statusesOf(refused)), await message(refused)], [429, 2000, "Too many requests"]);
    assert.deepEqual(reasons, ["invalid_request"]);
    const withBody = request("credentials", { method: "PUT", body: "{}" });
    assert.deepEqual(await statusesOf(server.fetch(withBody)), [429, 2000]);
    assert.deepEqual([asked, withBody.bodyUsed], [0, false]);
  });

  test("may answer without next(), and a status_code it leaves out follows from the HTTP status", async () => {
    let answer: OcpiResponse = { httpStatus: 200, ocpiStatus: undefined, headers: new Headers({ "X-Cache": "hit" }), data: { id: "CACHED" } };
    const server = cpo({ requests: [async () => answer] }, unused);
    const hit = await server.fetch(request());
    assert.deepEqual([...(await statusesOf(hit)), hit.headers.get("X-Cache")], [200, 1000, "hit"]);
    assert.deepEqual(((await hit.json()) as { data: unknown }).data, { id: "CACHED" });
    // The client's error for a 4xx, and the server's for a 5xx.
    answer = { httpStatus: 429, ocpiStatus: undefined, headers: new Headers(), data: undefined };
    assert.deepEqual(await statusesOf(server.fetch(request())), [429, 2000]);
    answer = { httpStatus: 503, ocpiStatus: undefined, headers: new Headers(), data: undefined };
    assert.deepEqual(await statusesOf(server.fetch(request())), [503, 3000]);
  });

  test("calling next() a second time is an error, and the handler ran once", async () => {
    let asked = 0;
    const twice: ServerMiddleware = async (_req, next) => {
      await next();
      return next();
    };
    const server = cpo({ requests: [(_req, next) => next(), twice] }, () => {
      asked++;
      return location("LOC1");
    });
    assert.deepEqual(await statusesOf(server.fetch(request())), [200, 3000]);
    assert.equal(asked, 1);
    assert.match(written.error.join(), /handler failed/);
    const errors: string[] = [];
    server.on("handler.failed", (e) => void errors.push(e.error));
    await server.fetch(request());
    assert.match(errors.join(), /middleware\[1\] called next\(\) twice/);
  });

  test("one that returns no answer is an error that says so", async () => {
    for (const nothing of [undefined, null, {}, { httpStatus: 200 }]) {
      const errors: string[] = [];
      const server = cpo({ requests: [(async () => nothing) as unknown as ServerMiddleware] });
      server.on("handler.failed", (e) => void errors.push(e.error));
      assert.deepEqual(await statusesOf(server.fetch(request())), [200, 3000]);
      assert.match(errors.join(), /middleware\[0\] must return the answer/);
    }
  });

  test("an answer it changes is what is sent, and one that cannot be written is answered 3000", async () => {
    const answering = async (change: (answer: OcpiResponse) => OcpiResponse) => {
      const res = await cpo({ requests: [async (_req, next) => change(await next())] }).fetch(request());
      return [...(await statusesOf(res)), ((await res.json()) as { data?: { city?: string } }).data?.city];
    };
    assert.deepEqual(await answering((a) => ({ ...a, data: { ...(a.data as object), city: "Mumbai" } })), [200, 1000, "Mumbai"]);
    const circular: Record<string, unknown> = {};
    circular.itself = circular;
    assert.deepEqual(await answering((a) => ({ ...a, data: circular })), [200, 3000, undefined]);
    assert.deepEqual(await answering((a) => ({ ...a, httpStatus: 42 })), [200, 3000, undefined]);
    assert.equal(written.error.length, 2);
  });

  test("the two ids and the content type are the request's own, whatever it answers with", async () => {
    const changing: ServerMiddleware = async (_req, next) => {
      const answer = await next();
      return { ...answer, headers: new Headers({ "X-Request-ID": "mine", "X-Correlation-ID": "mine", "Content-Type": "text/html" }) };
    };
    const res = await cpo({ requests: [changing] }).fetch(request("locations/LOC1", { headers: { "X-Request-ID": "R1", "X-Correlation-ID": "C1" } }));
    assert.deepEqual([res.headers.get("X-Request-ID"), res.headers.get("X-Correlation-ID"), res.headers.get("Content-Type")], ["R1", "C1", "application/json"]);
  });

  test("a routing header it sets on the answer is kept, and the ones it does not are filled in", async () => {
    const routingOf = (res: Response) =>
      ["to-country-code", "to-party-id", "from-country-code", "from-party-id"].map((name) => res.headers.get(`OCPI-${name}`)).join(" ");
    assert.equal(routingOf(await cpo().fetch(request())), "NL EMS IN CPO");
    const setting: ServerMiddleware = async (_req, next) => {
      const answer = await next();
      answer.headers.set("OCPI-to-party-id", "HUB");
      return answer;
    };
    assert.equal(routingOf(await cpo({ requests: [setting] }).fetch(request())), "NL HUB IN CPO");
  });

  test("req.values carries what it found to the handler, for that request only", async () => {
    const seen: unknown[] = [];
    const server = cpo(
      {
        requests: [
          (req, next) => {
            seen.push(req.values.size);
            req.values.set("tenant", req.platform.id);
            return next();
          },
        ],
      },
      (req) => {
        seen.push(req.values.get("tenant"));
        return location("LOC1");
      },
    );
    await server.fetch(request());
    await server.fetch(request());
    assert.deepEqual(seen, [0, "emsp", 0, "emsp"]);
  });

  test("the handler gets the request as middleware saw it, with the query and the issues", async () => {
    let inMiddleware: ServerRequest | undefined;
    let inHandler: OcpiRequest | undefined;
    const server = cpo(
      {
        requests: [
          (req, next) => {
            inMiddleware = req;
            return next();
          },
        ],
      },
      (req) => {
        inHandler = req;
        return location("LOC1");
      },
    );
    await server.fetch(request());
    assert.ok(inHandler);
    const { query, issues, ...rest } = inHandler;
    assert.deepEqual(rest, inMiddleware);
    assert.deepEqual([query, issues, rest.values === inMiddleware?.values], [{}, [], true]);
  });
});

describe("client middleware", () => {
  test("gets each call in the order of the list, and the headers it sets are sent", async () => {
    let seen: ClientCall | undefined;
    let sent: Headers | undefined;
    network((req) => {
      sent = req.headers;
      return envelope();
    });
    const order: string[] = [];
    const calls: ClientMiddleware[] = [
      async (call, next) => {
        order.push("a in");
        seen = call;
        call.headers.set("X-Gateway-Key", "G1");
        const answer = await next();
        order.push(`a out ${answer.httpStatus} ${answer.ocpiStatus}`);
        return answer;
      },
      (_call, next) => {
        order.push("b in");
        return next();
      },
    ];
    await readOf(cpo({ calls }).party(emsp).tariffs.putTariff(tariff, { correlationId: "C1" }));
    assert.deepEqual(order, ["a in", "b in", "a out 200 1000"]);
    assert.ok(seen);
    const { platform, headers, requestId, body, ...rest } = seen;
    assert.deepEqual(rest, {
      module: "tariffs",
      operation: "putTariff",
      fromParty: { country_code: "IN", party_id: "CPO", role: "CPO" },
      toParty: { country_code: "NL", party_id: "EMS" },
      params: { country_code: "IN", party_id: "CPO", tariff_id: "T1" },
      method: "PUT",
      url: "https://emsp.test/tariffs/IN/CPO/T1",
      correlationId: "C1",
    });
    assert.deepEqual([platform.id, "outgoingToken" in platform, body], ["emsp", false, tariff]);
    // The token is added after it: it never sees it, and it is sent.
    assert.deepEqual([headers.get("Authorization"), headers.get("X-Request-ID")], [null, requestId]);
    assert.deepEqual([sent?.get("X-Gateway-Key"), sent?.get("Authorization"), sent?.get("OCPI-to-party-id")], ["G1", auth("to-emsp"), "EMS"]);
  });

  test("the two ids of a call are ocpikit's own, whatever it sets", async () => {
    let call: ClientCall | undefined;
    let sent: Headers | undefined;
    network((req) => {
      sent = req.headers;
      return envelope();
    });
    const changing: ClientMiddleware = async (given, next) => {
      call = given;
      given.headers.set("X-Request-ID", "mine");
      given.headers.delete("X-Correlation-ID");
      return next();
    };
    await readOf(
      cpo({ calls: [changing] })
        .party(emsp)
        .tariffs.putTariff(tariff, { correlationId: "C1" }),
    );
    assert.deepEqual([sent?.get("X-Request-ID"), sent?.get("X-Correlation-ID")], [call?.requestId, "C1"]);
  });

  test("next() resolves with a refusal too, and the call then returns it", async () => {
    network(() => envelope(undefined, 2001, 200));
    const seen: unknown[] = [];
    const noted: ClientMiddleware = async (_call, next) => {
      const answer = await next();
      seen.push(answer.httpStatus, answer.ocpiStatus, answer.message);
      return answer;
    };
    const refused = await outcomeOf(
      cpo({ calls: [noted] })
        .party(emsp)
        .tariffs.putTariff(tariff),
      "refused",
    );
    assert.deepEqual([refused.httpStatus, refused.ocpiStatus, refused.message], [200, 2001, "Not today"]);
    assert.deepEqual(seen, [200, 2001, "Not today"]);
  });

  test("next() throws only when there was no answer, which the call returns as unreachable, and an error of its own reaches the caller as it is", async () => {
    network(() => Promise.reject(new Error("connect ECONNREFUSED")));
    let caught: unknown;
    const catching: ClientMiddleware = async (_call, next) => {
      try {
        return await next();
      } catch (err) {
        caught = err;
        throw err;
      }
    };
    const down = await outcomeOf(
      cpo({ calls: [catching] })
        .party(emsp)
        .tariffs.putTariff(tariff),
      "unreachable",
    );
    assert.ok(caught instanceof PlatformError);
    assert.equal(down.message, caught.message);
    const own = new Error("the circuit is open");
    await assert.rejects(
      cpo({ calls: [() => Promise.reject(own)] })
        .party(emsp)
        .tariffs.putTariff(tariff),
      (err: unknown) => err === own,
    );
  });

  test("may answer without next(): its answer is treated like the platform's", async () => {
    let called = 0;
    network(() => {
      called++;
      return envelope();
    });
    const answering = (data: unknown, httpStatus = 200) =>
      cpo({ calls: [async () => ({ httpStatus, ocpiStatus: httpStatus === 200 ? 1000 : undefined, headers: new Headers(), data })] }).party(emsp).tokens;
    const token = {
      country_code: "NL",
      party_id: "EMS",
      uid: "U1",
      type: "RFID",
      contract_id: "NL-EMS-C1",
      issuer: "Example",
      valid: true,
      whitelist: "ALLOWED",
      last_updated,
    };
    const listed = await outcomeOf(answering([token, { ...token, party_id: "OTH" }]).listTokens(), "valid");
    assert.deepEqual([listed.data.map((t) => String(t.uid)), listed.page.rejected.map((r) => r.issues.map((i) => i.rule))], [["U1"], [["owner"]]]);
    // An answer it made itself has no timestamp: it has no envelope.
    assert.equal(listed.timestamp, undefined);
    assert.equal((await outcomeOf(answering("a page", 503).listTokens(), "refused")).httpStatus, 503);
    const empty = await outcomeOf(answering(undefined).authorizeToken({ token_uid: "U1" }), "unreadable");
    assert.deepEqual(empty.issues, [{ path: "", rule: "no_data", message: "the response to authorizeToken carries no data" }]);
    assert.equal(called, 0);
  });

  test("an answer it makes a success of, keeping its data, has that data read as the platform's", async () => {
    // A partner that writes its status code as text: its envelope has none that OCPI knows.
    const quoted = (data: unknown) => new Response(JSON.stringify({ status_code: "1000", data, timestamp: last_updated }));
    const fixing: ClientMiddleware = async (_call, next) => ({ ...(await next()), ocpiStatus: 1000 });
    const { tokens, tariffs } = cpo({ calls: [fixing] }).party(emsp);
    const token = {
      country_code: "NL",
      party_id: "EMS",
      type: "RFID",
      contract_id: "NL-EMS-C1",
      issuer: "Example",
      valid: true,
      whitelist: "ALLOWED",
      last_updated,
    };
    network(() =>
      quoted([
        { ...token, uid: "U1" },
        { ...token, uid: "U2" },
      ]),
    );
    const listed = await outcomeOf(tokens.listTokens(), "valid");
    assert.deepEqual(
      listed.data.map((t) => String(t.uid)),
      ["U1", "U2"],
    );
    network(() => quoted(tariff));
    assert.equal(String((await outcomeOf(tariffs.getTariff({ tariff_id: "T1" }), "valid")).data.id), "T1");
  });

  test("an answer that is not JSON stays one, also when it passes on a copy of it", async () => {
    network(() => new Response("<html>Bad gateway</html>"));
    const passing: ClientMiddleware[] = [(_call, next) => next(), async (_call, next) => ({ ...(await next()) })];
    for (const middleware of passing) {
      const { issues } = await outcomeOf(
        cpo({ calls: [middleware] })
          .party(emsp)
          .tariffs.putTariff(tariff),
        "unreadable",
      );
      assert.deepEqual(issues, [{ path: "", rule: "not_json", message: "the response is not JSON" }]);
    }
    // Data of its own in place of none is not the platform's body.
    const own: ClientMiddleware = async (_call, next) => ({ ...(await next()), data: { id: "T1" } });
    const { issues } = await outcomeOf(
      cpo({ calls: [own] })
        .party(emsp)
        .tariffs.putTariff(tariff),
      "unreadable",
    );
    assert.deepEqual(issues, [{ path: "", rule: "no_envelope", message: "the response is not an OCPI envelope" }]);
  });

  test("calling next() a second time, or returning no answer, is an error, and the call was sent once", async () => {
    let called = 0;
    network(() => {
      called++;
      return envelope();
    });
    const twice: ClientMiddleware = async (_call, next) => {
      await next();
      return next();
    };
    await assert.rejects(
      cpo({ calls: [twice] })
        .party(emsp)
        .tariffs.putTariff(tariff),
      (err: unknown) => {
        return hasCode("invalid_middleware")(err) && err.message.includes("middleware[0] called next() twice");
      },
    );
    assert.equal(called, 1);
    const silent = (async () => undefined) as unknown as ClientMiddleware;
    await assert.rejects(
      cpo({ calls: [silent] })
        .party(emsp)
        .tariffs.putTariff(tariff),
      hasCode("invalid_middleware"),
    );
  });

  test("one that awaits next() late, or never, does not leave a failed call as a rejection nobody handled", async () => {
    network(() => envelope(undefined, 2000, 500));
    const unhandled: unknown[] = [];
    const note = (err: unknown) => void unhandled.push(err);
    process.on("unhandledRejection", note);
    const pause = () => new Promise((done) => setTimeout(done, 5));
    const late: ClientMiddleware = async (_call, next) => {
      const answer = next();
      await pause();
      return answer;
    };
    const never: ClientMiddleware = async (_call, next) => {
      void next();
      await pause();
      return { httpStatus: 200, ocpiStatus: 1000, headers: new Headers(), data: undefined };
    };
    const failing: ClientMiddleware = async () => {
      throw new Error("no answer");
    };
    const put = (first: ClientMiddleware) =>
      cpo({ calls: [first, failing] })
        .party(emsp)
        .tariffs.putTariff(tariff);
    await assert.rejects(put(late), /no answer/);
    await readOf(put(never));
    await pause();
    process.off("unhandledRejection", note);
    assert.deepEqual(unhandled, []);
  });

  test("a GET that is tried again is one call", async () => {
    let called = 0;
    network(() => (++called < 3 ? new Response("", { status: 503 }) : envelope([])));
    let ran = 0;
    const { party } = cpo({ retry: { attempts: 3, delayMs: 0 }, calls: [noting(() => void ran++)] });
    await readOf(party(emsp).tokens.listTokens());
    assert.deepEqual([called, ran, written.info.length], [3, 1, 1]);
  });
});

describe("the two lists", () => {
  test("a request runs the server's list only, and a call the client's only", async () => {
    network(() => envelope());
    const ran: string[] = [];
    const { fetch, party } = cpo({
      requests: [noting((req) => void ran.push(`request ${req.operation}`))],
      calls: [noting((call) => void ran.push(`call ${call.operation}`))],
    });
    await fetch(request());
    await readOf(party(emsp).tariffs.putTariff(tariff));
    assert.deepEqual(ran, ["request getLocation", "call putTariff"]);
  });

  test("a handshake: the platform's requests run the server's list, and the calls you make are logged and run none", async () => {
    const ran: string[] = [];
    const lines: string[] = [];
    const make = (name: string, identity: Party) =>
      ocpi({
        baseUrl: `https://${name}.test/ocpi`,
        ocpiVersion: "2.2.1",
        identities: [identity],
        registry: memoryPlatformRegistry(),
        logging: (line) => void lines.push(`${name} ${line.direction} ${line.method} ${line.url} ${line.httpStatus}`),
        requests: [noting((req) => void ran.push(`${name} ${req.operation}`))],
        calls: [noting((call) => void ran.push(`${name} calls ${call.operation}`))],
      });
    const a = make("a", cpoUs);
    const b = make("b", { country_code: "NL", party_id: "EMS", role: "EMSP", business_details });
    network((req) => (new URL(req.url).host === "a.test" ? a : b).fetch(req));
    await b.acceptInvite(await a.createInvite());
    assert.deepEqual(ran, ["a getVersions", "a getVersionDetails", "a postCredentials", "b getVersions", "b getVersionDetails"]);
    // Each of the five requests has two lines: the one who sent it, and the one who answered.
    assert.deepEqual(lines, [
      "a incoming GET /ocpi/versions 200",
      "b outgoing GET https://a.test/ocpi/versions 200",
      "a incoming GET /ocpi/2.2.1 200",
      "b outgoing GET https://a.test/ocpi/2.2.1 200",
      "b incoming GET /ocpi/versions 200",
      "a outgoing GET https://b.test/ocpi/versions 200",
      "b incoming GET /ocpi/2.2.1 200",
      "a outgoing GET https://b.test/ocpi/2.2.1 200",
      "a incoming POST /ocpi/2.2.1/credentials 200",
      "b outgoing POST https://a.test/ocpi/2.2.1/credentials 200",
    ]);
  });
});

describe("logging", () => {
  test("is on unless you turn it off: one line for each request and each call, a sentence with the method, the URL and the status", async () => {
    const { fetch, party } = cpo({ retry: { attempts: 1 } });
    network(() => envelope([]));
    await fetch(request("locations/LOC1?x=secret"));
    await fetch(request("locations/LOC1", { headers: { Authorization: "Token nobody" } }));
    await readOf(party(emsp).tokens.listTokens({ limit: 5 }));
    network(() => Promise.reject(new Error("no route")));
    await outcomeOf(party(emsp).tokens.listTokens(), "unreachable");
    assert.deepEqual(written.info, [
      "ocpikit: received GET /ocpi/2.2.1/locations/LOC1, answered 200",
      "ocpikit: received GET /ocpi/2.2.1/locations/LOC1, answered 401",
      "ocpikit: sent GET https://emsp.test/tokens, got 200",
      "ocpikit: sent GET https://emsp.test/tokens, no answer",
    ]);
  });

  test("off writes none", async () => {
    network(() => envelope([]));
    const { fetch, party } = cpo({ logging: false });
    await fetch(request());
    await readOf(party(emsp).tokens.listTokens());
    assert.deepEqual(written.info, []);
  });

  test("a function gets each line in place of the console", async () => {
    const lines: LogLine[] = [];
    network(() => envelope([]));
    const { fetch, party } = cpo({ logging: (line) => void lines.push(line) });
    await fetch(request("locations/LOC1", { headers: { "X-Request-ID": "R1", "X-Correlation-ID": "C1" } }));
    await fetch(request("nothing/here", { headers: { "X-Request-ID": "R2", "X-Correlation-ID": "C2" } }));
    await readOf(party(emsp).tokens.listTokens({}, { correlationId: "C3" }));
    const [ours, unknown, theirs] = lines.map(({ durationMs, ...line }) => {
      assert.ok(Number.isInteger(durationMs) && durationMs >= 0);
      return line;
    });
    const url = "/ocpi/2.2.1/locations/LOC1";
    assert.deepEqual(ours, {
      direction: "incoming",
      method: "GET",
      url,
      httpStatus: 200,
      platformId: "emsp",
      operation: "getLocation",
      requestId: "R1",
      correlationId: "C1",
    });
    assert.deepEqual(unknown, { direction: "incoming", method: "GET", url: "/ocpi/2.2.1/nothing/here", httpStatus: 404, requestId: "R2", correlationId: "C2" });
    const { requestId, ...call } = theirs ?? {};
    assert.ok(requestId);
    assert.deepEqual(call, {
      direction: "outgoing",
      method: "GET",
      url: "https://emsp.test/tokens",
      httpStatus: 200,
      platformId: "emsp",
      operation: "listTokens",
      correlationId: "C3",
    });
    assert.deepEqual(written.info, []);
  });

  test("a function that fails, now or later, is an error on the console and breaks nothing", async () => {
    const failing = [
      () => {
        throw new Error("the disk is full");
      },
      (() => Promise.reject(new Error("the disk is full"))) as () => void,
    ];
    for (const logging of failing) {
      written.error.length = 0;
      assert.deepEqual(await statusesOf(cpo({ logging }).fetch(request())), [200, 1000]);
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(
        written.error.map((line) => line.includes("the logging function failed")),
        [true],
      );
    }
  });
});

describe("authentication", () => {
  test("finds the platform by its token, encoded as OCPI says or as it is", async () => {
    const server = cpo();
    for (const Authorization of [auth("from-emsp"), "Token from-emsp"]) {
      assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1", { headers: { Authorization } }))), [200, 1000], Authorization);
    }
    for (const Authorization of [auth("to-emsp"), "", "Bearer from-emsp"]) {
      assert.deepEqual(await statusesOf(server.fetch(request("locations/LOC1", { headers: { Authorization } }))), [401, 2000], Authorization);
    }
  });

  test("your own answers with the platform's id: asked for each way to read the token, and once when there is none", async () => {
    const asked: unknown[] = [];
    const byGateway: Authentication = async ({ token, headers }) => {
      asked.push(token);
      return headers.get("X-Consumer") ?? undefined;
    };
    const server = cpo({ authentication: byGateway });
    const ask = (headers: Record<string, string>) => statusesOf(server.fetch(new Request("https://cpo.test/ocpi/2.2.1/locations/LOC1", { headers })));
    assert.deepEqual(await ask({ "X-Consumer": "emsp" }), [200, 1000]);
    assert.deepEqual(await ask({ "X-Consumer": "emsp", Authorization: auth("T1") }), [200, 1000]);
    assert.deepEqual(asked, [undefined, "T1"]);
    // No id, or one the registry does not have.
    assert.deepEqual(await ask({ Authorization: auth("T1") }), [401, 2000]);
    assert.deepEqual(asked.slice(2), ["T1", Buffer.from("T1").toString("base64")]);
    assert.deepEqual(await ask({ "X-Consumer": "nobody" }), [401, 2000]);
  });

  test("your own cannot let a suspended platform in", async () => {
    const registry = connected("emsp", cpoUs, [emsp], { status: "SUSPENDED" });
    assert.deepEqual(await statusesOf(cpo({ registry, authentication: () => "emsp" }).fetch(request())), [401, 2000]);
  });

  test("your own refuses in its own words with an OcpiError, and any other error is answered 500 without it", async () => {
    const busy = await cpo({ authentication: () => Promise.reject(new OcpiError(2000, "Try later", 429)) }).fetch(request());
    assert.deepEqual([...(await statusesOf(busy)), await message(busy)], [429, 2000, "Try later"]);
    const failing: Authentication = ({ token }) => {
      throw new Error(`no answer for ${token}`);
    };
    const down = await cpo({ authentication: failing }).fetch(request());
    assert.deepEqual([...(await statusesOf(down)), await message(down)], [500, 3000, "Internal error"]);
    assert.equal(written.error.length, 1);
  });

  test("your own must know the token of an invite too, and then a platform can register", async () => {
    const registry = memoryPlatformRegistry();
    const authentication: Authentication = async ({ token }) => (token === undefined ? undefined : (await registry.getPlatformByToken(token))?.id);
    const a = cpo({ registry, authentication });
    const identity: Party = { country_code: "NL", party_id: "EMS", role: "EMSP", business_details };
    const b = ocpi({ baseUrl: "https://b.test/ocpi", ocpiVersion: "2.2.1", identities: [identity], registry: memoryPlatformRegistry() });
    network((req) => (new URL(req.url).host === "cpo.test" ? a : b).fetch(req));
    const invite = await a.createInvite();
    await b.acceptInvite(invite);
    assert.equal((await registry.getPlatformById(invite.platformId))?.status, "REGISTERED");
  });
});

describe("both sides of a module on one server", () => {
  const bothCpo: Party = { country_code: "IN", party_id: "ACM", role: "CPO", business_details };
  const both: Party[] = [bothCpo, { ...bothCpo, role: "EMSP" }];
  const theirCpo: Party = { country_code: "NL", party_id: "BTH", role: "CPO" };
  const theirEmsp: Party = { ...theirCpo, role: "EMSP" };

  /** Which operation answers a request, when we are a CPO and an eMSP and the platform has these parties. */
  const answers = async (parties: Party[], method: string, path: string, body?: unknown, more: Partial<Platform> = {}, from?: string) => {
    let operation: string | undefined;
    let logged: string | undefined;
    const answering = new Proxy({}, { get: (_target, name) => (typeof name === "string" && name !== "then" ? unused : undefined), has: () => true });
    const server = ocpi({
      baseUrl: "https://cpo.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: both,
      registry: connected("both", bothCpo, parties, more),
      handlers: {
        locations: { sender: answering, receiver: answering },
        chargingprofiles: { sender: answering, receiver: answering },
      } as never,
      requests: [
        async (req) => {
          operation = req.operation;
          return { httpStatus: 200, ocpiStatus: 1000, headers: new Headers(), data: undefined };
        },
      ],
      logging: (line) => {
        logged = line.operation;
      },
    });
    const named: Record<string, string> = from === undefined ? {} : { "OCPI-from-country-code": from.slice(0, 2), "OCPI-from-party-id": from.slice(3) };
    const headers = { Authorization: auth("from-both"), ...named };
    const res = await server.fetch(
      new Request(`https://cpo.test/ocpi/2.2.1/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    if (operation !== undefined) assert.equal(logged, operation);
    return operation ?? (await statusesOf(res)).join(" ");
  };

  test("a platform on one side of it means our other side, whatever the URL looks like", async () => {
    // Three segments: the owner and id of a CPO's location, or the location, EVSE and connector of ours.
    assert.equal(await answers([theirCpo], "GET", "locations/NL/BTH/LOC1"), "getLocation");
    assert.equal(await answers([theirEmsp], "GET", "locations/LOC1/E1/1"), "getConnector");
    assert.equal(await answers([theirEmsp], "GET", "locations/NL/BTH/LOC1"), "getConnector");
  });

  test("a platform on both sides of it means its own object when the URL starts with its codes, and ours when not", async () => {
    const parties = [theirCpo, theirEmsp];
    assert.equal(await answers(parties, "GET", "locations/NL/BTH/LOC1"), "getLocation");
    assert.equal(await answers(parties, "GET", "locations/LOC1/E1/1"), "getConnector");
    assert.equal(await answers(parties, "GET", "locations/LOC1"), "getLocation");
    assert.equal(await answers(parties, "PUT", "locations/NL/BTH/LOC1", {}), "putLocation");
  });

  test("a hub that does not say which party asks may mean any party behind it", async () => {
    const parties: Party[] = [theirCpo, { country_code: "NL", party_id: "HBX", role: "HUB" }];
    const hub = { hub: true, hub_party_id: "NLHBX" };
    assert.equal(await answers(parties, "GET", "locations/NL/BTH/LOC1", undefined, hub), "getLocation");
    assert.equal(await answers([...parties, theirEmsp], "GET", "locations/LOC1/E1/1", undefined, hub), "getConnector");
  });

  test("a hub that says which party asks means that one: an eMSP's request is for our own object, though the URL starts with a CPO's codes", async () => {
    const parties: Party[] = [theirCpo, { country_code: "NL", party_id: "EMS", role: "EMSP" }, { country_code: "NL", party_id: "HBX", role: "HUB" }];
    const hub = { hub: true, hub_party_id: "NLHBX" };
    const path = "locations/NL/BTH/LOC1";
    assert.equal(await answers(parties, "GET", path, undefined, hub, "NL-EMS"), "getConnector");
    assert.equal(await answers(parties, "GET", path, undefined, hub, "NL-BTH"), "getLocation");
    // The hub in its own name may mean any of them, and a party it has not told us of is known by the owner in the URL.
    assert.equal(await answers(parties, "GET", path, undefined, hub, "NL-HBX"), "getLocation");
    assert.equal(await answers(parties, "GET", "locations/NL/NEW/LOC1", undefined, hub, "NL-NEW"), "getLocation");
    assert.equal(await answers(parties, "GET", "locations/LOC1/E1/1", undefined, hub, "NL-NEW"), "getConnector");
  });

  test("two operations that differ in nothing but their object are told apart by it", async () => {
    const parties = [theirCpo, theirEmsp];
    const charging_profile = { charging_rate_unit: "W", charging_profile_period: [{ start_period: 0, limit: "11000" }] };
    const request = { charging_profile, response_url: "https://both.test/ocpi/results/1" };
    const active = { start_date_time: last_updated, charging_profile };
    assert.equal(await answers(parties, "PUT", "chargingprofiles/S1", request), "putChargingProfile");
    assert.equal(await answers(parties, "PUT", "chargingprofiles/S1", active), "putActiveChargingProfile");
  });
});

describe("whose objects an answer holds", () => {
  const acme: Party = { ...cpoUs, party_id: "ACM" };

  test("an object of another identity of yours is never sent to the partner of this one, alone or in a list", async () => {
    const answering = (sent: v221.Location) =>
      cpo({
        identities: [cpoUs, acme],
        handlers: {
          locations: {
            sender: { listLocations: () => ({ items: [location("LOC1"), sent], total: 2 }), getLocation: () => sent, getEvse: unused, getConnector: unused },
          },
        },
      });
    for (const path of ["locations", "locations/LOC1"]) {
      written.error.length = 0;
      assert.deepEqual(await statusesOf(answering(location("LOC1")).fetch(request(path))), [200, 1000], path);
      const server = answering(location("LOC9", "ACM"));
      const errors: string[] = [];
      server.on("handler.failed", (e) => void errors.push(e.error));
      const res = await server.fetch(request(path));
      assert.deepEqual(await statusesOf(res), [200, 3000], path);
      assert.doesNotMatch(await res.text(), /LOC9|ACM/);
      assert.match(errors.join(), /returned an object of IN-ACM, and this platform is connected to IN-CPO/);
      assert.equal(written.error.length, 1);
    }
  });
});
