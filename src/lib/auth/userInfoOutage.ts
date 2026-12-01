/**
 * Ride out a short identity provider outage without signing everyone out.
 *
 * Userinfo claims are revalidated every 30 seconds, so a token the identity
 * provider stops honoring (expired, or revoked at sign-out) stops working
 * quickly. The flip side is that an identity provider restart or a few
 * seconds of 5xx would refuse every signed-in request. When the identity
 * provider cannot answer (a 5xx or 429 from userinfo, a timeout or a network
 * error), a token's last verified claims are served for up to
 * `OUTAGE_GRACE_MS` after they were verified. A refused token (401, 403, a
 * failed JWT check) or any unrecognized error is never served from the cache,
 * and its cached claims are dropped, so a later outage cannot bring them back
 */

/** How long after a token was last verified its claims may be served while the identity provider cannot answer */
const OUTAGE_GRACE_MS = 5 * 60_000;

/** Error codes of a request that never got an answer */
const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ConnectionRefused",
  "FailedToOpenSocket",
  "ConnectionClosed",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/**
 * Whether a token check failed because the identity provider could not answer,
 * rather than because it refused the token. Anything unrecognized counts as a
 * refusal, so the fallback fails closed
 * @param err - The error a userinfo lookup threw
 */
const isIdentityProviderUnavailable = (err: unknown): boolean => {
  for (let e = err, depth = 0; e && depth < 3; depth++) {
    if (typeof e !== "object") return false;

    const { name, code, message, cause } = e as {
      name?: unknown;
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };

    if (name === "TimeoutError" || name === "AbortError") return true;
    if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) return true;
    // An answer from userinfo: only a 5xx or a 429 means it could not answer
    if (
      typeof message === "string" &&
      /userinfo/i.test(message) &&
      /\b(?:429|5\d\d)\b/.test(message)
    ) {
      return true;
    }

    e = cause;
  }

  return false;
};

/** The query client calls the fallback needs */
interface ClaimsQueryClient {
  fetchQuery<TData>(options: ClaimsQuery<TData>): Promise<TData>;
  getQueryState(
    queryKey: readonly unknown[],
  ): { data?: unknown; dataUpdatedAt: number } | undefined;
  removeQueries(filters: {
    queryKey: readonly unknown[];
    exact: boolean;
  }): void;
}

/** A cached claims lookup */
interface ClaimsQuery<TData> {
  queryKey: readonly unknown[];
  queryFn: () => Promise<TData>;
  staleTime?: number;
  gcTime?: number;
}

/**
 * `queryClient.fetchQuery`, serving the token's last verified claims while the
 * identity provider cannot answer (see the module comment)
 * @param queryClient - The claims cache
 * @param query - The claims lookup
 */
const fetchWithOutageGrace = async <TData>(
  queryClient: ClaimsQueryClient,
  query: ClaimsQuery<TData>,
): Promise<TData> => {
  try {
    return await queryClient.fetchQuery(query);
  } catch (err) {
    if (!isIdentityProviderUnavailable(err)) {
      // The token was refused (or the failure is unrecognized): forget its
      // claims, so a later outage never serves them again
      queryClient.removeQueries({ queryKey: query.queryKey, exact: true });
      throw err;
    }

    const state = queryClient.getQueryState(query.queryKey);

    if (
      state?.data !== undefined &&
      Date.now() - state.dataUpdatedAt <= OUTAGE_GRACE_MS
    ) {
      console.warn(
        "[auth] Identity provider unavailable, serving the token's last verified claims",
      );
      return state.data as TData;
    }

    throw err;
  }
};

export { fetchWithOutageGrace, isIdentityProviderUnavailable };
