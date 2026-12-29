// Tariffs, sender side: eMSPs read the prices our connectors refer to.

import type { v221 } from "@evpanda/ocpikit";
import { page } from "../db.ts";

export const tariffs: v221.TariffsSender = {
  listTariffs: (req) => page("tariffs", req.query),
};
