import { describe, expect, it } from "bun:test";

import { QueryClient } from "@tanstack/query-core";

import {
  fetchWithOutageGrace,
  isIdentityProviderUnavailable,
} from "./userInfoOutage";

const claims = { sub: "user-1" };

/** A client whose cache already verified `claims` for the key, `ageMs` ago */
const verifiedClient = (ageMs: number) => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["UserInfo", { accessToken: "tok" }], claims, {
    updatedAt: Date.now() - ageMs,
  });
  return queryClient;
};

const lookup = (queryFn: () => Promise<typeof claims>) => ({
  queryKey: ["UserInfo", { accessToken: "tok" }],
  queryFn,
  staleTime: 30_000,
  gcTime: 60_000,
});

const networkError = () =>
  Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" });

describe("isIdentityProviderUnavailable", () => {
  it("is true for a 5xx or 429 from userinfo, a timeout or a network error", () => {
    expect(
      isIdentityProviderUnavailable(new Error("Userinfo request failed: 503")),
    ).toBe(true);
    expect(
      isIdentityProviderUnavailable(new Error("Userinfo request failed (429)")),
    ).toBe(true);
    expect(
      isIdentityProviderUnavailable(
        new DOMException("The operation timed out.", "TimeoutError"),
      ),
    ).toBe(true);
    expect(isIdentityProviderUnavailable(networkError())).toBe(true);
    expect(
      isIdentityProviderUnavailable(
        new Error("Authentication failed", { cause: networkError() }),
      ),
    ).toBe(true);
  });

  it("is false for a refused token or an unrecognized error", () => {
    expect(
      isIdentityProviderUnavailable(new Error("Userinfo request failed: 401")),
    ).toBe(false);
    expect(
      isIdentityProviderUnavailable(new Error("Userinfo request failed (403)")),
    ).toBe(false);
    expect(isIdentityProviderUnavailable(new Error('"exp" claim failed'))).toBe(
      false,
    );
    expect(
      isIdentityProviderUnavailable(new TypeError("x is not a function")),
    ).toBe(false);
    expect(isIdentityProviderUnavailable(undefined)).toBe(false);
  });
});

describe("fetchWithOutageGrace", () => {
  it("returns fresh claims from the lookup", async () => {
    const queryClient = new QueryClient();

    await expect(
      fetchWithOutageGrace(
        queryClient,
        lookup(async () => claims),
      ),
    ).resolves.toEqual(claims);
  });

  it("serves the last verified claims while the identity provider is unavailable", async () => {
    const queryClient = verifiedClient(60_000);

    await expect(
      fetchWithOutageGrace(
        queryClient,
        lookup(async () => {
          throw new Error("Userinfo request failed: 502");
        }),
      ),
    ).resolves.toEqual(claims);
  });

  it("refuses a token the identity provider refused, even with cached claims", async () => {
    const queryClient = verifiedClient(60_000);

    await expect(
      fetchWithOutageGrace(
        queryClient,
        lookup(async () => {
          throw new Error("Userinfo request failed: 401");
        }),
      ),
    ).rejects.toThrow("401");
  });

  it("never serves a refused token's claims in a later outage", async () => {
    const queryClient = verifiedClient(60_000);

    await expect(
      fetchWithOutageGrace(
        queryClient,
        lookup(async () => {
          throw new Error("Userinfo request failed: 401");
        }),
      ),
    ).rejects.toThrow("401");

    await expect(
      fetchWithOutageGrace(
        queryClient,
        lookup(async () => {
          throw new Error("Userinfo request failed: 503");
        }),
      ),
    ).rejects.toThrow("503");
  });

  it("stops serving cached claims once they are past the grace window", async () => {
    const queryClient = verifiedClient(6 * 60_000);

    await expect(
      fetchWithOutageGrace(
        queryClient,
        lookup(async () => {
          throw networkError();
        }),
      ),
    ).rejects.toThrow("Unable to connect");
  });

  it("fails when the identity provider is unavailable and nothing was verified", async () => {
    const queryClient = new QueryClient();

    await expect(
      fetchWithOutageGrace(
        queryClient,
        lookup(async () => {
          throw networkError();
        }),
      ),
    ).rejects.toThrow("Unable to connect");
  });
});
