import { readFile, unlink } from 'node:fs/promises';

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
  write(credentials: StoredCredentials): Promise<ResultType<void, CredentialStoreError>>;
  remove(): Promise<ResultType<void, CredentialStoreError>>;
}

export class FileCredentialStore implements CredentialStore {
  constructor(private readonly path: string) {}
  async read(): Promise<ResultType<StoredCredentials | null, CredentialStoreError>> {
    const result = await Result.tryPromise({
      try: async () => await readFile(this.path, 'utf8'),
      catch: () =>
        new CredentialStoreError({
          message: `Could not read credentials: ${this.path}`,
          path: this.path,
        }),
    });
    if (result.isErr()) {
      const code = (result.error as { cause?: { code?: string } }).cause?.code;
      return code === 'ENOENT'
        ? Result.ok(null)
        : Result.err<StoredCredentials | null, CredentialStoreError>(result.error);
    }
    const parsed = Result.try({
      try: () => JSON.parse(result.value) as unknown,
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
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    const result = await Result.tryPromise({
      try: async () => {
        await unlink(this.path);
      },
      catch: () =>
        new CredentialStoreError({
          message: `Could not remove credentials: ${this.path}`,
          path: this.path,
        }),
    });
    if (result.isErr() && (result.error as { cause?: { code?: string } }).cause?.code === 'ENOENT')
      return Result.ok(undefined);
    return result;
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
  async remove(): Promise<ResultType<void, CredentialStoreError>> {
    return Result.err(
      new CredentialStoreError({ message: 'Environment credentials are read-only' }),
    );
  }
}
