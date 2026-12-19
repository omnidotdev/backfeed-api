import { beforeAll, describe, expect, test } from "bun:test";

import {
  ACCESS_TOKEN_ERROR,
  AuthenticationError,
} from "@omnidotdev/providers/graphql";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

import {
  createAccessTokenCheck,
  parseAudienceMode,
  parseAudiences,
} from "./accessToken";

import type { JWTPayload, JWTVerifyGetKey } from "jose";
import type { AudienceMode } from "./accessToken";

const ISSUER = "https://identity.omni.dev";
const BACKFEED = "https://api.backfeed.omni.dev";
const USERINFO_AUDIENCE = `${ISSUER}/oauth2/userinfo`;

let privateKey: CryptoKey;
let strangerKey: CryptoKey;
let jwks: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  strangerKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  jwks = createLocalJWKSet({ keys: [jwk] });
});

/** A token signed the way Gatekeeper signs one */
const sign = (payload: JWTPayload, key: CryptoKey = privateKey) =>
  new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(key);

/** A Gatekeeper access token minted for `resource` */
const accessToken = (
  resource: string | string[],
  overrides: JWTPayload = {},
  key: CryptoKey = privateKey,
) =>
  sign(
    {
      iss: ISSUER,
      sub: "user-1",
      aud: Array.isArray(resource) ? resource : [resource, USERINFO_AUDIENCE],
      azp: "some-client",
      scope: "openid profile email",
      ...overrides,
    },
    key,
  );

/** A fake userinfo endpoint recording the tokens it was asked about */
const fakeUserinfo = (status = 200) => {
  const calls: string[] = [];
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push(String(headers.Authorization).replace("Bearer ", ""));
    if (status === 0) throw new TypeError("fetch failed");
    return Response.json(
      status === 200 ? { sub: "user-1", email: "user@example.dev" } : {},
      { status },
    );
  }) as typeof fetch;

  return { calls, fetchFn };
};

const setup = (mode: AudienceMode, status = 200) => {
  const userinfo = fakeUserinfo(status);
  const warnings: string[] = [];
  const verify = createAccessTokenCheck({
    authBaseUrl: ISSUER,
    audience: [BACKFEED],
    mode,
    jwks,
    fetch: userinfo.fetchFn,
    warn: (message) => warnings.push(message),
  });

  return { check: { verify }, calls: userinfo.calls, warnings };
};

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "accepted",
    (err: unknown) =>
      err instanceof AuthenticationError ? err.code : String(err),
  );

describe("createAccessTokenCheck", () => {
  test("accepts a JWT minted for Backfeed, then checks it with userinfo", async () => {
    const { check, calls } = setup("enforce");
    const token = await accessToken(BACKFEED);

    expect((await check.verify(token)).sub).toBe("user-1");
    expect(calls).toEqual([token]);
  });

  test("accepts Backfeed's audience with a trailing slash", async () => {
    const { check } = setup("enforce");

    expect((await check.verify(await accessToken(`${BACKFEED}/`))).sub).toBe(
      "user-1",
    );
  });

  test("accepts an opaque token through userinfo", async () => {
    const { check, calls } = setup("enforce");

    expect((await check.verify("opaque-first-party-token")).sub).toBe("user-1");
    expect(calls).toEqual(["opaque-first-party-token"]);
  });

  for (const [label, audience] of [
    ["another API's", "https://api.keystone.omni.dev"],
    ["an MCP server's", "https://mcp.runa.omni.dev/"],
  ] as const) {
    test(`refuses ${label} JWT in enforce mode without asking userinfo`, async () => {
      const { check, calls } = setup("enforce");

      expect(await codeOf(check.verify(await accessToken(audience)))).toBe(
        ACCESS_TOKEN_ERROR.invalidAudience,
      );
      expect(calls).toEqual([]);
    });
  }

  test("refuses a userinfo-only JWT in enforce mode without asking userinfo", async () => {
    const { check, calls } = setup("enforce");

    expect(
      await codeOf(check.verify(await accessToken([USERINFO_AUDIENCE]))),
    ).toBe(ACCESS_TOKEN_ERROR.invalidAudience);
    expect(calls).toEqual([]);
  });

  for (const mode of ["log", "enforce"] as const) {
    test(`refuses an ID token in ${mode} mode`, async () => {
      const { check, calls } = setup(mode);
      const idToken = await sign({
        iss: ISSUER,
        sub: "user-1",
        aud: "backfeed-app-client",
        email: "user@example.dev",
      });

      expect(await codeOf(check.verify(idToken))).not.toBe("accepted");
      expect(calls).toEqual([]);
    });

    test(`refuses a JWT signed by another key in ${mode} mode`, async () => {
      const { check, calls } = setup(mode);

      expect(
        await codeOf(
          check.verify(await accessToken(BACKFEED, {}, strangerKey)),
        ),
      ).toBe(ACCESS_TOKEN_ERROR.invalidToken);
      expect(calls).toEqual([]);
    });
  }

  test("accepts another API's JWT in log mode and warns with its aud and azp", async () => {
    const { check, calls, warnings } = setup("log");
    const token = await accessToken("https://api.keystone.omni.dev", {
      azp: "keystone-client",
    });

    expect((await check.verify(token)).sub).toBe("user-1");
    expect(calls).toEqual([token]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("https://api.keystone.omni.dev");
    expect(warnings[0]).toContain("keystone-client");
    expect(warnings[0]).not.toContain(token);
  });

  test("reports a userinfo outage as unavailable, not as a refusal", async () => {
    const { check } = setup("enforce", 503);

    expect(await codeOf(check.verify(await accessToken(BACKFEED)))).toBe(
      ACCESS_TOKEN_ERROR.userinfoUnavailable,
    );
  });
});

describe("audience config", () => {
  test("parses a comma-separated list and defaults to Backfeed's own URL", () => {
    expect(parseAudiences(undefined)).toEqual([BACKFEED]);
    expect(parseAudiences(" ")).toEqual([BACKFEED]);
    expect(parseAudiences("https://a.test, https://b.test")).toEqual([
      "https://a.test",
      "https://b.test",
    ]);
  });

  test("defaults the mode to log", () => {
    expect(parseAudienceMode(undefined)).toBe("log");
    expect(parseAudienceMode("bogus")).toBe("log");
    expect(parseAudienceMode(" Enforce ")).toBe("enforce");
  });
});
