import { DefaultContext, rateLimit } from "elysia-rate-limit";

import type { Elysia } from "elysia";
import type { Options } from "elysia-rate-limit";

/** How to give back each rate limit slot a request took, by request */
const taken = new WeakMap<Request, (() => Promise<void>)[]>();

/**
 * Give back every slot a failed request took, at most once. A request that
 * failed before a limiter counted it (an unknown route, a body that does not
 * match) took none, so it adds no credit
 * @param request - The failed request
 */
export const giveBackSlots = async (request: Request): Promise<void> => {
  const slots = taken.get(request);
  if (!slots) return;

  taken.delete(request);
  for (const giveBack of slots) await giveBack();
};

/** A key's count in one window. The limiter's store starts a new one per window */
type Window = { count: number };

/** The options a limiter here is built from */
type RefundingOptions = Partial<
  Omit<Options, "context" | "countFailedRequest" | "generator" | "skip">
> & {
  generator: (request: Request, server: Elysia["server"]) => string;
  skip?: (request: Request) => boolean;
};

/**
 * A rate limiter that gives a failed request its slot back, but only a slot the
 * request took, and only while the window it took it in is still running. The
 * package's own give-back does neither, and never runs once an earlier error
 * hook has answered, so it is off (`countFailedRequest`) and the error handler
 * calls {@link giveBackSlots}
 */
export const refundingRateLimit =
  (options: RefundingOptions) => (app: Elysia) => {
    const context = new DefaultContext();
    /** The window a key is being counted in (the store is not in its types) */
    const windowOf = (key: string) =>
      (context as unknown as { store: Map<string, Window> }).store.get(key);

    return (
      app
        .use(rateLimit({ ...options, context, countFailedRequest: true }))
        // Runs only for a request the limiter counted and let through
        .onBeforeHandle(({ request, server }) => {
          if (options.skip?.(request)) return;

          const key = options.generator(request, server);
          const window = windowOf(key);
          taken.set(request, [
            ...(taken.get(request) ?? []),
            async () => {
              if (windowOf(key) === window) await context.decrement(key);
            },
          ]);
        })
    );
  };
