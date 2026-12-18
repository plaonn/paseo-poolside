// Remaining-width projection from the dashboard's activityMeter and fiveHourElapsed.
import { FIVE, type Meter } from "../shared/report";
export function geometry(m: Meter, now: number) {
  const remaining = 100 - (m.used ?? 0);
  const scale = m.scale;
  const active =
    scale?.shortReset &&
    scale.shortReset > now &&
    scale.shortReset - now <= FIVE * 1000;
  const right = active ? (scale?.anchor ?? remaining) : remaining;
  const left = Math.max(0, right - (scale?.size ?? 0));
  const cuts: number[] = [];
  if (scale && scale.quality !== "weak" && scale.size >= 2) {
    for (
      let i = Math.ceil(-right / scale.size);
      i <= Math.floor((100 - right) / scale.size);
      i++
    ) {
      const x = right + i * scale.size;
      if (x > 0.5 && x < 99.5) cuts.push(x);
    }
  }
  const clock =
    m.seconds === FIVE ? m.reset : active ? scale?.shortReset : null;
  const elapsed = clock ? 1 - (clock - now) / (FIVE * 1000) : null;
  const pace =
    elapsed !== null && elapsed >= 0 && elapsed <= 1
      ? m.seconds === FIVE
        ? 100 - elapsed * 100
        : right - elapsed * (scale?.size ?? 0)
      : null;
  return { remaining, cuts, left, right, pace };
}
