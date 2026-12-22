/** An error that is safe to show to the user. Anything else is reported as a generic failure. */
export class AppError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "AppError";
  }
}
export const forbidden = (m = "You do not have permission to do that.") => new AppError(m, 403);
export const notFound = (m = "Not found.") => new AppError(m, 404);
