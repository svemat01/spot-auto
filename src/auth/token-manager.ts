import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import {
  AuthRequiredError,
  CredentialStoreError,
  SpotifyNetworkError,
  TokenExchangeError,
} from '../shared/errors';
import type { CredentialStore } from './credential-store';

const tokenPayloadSchema = v.object({
  access_token: v.pipe(v.string(), v.minLength(1)),
  expires_in: v.pipe(v.number(), v.finite(), v.minValue(1)),
  refresh_token: v.optional(v.pipe(v.string(), v.minLength(1))),
  scope: v.optional(v.string()),
});
export class TokenManager {
  private accessToken?: { value: string; expiresAt: number };
  private refreshInFlight: ReturnType<TokenManager['refreshNow']> | undefined;
  constructor(
    private readonly clientId: string,
    private readonly store: CredentialStore,
    private readonly fetcher: typeof fetch = fetch,
  ) {}
  async getAccessToken(): Promise<
    ResultType<
      string,
      AuthRequiredError | CredentialStoreError | TokenExchangeError | SpotifyNetworkError
    >
  > {
    if (this.accessToken !== undefined && Date.now() < this.accessToken.expiresAt - 30_000)
      return Result.ok(this.accessToken.value);
    return this.refresh();
  }
  async refresh(): Promise<
    ResultType<
      string,
      AuthRequiredError | CredentialStoreError | TokenExchangeError | SpotifyNetworkError
    >
  > {
    if (this.refreshInFlight === undefined)
      this.refreshInFlight = this.refreshNow().finally(() => {
        this.refreshInFlight = undefined;
      });
    return await this.refreshInFlight;
  }
  private async refreshNow(): Promise<
    ResultType<
      string,
      AuthRequiredError | CredentialStoreError | TokenExchangeError | SpotifyNetworkError
    >
  > {
    const credentials = await this.store.read();
    if (credentials.isErr() || credentials.value === null)
      return Result.err(
        new AuthRequiredError({
          message: 'Spotify authorization is required. Run spotauto auth.',
          reason: 'missing-credentials',
        }),
      );
    const stored = credentials.value;
    const response = await Result.tryPromise({
      try: async () =>
        await this.fetcher('https://accounts.spotify.com/api/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: stored.refreshToken,
            client_id: this.clientId,
          }),
          signal: AbortSignal.timeout(15_000),
        }),
      catch: () =>
        new SpotifyNetworkError({
          message: 'Could not refresh Spotify access token',
          method: 'POST',
          path: '/api/token',
        }),
    });
    if (response.isErr())
      return Result.err<
        string,
        AuthRequiredError | CredentialStoreError | TokenExchangeError | SpotifyNetworkError
      >(response.error);
    if (!response.value.ok) {
      const body = await response.value.text();
      if (response.value.status === 400 && /invalid_grant/i.test(body))
        return Result.err(
          new AuthRequiredError({
            message: 'Spotify refresh token was rejected. Run spotauto auth.',
            reason: 'refresh-failed',
          }),
        );
      return Result.err(
        new TokenExchangeError({
          message: `Spotify token refresh failed with HTTP ${response.value.status}`,
        }),
      );
    }
    const payload = await Result.tryPromise({
      try: async () => v.parse(tokenPayloadSchema, await response.value.json()),
      catch: () => new TokenExchangeError({ message: 'Spotify token response was invalid' }),
    });
    if (payload.isErr())
      return Result.err(
        new TokenExchangeError({ message: 'Spotify token response was incomplete' }),
      );
    this.accessToken = {
      value: payload.value.access_token,
      expiresAt: Date.now() + payload.value.expires_in * 1_000,
    };
    if (payload.value.refresh_token !== undefined) {
      const persisted = await this.store.write({
        ...stored,
        refreshToken: payload.value.refresh_token,
        grantedScopes: payload.value.scope?.split(' ').filter(Boolean) ?? stored.grantedScopes,
      });
      if (persisted.isErr()) return Result.err(persisted.error);
    }
    return Result.ok(this.accessToken.value);
  }
}
