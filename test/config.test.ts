// The settings of a client and of a server: what both have, what each has, the defaults,
// and that every other mistake is refused when the two are made.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BUILT_IN, TABLES } from "../src/core/versions.ts";
import type { ClientMiddleware, OcpiClient, OcpiClientConfig, OcpiConfig, Party, ServerMiddleware } from "../src/index.ts";
import { createOcpiClient, createOcpiServer, memoryPlatformRegistry } from "../src/index.ts";
import type { Served } from "../src/shared/protocol.ts";
import { buildRoutes } from "../src/shared/protocol.ts";
import { hasCode } from "./stand-ins.ts";

const identities: Party[] = [{ country_code: "NL", party_id: "EMS", role: "EMSP", business_details: { name: "Example eMSP" } }];
const minimal: OcpiConfig<"2.2.1"> = { ocpiVersion: "2.2.1", identities, registry: memoryPlatformRegistry() };
const client = createOcpiClient(minimal);
const baseUrl = "https://emsp.example.com/ocpi/";
const server = createOcpiServer({ ...minimal, baseUrl });

const refusedWith = (make: () => unknown, message: RegExp, given: unknown) =>
  assert.throws(make, (err: unknown) => hasCode("invalid_config")(err) && message.test(err.message), JSON.stringify(given));
/** Settings a typed program could not write: what plain JavaScript, or a cast, can pass. */
const refusedClient = (settings: Record<string, unknown>, message: RegExp) =>
  refusedWith(() => createOcpiClient({ ...minimal, ...settings } as OcpiClientConfig<"2.2.1">), message, settings);
const refusedServer = (settings: Record<string, unknown>, message: RegExp) =>
  refusedWith(() => createOcpiServer({ ...minimal, baseUrl, ...settings } as never), message, settings);
/** What both have is refused by both, in the same words. */
const refused = (settings: Record<string, unknown>, message: RegExp) => {
  refusedClient(settings, message);
  refusedServer(settings, message);
};
const defaults = {
  timeoutMs: 30_000,
  retry: { attempts: 3, delayMs: 1000 },
  maxBodyBytes: 5_242_880,
  httpsOnly: false,
};
/** None at its default. */
const given = {
  timeoutMs: 5000,
  retry: { attempts: 1, delayMs: 0 },
  maxBodyBytes: 1,
  httpsOnly: true,
};

