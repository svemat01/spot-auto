import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import {
  AuthCallbackTimeoutError,
  AuthDeniedError,
  AuthStateMismatchError,
  SpotifyNetworkError,
  SpotifyResponseValidationError,
  TokenExchangeError,
  type AppError,
} from '../shared/errors';
import type { CredentialStore, StoredCredentials } from './credential-store';
import { createPkce } from './pkce';

export const requiredSpotifyScopes = [
  'user-read-private',
  'playlist-read-private',
  'playlist-modify-private',
  'playlist-modify-public',
  'user-read-playback-position',
] as const;

const tokenSchema = v.object({
  access_token: v.string(),
  refresh_token: v.string(),
  expires_in: v.number(),
  scope: v.optional(v.string()),
});
const userSchema = v.object({ id: v.string() });

type OAuthCallback = { code: string; state: string };
type LoopbackCallbackServer = {
  port: number | undefined;
  stop(closeActiveConnections?: boolean): Promise<void>;
};
const MAX_CALLBACK_URL_LENGTH = 8_192;
const MAX_CALLBACK_HEADER_BYTES = 16_384;
export type HostedAuthorizationSession = {
  authorizationUrl: string;
  state: string;
  complete(input: {
    code: string | null;
    error: string | null;
    state: string | null;
  }): Promise<ResultType<StoredCredentials, AppError>>;
};

function authorizationUrl(
  clientId: string,
  redirectUri: string,
  challenge: string,
  state: string,
): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
    scope: requiredSpotifyScopes.join(' '),
  });
  return `https://accounts.spotify.com/authorize?${query.toString()}`;
}

async function exchangeCode(
  clientId: string,
  code: string,
  verifier: string,
  redirectUri: string,
  fetcher: typeof fetch,
): Promise<ResultType<{ accessToken: string; credentials: StoredCredentials }, AppError>> {
  const response = await Result.tryPromise({
    try: async () =>
      await fetcher('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        }),
        signal: AbortSignal.timeout(20_000),
      }),
    catch: () =>
      new SpotifyNetworkError({
        message: 'Could not exchange the Spotify authorization code',
        method: 'POST',
        path: '/api/token',
      }),
  });
  if (response.isErr()) return Result.err(response.error);
  if (!response.value.ok) {
    return Result.err(
      new TokenExchangeError({
        message: `Spotify rejected authorization code (${response.value.status})`,
      }),
    );
  }
  const body = await Result.tryPromise({
    try: async () => (await response.value.json()) as unknown,
    catch: () =>
      new TokenExchangeError({ message: 'Spotify token exchange returned invalid JSON' }),
  });
  if (body.isErr()) return Result.err(body.error);
  const parsed = v.safeParse(tokenSchema, body.value);
  if (!parsed.success) {
    return Result.err(
      new SpotifyResponseValidationError({
        endpoint: '/api/token',
        issues: parsed.issues.map((issue) => issue.message),
        message: 'Spotify token exchange response was incomplete',
      }),
    );
  }
  const grantedScopes = (parsed.output.scope ?? '').split(' ').filter(Boolean);
  const missing = requiredSpotifyScopes.filter((scope) => !grantedScopes.includes(scope));
  if (missing.length > 0) {
    return Result.err(
      new TokenExchangeError({
        message: `Spotify did not grant required scopes: ${missing.join(', ')}`,
      }),
    );
  }
  return Result.ok({
    accessToken: parsed.output.access_token,
    credentials: {
      version: 1,
      clientId,
      refreshToken: parsed.output.refresh_token,
      grantedScopes,
      authorizedAt: new Date().toISOString(),
      // Spotify Developer Dashboard refresh tokens expire six months after the
      // original authorization; access-token refreshes do not extend this.
      refreshTokenExpiresAt: (() => {
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + 6);
        return expiresAt.toISOString();
      })(),
    },
  });
}

async function verifyUser(
  accessToken: string,
  fetcher: typeof fetch,
): Promise<ResultType<string, AppError>> {
  const response = await Result.tryPromise({
    try: async () =>
      await fetcher('https://api.spotify.com/v1/me', {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
      }),
    catch: () =>
      new SpotifyNetworkError({
        message: 'Could not verify Spotify user',
        method: 'GET',
        path: '/me',
      }),
  });
  if (response.isErr()) return Result.err(response.error);
  if (!response.value.ok)
    return Result.err(
      new TokenExchangeError({ message: 'Spotify authorization could not be verified' }),
    );
  const body = await Result.tryPromise({
    try: async () => (await response.value.json()) as unknown,
    catch: () =>
      new SpotifyResponseValidationError({
        endpoint: '/me',
        issues: ['invalid JSON'],
        message: 'Spotify user response was invalid',
      }),
  });
  if (body.isErr()) return Result.err(body.error);
  const parsed = v.safeParse(userSchema, body.value);
  return parsed.success
    ? Result.ok(parsed.output.id)
    : Result.err(
        new SpotifyResponseValidationError({
          endpoint: '/me',
          issues: parsed.issues.map((issue) => issue.message),
          message: 'Spotify user response was incomplete',
        }),
      );
}

function validateCallback(
  input: { code: string | null; error: string | null; state: string | null },
  expectedState: string,
): ResultType<OAuthCallback, AppError> {
  if (input.error !== null)
    return Result.err(
      new AuthDeniedError({ message: `Spotify authorization was denied: ${input.error}` }),
    );
  if (input.code === null || input.state === null)
    return Result.err(
      new TokenExchangeError({ message: 'Spotify callback did not include code and state' }),
    );
  if (input.state !== expectedState)
    return Result.err(
      new AuthStateMismatchError({
        message: 'Spotify OAuth state did not match the authorization session',
      }),
    );
  return Result.ok({ code: input.code, state: input.state });
}

