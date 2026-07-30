import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export type AppPaths = { config: string; stateDir: string; runtimeDir: string };

export function discoverPaths(options: { config?: string } = {}): AppPaths {
  const configurationDirectory = process.env['CONFIGURATION_DIRECTORY'];
  const stateDirectory = process.env['STATE_DIRECTORY'];
  const runtimeDirectory = process.env['RUNTIME_DIRECTORY'];
  return {
    config:
      options.config ??
      process.env['SPOTAUTO_CONFIG'] ??
      (configurationDirectory
        ? join(configurationDirectory, 'config.yaml')
        : join(homedir(), '.config', 'spotauto', 'config.yaml')),
    stateDir:
      process.env['SPOTAUTO_STATE_DIR'] ??
      stateDirectory ??
      join(homedir(), '.local', 'state', 'spotauto'),
    runtimeDir:
      process.env['SPOTAUTO_RUNTIME_DIR'] ??
      runtimeDirectory ??
      join(tmpdir(), `spotauto-${process.getuid?.() ?? 'user'}`),
  };
}
