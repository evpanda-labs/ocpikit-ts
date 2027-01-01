// Runs the two example apps against each other, from an invite to a CDR:
//
//   npm run examples
//
// Each app runs as it would in production: a process of its own, with a
// database of its own. Every step is one of the apps' own command line tools,
// so what you read here is what you would type. MongoDB must be running
// (docker compose up -d in examples/emsp). The last step runs the two files of
// the quickstart, which need no database.
//
// CPO_PORT (4100), EMSP_PORT (4200) and MONGODB_URL (mongodb://localhost:27017)
// change the defaults. The run uses a SQLite file and a MongoDB database made
// for it, and removes both when it ends.

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { MongoClient } from "mongodb";

/** The services this run started, so that it can stop them. */
const services: ChildProcess[] = [];
/** What each service wrote to stderr, where ocpikit's console.warn and console.error go. */
const serviceErrors: { name: string; errors: () => string }[] = [];

interface App {
  name: string;
  /** Where its files are, and how that folder is shown in a command. */
  folder: string;
  shown: string;
  baseUrl: string;
  env: Record<string, string>;
  /** Node's own options for this app. */
  options: string[];
}

const folder = mkdtempSync(join(tmpdir(), "ocpikit-examples-"));
const mongoUrl = process.env.MONGODB_URL ?? "mongodb://localhost:27017";
const mongoDatabase = `emsp_example_${randomBytes(4).toString("hex")}`;

function app(name: string, port: string, env: Record<string, string>, options: string[] = []): App {
  const baseUrl = `http://localhost:${port}/ocpi`;
  return { name, folder: join(import.meta.dirname, name, "src"), shown: `${name}/src`, baseUrl, env: { PORT: port, BASE_URL: baseUrl, ...env }, options };
}

// A page of two, so that the five locations take three pages. node:sqlite is still marked experimental in Node 22: its warning is left out here.
const cpo = app("cpo", process.env.CPO_PORT ?? "4100", { DATABASE_FILE: join(folder, "cpo.db"), PAGE_SIZE: "2" }, ["--disable-warning=ExperimentalWarning"]);
const emsp = app("emsp", process.env.EMSP_PORT ?? "4200", { MONGODB_URL: mongoUrl, MONGODB_DATABASE: mongoDatabase });

// The quickstart of docs/quickstart.md: one file each, on the same two ports, once the apps have stopped.
const quickstart = join(import.meta.dirname, "quickstart");
const quickCpo: App = { ...cpo, folder: quickstart, shown: "quickstart", env: { CPO_PORT: cpo.env.PORT ?? "" }, options: [] };
const quickEmsp: App = { ...emsp, folder: quickstart, shown: "quickstart", env: { EMSP_PORT: emsp.env.PORT ?? "" } };

