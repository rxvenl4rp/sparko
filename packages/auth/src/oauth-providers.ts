// OAuth provider adapters. The security-critical orchestration (state comparison,
// browser binding, flow lifecycle, account linking, safeguarding) lives in
// oauth-service.ts and is provider-agnostic via this port. Google is OpenID
// Connect (ID token validated by oauth4webapi); Discord is plain OAuth2 followed
// by an authenticated /users/@me call.
//
// oauth4webapi is pinned to exactly 3.8.9 (see package.json). The real adapters
// below follow its documented v3 API; they are thin and must be verified against
// the live providers in integration (see docs/oauth-auth.md). Unit tests drive the
// service through FakeOAuthProvider so no network or live IdP is needed.
import type { ExternalIdentity, OAuthProviderKind } from "./ports.js";

export interface AuthUrlInput {
  state: string;
  nonce: string | null;
  codeChallenge: string;
  redirectUri: string;
}

export interface ExchangeInput {
  callbackUrl: URL;
  expectedState: string;
  expectedNonce: string | null;
  codeVerifier: string;
  redirectUri: string;
}

export interface OAuthProvider {
  readonly kind: OAuthProviderKind;
  /** Does this provider issue an ID token (OIDC) and therefore use a nonce? */
  readonly usesNonce: boolean;
  buildAuthUrl(input: AuthUrlInput): Promise<string>;
  /** Exchange the code and return the verified external identity. Implementations
   *  MUST validate state (we also compare it in the service) and, for OIDC, the ID
   *  token (signature, iss, aud, exp, nonce). */
  exchange(input: ExchangeInput): Promise<ExternalIdentity>;
}

export interface ProviderConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/**
 * Google (OpenID Connect). Uses oauth4webapi discovery + PKCE + nonce; the library
 * validates the ID token. We pass expectedState to validateAuthResponse and the
 * service re-compares state independently.
 *
 * Kept as a factory so the heavy import is only pulled when configured.
 */
export async function googleProvider(config: ProviderConfig): Promise<OAuthProvider> {
  const oauth = await import("oauth4webapi");
  const issuer = new URL("https://accounts.google.com");
  const as = await oauth
    .discoveryRequest(issuer, { algorithm: "oidc" })
    .then((r) => oauth.processDiscoveryResponse(issuer, r));
  const client: import("oauth4webapi").Client = { client_id: config.clientId };
  const clientAuth = oauth.ClientSecretPost(config.clientSecret);

  return {
    kind: "google",
    usesNonce: true,
    async buildAuthUrl({ state, nonce, codeChallenge, redirectUri }) {
      const url = new URL(as.authorization_endpoint!);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "openid email profile");
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("state", state);
      if (nonce) url.searchParams.set("nonce", nonce);
      return url.toString();
    },
    async exchange({ callbackUrl, expectedState, expectedNonce, codeVerifier }) {
      const params = oauth.validateAuthResponse(as, client, callbackUrl, expectedState);
      const response = await oauth.authorizationCodeGrantRequest(
        as,
        client,
        clientAuth,
        params,
        config.redirectUri,
        codeVerifier,
      );
      const result = await oauth.processAuthorizationCodeResponse(as, client, response, {
        requireIdToken: true,
        ...(expectedNonce ? { expectedNonce } : {}),
      });
      const claims = oauth.getValidatedIdTokenClaims(result)!;
      return {
        provider: "google",
        subject: String(claims.sub),
        email: typeof claims.email === "string" ? claims.email : null,
        emailVerified: claims.email_verified === true,
        displayName: typeof claims.name === "string" ? claims.name : null,
      };
    },
  };
}

/**
 * Discord (OAuth2, not OIDC). PKCE + state; after the code exchange we call
 * /users/@me over TLS with the access token to read the identity. The access
 * token is used once and never stored.
 */
export async function discordProvider(config: ProviderConfig): Promise<OAuthProvider> {
  const oauth = await import("oauth4webapi");
  const as: import("oauth4webapi").AuthorizationServer = {
    issuer: "https://discord.com",
    authorization_endpoint: "https://discord.com/oauth2/authorize",
    token_endpoint: "https://discord.com/api/oauth2/token",
  };
  const client: import("oauth4webapi").Client = { client_id: config.clientId };
  const clientAuth = oauth.ClientSecretPost(config.clientSecret);

  return {
    kind: "discord",
    usesNonce: false,
    async buildAuthUrl({ state, codeChallenge, redirectUri }) {
      const url = new URL(as.authorization_endpoint!);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "identify email");
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("state", state);
      return url.toString();
    },
    async exchange({ callbackUrl, expectedState, codeVerifier }) {
      const params = oauth.validateAuthResponse(as, client, callbackUrl, expectedState);
      const response = await oauth.authorizationCodeGrantRequest(
        as,
        client,
        clientAuth,
        params,
        config.redirectUri,
        codeVerifier,
      );
      const token = await oauth.processAuthorizationCodeResponse(as, client, response, {
        requireIdToken: false,
      });
      const me = await fetch("https://discord.com/api/users/@me", {
        headers: { authorization: `Bearer ${token.access_token}` },
      });
      if (!me.ok) throw new Error("Could not read the Discord profile");
      const profile = (await me.json()) as {
        id: string;
        email?: string | null;
        verified?: boolean;
        username?: string;
        global_name?: string | null;
      };
      return {
        provider: "discord",
        subject: profile.id,
        email: profile.email ?? null,
        emailVerified: profile.verified === true && !!profile.email,
        displayName: profile.global_name ?? profile.username ?? null,
      };
    },
  };
}
