/**
 * An error, as safe to log: its name and, for a database error, its SQLSTATE
 * (on the error or the driver error it wraps). Never the message: drizzle puts
 * a failed query's parameters (emails, names) in it
 */
const describeError = (err: unknown): string => {
  if (!(err instanceof Error)) return "unknown error";

  const code =
    (err.cause as { code?: unknown } | undefined)?.code ??
    (err as { code?: unknown }).code;

  return typeof code === "string" ? `${err.name} (${code})` : err.name;
};

export default describeError;