/** Starts one of an app's files with Node, as this file was started. Each line it prints is shown under the app's name. */
function start(of: App, file: string, ...args: string[]): { child: ChildProcess; output: () => string; errors: () => string } {
  const child = spawn(process.execPath, [...process.execArgv, ...of.options, join(of.folder, file), ...args], {
    env: { ...process.env, ...of.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let errors = "";
  for (const stream of [child.stdout, child.stderr]) {
    let unfinished = "";
    stream?.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (stream === child.stderr) errors += text;
      const lines = (unfinished + text).split("\n");
      unfinished = lines.pop() ?? "";
      for (const line of lines) console.log(`    ${of.name.padEnd(4)} | ${line}`);
    });
  }
  return { child, output: () => output, errors: () => errors };
}

/** Runs a command line tool to its end. Answers with what it printed. */
async function run(of: App, file: string, ...args: string[]): Promise<string> {
  console.log(`  $ node ${of.shown}/${file} ${args.join(" ")}`.trimEnd());
  const { child, output } = start(of, file, ...args);
  const code = await new Promise((resolve) => child.on("close", resolve));
  if (code !== 0) throw new Error(`${of.shown}/${file} ended with ${code}`);
  return output();
}

/** Starts an app's service, and waits until it says that it is serving. */
async function serve(of: App, file = "main.ts"): Promise<void> {
  console.log(`  $ node ${of.shown}/${file}`);
  const { child, output, errors } = start(of, file);
  services.push(child);
  serviceErrors.push({ name: `${of.shown}/${file}`, errors });
  // Its own line, not an answer on the port: something else may be listening there.
  for (let tries = 0; tries < 40 && child.exitCode === null; tries++) {
    if (output().includes(`serving ${of.baseUrl}`)) return;
    await sleep(250);
  }
  throw new Error(`${of.name} did not start: is port ${of.env.PORT} free?`);
}

/** Stops the services this run started, and waits until each has ended, so that its port is free again. */
async function stopServices(): Promise<void> {
  const ended = services.splice(0).map((service) => {
    if (service.exitCode !== null || service.signalCode !== null) return undefined;
    return new Promise((resolve) => service.once("close", resolve).kill());
  });
  await Promise.all(ended);
}

function expect(output: string, ...lines: string[]): void {
  for (const line of lines) if (!output.includes(line)) throw new Error(`expected "${line}"`);
}

/** A clean run writes no warning or error: one that a service wrote after it started fails the run, with the line. */
function noWarnings(): void {
  for (const { name, errors } of serviceErrors) {
    const line = errors()
      .split("\n")
      .find((l) => l.startsWith("ocpikit: "));
    if (line !== undefined) throw new Error(`${name} wrote: ${line}`);
  }
}

try {
  console.log("\n1. The CPO has five locations and a tariff. The eMSP has three tokens.");
  await run(cpo, "cli/seed.ts");
  await run(emsp, "cli/seed.ts");

  console.log("\n2. Both services start.");
  await serve(cpo);
  await serve(emsp);

  console.log("\n3. The CPO invites the eMSP, and the eMSP connects with the invite.");
  const invite = join(folder, "invite.json");
  await run(cpo, "cli/invite.ts", "volt", invite);
  await run(emsp, "cli/connect.ts", "acme", invite);

  console.log("\n4. The eMSP reads the CPO's lists, and sends its tokens.");
  await run(emsp, "cli/pull.ts");
  await run(emsp, "cli/send-tokens.ts");

  console.log("\n5. A driver charges from the eMSP's app: the eMSP starts a session at the CPO, and stops it. The CPO sends the session and its CDR.");
  await run(emsp, "cli/start.ts", "BLR-01");
  await sleep(2000);
  expect(await run(emsp, "cli/stop.ts"), "CDR CDR-S-1: ", "INR with VAT");

  console.log("\n6. Two drivers hold a card to a charger: the CPO asks the eMSP first. One card was reported lost.");
  expect(await run(cpo, "cli/tap.ts", "04C3D4E5F6A7B8", "HYD-01"), "BLOCKED, no session");
  expect(await run(cpo, "cli/tap.ts", "04B2C3D4E5F6A7", "HYD-01"), "ALLOWED, session S-2 started");
  await sleep(2000);
  expect(await run(emsp, "cli/stop.ts"), "CDR CDR-S-2: ", "INR with VAT");

  console.log("\n7. What each holds now.");
  expect(await run(cpo, "cli/list.ts"), "volt: REGISTERED", "IN-VLT EMSP CONNECTED", "sessions: 2", "cdrs: 2", "tokens: 3", "commands: 3");
  const held = await run(emsp, "cli/list.ts");
  expect(held, "acme: REGISTERED", "IN-ACM CPO CONNECTED", "locations: 5", "tariffs: 1", "sessions: 2", "cdrs: 2");

  console.log("\n8. The eMSP ends the connection. Nothing is deleted: both sides keep the platform, as SUSPENDED.");
  const [, acme = ""] = /platform (\S+), acme/.exec(held) ?? [];
  await run(emsp, "cli/unregister.ts", acme);
  expect(await run(cpo, "cli/list.ts"), "volt: SUSPENDED");

  console.log("\n9. The quickstart: a CPO and an eMSP of one file each. The eMSP connects, and reads the CPO's location.");
  await stopServices();
  await serve(quickCpo, "cpo.ts");
  expect(await run(quickEmsp, "emsp.ts"), "Acme Charging is REGISTERED, on OCPI 2.2.1", "BLR-01: Indiranagar Hub, Bengaluru");

  noWarnings();
  console.log("\nDone: both apps ran from an invite to a CDR, and the quickstart ran.");
} finally {
  // Only what this run started and made: its services, its database, its folder and the quickstart's invite.
  for (const service of services) service.kill();
  rmSync(join(quickstart, "invite.json"), { force: true });
  const mongo = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 2000 });
  await mongo
    .db(mongoDatabase)
    .dropDatabase()
    .catch(() => undefined);
  await mongo.close();
  rmSync(folder, { recursive: true, force: true });
}
