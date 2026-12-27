/** Error types third-party APIs document. Any other is left out of the log */
const KNOWN_TYPES = new Set([
  "api_connection_error",
  "api_error",
  "authentication_error",
  "card_error",
  "idempotency_error",
  "invalid_request_error",
  "not_found_error",
  "overloaded_error",
  "permission_error",
  "rate_limit_error",
]);

/** A Postgres SQLSTATE (57P01) or a system error code (ECONNREFUSED, ERR_X) */
const CODE = /^(?:[0-9A-Z]{5}|E[A-Z][A-Z0-9_]{1,40})$/;

/** A request id as APIs issue them: prefixed (req_1a2b), or a UUID */
const REQUEST_ID =
  /^(?:req_[A-Za-z0-9]{1,40}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** The shape of a class name */
const NAME = /^[A-Za-z][A-Za-z0-9]{0,49}$/;

/** A stack frame: a function, a source location, or both */
const FRAME =
  /^\s+at (?:(?:async |new )*[\w$.<>#]+(?: \[as [\w$.]+\])? \((?:(?:file:\/\/)?\/[^()]*:\d+|(?:native|node|bun):[\w/:.]+|native|unknown|:\d+)\)|(?:async )?(?:file:\/\/)?\/[^()]*:\d+)$/;

const MAX_FRAMES = 15;
const MAX_FRAME_LENGTH = 300;

/** A field's value, or undefined when it is absent or reading it throws */
const read = (value: unknown, field: string): unknown => {
  try {
    return (value as Record<string, unknown> | null | undefined)?.[field];
  } catch {
    return undefined;
  }
};

const matching = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === "string" && pattern.test(value) ? value : undefined;

const httpStatus = (value: unknown): number | undefined =>
  Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 599
    ? Number(value)
    : undefined;

/** The HTTP status an error carries, wherever its library puts it */
const statusOf = (err: Error): number | undefined =>
  httpStatus(read(err, "statusCode")) ??
  httpStatus(read(err, "status")) ??
  httpStatus(read(read(err, "$metadata"), "httpStatusCode")) ??
  httpStatus(read(read(err, "response"), "status"));

/**
 * An error, as safe to log: its name, the identifiers it carries (such as a
 * third-party API's error type and request id) and the code of its cause (such
 * as the database's SQLSTATE), each only when it is a value of a known form, so
 * none can carry a request's data. Never the message: drizzle puts a failed
 * query's parameters (emails, names) in it
 */
const describeError = (err: unknown): string => {
  if (!(err instanceof Error)) return "unknown error";

  const type = read(err, "type");
  const details = Object.entries({
    type: typeof type === "string" && KNOWN_TYPES.has(type) ? type : undefined,
    code: matching(read(err, "code"), CODE),
    statusCode: statusOf(err),
    requestId: matching(read(err, "requestId"), REQUEST_ID),
    cause: matching(read(read(err, "cause"), "code"), CODE),
  })
    .filter(([, value]) => value !== undefined)
    .map(([field, value]) => `${field}=${value}`);
  const name = matching(read(err, "name"), NAME) ?? "Error";

  return details.length > 0 ? `${name} (${details.join(", ")})` : name;
};

/**
 * The first frames of an error's stack, without the message they follow. Empty
 * when the message cannot be told apart from the frames: it is not in the
 * stack, or anything but frames follows it (it changed after the stack was read)
 */
export const stackFrames = (err: unknown): string[] => {
  if (!(err instanceof Error)) return [];

  const stack = read(err, "stack");
  const message = read(err, "message");
  if (typeof stack !== "string" || typeof message !== "string" || !message)
    return [];

  const start = stack.indexOf(message);
  if (start === -1) return [];

  const [rest, ...frames] = stack
    .slice(start + message.length)
    .trimEnd()
    .split("\n");
  if (rest || !frames.every((line) => FRAME.test(line))) return [];

  return frames
    .slice(0, MAX_FRAMES)
    .map((line) => line.slice(0, MAX_FRAME_LENGTH));
};

export default describeError;
