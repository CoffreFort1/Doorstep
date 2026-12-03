export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}
export const notFound = (what = "Not found") => new HttpError(404, what);
export const forbidden = (what = "You do not have access to this") => new HttpError(403, what);
export const badRequest = (what: string) => new HttpError(400, what);
export const unauthorized = (code = "unauthenticated") => new HttpError(401, "Please sign in", code);
