import { CALLING_WINDOW } from './config';

// India has no daylight saving time. IST is always UTC+05:30.
const IST_OFFSET_MS = 330 * 60 * 1000;

interface IstParts {
  year: number;
  month: number; // 0-based
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

export function istParts(utc: Date): IstParts {
  const shifted = new Date(utc.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    millisecond: shifted.getUTCMilliseconds(),
  };
}

/** True when the given instant is inside 09:00:00 to 20:59:59.999 IST. */
export function isCallable(utc: Date): boolean {
  const p = istParts(utc);
  return p.hour >= CALLING_WINDOW.startHour && p.hour < CALLING_WINDOW.endHour;
}

/** Returns utc itself when callable, else the next 09:00 IST. */
export function nextCallableAt(utc: Date): Date {
  if (isCallable(utc)) {
    return new Date(utc.getTime());
  }
  const p = istParts(utc);
  const istMidnightUtc = Date.UTC(p.year, p.month, p.day) - IST_OFFSET_MS;
  let target: number;
  if (p.hour < CALLING_WINDOW.startHour) {
    target = istMidnightUtc + CALLING_WINDOW.startHour * 3600 * 1000;
  } else {
    target = istMidnightUtc + 24 * 3600 * 1000 + CALLING_WINDOW.startHour * 3600 * 1000;
  }
  return new Date(target);
}

export function addMinutes(utc: Date, minutes: number): Date {
  return new Date(utc.getTime() + minutes * 60 * 1000);
}
