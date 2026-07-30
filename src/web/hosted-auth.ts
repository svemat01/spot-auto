import { Result, type Result as ResultType } from 'better-result';

import { beginHostedAuthorization, type HostedAuthorizationSession } from '../auth/authenticate';
import type { CredentialStore, StoredCredentials } from '../auth/credential-store';
import {
  AuthCallbackTimeoutError,
  AuthStateMismatchError,
  ConfigValidationError,
  WebSecurityError,
  type AppError,
} from '../shared/errors';

type Clock = () => number;
type SessionEntry = { session: HostedAuthorizationSession; expiresAt: number };

export function hostedCallbackUrl(externalUrl: string): ResultType<string, ConfigValidationError> {
  try {
    const url = new URL(externalUrl);
    if (url.protocol !== 'https:') throw new Error('not https');
    url.pathname = '/auth/callback';
    url.search = '';
    url.hash = '';
    return Result.ok(url.toString());
  } catch {
    return Result.err(
      new ConfigValidationError({
        issues: ['web.externalUrl'],
        message: 'Hosted authorization requires an HTTPS web.externalUrl.',
      }),
    );
  }
}

export class HostedAuthorizationSessions {
  private readonly entries = new Map<string, SessionEntry>();
  private lastStartedAt = Number.NEGATIVE_INFINITY;
  constructor(
    private readonly input: {
      clientId: string;
      store: CredentialStore;
      externalUrl: string;
      fetcher?: typeof fetch;
      timeoutMs?: number;
      minimumStartIntervalMs?: number;
      clock?: Clock;
    },
  ) {}
  private now(): number {
    return (this.input.clock ?? Date.now)();
  }
  private prune(): void {
    const now = this.now();
    for (const [state, entry] of this.entries)
      if (entry.expiresAt <= now) this.entries.delete(state);
  }
  hasActiveSession(): boolean {
    this.prune();
    return this.entries.size > 0;
  }
  async start(): Promise<ResultType<{ authorizationUrl: string }, AppError>> {
    this.prune();
    const interval = this.input.minimumStartIntervalMs ?? 10_000;
    if (this.now() - this.lastStartedAt < interval)
      return Result.err(
        new WebSecurityError({
          message: 'Please wait before starting another authorization attempt.',
        }),
      );
    if (this.entries.size > 0)
      return Result.err(
        new WebSecurityError({ message: 'An authorization session is already in progress.' }),
      );
    const callback = hostedCallbackUrl(this.input.externalUrl);
    if (callback.isErr()) return Result.err(callback.error);
    const session = await beginHostedAuthorization({
      clientId: this.input.clientId,
      store: this.input.store,
      redirectUri: callback.value,
      ...(this.input.fetcher === undefined ? {} : { fetcher: this.input.fetcher }),
    });
    this.lastStartedAt = this.now();
    this.entries.set(session.state, {
      session,
      expiresAt: this.now() + (this.input.timeoutMs ?? 10 * 60_000),
    });
    return Result.ok({ authorizationUrl: session.authorizationUrl });
  }
  async complete(input: {
    code: string | null;
    error: string | null;
    state: string | null;
  }): Promise<ResultType<StoredCredentials, AppError>> {
    if (input.state === null)
      return Result.err(
        new AuthStateMismatchError({ message: 'Spotify callback did not include OAuth state.' }),
      );
    const entry = this.entries.get(input.state);
    if (entry === undefined)
      return Result.err(
        new AuthStateMismatchError({ message: 'No matching OAuth session was found.' }),
      );
    this.entries.delete(input.state);
    if (entry.expiresAt <= this.now())
      return Result.err(
        new AuthCallbackTimeoutError({ message: 'Spotify authorization session timed out.' }),
      );
    return await entry.session.complete(input);
  }
}
