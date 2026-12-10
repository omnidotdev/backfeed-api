/**
 * Incremental JSON writing for "Download your data" exports.
 *
 * An export can hold more rows than should sit in memory at once, so the
 * document is described with lazy parts and written piece by piece:
 *
 * - an `AsyncIterable` is written as a JSON array, one item at a time (a
 *   {@link paged} database read is one)
 * - a function is called only when the writer reaches it, and its result
 *   (awaited when a promise) is written in its place
 * - plain objects and arrays are walked; `undefined` object members are
 *   skipped, as `JSON.stringify` does
 *
 * Nothing is read from the database until the response is being consumed, and
 * each page is released once written
 */

/** Rows read per database page */
export const EXPORT_PAGE_SIZE = 1000;

/** Bytes (roughly) gathered before a chunk is handed to the response */
const CHUNK_SIZE = 64 * 1024;

const isAsyncIterable = (value: object): value is AsyncIterable<unknown> =>
  Symbol.asyncIterator in value;

/**
 * Write a document as JSON text, piece by piece
 * @param value - The document, with lazy parts as described above
 */
export async function* serializeJson(value: unknown): AsyncGenerator<string> {
  let resolved = value;
  if (typeof resolved === "function") resolved = resolved();
  if (resolved instanceof Promise) resolved = await resolved;

  if (resolved === null || typeof resolved !== "object") {
    // `undefined` (and a non-finite number) is written as null
    yield JSON.stringify(resolved) ?? "null";
    return;
  }

  if (Array.isArray(resolved) || isAsyncIterable(resolved)) {
    yield "[";
    let first = true;
    for await (const item of resolved as AsyncIterable<unknown>) {
      if (!first) yield ",";
      first = false;
      yield* serializeJson(item);
    }
    yield "]";
    return;
  }

  yield "{";
  let first = true;
  for (const [key, member] of Object.entries(resolved)) {
    if (member === undefined) continue;
    if (!first) yield ",";
    first = false;
    yield `${JSON.stringify(key)}:`;
    yield* serializeJson(member);
  }
  yield "}";
}

/**
 * A byte stream of a document's JSON, read on demand. A failure part way
 * through is reported to `onError` and errors the stream, so the caller sees a
 * broken download instead of an archive that silently stops short
 * @param document - The document, with lazy parts
 * @param onError - Logs a failure server-side
 */
export const jsonStream = (
  document: unknown,
  onError: (error: unknown) => void,
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  const pieces = serializeJson(document);

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let buffer = "";
      try {
        while (buffer.length < CHUNK_SIZE) {
          const { value, done } = await pieces.next();
          if (done) {
            if (buffer) controller.enqueue(encoder.encode(buffer));
            controller.close();
            return;
          }
          buffer += value;
        }
        controller.enqueue(encoder.encode(buffer));
      } catch (error) {
        onError(error);
        controller.error(new Error("Account export failed"));
      }
    },
    async cancel() {
      await pieces.return(undefined);
    },
  });
};

/**
 * Every row of a keyset-paged read, mapped one at a time. Reads the next page
 * only once the previous one has been written
 * @param fetchPage - Reads up to `limit` rows whose key sorts after `cursor`
 * (the first page when undefined), ordered by that key
 * @param keyOf - The key a row is ordered and paged by
 * @param map - Maps a row onto its exported shape
 * @param pageSize - Rows per page
 */
export async function* paged<Row, Out>(
  fetchPage: (cursor: string | undefined, limit: number) => Promise<Row[]>,
  keyOf: (row: Row) => string,
  map: (row: Row) => Out,
  pageSize: number = EXPORT_PAGE_SIZE,
): AsyncGenerator<Out> {
  let cursor: string | undefined;

  for (;;) {
    const rows = await fetchPage(cursor, pageSize);
    for (const row of rows) yield map(row);

    const last = rows.at(-1);
    if (rows.length < pageSize || !last) return;
    cursor = keyOf(last);
  }
}

/** A timestamp as stored: a Date, or Postgres text (`2026-01-02 03:04:05+00`) */
type TimestampLike = Date | string | null | undefined;

/** ISO 8601, or null for an absent timestamp */
export const isoTimestamp = (value: TimestampLike): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  // Postgres writes `2026-01-02 03:04:05.123456+00`; spell it
  // `2026-01-02T03:04:05.123+00:00` so every parser reads it
  const normalized = value
    .trim()
    .replace(" ", "T")
    .replace(/(\.\d{3})\d+/, "$1")
    .replace(/([+-]\d{2})$/, "$1:00");
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
