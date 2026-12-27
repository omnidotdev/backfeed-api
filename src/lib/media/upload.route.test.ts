import { afterEach, expect, spyOn, test } from "bun:test";

import uploadRoutes from "./upload.route";

const restore: (() => void)[] = [];

afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

test("a token that cannot be checked is 503, not 401", async () => {
  const outage = spyOn(globalThis, "fetch").mockImplementation(
    (async () =>
      new Response(null, { status: 503 })) as unknown as typeof fetch,
  );
  const error = spyOn(console, "error").mockImplementation(() => {});
  restore.push(
    () => outage.mockRestore(),
    () => error.mockRestore(),
  );
  const body = new FormData();
  body.append("file", new File(["a"], "a.txt", { type: "text/plain" }));

  const response = await uploadRoutes.handle(
    new Request("http://localhost/api/attachments/upload", {
      method: "POST",
      headers: { authorization: `Bearer ${crypto.randomUUID()}` },
      body,
    }),
  );

  expect({ status: response.status, body: await response.json() }).toEqual({
    status: 503,
    body: { error: "We couldn't confirm your session. Try again in a moment." },
  });
});