export async function beginHostedAuthorization(input: {
  clientId: string;
  store: CredentialStore;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<HostedAuthorizationSession> {
  const pkce = await createPkce();
  const fetcher = input.fetcher ?? fetch;
  return {
    authorizationUrl: authorizationUrl(
      input.clientId,
      input.redirectUri,
      pkce.challenge,
      pkce.state,
    ),
    state: pkce.state,
    complete: async (callback) => {
      const received = validateCallback(callback, pkce.state);
      if (received.isErr()) return Result.err(received.error);
      const exchanged = await exchangeCode(
        input.clientId,
        received.value.code,
        pkce.verifier,
        input.redirectUri,
        fetcher,
      );
      if (exchanged.isErr()) return Result.err(exchanged.error);
      const user = await verifyUser(exchanged.value.accessToken, fetcher);
      if (user.isErr()) return Result.err(user.error);
      const credentials = { ...exchanged.value.credentials, spotifyUserId: user.value };
      const stored = await input.store.write(credentials);
      return stored.isErr() ? Result.err(stored.error) : Result.ok(credentials);
    },
  };
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '', url]
        : ['xdg-open', url];
  try {
    Bun.spawn({ cmd: command, stdout: 'ignore', stderr: 'ignore' });
  } catch {
    // The URL is always printed, so a headless server remains usable.
  }
}

export async function authorizeLoopback(input: {
  clientId: string;
  store: CredentialStore;
  onAuthorizationUrl: (url: string) => void;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  /** When omitted, opens the system browser for interactive loopback auth. */
  openBrowser?: boolean;
  /** Test seam; production uses the local callback listener. */
  callback?: (state: string) => Promise<ResultType<OAuthCallback, AppError>>;
  /** Test seam for verifying callback-listener cleanup. */
  loopbackServer?: LoopbackCallbackServer;
}): Promise<ResultType<StoredCredentials, AppError>> {
  const pkce = await createPkce();
  let finish: ((value: ResultType<OAuthCallback, AppError>) => void) | undefined;
  let server: LoopbackCallbackServer | undefined;
  let redirectUri = 'http://127.0.0.1:0/auth/callback';
  const callback =
    input.callback === undefined
      ? new Promise<ResultType<OAuthCallback, AppError>>((resolve) => {
          finish = resolve;
        })
      : input.callback(pkce.state);
  if (input.callback === undefined)
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const headerBytes = [...request.headers].reduce(
          (total, [name, value]) => total + Buffer.byteLength(name) + Buffer.byteLength(value),
          0,
        );
        if (request.url.length > MAX_CALLBACK_URL_LENGTH || headerBytes > MAX_CALLBACK_HEADER_BYTES)
          return new Response('Request too large', { status: 431 });
        const url = new URL(request.url);
        if (url.pathname !== '/auth/callback') return new Response('Not found', { status: 404 });
        const error = url.searchParams.get('error');
        const code = url.searchParams.get('code');
        const state = url.searchParams.get('state');
        // A loopback listener is exposed to any local process. Do not let an
        // unrelated request terminate an active authorization attempt.
        if (state !== pkce.state)
          return new Response(
            '<!doctype html><title>Spotauto</title><p>This authorization callback does not match the active request.</p>',
            { status: 400, headers: { 'content-type': 'text/html; charset=utf-8' } },
          );
        const validated = validateCallback({ code, error, state }, pkce.state);
        finish?.(validated);
        if (validated.isErr())
          return new Response(
            `<!doctype html><title>Spotauto</title><p>Authorization failed: ${validated.error.message}</p>`,
            { status: 400, headers: { 'content-type': 'text/html; charset=utf-8' } },
          );
        return new Response(
          '<!doctype html><title>Spotauto</title><p>Authorization received. You can close this tab.</p>',
          { headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      },
    });
  else server = input.loopbackServer;
  if (server !== undefined) {
    if (server.port === undefined) {
      await server.stop(true);
      return Result.err(
        new TokenExchangeError({ message: 'Loopback authorization server did not report a port.' }),
      );
    }
    redirectUri = `http://127.0.0.1:${server.port}/auth/callback`;
  }
  const url = authorizationUrl(input.clientId, redirectUri, pkce.challenge, pkce.state);
  const timeoutMs = input.timeoutMs ?? 10 * 60_000;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timed = new Promise<ResultType<OAuthCallback, AppError>>((resolve) => {
    timeout = setTimeout(
      () =>
        resolve(
          Result.err(
            new AuthCallbackTimeoutError({
              message: 'Timed out waiting for Spotify authorization callback',
            }),
          ),
        ),
      timeoutMs,
    );
  });
  let received: ResultType<OAuthCallback, AppError>;
  const shouldOpenBrowser = input.openBrowser ?? input.callback === undefined;
  try {
    input.onAuthorizationUrl(url);
    if (shouldOpenBrowser) openBrowser(url);
    received = await Promise.race([callback, timed]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (server !== undefined) await server.stop(true);
  }
  if (received.isErr()) return Result.err(received.error);
  const exchanged = await exchangeCode(
    input.clientId,
    received.value.code,
    pkce.verifier,
    redirectUri,
    input.fetcher ?? fetch,
  );
  if (exchanged.isErr()) return Result.err(exchanged.error);
  const user = await verifyUser(exchanged.value.accessToken, input.fetcher ?? fetch);
  if (user.isErr()) return Result.err(user.error);
  const credentials = { ...exchanged.value.credentials, spotifyUserId: user.value };
  const stored = await input.store.write(credentials);
  return stored.isErr() ? Result.err(stored.error) : Result.ok(credentials);
}
