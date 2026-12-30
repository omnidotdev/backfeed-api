/**
 * Fixed-window counter for a limit that depends on what a handler looked up
 * (such as the project a key belongs to), which a route-level limiter cannot see
 * @param max - Uses allowed per window
 * @param windowMs - Window length
 * @param now - Clock, for tests
 */
export const createWindowLimit = (
  max: number,
  windowMs: number,
  now: () => number = Date.now,
) => {
  let windowStart = now();
  let counts = new Map<string, number>();

  /** Count one use of `key`, and say whether it is within the limit */
  return (key: string): boolean => {
    // All keys share a window, so passing it drops every count at once and the
    // map never outgrows one window's callers
    if (now() - windowStart >= windowMs) {
      windowStart = now();
      counts = new Map();
    }

    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= max;
  };
};
