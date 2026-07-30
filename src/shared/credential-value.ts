import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { CredentialStoreError } from './errors';

function environmentName(name: string): string {
  return `SPOTAUTO_CREDENTIAL_${name.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')}`;
}

export async function readCredentialValue(
  name: string,
): Promise<ResultType<string | null, CredentialStoreError>> {
  const override = process.env[environmentName(name)];
  if (override !== undefined && override !== '') return Result.ok(override);
  const directory = process.env['CREDENTIALS_DIRECTORY'];
  if (directory === undefined || directory === '') return Result.ok(null);
  try {
    const value = (await readFile(join(directory, name), 'utf8')).trim();
    return value === '' ? Result.ok(null) : Result.ok(value);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? Result.ok(null)
      : Result.err(
          new CredentialStoreError({ message: `Could not read system credential: ${name}` }),
        );
  }
}
