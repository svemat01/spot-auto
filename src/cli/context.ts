import { Result, type Result as ResultType } from 'better-result';

import { FileCredentialStore } from '../auth/credential-store';
import { TokenManager } from '../auth/token-manager';
import { loadConfig } from '../config/load';
import { discoverPaths } from '../config/paths';
import type { ConfigV1 } from '../config/schema';
import { JsonReporter, HumanReporter, type Reporter } from '../output/reporter';
import { exitCodeFor, type AppError } from '../shared/errors';
import { SpotifyHttpClient } from '../spotify/http-client';

export const version = process.env['SPOTAUTO_VERSION'] ?? '0.1.0';

export type AppContext = {
  config: ConfigV1;
  paths: ReturnType<typeof discoverPaths>;
  store: FileCredentialStore;
  spotify: SpotifyHttpClient;
};

export const common = {
  config: { type: 'string' as const, description: 'Path to config.yaml' },
  json: { type: 'boolean' as const, description: 'Emit stable JSON output' },
  'non-interactive': { type: 'boolean' as const, description: 'Never start OAuth or prompts' },
};

export function reporter(json = false): Reporter {
  return json ? new JsonReporter() : new HumanReporter();
}

export function fail(error: AppError, output: Reporter): never {
  output.error(error.message);
  output.event({ version: 1, status: 'failed', errorTag: error._tag, message: error.message });
  process.exitCode = exitCodeFor(error);
  throw error;
}

export function isAppError(error: unknown): error is AppError {
  return (
    typeof error === 'object' &&
    error !== null &&
    '_tag' in error &&
    typeof error._tag === 'string' &&
    'message' in error &&
    typeof error.message === 'string'
  );
}

export async function loadApp(
  configPath: string | undefined,
): Promise<ResultType<AppContext, AppError>> {
  const paths = discoverPaths({ ...(configPath === undefined ? {} : { config: configPath }) });
  return await Result.gen(async function* () {
    const config = yield* Result.await(loadConfig(paths.config));
    const store = new FileCredentialStore(`${paths.stateDir}/credentials.json`);
    return Result.ok({
      config,
      paths,
      store,
      spotify: new SpotifyHttpClient(fetch, new TokenManager(config.spotify.clientId, store)),
    });
  });
}
