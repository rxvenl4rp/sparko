// Cookie attributes for the session token. The web app (Stage 4) sets the cookie;
// this centralises the secure defaults so they are consistent and reviewable.

export const SESSION_COOKIE_NAME = "mathsai_session";

export interface CookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: string;
  maxAge: number; // seconds
}

export function sessionCookieOptions(opts: { production: boolean; ttlMs: number }): CookieOptions {
  return {
    httpOnly: true, // not readable by page scripts
    secure: opts.production, // HTTPS-only in production
    sameSite: "lax", // sent on top-level navigations, mitigates CSRF
    path: "/",
    maxAge: Math.floor(opts.ttlMs / 1000),
  };
}
