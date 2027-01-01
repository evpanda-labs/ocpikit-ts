// Tariffs, sender side: eMSPs read the prices our connectors refer to.

import type * as ocpi from "@evpanda/ocpikit/v221";
import { page } from "../db.ts";

export const tariffs: ocpi.TariffsSender = {
  listTariffs: (req) => page("tariffs", req.query),
};
