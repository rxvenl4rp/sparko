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

/** The per-browser OAuth binding cookie. One per browser (not per flow), set once
 *  via get-or-create and never overwritten; it ties an OAuth callback back to the
 *  browser that began the flow. Scoped to the OAuth paths and short-lived so it
 *  self-expires even if a flow is abandoned. */
export const OAUTH_BROWSER_COOKIE_NAME = "mathsai_oauth_browser";

export function oauthBrowserCookieOptions(opts: {
  production: boolean;
  ttlMs: number;
}): CookieOptions & { path: "/auth/oauth" } {
  return {
    httpOnly: true,
    secure: opts.production,
    sameSite: "lax",
    path: "/auth/oauth",
    maxAge: Math.floor(opts.ttlMs / 1000),
  };
}
