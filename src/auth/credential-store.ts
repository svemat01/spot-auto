import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';
import * as v from 'valibot';

import { atomicWrite } from '../shared/atomic-write';
import { CredentialStoreError } from '../shared/errors';

export type StoredCredentials = {
  version: 1;
  clientId: string;
  refreshToken: string;
  grantedScopes: readonly string[];
  authorizedAt: string;
  refreshTokenExpiresAt?: string | undefined;
  spotifyUserId?: string | undefined;
};
export type CredentialSource = 'file' | 'environment' | 'systemd' | 'unknown';
export type CredentialRead = {
  credentials: StoredCredentials | null;
  source: CredentialSource;
  writable: boolean;
};
const schema = v.strictObject({
  version: v.literal(1),
  clientId: v.string(),
  refreshToken: v.string(),
  grantedScopes: v.array(v.string()),
  authorizedAt: v.string(),
  refreshTokenExpiresAt: v.optional(v.string()),
  spotifyUserId: v.optional(v.string()),
});
export interface CredentialStore {
  read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>>;
  readWithSource?(): Promise<ResultType<CredentialRead, CredentialStoreError>>;
  write(credentials: StoredCredentials): Promise<ResultType<void, CredentialStoreError>>;
  remove(): Promise<ResultType<void, CredentialStoreError>>;
}

export class FileCredentialStore implements CredentialStore {
  constructor(private readonly path: string) {}
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? Result.ok(null)
        : Result.err(
            new CredentialStoreError({
              message: `Could not read credentials: ${this.path}`,
              path: this.path,
            }),
          );
    }
    const parsed = Result.try({
      try: () => JSON.parse(text) as unknown,
      catch: () =>
        new CredentialStoreError({
          message: 'Credential file contains invalid JSON',
          path: this.path,
        }),
    });
    if (parsed.isErr())
      return Result.err<StoredCredentials | null, CredentialStoreError>(parsed.error);
    const checked = v.safeParse(schema, parsed.value);
    return checked.success
      ? Result.ok(checked.output)
      : Result.err(
          new CredentialStoreError({
            message: 'Credential file has invalid structure',
            path: this.path,
          }),
        );
  }
  async write(credentials: StoredCredentials): Promise<ResultType<void, CredentialStoreError>> {
    const result = await atomicWrite(this.path, `${JSON.stringify(credentials, null, 2)}\n`);
    return result.mapError(
      () =>
        new CredentialStoreError({
          message: `Could not write credentials: ${this.path}`,
          path: this.path,
        }),
    );
  }
  async readWithSource(): Promise<ResultType<CredentialRead, CredentialStoreError>> {
    return (await this.read()).map((credentials) => ({
      credentials,
      source: 'file',
      writable: true,
    }));
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    try {
      await unlink(this.path);
      return Result.ok(undefined);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? Result.ok(undefined)
        : Result.err(
            new CredentialStoreError({
              message: `Could not remove credentials: ${this.path}`,
              path: this.path,
            }),
          );
    }
  }
}

export class EnvironmentCredentialStore implements CredentialStore {
  constructor(private readonly value = process.env['SPOTAUTO_CREDENTIALS']) {}
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    if (this.value === undefined || this.value === '') return Result.ok(null);
    const parsed = Result.try({
      try: () => JSON.parse(this.value!) as unknown,
      catch: () =>
        new CredentialStoreError({ message: 'SPOTAUTO_CREDENTIALS contains invalid JSON' }),
    });
    if (parsed.isErr())
      return Result.err<StoredCredentials | null, CredentialStoreError>(parsed.error);
    const checked = v.safeParse(schema, parsed.value);
    return checked.success
      ? Result.ok(checked.output)
      : Result.err(
          new CredentialStoreError({ message: 'SPOTAUTO_CREDENTIALS has invalid structure' }),
        );
  }
  async write(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.err(
      new CredentialStoreError({ message: 'Environment credentials are read-only' }),
    );
  }
  async readWithSource(): Promise<ResultType<CredentialRead, CredentialStoreError>> {
    return (await this.read()).map((credentials) => ({
      credentials,
      source: 'environment',
      writable: false,
    }));
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.err(
      new CredentialStoreError({ message: 'Environment credentials are read-only' }),
    );
  }
}

/** Reads a JSON credential supplied by systemd LoadCredential=spotify-credentials:. */
export class SystemdCredentialStore implements CredentialStore {
  constructor(
    private readonly directory = process.env['CREDENTIALS_DIRECTORY'],
    private readonly name = 'spotify-credentials',
  ) {}
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    if (this.directory === undefined || this.directory === '') return Result.ok(null);
    let value: string;
    try {
      value = await readFile(join(this.directory, this.name), 'utf8');
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? Result.ok(null)
        : Result.err(
            new CredentialStoreError({
              message: `Could not read system credential: ${this.name}`,
            }),
          );
    }
    const parsed = Result.try({
      try: () => JSON.parse(value) as unknown,
      catch: () =>
        new CredentialStoreError({
          message: `System credential ${this.name} contains invalid JSON`,
        }),
    });
    if (parsed.isErr())
      return Result.err<StoredCredentials | null, CredentialStoreError>(parsed.error);
    const checked = v.safeParse(schema, parsed.value);
    return checked.success
      ? Result.ok(checked.output)
      : Result.err(
          new CredentialStoreError({
            message: `System credential ${this.name} has invalid structure`,
          }),
        );
  }
  async write(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.err(new CredentialStoreError({ message: 'System credentials are read-only' }));
  }
  async readWithSource(): Promise<ResultType<CredentialRead, CredentialStoreError>> {
    return (await this.read()).map((credentials) => ({
      credentials,
      source: 'systemd',
      writable: false,
    }));
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.err(new CredentialStoreError({ message: 'System credentials are read-only' }));
  }
}

/**
 * The file is the mutable OAuth authority. Immutable environment/systemd values are
 * bootstrap credentials only; once authorization or a rotated token has been saved,
 * it must win on subsequent runs.
 */
export class PrioritizedCredentialStore implements CredentialStore {
  constructor(
    private readonly overrides: readonly CredentialStore[],
    private readonly writableStore: CredentialStore,
  ) {}
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    const writable = await this.writableStore.read();
    if (writable.isErr() || writable.value !== null) return writable;
    for (const override of this.overrides) {
      const result = await override.read();
      if (result.isErr()) return Result.err(result.error);
      if (result.value !== null) return result;
    }
    return Result.ok(null);
  }
  async write(credentials: StoredCredentials): Promise<ResultType<void, CredentialStoreError>> {
    return await this.writableStore.write(credentials);
  }
  async readWithSource(): Promise<ResultType<CredentialRead, CredentialStoreError>> {
    const writableResult =
      this.writableStore.readWithSource === undefined
        ? (await this.writableStore.read()).map((credentials) => ({
            credentials,
            source: 'unknown' as const,
            writable: true,
          }))
        : await this.writableStore.readWithSource();
    if (writableResult.isErr() || writableResult.value.credentials !== null) return writableResult;
    for (const override of this.overrides) {
      const result =
        override.readWithSource === undefined
          ? (await override.read()).map((credentials) => ({
              credentials,
              source: 'unknown' as const,
              writable: false,
            }))
          : await override.readWithSource();
      if (result.isErr() || result.value.credentials !== null) return result;
    }
    return Result.ok({ credentials: null, source: 'unknown', writable: false });
  }
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return await this.writableStore.remove();
  }
}
