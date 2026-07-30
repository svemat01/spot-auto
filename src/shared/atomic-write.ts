import { chmod, mkdir, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

export async function atomicWrite(
  path: string,
  content: string,
  mode = 0o600,
): Promise<ResultType<void, Error>> {
  return Result.tryPromise({
    try: async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = join(dirname(path), `.${crypto.randomUUID()}.tmp`);
      try {
        await Bun.write(temporary, content);
        await chmod(temporary, mode);
        await rename(temporary, path);
        await chmod(path, mode);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    },
    catch: (cause) => new Error('Atomic file write failed', { cause }),
  });
}

export async function atomicJsonWrite(
  path: string,
  value: unknown,
): Promise<ResultType<void, Error>> {
  return atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
}
