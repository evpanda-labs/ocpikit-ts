# Contributing

Thank you for helping with ocpikit. This page explains how to report a problem, set up the repository and send a change.

## Report a problem

- **A bug:** open an [issue](https://github.com/evpanda-labs/ocpikit-ts/issues/new/choose) with the version of ocpikit, the OCPI version, and the smallest code that shows the problem.
- **A security problem:** report it privately, as [`SECURITY.md`](SECURITY.md) describes. Never in a public issue.
- **A question about OCPI or ocpikit:** read the [documentation](https://ocpikit.com/docs/) first. Its [Troubleshooting](docs/troubleshooting.md) page lists the common errors.

## Set up the repository

You need Node.js 22.18 or later, because the tests, the scripts and the examples run TypeScript directly.

```bash
git clone https://github.com/evpanda-labs/ocpikit-ts.git
cd ocpikit-ts
npm ci
npm run check
```

`npm ci` installs the exact versions in `package-lock.json`, and generates the types in `src/gen/` from `openapi/`. To add or update a dependency, use `npm install <package>` and commit the changed `package-lock.json` with it.

| Command | Description |
|---|---|
| `npm run check` | Runs the lint, the type check, every test and the build. It must pass before every pull request |
| `npm run fix` | Fixes the formatting and the lint findings that can be fixed automatically |
| `npm test` | Runs the tests, including the test of the documentation, and measures the coverage of `src/` with Node's test runner. It fails below 99 % of lines, 97 % of branches or 99 % of functions |
| `npm run generate` | Generates `src/gen/` again after a change in `openapi/` |
| `npm run spec:audit -- <version> <checkout>` | Compares `openapi/` with the specification's tables, after a change to the definitions |
| `npm run costs:compare -- <checkout>` | Compares `calculateCost` with ocpi-tariffs, after a change to `src/pricing/` |
| `npm run examples` | Runs the two example apps against each other. The eMSP needs MongoDB: see [the examples](examples/README.md#run-them-together) |

## Send a change

1. Open an issue first for a larger change, such as a new feature or a change to the public API, so that the approach is agreed first.
2. Make one change per pull request, with a test for each change in behavior.
3. Update the documentation in the same pull request when you change the public API: the reference page that lists it, the guide that shows it, and [`llms.txt`](llms.txt).
4. Write each commit message as [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#specification) describes: `type(scope): description`, such as `fix(client): keep the query of an endpoint`.
5. Run `npm run check`, and fill in the pull request template.

[`AGENTS.md`](AGENTS.md) describes how the repository works, and the rules for code and documentation. Coding agents read it too. In short:

- `openapi/` describes OCPI's objects and their limits. Never edit `src/gen/`: it is generated.
- The only runtime dependencies are `ajv`, `ajv-formats` and `undici`. Propose a new dependency in an issue before you add it.
- Every `ts` block in the documentation compiles, and every link leads to a page and a heading that exist. The documentation test checks both.
- Write documentation in plain words, in the present tense, with "you" and without em dashes.

## Releases

Only maintainers release. A release is a version tag on `master`, and the release workflow publishes it to npm. Its notes are its section in [`CHANGELOG.md`](CHANGELOG.md).

## License

ocpikit is licensed under the [Apache License, Version 2.0](LICENSE). A contribution that you submit is licensed under the same terms, as section 5 of the license states.
