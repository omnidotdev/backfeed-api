import { describe, expect, test } from "bun:test";

import { deleteTuples, writeTuples } from "lib/authz";

import type { AuthzProvider } from "@omnidotdev/providers";
import type { TupleKey } from "./types";

/**
 * A tuple write the authorization store refuses is queued for retry.
 *
 * The provider reports a refused or unreachable Warden as `{ success: false }`
 * rather than throwing, and only a throw was queued, so a failed write was
 * dropped and the tuple never reached Warden
 */
const tuple: TupleKey = {
  user: "organization:o1",
  relation: "organization",
  object: "project:p1",
};

type Queued = { operation: string; tuples: TupleKey[]; error: string };

/** Records what a sync enqueues for retry */
const recorder = () => {
  const queued: Queued[] = [];

  const enqueue = async (
    operation: "write" | "delete",
    tuples: TupleKey[],
    error: unknown,
  ) => {
    queued.push({ operation, tuples, error: (error as Error).message });
  };

  return { queued, enqueue };
};

/** A provider whose tuple writes and deletes all answer with `answer` */
const providerAnswering = (
  answer: () => Promise<{ success: true } | { success: false; error: string }>,
) =>
  ({
    checkPermission: async () => true,
    writeTuples: answer,
    deleteTuples: answer,
  }) as unknown as AuthzProvider;

describe.each([
  ["write", writeTuples],
  ["delete", deleteTuples],
] as const)("tuple %s", (operation, sync) => {
  test("is queued for retry when the provider reports a failure", async () => {
    const { queued, enqueue } = recorder();
    const provider = providerAnswering(async () => ({
      success: false,
      error: "Warden API returned 503",
    }));

    await sync([tuple], { provider, enqueue });

    expect(queued).toEqual([
      { operation, tuples: [tuple], error: "Warden API returned 503" },
    ]);
  });

  test("is queued for retry when the provider throws", async () => {
    const { queued, enqueue } = recorder();
    const provider = providerAnswering(async () => {
      throw new Error("socket hang up");
    });

    await sync([tuple], { provider, enqueue });

    expect(queued).toEqual([
      { operation, tuples: [tuple], error: "socket hang up" },
    ]);
  });

  test("is not queued when it succeeds", async () => {
    const { queued, enqueue } = recorder();
    const provider = providerAnswering(async () => ({ success: true }));

    await sync([tuple], { provider, enqueue });

    expect(queued).toEqual([]);
  });

  test("is skipped when no authorization provider is configured", async () => {
    const { queued, enqueue } = recorder();

    // The test environment sets no AUTHZ_API_URL, so there is no provider
    await sync([tuple], { enqueue });

    expect(queued).toEqual([]);
  });
});
