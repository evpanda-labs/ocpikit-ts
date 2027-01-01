// Local time in the location's time zone, through Intl, which knows every
// IANA zone and its changes of clock. A tariff's start_time, end_time, dates
// and days of the week are local times there (OCPI: "local time, the time zone
// is defined in the time_zone field of the Location").

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** How far apart changes of UTC offset are looked for: no zone changes its clock twice within 6 hours. */
const STEP_MS = 6 * 3_600_000;
/** The most days of a piece of a charging period that are searched for times of day and changes of offset, in every zone. */
const MAX_DAYS = 3_660;
/** The most changes of UTC offset looked for: a zone has a few a year, and the search ends here whatever the clock says. */
const MAX_CHANGES = 1_000;

const WEEKDAYS: Readonly<Record<string, string>> = {
  Monday: "MONDAY",
  Tuesday: "TUESDAY",
  Wednesday: "WEDNESDAY",
  Thursday: "THURSDAY",
  Friday: "FRIDAY",
  Saturday: "SATURDAY",
  Sunday: "SUNDAY",
};

/** A moment as the clock in the time zone shows it. */
export interface LocalTime {
  /** YYYY-MM-DD. */
  date: string;
  /** Minutes since midnight, 0 to 1439. */
  minute: number;
  /** OCPI's DayOfWeek: MONDAY to SUNDAY. */
  weekday: string;
}

const FORMATS = new Map<string, Intl.DateTimeFormat>();

/** A time zone that Intl knows. */
export class Zone {
  readonly #format: Intl.DateTimeFormat;

  /** Throws a RangeError for a name Intl does not know. */
  constructor(name: string) {
    let format = FORMATS.get(name);
    if (!format) {
      format = new Intl.DateTimeFormat("en-US", {
        timeZone: name,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        weekday: "long",
      });
      FORMATS.set(name, format);
    }
    this.#format = format;
  }

  #parts(ms: number): Record<string, string> {
    const parts: Record<string, string> = {};
    for (const part of this.#format.formatToParts(Math.floor(ms))) parts[part.type] = part.value;
    return parts;
  }

  /** The local date, time of day and day of the week of a moment, in milliseconds since 1970. */
  local(ms: number): LocalTime {
    const p = this.#parts(ms);
    return {
      date: `${p.year}-${p.month}-${p.day}`,
      minute: Number(p.hour) * 60 + Number(p.minute),
      weekday: WEEKDAYS[p.weekday ?? ""] ?? "",
    };
  }

  /** How far the local clock is ahead of UTC at a moment, in milliseconds. */
  offset(ms: number): number {
    const p = this.#parts(ms);
    const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    return local - Math.floor(ms / 1000) * 1000;
  }

  /**
   * The moments strictly between from and to (milliseconds) when the local time
   * of day is one of minutes, and when the UTC offset changes. A time that
   * comes twice when the clock goes back is found twice; a time the clock skips
   * is not found, and the change of offset stands in for it. Only the first
   * MAX_DAYS days after from are searched.
   */
  changes(from: number, to: number, minutes: readonly number[]): number[] {
    const changes = this.#offsetChanges(from, to);
    const found = new Set<number>(changes);
    const bounds = [from, ...changes, to];
    // The days are counted from the first, over every offset: the same in every zone.
    const lastDay = Math.floor((from + this.offset(from)) / DAY_MS) + MAX_DAYS;
    for (let i = 0; i + 1 < bounds.length; i++) {
      const start = bounds[i] ?? from;
      const end = bounds[i + 1] ?? to;
      const offset = this.offset(start);
      const first = Math.floor((start + offset) / DAY_MS);
      const last = Math.min(Math.floor((end + offset) / DAY_MS), lastDay);
      // Counted, so that it ends also where the days are not finite numbers.
      const days = Math.min(last - first, MAX_DAYS);
      for (let d = 0; d <= days; d++) {
        const day = first + d;
        for (const minute of minutes) {
          const at = day * DAY_MS + minute * MINUTE_MS - offset;
          if (at >= start && at < end && at > from && at < to) found.add(at);
        }
      }
    }
    return [...found].sort((a, b) => a - b);
  }

  /** The moments between from and to when the UTC offset changes, in the first MAX_DAYS days, MAX_CHANGES at most. */
  #offsetChanges(from: number, to: number): number[] {
    const changes: number[] = [];
    const until = Math.min(to, from + MAX_DAYS * DAY_MS);
    let at = from;
    let offset = this.offset(at);
    while (at < until && changes.length < MAX_CHANGES) {
      const next = Math.min(at + STEP_MS, until);
      if (this.offset(next) === offset) {
        at = next;
        continue;
      }
      // The offset at low is the old one and at high the new one: halve the gap down to a millisecond.
      let low = at;
      let high = next;
      // 6 hours are about 2 to the power 24 milliseconds: 25 halvings find the millisecond, and 64 are the most tried.
      for (let halvings = 0; halvings < 64 && high - low > 1; halvings++) {
        const mid = Math.floor((low + high) / 2);
        if (this.offset(mid) === offset) low = mid;
        else high = mid;
      }
      if (high > from && high < to) changes.push(high);
      at = high;
      offset = this.offset(high);
    }
    return changes;
  }
}
