/**
 * A sliding-window limiter: each key may be allowed `limit` times within any `windowMs`.
 * Refused calls are not counted. Time is passed in, so the caller owns the clock.
 */
export function createWindowLimiter({ limit, windowMs }) {
  const windows = new Map(); // key -> timestamps of allowed calls, oldest first

  return {
    allow(key, now) {
      const times = windows.get(key) ?? [];
      while (times.length > 0 && times[0] <= now - windowMs) times.shift();
      if (times.length >= limit) {
        windows.set(key, times);
        return false;
      }
      times.push(now);
      windows.set(key, times);
      return true;
    },

    /** Forget the keys whose window has passed; they would be allowed anew. Returns how many are kept. */
    prune(now) {
      for (const [key, times] of windows) {
        if (times.length === 0 || times[times.length - 1] <= now - windowMs) windows.delete(key);
      }
      return windows.size;
    },
  };
}
