// Local time in the location's time zone, through Intl, which knows every
// IANA zone and its changes of clock. A tariff's start_time, end_time, dates
// and days of the week are local times there (OCPI: "local time, the time zone
// is defined in the time_zone field of the Location"). A moment in UTC has
// one local time, also on a day the clock changes, so the start of each
// charging period is read here once, and nothing more is needed.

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
}
