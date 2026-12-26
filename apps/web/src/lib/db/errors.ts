/**
 * Shared repository errors.
 *
 * Each carries an HTTP-appropriate `statusCode` so API routes can map them
 * directly without instanceof checks across modules.
 */

export class NotFoundError extends Error {
  statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class ConflictError extends Error {
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

/** The idempotent operation already happened, but its target was deleted. */
export class GoneError extends Error {
  statusCode = 410;
  constructor(message: string) {
    super(message);
    this.name = 'GoneError';
  }
}

export class PostingForbidden extends Error {
  readonly statusCode = 403
}
