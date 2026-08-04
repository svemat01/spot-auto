import { parseDuration } from '../config/duration';
import { ConfigValidationError } from '../shared/errors';
import { createManagementHandler, type ManagementServerInput } from './server';

export type ServeOptions = {
  host?: string;
  port?: number;
  unix?: string;
  idleTimeout: string;
  secureCookies: boolean;
};

export function startManagementServer(
  input: ManagementServerInput,
  options: ServeOptions,
): Bun.Server<undefined> {
  const timeout = parseDuration(options.idleTimeout);
  if (timeout.isErr()) throw timeout.error;
  let activeRequests = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let server: Bun.Server<undefined>;
  const scheduleIdleShutdown = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    if (activeRequests > 0) return;
    timer = setTimeout(() => {
      if (activeRequests > 0) return;
      if (input.hasActiveOAuth?.() ?? false) {
        scheduleIdleShutdown();
        return;
      }
      void server.stop(true);
    }, timeout.value);
  };
  const handler = createManagementHandler(input);
  const fetch = async (request: Request): Promise<Response> => {
    activeRequests += 1;
    if (timer !== undefined) clearTimeout(timer);
    try {
      return await handler(request);
    } finally {
      activeRequests -= 1;
      scheduleIdleShutdown();
    }
  };
  server =
    options.unix === undefined
      ? Bun.serve({ hostname: options.host ?? '127.0.0.1', port: options.port ?? 8787, fetch })
      : Bun.serve({ unix: options.unix, fetch });
  scheduleIdleShutdown();
  return server;
}

export function validateManagementBinding(
  options: ServeOptions,
  managementToken: string | undefined,
  externalUrl?: string,
): void {
  if (externalUrl !== undefined) {
    const parsed = new URL(externalUrl);
    const loopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]';
    if (parsed.protocol !== 'https:' && !loopback)
      throw new ConfigValidationError({
        issues: ['web.externalUrl'],
        message: 'A non-loopback management URL must use HTTPS.',
      });
  }
  if (externalUrl !== undefined && (managementToken === undefined || managementToken === ''))
    throw new ConfigValidationError({
      issues: ['web.managementTokenCredential'],
      message: 'A management token is required when configuring an external management URL.',
    });
  if (
    options.unix !== undefined ||
    options.host === undefined ||
    options.host === '127.0.0.1' ||
    options.host === 'localhost'
  )
    return;
  if (managementToken === undefined || managementToken === '')
    throw new ConfigValidationError({
      issues: ['web.managementTokenCredential'],
      message: 'A management token is required when binding the web UI beyond loopback.',
    });
}
