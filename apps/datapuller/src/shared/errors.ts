export type PullerErrorType =
  | "upstream"
  | "network"
  | "database"
  | "validation"
  | "configuration"
  | "unknown";

export class PullerError extends Error {
  constructor(
    message: string,
    public readonly type: PullerErrorType,
    public readonly code: string,
    public readonly retryable: boolean,
    options?: { cause?: unknown; httpStatus?: number }
  ) {
    super(message, { cause: options?.cause });
    this.name = "PullerError";
    this.httpStatus = options?.httpStatus;
  }

  readonly httpStatus?: number;
}

export function requireFields(
  recordType: string,
  fields: Record<string, unknown>
) {
  for (const [field, value] of Object.entries(fields)) {
    if (!value) {
      throw new PullerError(
        `Missing required ${recordType} field: ${field}`,
        "validation",
        "MISSING_REQUIRED_FIELD",
        false
      );
    }
  }
}

const retryableNetworkCodes = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/** Preserve HTTP status when a fetch response is converted into an error. */
export function httpError(status: number, message: string, cause?: unknown) {
  return new PullerError(
    message,
    "upstream",
    `HTTP_${status}`,
    [408, 429, 500, 502, 503, 504].includes(status),
    { cause, httpStatus: status }
  );
}

/** Classify original errors, never log-message text. Retry only recognized transient failures. */
export function classifyError(error: unknown): PullerError {
  return classify(error, []);
}

function classify(error: unknown, parents: unknown[]): PullerError {
  if (error instanceof PullerError) return error;

  const details = error as {
    name?: string;
    message?: string;
    code?: string | number;
    status?: number;
    statusCode?: number;
    response?: { status?: number };
    $metadata?: { httpStatusCode?: number };
    $retryable?: unknown;
    errorLabels?: string[];
    cause?: unknown;
  } | null;
  const status =
    details?.status ??
    details?.statusCode ??
    details?.response?.status ??
    details?.$metadata?.httpStatusCode;
  const name = typeof details?.name === "string" ? details.name : "Error";
  const errorCode = details?.code;
  const code =
    typeof errorCode === "number" || typeof errorCode === "string"
      ? String(errorCode)
      : name;
  let message =
    typeof error === "object" && error !== null ? name : String(error);
  if (typeof status === "number") message = `HTTP ${status}`;
  if (typeof details?.message === "string") message = details.message;

  function failure(
    type: PullerErrorType,
    retryable: boolean,
    failureCode = code,
    httpStatus?: number
  ) {
    return new PullerError(message, type, failureCode, retryable, {
      cause: error,
      httpStatus,
    });
  }

  if (parents.includes(error)) return failure("unknown", false);
  const classifyChild = (child: unknown) =>
    classify(child, [...parents, error]);

  if (error instanceof AggregateError && error.errors.length > 0) {
    const children = error.errors.map(classifyChild);
    const primary = children.find((child) => !child.retryable) ?? children[0];
    return failure(
      primary.type,
      primary.retryable,
      primary.code,
      primary.httpStatus
    );
  }

  // AWS can report throttling with HTTP 400.
  if (details?.$retryable || name === "TooManyRequestsException") {
    return failure(
      "upstream",
      true,
      details?.code == null && details?.name == null ? "AWS_RETRYABLE" : code,
      status
    );
  }
  if (typeof status === "number") return httpError(status, message, error);

  if (details?.cause) {
    const cause = classifyChild(details.cause);
    if (cause.type !== "unknown")
      return failure(cause.type, cause.retryable, cause.code, cause.httpStatus);
  }

  if (name.startsWith("Mongo")) {
    const labels = Array.isArray(details?.errorLabels)
      ? details.errorLabels
      : [];
    const retryable =
      name.includes("Network") ||
      name.includes("ServerSelection") ||
      labels.some((label) =>
        [
          "TransientTransactionError",
          "UnknownTransactionCommitResult",
          "RetryableWriteError",
        ].includes(label)
      );
    return failure("database", retryable);
  }
  if (
    retryableNetworkCodes.has(code) ||
    name === "TimeoutError" ||
    name === "AbortError"
  ) {
    return failure("network", true);
  }
  if (["CredentialsProviderError", "TokenProviderError"].includes(name)) {
    return failure("configuration", false);
  }
  if (
    [
      "ValidationError",
      "CastError",
      "TypeError",
      "SyntaxError",
      "ReferenceError",
      "RangeError",
    ].includes(name)
  ) {
    return failure("validation", false);
  }
  return failure("unknown", false);
}

/** Log useful diagnostics without serializing request objects, headers, or credentials. */
export function errorDetails(error: unknown) {
  const failure = classifyError(error);
  return {
    type: failure.type,
    code: failure.code,
    message: failure.message,
    retryable: failure.retryable,
    httpStatus: failure.httpStatus,
    stack:
      failure.cause instanceof Error
        ? (failure.cause.stack ?? failure.stack)
        : failure.stack,
  };
}
