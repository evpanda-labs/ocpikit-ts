// Tariffs, receiver side: CPOs send us the prices their connectors refer to.

import type { v221 } from "@evpanda/ocpikit";
import { OcpiError } from "@evpanda/ocpikit";
import { find, remove, save } from "../db.ts";

export const tariffs: v221.TariffsReceiver = {
  async getTariff(req) {
    const found = await find("tariffs", { ...req.params, id: req.params.tariff_id });
    if (!found) throw OcpiError.notFound();
    return found;
  },
  putTariff: (_req, tariff) => save("tariffs", tariff),
  // A tariff is the one object OCPI lets a CPO take back.
  deleteTariff: (req) => remove("tariffs", { ...req.params, id: req.params.tariff_id }),
};
