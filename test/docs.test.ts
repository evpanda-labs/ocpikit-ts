// The documentation is checked like the code. Every page has one title and
// headings that skip no level, every link leads to a file and a heading that
// are there (a page under docs/ reaches the rest of the repository by its
// GitHub URL), every TypeScript block compiles against the package, the
// quickstart shows the files that `npm run examples` runs, and the module
// reference lists every operation of every OCPI version.
//
// A TypeScript block is compiled on its own, as a file of this repository:
//   - one that imports from "@evpanda/ocpikit" is a whole example, compiled as written;
//   - any other is a fragment: it gets the package's names (FRAGMENT_IMPORTS),
//     and both kinds may use the reader's own things without declaring them
//     (CONTEXT): a client, a server, two parties, a database, a web framework;
//   - a block with a line that starts "// ..." leaves something out, so
//     "a property is missing" is not an error there. Everything else still is;
//   - a block that is a run of lines of a file under examples/ is that file's,
//     which the compiler and the examples run have already seen.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, test } from "node:test";
import ts from "typescript";
import { TABLES } from "../src/core/versions.ts";

const root = join(import.meta.dirname, "..");

/** Every Markdown file under a folder, and the folders below it. */
function markdownIn(folder: string): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return markdownIn(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

/** This repository on GitHub, where a page links to reach a file that is not under docs/: a file, and a folder. */
const GITHUB = ["https://github.com/evpanda-labs/ocpikit-ts/blob/master/", "https://github.com/evpanda-labs/ocpikit-ts/tree/master/"];

/** The pages of the documentation site, and every other text a reader is sent to. */
const pages = markdownIn("docs").sort();

/** The pages for those who change ocpikit. They are not on the site, nor in the package. */
const design = markdownIn("design").sort();
const files = ["README.md", "CHANGELOG.md", "CONTRIBUTING.md", "llms.txt", "SECURITY.md", ...pages, ...design, ...markdownIn("examples").sort()];

interface Block {
  file: string;
  /** The line of the block's first line of code, counted from 1. */
  line: number;
  language: string;
  code: string;
}

interface Text {
  /** The lines outside code blocks, each with its number. A line inside a block is left out. */
  prose: { line: number; text: string }[];
  blocks: Block[];
}

function read(file: string): Text {
  const prose: Text["prose"] = [];
  const blocks: Block[] = [];
  let open: { language: string; line: number; lines: string[]; indent: number } | undefined;
  readFileSync(join(root, file), "utf8")
    .split("\n")
    .forEach((text, index) => {
      const fence = /^(\s*)```(.*)$/.exec(text);
      if (!open && fence) {
        open = { language: (fence[2] ?? "").trim(), line: index + 2, lines: [], indent: (fence[1] ?? "").length };
      } else if (open && fence) {
        blocks.push({ file, line: open.line, language: open.language, code: open.lines.map((l) => l.slice(open?.indent ?? 0)).join("\n") });
        open = undefined;
      } else if (open) {
        open.lines.push(text);
      } else {
        prose.push({ line: index + 1, text });
      }
    });
  assert.equal(open, undefined, `${file}: a code block is not closed`);
  return { prose, blocks };
}

const texts = new Map(files.map((file) => [file, read(file)]));
const textOf = (file: string): Text => texts.get(file) ?? read(file);

/** A heading's anchor, as GitHub makes it: lower case, punctuation dropped, spaces as hyphens. */
function anchorOf(heading: string): string {
  return heading
    .replace(/`/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}

function headingsOf(file: string): { line: number; level: number; text: string }[] {
  return textOf(file).prose.flatMap(({ line, text }) => {
    const found = /^(#{1,6}) (.+)$/.exec(text);
    return found ? [{ line, level: (found[1] ?? "").length, text: found[2] ?? "" }] : [];
  });
}

describe("the pages", () => {
  for (const file of [...pages, ...design]) {
    test(`${file} has one title, on its first line, and headings that skip no level`, () => {
      const headings = headingsOf(file);
      assert.deepEqual(
        headings.filter((h) => h.level === 1).map((h) => h.line),
        [1],
        "one H1, on line 1",
      );
      headings.reduce((before, h) => {
        assert.ok(h.level <= before + 1, `line ${h.line}: "${h.text}" skips a level`);
        return h.level;
      }, 0);
      const anchors = headings.map((h) => anchorOf(h.text));
      assert.deepEqual(
        anchors.filter((a, i) => anchors.indexOf(a) !== i),
        [],
        "two headings of one page have the same text, so one link cannot tell them apart",
      );
    });
  }

  test("every code block says what it holds, and no text has an em dash", () => {
    for (const file of files) {
      for (const block of textOf(file).blocks) assert.notEqual(block.language, "", `${file}:${block.line}: a code block without a language`);
      assert.ok(!readFileSync(join(root, file), "utf8").includes("\u2014"), `${file} has an em dash`);
    }
  });

  test("every page is in the index, docs/README.md, once", () => {
    const index = readFileSync(join(root, "docs/README.md"), "utf8");
    for (const page of pages.filter((p) => p !== "docs/README.md")) {
      const link = `(${relative("docs", page)})`;
      assert.equal(index.split(link).length - 1, 1, `${page} is linked ${index.split(link).length - 1} times from docs/README.md`);
    }
  });
});

test("ocpikit has one description, which names no OCPI version: package.json, README.md, llms.txt, AGENTS.md and context7.json", () => {
  const { description } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { description: string };
  assert.doesNotMatch(description, /\d+\.\d+/, "a description that names a version would change with every new version");
  const lines = (file: string) => readFileSync(join(root, file), "utf8").split("\n");
  assert.ok(lines("README.md").includes(description), "README.md has the description as a paragraph of its own");
  assert.ok(lines("llms.txt").includes(`> ${description}`), "llms.txt has the description as its summary");
  assert.ok(lines("AGENTS.md").includes(description), "AGENTS.md has the description as a paragraph of its own");
  assert.equal(JSON.parse(readFileSync(join(root, "context7.json"), "utf8")).description, description, "context7.json gives Context7 the same description");
});

describe("the links", () => {
  for (const file of files) {
    test(`${file}: every link leads to a file and a heading that are there`, () => {
      for (const { line, text } of textOf(file).prose) {
        // Code spans are not links, whatever they hold.
        for (const [, target = ""] of text.replace(/`[^`]*`/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
          // A link to this repository on GitHub is a link to a file here.
          const onGitHub = GITHUB.find((prefix) => target.startsWith(prefix));
          if (onGitHub) {
            const there = target.slice(onGitHub.length).split("#")[0] ?? "";
            assert.ok(existsSync(join(root, there)), `${file}:${line}: ${target} leads nowhere`);
            continue;
          }
          if (/^(https?:|mailto:)/.test(target)) continue;
          const [path = "", anchor] = target.split("#");
          const to = path === "" ? file : relative(root, resolve(root, dirname(file), path));
          assert.ok(existsSync(join(root, to)), `${file}:${line}: ${target} leads nowhere`);
          // A documentation site and the installed package have docs/ and not the rest of the repository.
          const shipped = to.startsWith("docs/") || (file === "llms.txt" && to === "README.md");
          if (file.startsWith("docs/") || file === "llms.txt") {
            assert.ok(shipped, `${file}:${line}: ${target} is outside docs/, so link to it on GitHub: ${GITHUB[0]}${to}`);
          }
          if (anchor === undefined || !to.endsWith(".md") || statSync(join(root, to)).isDirectory()) continue;
          const anchors = headingsOf(to).map((h) => anchorOf(h.text));
          assert.ok(anchors.includes(anchor), `${file}:${line}: ${to} has no heading "#${anchor}"`);
        }
      }
    });
  }
});

test("a path a coding agent is sent to, in node_modules/@evpanda/ocpikit, is a file or a folder of the package", () => {
  const shipped: string[] = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).files;
  let count = 0;
  for (const file of files) {
    for (const [, path = ""] of readFileSync(join(root, file), "utf8").matchAll(/node_modules\/@evpanda\/ocpikit\/([\w./-]*[\w/])/g)) {
      count++;
      assert.ok(shipped.includes(path.split("/")[0] ?? ""), `${file}: ${path} is not in the package`);
      // dist/ is built from src/, which is always here.
      const source = path.replace(/^dist\//, "src/").replace(/\.d\.ts$/, ".ts");
      assert.ok(existsSync(join(root, source)), `${file}: ${path} leads nowhere`);
    }
  }
  assert.ok(count > 0, "no page sends an agent to the package");
});

/** What a fragment may use from the package without importing it. */
const FRAGMENT_IMPORTS =
  'import { CiString, contractId, createOcpiClient, createOcpiServer, DateTime, Decimal, evseId, Issue, memoryPlatformRegistry, notImplemented, OcpiError, OcpikitError, PlatformError, UrlString, v221, v230 } from "@evpanda/ocpikit"; ' +
  'import type { ClientCall, ClientMiddleware, ClientResult, Invite, ListPage, LogLine, OcpiConfig, OcpiRequest, Party, Platform, PlatformRegistry, ServerMiddleware, ServerRequest } from "@evpanda/ocpikit"; ' +
  'import { toNodeHandler } from "@evpanda/ocpikit/node"; ' +
  'import * as ocpi from "@evpanda/ocpikit/v221"; ';

/**
 * What any block may use without declaring it: the reader's own things. A
 * block that declares one of these names itself has its own.
 */
const CONTEXT = `
/** Your own code, which no page defines: a database, a web framework, a logger. */
// biome-ignore lint/suspicious/noExplicitAny: nothing is known of the reader's own code
type Yours = any;
declare const db: Yours, log: Yours, metrics: Yours, queue: Yours, job: Yours, row: Yours;
/** Your web framework's app (Express, NestJS, Hono), and the runtimes that are not Node. */
type Route = (...args: (string | ((...args: Yours[]) => Yours))[]) => Yours;
declare const app: { use: Route; all: Route; get: Route; post: Route; listen: (...args: Yours[]) => Yours };
declare const Bun: Yours, Deno: Yours;
/** What a page has made before, on OCPI 2.2.1: a client with its calls, and a server. */
declare const client: import("@evpanda/ocpikit").OcpiClient<"2.2.1">;
declare const party: import("@evpanda/ocpikit").OcpiClient<"2.2.1">["party"];
declare const server: import("@evpanda/ocpikit").OcpiServer;
/** What the two are made from. */
declare const baseUrl: string;
declare const identities: import("@evpanda/ocpikit").Party[];
declare const config: import("@evpanda/ocpikit").OcpiConfig<"2.2.1">;
declare const rateLimit: import("@evpanda/ocpikit").ServerMiddleware;
declare const gatewayKey: import("@evpanda/ocpikit").ClientMiddleware;
declare const registry: import("@evpanda/ocpikit").PlatformRegistry;
declare const handlers: import("@evpanda/ocpikit").v221.Handlers;
declare const invite: import("@evpanda/ocpikit").Invite;
/** The id createInvite returned. */
declare const platformId: string;
/** A CPO's handlers of two modules, and an eMSP's handler of one. */
declare const tariffs: import("@evpanda/ocpikit").v221.TariffsReceiver;
declare const locations: import("@evpanda/ocpikit").v221.LocationsSender;
declare const tokens: import("@evpanda/ocpikit").v221.TokensReceiver;
/** Two parties to call: a CPO, and an eMSP. */
declare const acme: import("@evpanda/ocpikit").Party;
declare const volt: import("@evpanda/ocpikit").Party;
/** Written in docs/guides/send-requests.md, and used by the pages that link to it. */
declare const worthSendingAgain: (result: import("@evpanda/ocpikit").ClientResult<unknown>) => boolean;
/** Written in docs/guides/hub.md, and used by its later blocks. */
declare const forwarded: <T>(result: import("@evpanda/ocpikit").ClientResult<T, unknown>) => T;
/** One of each object, as your database would give it. */
declare const location: import("@evpanda/ocpikit").v221.Location;
declare const evse: import("@evpanda/ocpikit").v221.EVSE;
declare const session: import("@evpanda/ocpikit").v221.Session;
declare const cdr: import("@evpanda/ocpikit").v221.CDR;
declare const tariff: import("@evpanda/ocpikit").v221.Tariff;
declare const token: import("@evpanda/ocpikit").v221.Token;
/** The same, under the name a page uses next to the token of an invite. */
declare const card: import("@evpanda/ocpikit").v221.Token;
declare const lastRun: import("@evpanda/ocpikit").DateTime;
`;

/** "A property is missing": what leaving something out of an object looks like to the compiler. */
const MISSING = new Set([2739, 2740, 2741]);

/** Every code a diagnostic's message carries, the first and those under it. */
function codesOf(message: string | ts.DiagnosticMessageChain, code: number): number[] {
  if (typeof message === "string") return [code];
  return [message.code, ...(message.next ?? []).flatMap((next) => codesOf(next, next.code))];
}

describe("the code in the pages", () => {
  const examples = readdirSync(join(root, "examples"), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .map((path) => ({ path: join("examples", path), text: readFileSync(join(root, "examples", path), "utf8") }));
  /** The example file a block is a run of lines of, if any. */
  const fromExample = (block: Block): string | undefined => examples.find((e) => `\n${e.text}`.includes(`\n${block.code}\n`))?.path;

  const typescript = files.flatMap((file) => textOf(file).blocks.filter((block) => block.language === "ts"));

  /** Each file as the compiler reads it: the same for all the settings below, so it is read once. */
  const parsed = new Map<string, ts.SourceFile | undefined>();

  /** Compiles every block, and every file of the examples, with this repository's settings and these on top. */
  const compiled = (more: ts.CompilerOptions): string[] => {
    const { config } = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
    const options = { ...ts.parseJsonConfigFileContent(config, ts.sys, root).options, ...more };
    const virtual = new Map<string, string>([[join(root, "test", "docs-context.d.ts"), CONTEXT]]);
    const blocks = new Map<string, Block>();
    for (const block of typescript.filter((b) => !fromExample(b))) {
      const name = join(root, "test", `docs ${block.file.replace(/[/.]/g, "-")}-${block.line}.ts`);
      const whole = /from "@evpanda\/ocpikit/.test(block.code);
      // On the block's own first line, so that a line the compiler names is the block's.
      virtual.set(name, `${whole ? "" : FRAGMENT_IMPORTS}${block.code}\nexport {};\n`);
      blocks.set(name, block);
    }
    const host = ts.createCompilerHost(options);
    const fromDisk = { read: host.readFile, exists: host.fileExists, source: host.getSourceFile };
    host.readFile = (name) => virtual.get(name) ?? fromDisk.read(name);
    host.fileExists = (name) => virtual.has(name) || fromDisk.exists(name);
    host.getSourceFile = (name, languageVersion, ...rest) => {
      const text = virtual.get(name);
      if (!parsed.has(name)) {
        parsed.set(name, text === undefined ? fromDisk.source(name, languageVersion, ...rest) : ts.createSourceFile(name, text, languageVersion, true));
      }
      return parsed.get(name);
    };
    assert.ok(blocks.size > 0, "no block was compiled");
    const program = ts.createProgram([...virtual.keys(), ...examples.map(({ path }) => join(root, path))], options, host);
    return ts.getPreEmitDiagnostics(program).flatMap((diagnostic) => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
      if (!diagnostic.file) return [message];
      const path = relative(root, diagnostic.file.fileName);
      const line = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line;
      if (path.startsWith("examples")) return [`${path}:${line + 1}: ${message}`];
      const block = blocks.get(diagnostic.file.fileName);
      if (!block) return [];
      const leavesOut = /^\s*\/\/ \.\.\./m.test(block.code);
      if (leavesOut && codesOf(diagnostic.messageText, diagnostic.code).some((code) => MISSING.has(code))) return [];
      return [`${block.file}:${block.line + line}: ${message}`];
    });
  };

  test("every TypeScript block compiles against the package", () => {
    assert.deepEqual(compiled({}), []);
  });

  test("and in a program with exactOptionalPropertyTypes, which tsc --init turns on", () => {
    assert.deepEqual(compiled({ exactOptionalPropertyTypes: true }), []);
  });

  test("and in one that is not strict", () => {
    assert.deepEqual(compiled({ strict: false }), []);
  });

  test("the quickstart shows the files that the examples run starts, line for line", () => {
    const blocks = textOf("docs/quickstart.md").blocks.filter((block) => block.language === "ts");
    assert.ok(blocks.length > 0);
    for (const block of blocks) {
      assert.match(fromExample(block) ?? "", /^examples\/quickstart\//, `docs/quickstart.md:${block.line} is not in examples/quickstart/ as written`);
    }
  });
});

describe("the module reference", () => {
  for (const version of ["2.2.1", "2.3.0"] as const) {
    test(`docs/reference/modules-${version}.md has a row for every operation of OCPI ${version}, and no other`, () => {
      const file = `docs/reference/modules-${version}.md`;
      // A side's section starts at its heading, the interface's name, and its rows are "| `name` | METHOD | `path` |".
      const sections = new Map<string, string[]>();
      let section: string[] | undefined;
      for (const { text } of textOf(file).prose) {
        const heading = /^### (\w+(?:Sender|Receiver))$/.exec(text);
        if (heading) {
          section = [];
          sections.set(heading[1] ?? "", section);
        } else if (/^#{1,3} /.test(text)) {
          section = undefined;
        }
        const row = /^\| `(\w+)` \| ([A-Z]+) \| `([^`]*)` \|/.exec(text);
        if (row && section) section.push(`${row[1]} ${row[2]} ${row[3]}`);
      }
      // What OCPI's ModuleID is called on its page of the specification, and in the handler interfaces' names.
      const document = JSON.parse(readFileSync(join(root, `src/gen/v${version.replaceAll(".", "")}/openapi.json`), "utf8")) as {
        tags: { "x-ocpi-module": string; "x-ocpi-module-name": string }[];
      };
      const names = new Map(document.tags.map((tag) => [tag["x-ocpi-module"], tag["x-ocpi-module-name"]]));
      const expected = new Map<string, string[]>();
      for (const [module, sides] of Object.entries(TABLES[version])) {
        for (const [side, rule] of Object.entries(sides)) {
          const name = `${names.get(module)}${side === "sender" ? "Sender" : "Receiver"}`;
          expected.set(
            name,
            rule.operations.flatMap((op) => [op.path, ...(op.alsoAt ?? [])].map((path) => `${op.name} ${op.method} ${path || "/"}`)),
          );
        }
      }
      assert.deepEqual([...sections.keys()].sort(), [...expected.keys()].sort(), "one section for each module side");
      for (const [name, rows] of expected) assert.deepEqual([...(sections.get(name) ?? [])].sort(), [...rows].sort(), name);
    });
  }
});
