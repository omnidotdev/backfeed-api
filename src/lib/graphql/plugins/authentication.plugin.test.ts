import {
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";

import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

import {
  createBackfeedTokenVerifier,
  createResolveUser,
} from "./authentication.plugin";

import type { JWTPayload, JWTVerifyGetKey } from "jose";
import type { GraphQLContext } from "lib/graphql/createGraphqlContext";

const ISSUER = "https://identity.omni.dev";
const BACKFEED = "https://api.backfeed.omni.dev";
const BACKFEED_CLIENT = "backfeed-app-client";
const OTHER_API = "https://api.keystone.omni.dev";
const MCP = "https://mcp.runa.omni.dev";

const user = { id: "user-1", identityProviderId: "idp-1" };

let privateKey: CryptoKey;
let strangerKey: CryptoKey;
let jwks: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA");
  privateKey = pair.privateKey;
  strangerKey = (await generateKeyPair("EdDSA")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "EdDSA" };
  jwks = createLocalJWKSet({ keys: [jwk] });
});

afterEach(() => {
  setSystemTime();
});

/** A token signed the way Gatekeeper signs one */
const sign = (payload: JWTPayload, key: CryptoKey = privateKey) =>
  new SignJWT(payload)
    .setProtectedHeader({ alg: "EdDSA", kid: "k1" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(key);

/** A Gatekeeper access token minted for `resource` */
const accessToken = (
  resource: string,
  overrides: JWTPayload = {},
  key: CryptoKey = privateKey,
) =>
  sign(
    {
      iss: ISSUER,
      sub: user.identityProviderId,
      aud: [resource, `${ISSUER}/oauth2/userinfo`],
      azp: BACKFEED_CLIENT,
      scope: "openid profile email",
      ...overrides,
    },
    key,
  );

/** A Gatekeeper ID token: audience is the client id, no scope */
const idToken = () =>
  sign({
    iss: ISSUER,
    sub: user.identityProviderId,
    aud: BACKFEED_CLIENT,
    email: "user@example.dev",
  });

type Userinfo = "ok" | "refused" | "down";

/** The GraphQL user resolver on Backfeed's verifier, against a fake userinfo */
const setup = (mode: string | undefined, userinfo: Userinfo = "ok") => {
  const calls: string[] = [];
  const warnings: string[] = [];
  let state = userinfo;
  const verifier = createBackfeedTokenVerifier({
    authBaseUrl: ISSUER,
    audience: undefined,
    clientIds: `${BACKFEED_CLIENT}, backfeed-cli-client`,
    mode,
    jwks,
    fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const token = String(headers.Authorization).replace("Bearer ", "");
      calls.push(token);
      if (state === "down") return new Response("", { status: 503 });
      if (state === "refused") return new Response("", { status: 401 });
      // An opaque token's issuing client travels in userinfo's `azp`
      return Response.json({
        sub: user.identityProviderId,
        email: "user@example.dev",
        azp: token.startsWith("opaque-foreign")
          ? "keystone-client"
          : BACKFEED_CLIENT,
      });
    }) as typeof fetch,
    logger: { info: () => {}, warn: (message) => warnings.push(message) },
  });
  const resolveUser = createResolveUser(
    async (token) => (await verifier.verify(token)).claims,
  );

  /** The resolved user's id for a request bearing `token`, or null */
  const resolve = async (token: string) => {
    const context = {
      request: new Request("https://api.backfeed.test/graphql", {
        headers: { authorization: `Bearer ${token}` },
      }),
      db: {
        // A returning user, whose row sign-in refreshes
        update: () => ({
          set: () => ({ where: () => ({ returning: async () => [user] }) }),
        }),
      },
    } as unknown as GraphQLContext;

    const resolved = await (
      resolveUser as unknown as (
        ctx: GraphQLContext,
      ) => Promise<{ id: string } | null>
    )(context);
    return resolved?.id ?? null;
  };

  return {
    resolve,
    calls,
    warnings,
    setUserinfo: (next: Userinfo) => {
      state = next;
    },
  };
};

