/** An error whose message may be shown to the caller. */
export class AppError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 415 | 422 | 429 | 502 | 503;
  constructor(status: AppError['status'], message: string) {
    super(message);
    this.status = status;
  }
}
