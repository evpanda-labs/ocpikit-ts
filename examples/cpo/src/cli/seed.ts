// Fills the database with five locations and their tariff, to try the example with.
//
//   node src/cli/seed.ts

import { CiString, DateTime, Decimal, evseId } from "@evpanda/ocpikit";
import * as ocpi from "@evpanda/ocpikit/v221";
import { OWNER } from "../config.ts";
import { save } from "../db.ts";
import { issuesText } from "../ocpi.ts";

const now = DateTime.now();

const tariff: ocpi.Tariff = {
  ...OWNER,
  id: CiString.of("DC-FAST"),
  currency: "INR",
  // 18.50 for a kilowatt-hour, before 18% VAT. A Decimal keeps the text exact: 18.50 is sent as 18.50.
  elements: [{ price_components: [{ type: "ENERGY", price: Decimal.of("18.50"), vat: Decimal.of("18.0"), step_size: 1 }] }],
  last_updated: now,
};

const sites = [
  { id: "BLR-01", name: "Indiranagar Hub", address: "100 Feet Road, Indiranagar", city: "Bengaluru", latitude: "12.971599", longitude: "77.641151" },
  { id: "BLR-02", name: "Whitefield Plaza", address: "ITPL Main Road, Whitefield", city: "Bengaluru", latitude: "12.985120", longitude: "77.728740" },
  { id: "HYD-01", name: "Hitech City", address: "Mindspace Road, Madhapur", city: "Hyderabad", latitude: "17.447412", longitude: "78.376230" },
  { id: "PNQ-01", name: "Baner Road", address: "Baner Road, Baner", city: "Pune", latitude: "18.559004", longitude: "73.786766" },
  { id: "MAA-01", name: "OMR Tech Park", address: "Rajiv Gandhi Salai, Perungudi", city: "Chennai", latitude: "12.961160", longitude: "80.240930" },
];

const locations: ocpi.Location[] = sites.map((site, n) => ({
  ...OWNER,
  id: CiString.of(site.id),
  publish: true,
  name: site.name,
  address: site.address,
  city: site.city,
  country: "IND",
  coordinates: { latitude: site.latitude, longitude: site.longitude },
  time_zone: "Asia/Kolkata",
  evses: [1, 2].map((k) => ({
    uid: CiString.of(`${site.id}-${k}`),
    // The id on the charger, such as IN*ACM*E101: our codes, E for an EVSE, and a number of our own.
    evse_id: CiString.of(evseId({ countryCode: OWNER.country_code, partyId: OWNER.party_id, instance: `${n + 1}0${k}` })),
    status: "AVAILABLE",
    capabilities: ["REMOTE_START_STOP_CAPABLE", "RFID_READER"], // what handlers/commands.ts and cardTapped offer
    connectors: [
      {
        id: CiString.of("1"),
        standard: "IEC_62196_T2_COMBO",
        format: "CABLE",
        power_type: "DC",
        max_voltage: 500,
        max_amperage: 120,
        max_electric_power: 60000,
        tariff_ids: [tariff.id],
        last_updated: now,
      },
    ],
    last_updated: now,
  })),
  last_updated: now,
}));

// What we publish is checked before it is stored: the same rules ocpikit checks it by when it is sent.
// checkTariff runs them on the tariff, then looks for what they cannot see, such as a price that is never charged.
const issues = [...ocpi.checkTariff(tariff), ...locations.flatMap((location) => ocpi.validate("Location", location))];
if (issues.length > 0) throw new Error(`the seed has issues: ${issuesText(issues)}`);

save("tariffs", tariff);
for (const location of locations) save("locations", location);
console.log(`seeded ${locations.length} locations and 1 tariff`);
