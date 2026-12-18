import type { ScheduleRule, TimeOfDay } from "./scheduler-shared";

// When a schedule runs next: pure time arithmetic, no I/O. Clock times are read in an IANA
// timezone through Intl, so a rule keeps its wall-clock time across DST changes. A time a DST
// gap skips runs at the shifted instant Date arithmetic lands on; nothing is run twice.

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let format = formatters.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timezone, format);
  }
  return format;
}

export function zonedParts(ms: number, timezone: string): ZonedParts {
  const parts: Record<string, number> = {};
  for (const part of formatter(timezone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour === 24 ? 0 : parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** The zone's offset from UTC at `ms`, in milliseconds (east positive). */
function zoneOffset(ms: number, timezone: string): number {
  const p = zonedParts(ms, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant the wall-clock time `y-m-d h:min` names in `timezone`. */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timezone: string): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - zoneOffset(guess, timezone);
  const second = guess - zoneOffset(first, timezone);
  return second;
}

function parseTime(time: TimeOfDay): { hour: number; minute: number } {
  const [hour, minute] = time.split(":").map(Number);
  return { hour, minute };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// A weekly or monthly rule finds a match within ~31 days; a year bounds the walk.
const MAX_DAY_WALK = 400;

function nextCalendarRun(
  after: number,
  timezone: string,
  time: TimeOfDay,
  matches: (year: number, month: number, day: number, weekday: number) => boolean,
): number | null {
  const start = zonedParts(after, timezone);
  const { hour, minute } = parseTime(time);
  for (let offset = 0; offset <= MAX_DAY_WALK; offset += 1) {
    const civil = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const year = civil.getUTCFullYear();
    const month = civil.getUTCMonth() + 1;
    const day = civil.getUTCDate();
    if (!matches(year, month, day, civil.getUTCDay())) continue;
    const candidate = zonedTimeToUtc(year, month, day, hour, minute, timezone);
    if (candidate > after) return candidate;
  }
  return null;
}

/** The first planned run strictly after `after`; null when the rule plans none. */
export function computeNextRunAt(rule: ScheduleRule, timezone: string, after: number): number | null {
  switch (rule.kind) {
  case "once":
    return rule.runAt > after ? rule.runAt : null;
  case "interval": {
    const step = rule.everyMinutes * 60_000;
    if (after < rule.anchorAt) return rule.anchorAt;
    return rule.anchorAt + (Math.floor((after - rule.anchorAt) / step) + 1) * step;
  }
  case "daily":
    return nextCalendarRun(after, timezone, rule.time, () => true);
  case "weekdays":
    return nextCalendarRun(after, timezone, rule.time, (_y, _m, _d, weekday) => weekday >= 1 && weekday <= 5);
  case "weekly": {
    const days = new Set(rule.days);
    return nextCalendarRun(after, timezone, rule.time, (_y, _m, _d, weekday) => days.has(weekday));
  }
  case "monthly":
    return nextCalendarRun(after, timezone, rule.time, (year, month, day) =>
      day === Math.min(rule.dayOfMonth, daysInMonth(year, month)));
  }
}

export function isRecurring(rule: ScheduleRule): boolean {
  return rule.kind !== "once";
}