describe("GraphQL authentication token policy", () => {
  for (const mode of ["log", "enforce"]) {
    test(`resolves a JWT minted for Backfeed in ${mode} mode`, async () => {
      const { resolve, calls, warnings } = setup(mode);
      const token = await accessToken(BACKFEED);

      expect(await resolve(token)).toBe(user.id);
      expect(calls).toEqual([token]);
      expect(warnings).toEqual([]);
    });

    test(`resolves an opaque token from Backfeed's own client in ${mode} mode`, async () => {
      const { resolve, warnings } = setup(mode);

      expect(await resolve(`opaque-own-${mode}`)).toBe(user.id);
      expect(warnings).toEqual([]);
    });

    test(`signs out a JWT signed by another key in ${mode} mode`, async () => {
      const { resolve, calls } = setup(mode);

      expect(
        await resolve(await accessToken(BACKFEED, {}, strangerKey)),
      ).toBeNull();
      expect(calls).toEqual([]);
    });

    test(`signs out a token userinfo refuses in ${mode} mode`, async () => {
      const { resolve } = setup(mode, "refused");

      expect(await resolve(await accessToken(BACKFEED))).toBeNull();
    });
  }

  for (const [label, audience] of [
    ["another API's", OTHER_API],
    ["an MCP server's", MCP],
  ] as const) {
    test(`resolves ${label} JWT in log mode and warns with its aud and azp`, async () => {
      const { resolve, warnings } = setup("log");
      const token = await accessToken(audience, { azp: "other-client" });

      expect(await resolve(token)).toBe(user.id);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("INVALID_TOKEN_AUDIENCE");
      expect(warnings[0]).toContain(audience);
      expect(warnings[0]).toContain("other-client");
      expect(warnings[0]).not.toContain(token);
    });

    test(`signs out ${label} JWT in enforce mode without asking userinfo`, async () => {
      const { resolve, calls } = setup("enforce");

      expect(await resolve(await accessToken(audience))).toBeNull();
      expect(calls).toEqual([]);
    });
  }

  test("signs out an ID token in enforce mode without asking userinfo", async () => {
    const { resolve, calls } = setup("enforce");

    expect(await resolve(await idToken())).toBeNull();
    expect(calls).toEqual([]);
  });

  test("leaves an ID token to userinfo in log mode, as before, and warns", async () => {
    const { resolve, calls, warnings } = setup("log");

    expect(await resolve(await idToken())).toBe(user.id);
    expect(calls).toHaveLength(1);
    expect(warnings).toHaveLength(1);
  });

  test("resolves an opaque token from another client in log mode and warns", async () => {
    const { resolve, warnings } = setup("log");

    expect(await resolve("opaque-foreign-log")).toBe(user.id);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("INVALID_TOKEN_CLIENT");
    expect(warnings[0]).toContain("keystone-client");
  });

  test("signs out an opaque token from another client in enforce mode", async () => {
    const { resolve } = setup("enforce");

    expect(await resolve("opaque-foreign-enforce")).toBeNull();
  });

  test("defaults to log mode when AUTH_AUDIENCE_MODE is unset", async () => {
    const consoleWarn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { resolve, warnings } = setup(undefined);

      expect(await resolve(await accessToken(OTHER_API))).toBe(user.id);
      expect(warnings).toHaveLength(1);
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining("AUTH_AUDIENCE_MODE not set"),
      );
    } finally {
      consoleWarn.mockRestore();
    }
  });

  test("serves a token's last verified claims through a userinfo outage", async () => {
    const { resolve, setUserinfo } = setup("enforce");
    const token = await accessToken(BACKFEED);
    const start = Date.now();

    expect(await resolve(token)).toBe(user.id);

    // Past the 30 second cache, userinfo is asked again and cannot answer
    setUserinfo("down");
    setSystemTime(new Date(start + 31_000));

    expect(await resolve(token)).toBe(user.id);
  });

  test("is unavailable to a token userinfo cannot check and never verified", async () => {
    const { resolve } = setup("enforce", "down");

    await expect(resolve(await accessToken(BACKFEED))).rejects.toThrow(
      "We couldn't confirm your session",
    );
  });

  test("accepts Backfeed's audience from a comma-separated list", async () => {
    const verifier = createBackfeedTokenVerifier({
      authBaseUrl: ISSUER,
      audience: "https://api.other.test, https://api.backfeed.omni.dev/",
      mode: "enforce",
      jwks,
      fetch: (async () =>
        Response.json({
          sub: user.identityProviderId,
        })) as unknown as typeof fetch,
      logger: { info: () => {}, warn: () => {} },
    });

    expect(
      (await verifier.verify(await accessToken(BACKFEED))).claims.sub,
    ).toBe(user.identityProviderId);
  });

  test("signs out a JWT signed with another algorithm, even with a trusted key id", async () => {
    const { resolve, calls } = setup("enforce");
    const { privateKey: rsaKey } = await generateKeyPair("RS256");
    const token = await new SignJWT({
      iss: ISSUER,
      sub: user.identityProviderId,
      aud: BACKFEED,
      azp: BACKFEED_CLIENT,
      scope: "openid",
    })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(rsaKey);

    expect(await resolve(token)).toBeNull();
    expect(calls).toEqual([]);
  });

  test("refuses every opaque token in enforce mode when AUTH_CLIENT_IDS is unset, and says so", async () => {
    const errors: string[] = [];
    let userinfoCalls = 0;
    const verifier = createBackfeedTokenVerifier({
      authBaseUrl: ISSUER,
      audience: undefined,
      mode: "enforce",
      jwks,
      fetch: (async () => {
        userinfoCalls++;
        return Response.json({
          sub: user.identityProviderId,
          azp: BACKFEED_CLIENT,
        });
      }) as unknown as typeof fetch,
      logger: {
        info: () => {},
        warn: () => {},
        error: (message) => errors.push(message),
      },
    });

    await expect(verifier.verify("opaque-unbound")).rejects.toThrow();
    expect(userinfoCalls).toBe(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("AUTH_CLIENT_IDS");
  });
});