describe("the settings a client and a server both have", () => {
  test("one object serves both, with what only one takes beside it: the compiler checks this test", () => {
    const config: OcpiConfig<"2.2.1"> = { ...minimal, timeoutMs: 5000, logging: false };
    const onRequests: ServerMiddleware = (_req, next) => next();
    const onCalls: ClientMiddleware = (_call, next) => next();
    const itsServer = createOcpiServer({ ...config, baseUrl, handlers: {}, middleware: [onRequests] });
    const itsClient: OcpiClient<"2.2.1"> = createOcpiClient({ ...config, middleware: [onCalls], timeoutMs: 1000 });
    // @ts-expect-error: middleware is of one kind on a server and of another on a client, so it is no setting of both.
    const notOfBoth: OcpiConfig<"2.2.1"> = { ...minimal, middleware: [] };
    void [itsServer, itsClient, notOfBoth];
  });

  test("ocpiVersion, identities and registry are required; the rest have defaults", () => {
    assert.deepEqual(client.config, { ocpiVersion: "2.2.1", ...defaults, blockInvalidRequests: true });
    const ofServer = { blockInvalidRequests: true, blockInvalidResponses: true, maxPageSize: 100 };
    assert.deepEqual(server.config, { ocpiVersion: "2.2.1", ...defaults, baseUrl: "https://emsp.example.com/ocpi", ...ofServer });
  });

  test("what is given is kept, and a setting left undefined takes its default", () => {
    const own = { ocpiVersion: "2.3.0", identities, registry: minimal.registry, logging: false, ...given } as const;
    assert.deepEqual(createOcpiClient({ ...own, blockInvalidRequests: false }).config, { ocpiVersion: "2.3.0", ...given, blockInvalidRequests: false });
    const at = { baseUrl: "http://localhost:4100/ocpi", blockInvalidRequests: false, blockInvalidResponses: false, maxPageSize: 20 };
    assert.deepEqual(createOcpiServer({ ...own, ...at }).config, { ocpiVersion: "2.3.0", ...given, ...at });
    const some = { ...minimal, retry: { attempts: 5 }, timeoutMs: undefined };
    for (const { config } of [createOcpiClient(some), createOcpiServer({ ...some, baseUrl })]) {
      assert.deepEqual([config.retry, config.timeoutMs], [{ attempts: 5, delayMs: 1000 }, 30_000]);
    }
  });

  test("the settings a client and a server run with cannot be changed once they are made, retry's neither", () => {
    for (const config of [client.config, server.config]) {
      // The types say readonly: only a cast gets this far.
      const writable = config as { timeoutMs: number; retry: { attempts: number } };
      assert.throws(() => {
        writable.timeoutMs = 1;
      }, TypeError);
      assert.throws(() => {
        writable.retry.attempts = 100;
      }, TypeError);
      assert.deepEqual([config.timeoutMs, config.retry.attempts], [defaults.timeoutMs, defaults.retry.attempts]);
    }
  });

  test("an unknown key is refused, naming it, so a typo cannot pass silently", () => {
    refused({ timeoutMS: 5 }, /config: unknown setting timeoutMS \(known: ocpiVersion, identities, registry, /);
    refused({ retry: { attempt: 1 } }, /config\.retry: unknown setting attempt \(known: attempts, delayMs\)/);
  });

  test("what is required and not set is refused, all of it named at once", () => {
    for (const key of ["ocpiVersion", "identities", "registry"]) {
      refused({ [key]: undefined }, new RegExp(`^config\\.${key} is required$`));
      for (const given of [null, ""]) refused({ [key]: given }, new RegExp(`^config\\.${key} must be `));
    }
    refused({ identities: undefined, registry: undefined }, /^config\.identities, config\.registry are required$/);
    refusedWith(() => createOcpiClient({} as never), /^config\.ocpiVersion, config\.identities, config\.registry are required$/, {});
    refusedWith(() => createOcpiServer({} as never), /^config\.ocpiVersion, config\.identities, config\.registry, config\.baseUrl are required$/, {});
  });

  test("an identity that lacks something is refused, naming it", () => {
    const [ours] = identities;
    for (const key of ["country_code", "party_id", "business_details"]) {
      refused({ identities: [{ ...ours, [key]: undefined }] }, new RegExp(`^config\\.identities\\[0\\] is not valid: ${key}: is required`));
    }
    refused({ identities: [{ ...ours, role: undefined }] }, /^config\.identities\[0\] needs its role: give one party for each role/);
    // A hub has no other role, and needs a registry that lists its connected clients.
    refused({ identities: [ours, { ...ours, role: "HUB" }] }, /^config\.identities\[1\]: NL-EMS is a HUB and also EMSP: a hub has no other role$/);
    refused(
      { identities: [{ ...ours, role: "HUB" }], registry: { ...memoryPlatformRegistry(), listConnectedClients: undefined } },
      /^config\.registry has no listConnectedClients, which a hub needs: NL-EMS is one$/,
    );
    refused({ registry: { ...memoryPlatformRegistry(), listConnectedClients: "all" } }, /^config\.registry\.listConnectedClients must be a function$/);
    refused({ identities: [{ ...ours, role: "CHARGER" }] }, /^config\.identities\[0\] is not valid: role/);
    refused({ identities: [{ ...ours, country_code: "NLD" }] }, /^config\.identities\[0\] is not valid: country_code/);
    // The same party twice, its codes written in another case.
    refused({ identities: [ours, { ...ours, party_id: "ems" }] }, /^config\.identities\[1\]: NL-EMS EMSP is listed twice$/);
    for (const name of ["", " "]) refused({ identities: [{ ...ours, business_details: { name } }] }, /^config\.identities\[0\] needs a name/);
    refused({ identities: [] }, /^config\.identities: give at least one$/);
    // One party, and not in a list.
    refused({ identities: ours }, /^config\.identities must be a list of parties, or a function that gives one$/);
  });

  test("values that could not work are refused", () => {
    for (const ocpiVersion of ["2.2", "2.1.1", 2.2, ["2.2.1"]]) refused({ ocpiVersion }, /config\.ocpiVersion must be one of 2\.2\.1, 2\.3\.0/);
    // Platforms and their tokens must outlive the process: no registry is never right.
    refused({ registry: null }, /config\.registry must be object/);
    // Nor is one that is still on its way, or that lacks a method the next handshake needs.
    refused({ registry: Promise.resolve(minimal.registry) }, /config\.registry must be a platform registry: it has no getPlatformById, getPlatformByToken, /);
    refused({ registry: { ...minimal.registry, saveParties: undefined } }, /config\.registry must be a platform registry: it has no saveParties$/);
    // A wait is a whole number of milliseconds a timer can take.
    for (const timeoutMs of [0, -1]) refused({ timeoutMs }, /config\.timeoutMs must be >= 1/);
    for (const timeoutMs of [1.5, "30s", Number.POSITIVE_INFINITY]) refused({ timeoutMs }, /config\.timeoutMs must be integer/);
    refused({ timeoutMs: 2 ** 31 }, /config\.timeoutMs must be <= 2147483647/);
    refused({ retry: { delayMs: -1 } }, /config\.retry\.delayMs must be >= 0/);
    refused({ retry: { attempts: 0 } }, /config\.retry\.attempts must be >= 1/);
    // Every retry loop ends: ten attempts at most.
    refused({ retry: { attempts: 11 } }, /config\.retry\.attempts must be <= 10/);
    refused({ retry: 3 }, /config\.retry must be object/);
    refused({ maxBodyBytes: 0 }, /config\.maxBodyBytes must be >= 1/);
    for (const maxBodyBytes of [1.5, "10mb"]) refused({ maxBodyBytes }, /config\.maxBodyBytes must be integer/);
    refused({ httpsOnly: "off" }, /config\.httpsOnly must be boolean/);
    refusedClient({ blockInvalidRequests: "off" }, /config\.blockInvalidRequests must be boolean/);
    for (const key of ["blockInvalidRequests", "blockInvalidResponses"]) refusedServer({ [key]: "off" }, new RegExp(`config\\.${key} must be boolean`));
    // What a client gets is given to your code as it came, so it has no setting for it.
    refusedClient({ blockInvalidResponses: true }, /config: unknown setting blockInvalidResponses/);
    // @ts-expect-error: on a server it is about the requests that come in and on a client about those that go out, so it is no setting of both.
    const notOfBoth: OcpiConfig<"2.2.1"> = { ...minimal, blockInvalidRequests: false };
    void notOfBoth;
    refused({ logging: "off" }, /config\.logging must be true, false or a function/);
    refused({ middleware: () => undefined }, /config\.middleware must be array/);
    refused({ middleware: [{ name: "auth" }] }, /config\.middleware\[0\] must be a function/);
    for (const config of ["ocpi.yaml", undefined, null, []]) {
      refusedWith(() => createOcpiClient(config as never), /config must be object/, config);
      refusedWith(() => createOcpiServer(config as never), /config must be object/, config);
    }
  });
});

describe("a client's own settings", () => {
  test("a list of hooks that is none is refused, and so is a setting of a server's", () => {
    for (const hooks of ["beforeCall", "afterCall"]) {
      refusedClient({ [hooks]: () => undefined }, new RegExp(`config\\.${hooks} must be array`));
      refusedClient({ [hooks]: [() => undefined, "audit"] }, new RegExp(`config\\.${hooks}\\[1\\] must be a function`));
    }
    refusedClient({ beforeHandle: [] }, /unknown setting beforeHandle/);
    refusedClient({ baseUrl }, /unknown setting baseUrl/);
  });
});

describe("the listeners of a client and a server", () => {
  test("an event that is none is refused, and so is a listener that is no function", () => {
    for (const { on } of [client, server]) {
      assert.throws(
        () => on("platform.register" as never, () => undefined),
        (err: unknown) => hasCode("invalid_param")(err) && err.message === "there is no event platform.register",
      );
      assert.throws(() => on("*", undefined as never), hasCode("invalid_param"));
      on("*", () => undefined)();
      on("platform.registered", () => undefined)();
    }
  });
});

describe("a server's own settings", () => {
  test("a setting of a client's is refused, and so is a client", () => {
    refusedServer({ client }, /unknown setting client/);
    refusedServer({ afterCall: [] }, /unknown setting afterCall/);
  });

  test("a handler that is not under its side is refused, and told where it goes", () => {
    refusedServer({ handlers: { cdrs: { postCdr: () => undefined } } }, /^handlers\.cdrs takes \{ sender, receiver \}, and postCdr is neither$/);
  });

  test("a handler of a module the version does not have is refused, naming both, and so is one of a module ocpikit serves itself", () => {
    refusedServer({ handlers: { bookings: { receiver: {} } } }, /^handlers: OCPI 2\.2\.1 has no module bookings$/);
    refusedServer({ handlers: { credentials: { sender: {} } } }, /^handlers: credentials is built in, and takes no handler$/);
  });

  test("values a server could not run with are refused", () => {
    refusedServer({ baseUrl: undefined }, /config\.baseUrl is required/);
    refusedServer({ baseUrl: 7 }, /config\.baseUrl must be string/);
    const inTheWay = ["?a=1", "#here", " ", "\n"].map((end) => `https://emsp.example.com/ocpi${end}`);
    for (const given of ["", "emsp.example.com/ocpi", "ftp://emsp.example.com", "https://me@emsp.example.com/ocpi", ...inTheWay]) {
      refusedServer({ baseUrl: given }, /config\.baseUrl must match format "http or https URL"/);
    }
    refusedServer({ maxPageSize: 0 }, /config\.maxPageSize must be >= 1/);
    refusedServer({ authentication: "token" }, /config\.authentication must be a function/);
    // A list with a hole in it has nothing to run there.
    refused({ middleware: new Array(1) }, /config\.middleware\[0\] must be a function/);
    for (const hooks of ["beforeHandle", "afterHandle"]) {
      refusedServer({ [hooks]: () => undefined }, new RegExp(`config\\.${hooks} must be array`));
      refusedServer({ [hooks]: [() => undefined, "audit"] }, new RegExp(`config\\.${hooks}\\[1\\] must be a function`));
    }
  });

  test("every operation of a module side has a method and URL of its own, in either version", () => {
    for (const [ocpiVersion, modules] of Object.entries(TABLES)) {
      for (const side of ["sender", "receiver"] as const) {
        const served = Object.entries(modules)
          .filter(([, sides]) => sides[side])
          .map(([module]) => ({ module, side, handler: {} }) as Served);
        const urls = buildRoutes("https://emsp.example.com/ocpi", ocpiVersion as keyof typeof TABLES, served).map((r) => `${r.op.method} ${r.pattern.source}`);
        const builtIn = Object.values(BUILT_IN[ocpiVersion as keyof typeof BUILT_IN]);
        const operations = [...builtIn, ...Object.values(modules).map((sides) => sides[side])].flatMap((rule) => rule?.operations ?? []);
        // An operation with a further path has a URL for each.
        const paths = operations.reduce((n, op) => n + 1 + (op.alsoAt?.length ?? 0), 0);
        assert.equal(urls.length, paths);
        assert.equal(new Set(urls).size, urls.length, `${ocpiVersion} ${side}`);
      }
    }
  });
});
