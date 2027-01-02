# Source of the example tariffs

The JSON files here are the specification's own examples, copied unchanged from github.com/ocpi/ocpi, the commits `scripts/audit.ts` pins:

| Folder | Branch or tag | Commit |
|---|---|---|
| `2.2.1/` | `release-2.2.1-bugfixes` | `ca8c04c5c8cc10ad1be2a82f61b19377d98e2a67` |
| `2.3.0/` | `v2.3.0-ed2`, the second edition | `32a74ae78daac5ab257ddf502c6b04a817902722` |

Each is the file of the same name in `examples/`. `test/pricing.test.ts` prices them in the scenarios the Tariffs and CDRs modules describe.

One file is not valid as it is: the tariff in the 2.3.0 `cdr_example.json` has no `tax_included`, which 2.3.0 requires. The test adds `"tax_included": "NO"`, which the CDR's own totals assume.
