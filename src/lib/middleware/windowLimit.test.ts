import { expect, test } from "bun:test";

import { createWindowLimit } from "./windowLimit";

test("counts each key on its own, and starts over with a new window", () => {
  let time = 0;
  const within = createWindowLimit(2, 1000, () => time);

  expect([within("a"), within("a"), within("a")]).toEqual([true, true, false]);
  expect(within("b")).toBe(true);

  time = 1000;
  expect(within("a")).toBe(true);
});
