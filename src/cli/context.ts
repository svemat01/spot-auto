import { Result, type Result as ResultType } from 'better-result';

import { version as packageVersion } from '../../package.json';
import {
  EnvironmentCredentialStore,
  FileCredentialStore,
  PrioritizedCredentialStore,
  SystemdCredentialStore,
  type CredentialStore,
} from '../auth/credential-store';
import { TokenManager } from '../auth/token-manager';
import { loadConfig } from '../config/load';
import { discoverPaths } from '../config/paths';
import type { ConfigV1 } from '../config/schema';
import { createColorizer, terminalColorsEnabled } from '../output/colors';
import { errorReport } from '../output/error-report';
import { JsonReporter, HumanReporter, QuietReporter, type Reporter } from '../output/reporter';
import { exitCodeFor, type AppError } from '../shared/errors';
import { SpotifyHttpClient } from '../spotify/http-client';

export const version = process.env['SPOTAUTO_VERSION'] ?? packageVersion;

export type AppContext = {
  config: ConfigV1;
  paths: ReturnType<typeof discoverPaths>;
  store: CredentialStore;
  spotify: SpotifyHttpClient;
};

export const common = {
  config: { type: 'string' as const, description: 'Path to config.yaml' },
  json: { type: 'boolean' as const, description: 'Emit stable JSON output' },
  verbose: {
    type: 'boolean' as const,
    description: 'Show step-by-step progress and full episode details',
  },
  quiet: { type: 'boolean' as const, description: 'Suppress human-readable output' },
  'no-color': { type: 'boolean' as const, description: 'Disable terminal color output' },
  'non-interactive': { type: 'boolean' as const, description: 'Never start OAuth or prompts' },
};

export function reporter(json = false, quiet = false, noColor = false): Reporter {
  return json
    ? new JsonReporter()
    : quiet
      ? new QuietReporter()
      : new HumanReporter(terminalColorsEnabled() && !noColor);
}

export function commandColorizer(noColor = false) {
  return createColorizer(terminalColorsEnabled() && !noColor);
}

export function reportVerbose(enabled = false, output: Reporter, message: string): void {
  if (enabled) output.info(message);
}

export function fail(error: AppError, output: Reporter): never {
  const report = errorReport(error);
  output.error(report.summary);
  for (const [label, value] of report.facts) output.info(`  ${label}: ${value}`);
  output.info(`  Next: ${report.action}`);
  output.event({
    version: 1,
    status: 'failed',
    errorTag: error._tag,
    message: error.message,
    error: report,
  });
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
    const store = new PrioritizedCredentialStore(
      [new EnvironmentCredentialStore(), new SystemdCredentialStore()],
      new FileCredentialStore(`${paths.stateDir}/credentials.json`),
    );
    return Result.ok({
      config,
      paths,
      store,
      spotify: new SpotifyHttpClient(fetch, new TokenManager(config.spotify.clientId, store)),
    });
  });
}
