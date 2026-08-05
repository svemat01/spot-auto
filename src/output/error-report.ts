import type { AppError } from '../shared/errors';

export type ErrorReport = {
  summary: string;
  facts: readonly [string, string][];
  action: string;
};

export function errorReport(error: AppError): ErrorReport {
  const base = { summary: error.message, facts: [] as [string, string][] };
  switch (error._tag) {
    case 'SpotifyHttpError':
      return {
        ...base,
        facts: [
          ['Request', `${error.method} ${error.path}`],
          ['HTTP status', String(error.status)],
          ...(error.spotifyReason === undefined
            ? []
            : [['Spotify reason', error.spotifyReason] as [string, string]]),
          ...(error.requestId === undefined
            ? []
            : [['Request ID', error.requestId] as [string, string]]),
        ],
        action:
          error.status === 400
            ? 'Check the request details above, then retry.'
            : 'Retry shortly; if it persists, use the request ID when contacting Spotify support.',
      };
    case 'SpotifyPermissionError':
      return {
        ...base,
        facts: [['HTTP status', String(error.status)]],
        action: 'Run spotauto auth to grant the required playlist scopes, then retry.',
      };
    case 'SpotifyNetworkError':
      return {
        ...base,
        facts: [['Request', `${error.method} ${error.path}`]],
        action:
          'Check network access to Spotify, then retry. If this was scheduled, inspect the service log for the underlying connection error.',
      };
    case 'SpotifyRateLimitError':
      return {
        ...base,
        facts: [['Retry after', `${Math.ceil(error.retryAfterMs / 1000)} seconds`]],
        action: 'Wait for the retry interval before running Spotauto again.',
      };
    case 'ConfigValidationError':
      return {
        ...base,
        facts: error.issues.map((issue) => ['Invalid setting', issue]),
        action: 'Correct the listed setting(s) in config.yaml, then rerun the command.',
      };
    case 'ConfigParseError':
      return {
        ...base,
        facts: [['Config file', error.path]],
        action: 'Fix the YAML syntax at this path, then rerun the command.',
      };
    case 'ConfigNotFoundError':
      return {
        ...base,
        facts: error.searched.map((path) => ['Searched', path]),
        action: 'Create a configuration with spotauto init or pass --config with the correct path.',
      };
    case 'PlaylistSafetyError':
      return {
        ...base,
        facts: [['Safety check', error.reason]],
        action:
          'Review the plan with spotauto plan --explain and adjust config only if the change is intentional.',
      };
    case 'AuthRequiredError':
    case 'AuthDeniedError':
    case 'AuthStateMismatchError':
    case 'AuthCallbackTimeoutError':
      return { ...base, action: 'Run spotauto auth and complete the Spotify authorization flow.' };
    case 'SyncAlreadyRunningError':
      return {
        ...base,
        action:
          'Wait for the active sync to finish; investigate the runtime lock only if it remains stuck.',
      };
    default:
      return {
        ...base,
        action:
          'Retry the command; if it persists, run spotauto doctor --verbose and inspect the service logs.',
      };
  }
}
