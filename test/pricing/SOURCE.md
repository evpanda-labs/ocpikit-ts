# Source of the example tariffs

The JSON files here are the specification's own examples, copied unchanged from github.com/ocpi/ocpi, the commits `scripts/audit.ts` pins:

| Folder | Branch | Commit |
|---|---|---|
| `2.2.1/` | `release-2.2.1-bugfixes` | `ca8c04c5c8cc10ad1be2a82f61b19377d98e2a67` |
| `2.3.0/` | `release-2.3.0-bugfixes` | `9ed1e39c24f5b84cb1e4008939f47bea838f9b25` |

Each is the file of the same name in `examples/`. `test/pricing.test.ts` prices them in the scenarios the Tariffs and CDRs modules describe.

One file is not valid as it is: the tariff in the 2.3.0 `cdr_example.json` has no `tax_included`, which 2.3.0 requires. The test adds `"tax_included": "NO"`, which the CDR's own totals assume.
