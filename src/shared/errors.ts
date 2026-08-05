import { TaggedError } from 'better-result';

export class ConfigNotFoundError extends TaggedError('ConfigNotFoundError')<{
  message: string;
  searched: readonly string[];
}>() {}
export class ConfigParseError extends TaggedError('ConfigParseError')<{
  message: string;
  path: string;
}>() {}
export class ConfigValidationError extends TaggedError('ConfigValidationError')<{
  issues: readonly string[];
  message: string;
}>() {}
export class ConfigMigrationError extends TaggedError('ConfigMigrationError')<{
  message: string;
  version?: unknown;
}>() {}
export class CredentialStoreError extends TaggedError('CredentialStoreError')<{
  message: string;
  path?: string;
}>() {}
export class AuthRequiredError extends TaggedError('AuthRequiredError')<{
  message: string;
  reason: string;
}>() {}
export class AuthDeniedError extends TaggedError('AuthDeniedError')<{ message: string }>() {}
export class AuthStateMismatchError extends TaggedError('AuthStateMismatchError')<{
  message: string;
}>() {}
export class AuthCallbackTimeoutError extends TaggedError('AuthCallbackTimeoutError')<{
  message: string;
}>() {}
export class TokenExchangeError extends TaggedError('TokenExchangeError')<{ message: string }>() {}
export class SpotifyNetworkError extends TaggedError('SpotifyNetworkError')<{
  message: string;
  method: string;
  path: string;
}>() {}
export class SpotifyHttpError extends TaggedError('SpotifyHttpError')<{
  message: string;
  method: string;
  path: string;
  status: number;
  spotifyMessage?: string;
  spotifyReason?: string;
  requestId?: string;
}>() {}
export class SpotifyRateLimitError extends TaggedError('SpotifyRateLimitError')<{
  message: string;
  retryAfterMs: number;
}>() {}
export class SpotifyQuotaExceededError extends TaggedError('SpotifyQuotaExceededError')<{
  message: string;
}>() {}
export class SpotifyPermissionError extends TaggedError('SpotifyPermissionError')<{
  message: string;
  status: number;
}>() {}
export class SpotifyResourceNotFoundError extends TaggedError('SpotifyResourceNotFoundError')<{
  message: string;
  resource: string;
}>() {}
export class SpotifyResponseValidationError extends TaggedError('SpotifyResponseValidationError')<{
  endpoint: string;
  issues: readonly string[];
  message: string;
}>() {}
export class PlaylistSafetyError extends TaggedError('PlaylistSafetyError')<{
  message: string;
  reason: string;
}>() {}
export class SyncAlreadyRunningError extends TaggedError('SyncAlreadyRunningError')<{
  message: string;
  lockPath: string;
}>() {}
export class StatusStoreError extends TaggedError('StatusStoreError')<{ message: string }>() {}
export class NotificationError extends TaggedError('NotificationError')<{ message: string }>() {}
export class WebSecurityError extends TaggedError('WebSecurityError')<{ message: string }>() {}

export type AppError =
  | ConfigNotFoundError
  | ConfigParseError
  | ConfigValidationError
  | ConfigMigrationError
  | CredentialStoreError
  | AuthRequiredError
  | AuthDeniedError
  | AuthStateMismatchError
  | AuthCallbackTimeoutError
  | TokenExchangeError
  | SpotifyNetworkError
  | SpotifyHttpError
  | SpotifyRateLimitError
  | SpotifyQuotaExceededError
  | SpotifyPermissionError
  | SpotifyResourceNotFoundError
  | SpotifyResponseValidationError
  | PlaylistSafetyError
  | SyncAlreadyRunningError
  | StatusStoreError
  | NotificationError
  | WebSecurityError;

export function exitCodeFor(error: AppError): 1 | 2 | 3 | 4 | 5 {
  switch (error._tag) {
    case 'AuthRequiredError':
    case 'AuthDeniedError':
    case 'AuthStateMismatchError':
    case 'AuthCallbackTimeoutError':
    case 'TokenExchangeError':
      return 3;
    case 'ConfigNotFoundError':
    case 'ConfigParseError':
    case 'ConfigValidationError':
    case 'ConfigMigrationError':
      return 2;
    case 'PlaylistSafetyError':
      return 4;
    case 'SyncAlreadyRunningError':
      return 5;
    default:
      return 1;
  }
}
