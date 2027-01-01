/** An error whose message is meant for the person using the app. */
export class AppError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
export const notFound = (what: string) => new AppError(`${what} was not found`, 404);
export const forbidden = (message = 'Only a room admin can do this') => new AppError(message, 403);
