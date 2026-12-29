// The Node adapter on a real HTTP server.
import assert from "node:assert/strict";
import { Agent, createServer, request } from "node:http";
import { connect, createServer as createHttp2Server } from "node:http2";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { toNodeHandler } from "../src/adapter.ts";
import type { Party } from "../src/index.ts";
import { connected, ocpi, standIns, written } from "./stand-ins.ts";

standIns();

const emsp: Party = { country_code: "NL", party_id: "EMS", role: "EMSP", business_details: { name: "Example eMSP" } };
const registry = connected("cpo", emsp, [{ country_code: "IN", party_id: "CPO", role: "CPO" }]);

describe("toNodeHandler", () => {
  test("serves OCPI on node:http, keeping exact numbers", async () => {
    let received = "";
    const server = ocpi({
      baseUrl: "http://127.0.0.1/ocpi",
      ocpiVersion: "2.2.1",
      identities: [emsp],
      registry,
      handlers: {
        tariffs: {
          receiver: {
            putTariff(_req, tariff) {
              received = JSON.stringify(tariff);
            },
            getTariff: () => {
              throw new Error("not used in this test");
            },
            deleteTariff: () => undefined,
          },
        },
      },
    });
    const http = createServer(toNodeHandler(server));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const { port } = http.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/ocpi/2.2.1/tariffs/IN/CPO/T1`, {
        method: "PUT",
        headers: { Authorization: `Token ${Buffer.from("from-cpo").toString("base64")}` },
        body: '{"country_code":"IN","party_id":"CPO","id":"T1","currency":"INR","elements":[{"price_components":[{"type":"ENERGY","price":18.000,"step_size":1}]}],"last_updated":"2026-10-26T10:00:00Z"}',
      });
      assert.equal(res.status, 200);
      assert.match(received, /"price":18\.000/);
    } finally {
      http.close();
    }
  });

  test("answers a method or a target it cannot pass on, and keeps a path as it was sent", async () => {
    const server = ocpi({ baseUrl: "http://127.0.0.1/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry });
    const http = createServer(toNodeHandler(server));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const { port } = http.address() as AddressInfo;
    // node:http sends any method and any request target, which fetch does not.
    const send = (method: string, path: string) =>
      new Promise<string>((resolve, reject) => {
        const headers = { Authorization: `Token ${Buffer.from("from-cpo").toString("base64")}` };
        const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
          let body = "";
          res.on("data", (chunk) => {
            body += String(chunk);
          });
          res.on("end", () => resolve(`${res.statusCode} ${body}`));
        });
        req.on("error", reject);
        req.end();
      });
    try {
      assert.match(await send("GET", "/ocpi/versions"), /^200 /);
      assert.match(await send("TRACE", "/ocpi/versions"), /^405 ocpikit: TRACE is not allowed/);
      assert.match(await send("GET", "//anything/ocpi/versions"), /^404 .*No OCPI endpoint for GET \/\/anything\/ocpi\/versions/);
      assert.match(await send("GET", "//"), /^404 /);
      // A proxy may send a whole URL as the target: its path is served.
      assert.match(await send("GET", "http://elsewhere.test/ocpi/versions"), /^200 /);
      assert.match(await send("GET", "http://[/x"), /^400 ocpikit: the request target is not a URL/);
    } finally {
      http.close();
    }
  });

  test("a request answered before its body was read leaves the connection fit for the next", async () => {
    const server = ocpi({ baseUrl: "http://127.0.0.1/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry, maxBodyBytes: 1000 });
    const http = createServer(toNodeHandler(server));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const { port } = http.address() as AddressInfo;
    // One connection, as a platform with a connection pool has.
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const send = (method: string, path: string, token: string, body = "") =>
      new Promise<number | undefined>((resolve, reject) => {
        const headers = { Authorization: `Token ${Buffer.from(token).toString("base64")}`, "Content-Length": body.length };
        const req = request({ host: "127.0.0.1", port, method, path, headers, agent, timeout: 3000 }, (res) => {
          res.resume().on("end", () => resolve(res.statusCode));
        });
        req.on("timeout", () => req.destroy(new Error("no answer")));
        req.on("error", reject);
        req.end(body);
      });
    try {
      for (const size of [200_000, 3_000_000]) {
        assert.equal(await send("POST", "/ocpi/2.2.1/credentials", "nobody", "x".repeat(size)), 401);
        assert.equal(await send("GET", "/ocpi/versions", "from-cpo"), 200);
        assert.equal(await send("PUT", "/ocpi/2.2.1/credentials", "from-cpo", "x".repeat(size)), 413);
        assert.equal(await send("GET", "/ocpi/versions", "from-cpo"), 200);
      }
    } finally {
      agent.destroy();
      http.close();
    }
  });

  test("serves HTTP/2, whose method and path come among the headers", async () => {
    const server = ocpi({ baseUrl: "http://127.0.0.1/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry });
    const http = createHttp2Server(toNodeHandler(server) as never);
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const session = connect(`http://127.0.0.1:${(http.address() as AddressInfo).port}`);
    try {
      const stream = session.request({ ":path": "/ocpi/versions", authorization: `Token ${Buffer.from("from-cpo").toString("base64")}` });
      let body = "";
      for await (const chunk of stream.setEncoding("utf8")) body += chunk;
      assert.equal((JSON.parse(body) as { status_code: number }).status_code, 1000);
    } finally {
      session.close();
      http.close();
    }
  });

  test("a request that cannot be served is answered without a word of why, which is in the log", async () => {
    const fails = { config: { baseUrl: "http://127.0.0.1/ocpi" }, fetch: () => Promise.reject(new Error("the inside of it")) };
    const http = createServer(toNodeHandler(fails));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/ocpi/versions`);
      assert.deepEqual([res.status, await res.text()], [500, "ocpikit: internal error"]);
      assert.deepEqual(written.error, ["ocpikit: a request could not be served"]);
    } finally {
      http.close();
    }
  });

  test("refuses a body another middleware already parsed", async () => {
    const server = ocpi({ baseUrl: "http://127.0.0.1/ocpi", ocpiVersion: "2.2.1", identities: [emsp], registry });
    const handler = toNodeHandler(server);
    const http = createServer((req, res) => {
      (req as typeof req & { body: unknown }).body = {};
      handler(req, res);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const { port } = http.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/ocpi/versions`);
      assert.equal(res.status, 500);
      assert.match(await res.text(), /Mount the OCPI handler before body parsers/);
    } finally {
      http.close();
    }
  });
});
