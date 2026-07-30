import { exists, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { atomicWrite } from '../shared/atomic-write';

export class AuthRequiredMarker {
  private readonly path: string;
  constructor(stateDir: string) {
    this.path = join(stateDir, 'auth-required');
  }
  async exists(): Promise<boolean> {
    return exists(this.path);
  }
  async create(reason: string): Promise<void> {
    await atomicWrite(this.path, `${reason}\n`);
  }
  async clear(): Promise<void> {
    await unlink(this.path).catch(() => undefined);
  }
}
