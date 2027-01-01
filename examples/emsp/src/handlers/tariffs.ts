// Tariffs, receiver side: CPOs send us the prices their connectors refer to.

import { OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { find, remove, save } from "../db.ts";

export const tariffs: ocpi.TariffsReceiver = {
  async getTariff(req) {
    const found = await find("tariffs", { ...req.params, id: req.params.tariff_id });
    if (!found) throw OcpiError.notFound();
    return found;
  },
  putTariff: (_req, tariff) => save("tariffs", tariff),
  // A tariff is the one object OCPI lets a CPO take back.
  deleteTariff: (req) => remove("tariffs", { ...req.params, id: req.params.tariff_id }),
};
