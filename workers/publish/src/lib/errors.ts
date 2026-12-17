export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
  }
}

export function forbidden(message = "forbidden"): AppError {
  return new AppError(403, "FORBIDDEN", message);
}

export function notFound(message = "not found"): AppError {
  return new AppError(404, "NOT_FOUND", message);
}

export function invalidRequest(message = "invalid request"): AppError {
  return new AppError(400, "INVALID_REQUEST", message);
}
