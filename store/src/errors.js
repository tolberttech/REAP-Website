/** An error whose message is safe to show to the person who caused it. */
export class UserError extends Error {
  constructor(message, status = 400, code = "bad_request") { super(message); this.status = status; this.code = code; }
}
export const notFound = (what = "Not found") => new UserError(what, 404, "not_found");
