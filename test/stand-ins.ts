// What the tests stand in for: the network, the console, and a platform already
// connected. ocpikit calls platforms with the global fetch and writes to the
// global console, so a test file replaces both. Each file is a process of its
// own, so nothing else is touched.
import assert from "node:assert/strict";
import { afterEach, beforeEach } from "node:test";
import { inspect } from "node:util";
import type {
  ClientMiddleware,
  OcpiClient,
  OcpiClientConfig,
  OcpiEvent,
  OcpiServer,
  OcpiServerConfig,
  Party,
  Platform,
  PlatformRegistry,
  ServerMiddleware,
  OcpikitError as Thrown,
  VersionNumber,
} from "../src/index.ts";
import { createOcpiClient, createOcpiServer, memoryPlatformRegistry, OcpikitError } from "../src/index.ts";

/** Whether an error is ocpikit's, with the code given: hasCode("invalid_object"). */
export const hasCode =
  (code: Thrown["code"]) =>
  (err: unknown): err is OcpikitError =>
    err instanceof OcpikitError && err.code === code;

/** A call's result, which must have this outcome: the test fails with the whole result otherwise. */
export async function outcomeOf<R extends { outcome: string }, O extends R["outcome"]>(call: R | Promise<R>, outcome: O): Promise<Extract<R, { outcome: O }>> {
  const result = await call;
  assert.equal(result.outcome, outcome, inspect(result, { depth: 6 }));
  return result as Extract<R, { outcome: O }>;
}

/** A call's result, once its answer was read: outcome valid or invalid. The test fails with the whole result otherwise. */
export async function readOf<R extends { outcome: string }>(call: R | Promise<R>): Promise<Extract<R, { outcome: "valid" | "invalid" }>> {
  const result = await call;
  assert.ok(result.outcome === "valid" || result.outcome === "invalid", inspect(result, { depth: 6 }));
  return result as Extract<R, { outcome: "valid" | "invalid" }>;
}

/** The data of a call whose answer was read. */
export async function dataOf<R extends { outcome: string; data: unknown }>(
  call: R | Promise<R>,
): Promise<Extract<R, { outcome: "valid" | "invalid" }>["data"]> {
  return (await readOf(call)).data;
}

/** What ocpikit wrote to the console since the running test began, by level: the text of each line, without a warning's fields. */
export const written: Record<"info" | "warn" | "error", string[]> = { info: [], warn: [], error: [] };

const levels = ["info", "warn", "error"] as const;
const realFetch = globalThis.fetch;

/** Keeps the console quiet for a whole file, recording what is written to it, and gives the network back after each test. Call it once, at the top. */
export function standIns(): void {
  for (const level of levels) {
    console[level] = (line: unknown) => {
      written[level].push(String(line));
    };
  }
  beforeEach(() => {
    for (const level of levels) written[level].length = 0;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
}

/** Answers every call made with the global fetch, until the running test ends or it is called again. */
export function network(answer: (req: Request) => Response | Promise<Response>): void {
  globalThis.fetch = async (input, init) => answer(new Request(input, init));
}

/** A token as OCPI's Authorization header carries it. */
export const auth = (token: string): string => `Token ${Buffer.from(token).toString("base64")}`;

/** For a handler a server must have and a test does not reach. */
export const unused = (): never => {
  throw new Error("not used in this test");
};

/** A registry's parties on a platform, one line each: "NL-EMS EMSP CONNECTED". */
export const rows = async (registry: PlatformRegistry, id: string): Promise<string[]> =>
  (await registry.listParties(id)).map((p) => `${p.country_code}-${p.party_id} ${p.role} ${p.status}`).sort();

/** An answer's two statuses: HTTP's, and OCPI's in its envelope. An OCPI error is HTTP 200, so the first alone says nothing of a refusal. */
export async function statusesOf(answer: Response | Promise<Response>): Promise<[number, unknown]> {
  const res = await answer;
  const envelope = (await res.clone().json()) as { status_code: unknown };
  return [res.status, envelope.status_code];
}

/** What ocpi takes: a client's settings and a server's in one object, the four lists of hooks among them. What both have is given to both, blockInvalidRequests too, but for the middleware, which are two lists. */
export type Setup<V extends VersionNumber = VersionNumber> = Omit<OcpiClientConfig<V>, "middleware"> &
  Omit<OcpiServerConfig<V>, "middleware"> & {
    /** The client's middleware. */
    calls?: ClientMiddleware[];
    /** The server's middleware. */
    requests?: ServerMiddleware[];
  };

/** A client and a server of one company, as one: the server's methods, and the client with its party. */
export type Ocpi<V extends VersionNumber = VersionNumber> = OcpiServer & Pick<OcpiClient<V>, "party"> & { client: OcpiClient<V> };

/** Makes a client and a server of the same version, identities and registry. */
export function ocpi<V extends VersionNumber>(setup: Setup<V>): Ocpi<V> {
  const { ocpiVersion, identities, registry, validators, logging, timeoutMs, retry, httpsOnly, maxBodyBytes, ...own } = setup;
  const both = { ocpiVersion, identities, registry, validators, logging, timeoutMs, retry, httpsOnly, maxBodyBytes };
  const { beforeCall, afterCall, blockInvalidRequests, calls, requests, ...servers } = own;
  const client = createOcpiClient<V>({ ...both, beforeCall, afterCall, blockInvalidRequests, middleware: calls });
  const server = createOcpiServer<V>({ ...both, ...servers, blockInvalidRequests, middleware: requests });
  return { ...server, client, party: client.party };
}

/** Listens to every event, of the server and of the client, which each have listeners of their own. Returns a function that stops it. */
export function onEvery({ on, client }: Pick<Ocpi, "on" | "client">, listener: (event: OcpiEvent) => void): () => void {
  const off = [on("*", listener), client.on("*", listener)];
  return () => {
    for (const stop of off) stop();
  };
}

/** A registry in memory whose platforms a test can list, as a query on a table of its own would. */
export type TestRegistry = PlatformRegistry & { listPlatforms(): Promise<Platform[]> };

export function testRegistry(platforms: Platform[] = [], parties: Record<string, Party[]> = {}): TestRegistry {
  const registry = memoryPlatformRegistry(platforms, parties);
  const ids = new Set(platforms.map((platform) => platform.id));
  return {
    ...registry,
    savePlatform: (platform) => {
      ids.add(platform.id);
      return registry.savePlatform(platform);
    },
    listPlatforms: async () => (await Promise.all([...ids].map((id) => registry.getPlatformById(id)))).filter((p) => p != null),
  };
}

/** A registry with one registered platform, connected to an identity of ours, and its parties: the rows a handshake leaves. Its tokens are from-<id>, which it sends, and to-<id>. */
export function connected(
  id: string,
  { country_code, party_id }: Pick<Party, "country_code" | "party_id">,
  parties: Party[],
  more: Partial<Platform> = {},
): TestRegistry {
  const last_updated = "2026-10-26T10:00:00Z";
  const platform: Platform = {
    id,
    identity: { country_code, party_id },
    hub: false,
    status: "REGISTERED",
    incomingToken: `from-${id}`,
    outgoingToken: `to-${id}`,
    version: "2.2.1",
    endpoints: [],
    last_updated,
    ...more,
  };
  return testRegistry([platform], { [id]: parties.map((party) => ({ ...party, status: "CONNECTED", last_updated })) });
}
