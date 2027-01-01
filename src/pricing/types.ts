// The types of calculateCost, the same for every OCPI version: each version
// fills them in with its own Tariff, ChargingPeriod and Price (src/v221.ts,
// src/v230.ts). CostDetailOf, with its items and limits, is not exported: the
// tests read it, to check that each total is the sum of its items.

import type { DateTime, Decimal } from "../core/types.ts";
import type { Issue } from "../core/validator.ts";

/** What calculateCost prices: charging periods, under the tariffs they name. */
export interface CostInputOf<Tariff, ChargingPeriod> {
  /** Every tariff the periods name with tariff_id, as a CDR carries them. One tariff prices periods that name none. */
  tariffs: readonly Tariff[];
  /** The charging periods, in order: each ends where the next starts. */
  periods: readonly ChargingPeriod[];
  /** When the last period ends: the CDR's end_date_time, or DateTime.now() for a session that is still going. */
  end: DateTime;
  /** The location's time_zone, such as Europe/Amsterdam: a tariff's times, dates and days are local to it. */
  timeZone: string;
  /** The decimal places of money: 2 when left out, 0 for a currency without cents. */
  decimals?: number | undefined;
}

/** The CDR total an item counts in. */
export type CostPart = "total_fixed_cost" | "total_energy_cost" | "total_time_cost" | "total_parking_cost" | "total_reservation_cost";

/** One thing charged: a dimension of a part of a charging period, at one price component. */
export interface CostItemOf<Price> {
  /** The charging period, by its position in periods. */
  periodIndex: number;
  /** The part of the period the item prices: the whole period, unless a price changed inside it. */
  start: DateTime;
  end: DateTime;
  /** The id of the tariff that priced it. */
  tariffId: string;
  /** The price is at tariff.elements[elementIndex].price_components[componentIndex]. */
  elementIndex: number;
  componentIndex: number;
  type: "FLAT" | "ENERGY" | "TIME" | "PARKING_TIME";
  /** What was used: kWh for ENERGY, hours for TIME and PARKING_TIME, 1 for FLAT. */
  volume: Decimal;
  /** What step_size added to the volume, on the last item it rounds. */
  stepUp?: Decimal | undefined;
  /** The total the item counts in. */
  partOf: CostPart;
  /** The volume and stepUp times the price, with taxes. */
  cost: Price;
}

/** A tariff's min_price or max_price, which changed total_cost. */
export interface LimitOf<Price> {
  tariffId: string;
  type: "min_price" | "max_price";
  /** What the limit added to total_cost: negative for max_price. */
  cost: Price;
}

/** The totals of a CDR, as OCPI names them. */
export interface CdrTotalsOf<Price> {
  /** The five costs below, and any min_price or max_price. */
  total_cost: Price;
  /** The FLAT components of charging: the start fees, without those of parking and reservation. */
  total_fixed_cost: Price;
  /** The energy in the periods, in kWh. */
  total_energy: Decimal;
  /** The ENERGY components. */
  total_energy_cost: Price;
  /** From the start of the first period to end, in hours. */
  total_time: Decimal;
  /** The TIME components, without a reservation's. */
  total_time_cost: Price;
  /** The parking time in the periods, in hours. */
  total_parking_time: Decimal;
  /** The PARKING_TIME components and the parking FLAT. */
  total_parking_cost: Price;
  /** The TIME and FLAT components of a reservation. */
  total_reservation_cost: Price;
}

/** What the periods cost under their tariffs. */
export interface CostResultOf<Price> {
  /** The CDR's nine total fields, to spread into the CDR. */
  totals: CdrTotalsOf<Price>;
  /** What the calculation assumed, with the path into the input. */
  issues: Issue[];
}

/** The result with what calculateCost leaves out. Not exported: the tests read it. */
export interface CostDetailOf<Price> extends CostResultOf<Price> {
  /** Everything charged, in order. Each cost in totals is the sum of the items whose partOf names it. */
  items: CostItemOf<Price>[];
  /** The min_price and max_price that changed total_cost: usually none. total_cost is the sum of all items and limits. */
  limits: LimitOf<Price>[];
}
