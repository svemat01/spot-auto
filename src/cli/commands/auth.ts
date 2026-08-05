import * as prompts from '@clack/prompts';
import { defineCommand } from 'citty';

import { authorizeLoopback, beginHostedAuthorization } from '../../auth/authenticate';
import { FileCredentialStore } from '../../auth/credential-store';
import { loadConfig } from '../../config/load';
import { discoverPaths } from '../../config/paths';
import { AuthRequiredMarker } from '../../operations/auth-required-marker';
import { ConfigValidationError } from '../../shared/errors';
import { common, fail, reporter, reportVerbose } from '../context';

const sharedManualRedirect = 'https://svemat01.github.io/spot-auto/auth/';

function compactCallback(
  value: string,
): { code: string | null; error: string | null; state: string | null } | null {
  try {
    const parsed: unknown = value.startsWith('spotauto1.')
      ? JSON.parse(Buffer.from(value.slice(10), 'base64url').toString())
      : Object.fromEntries(new URL(value).searchParams);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const fields = parsed as Record<string, unknown>;
    return {
      code: typeof fields['code'] === 'string' ? fields['code'] : null,
      error: typeof fields['error'] === 'string' ? fields['error'] : null,
      state: typeof fields['state'] === 'string' ? fields['state'] : null,
    };
  } catch {
    return null;
  }
}

export const authCommand = defineCommand({
  meta: { name: 'auth', description: 'Authorize Spotify with copy/paste PKCE (or --loopback).' },
  args: {
    ...common,
    hosted: {
      type: 'boolean' as const,
      description: 'Use the configured management UI authorization flow',
    },
    loopback: {
      type: 'boolean' as const,
      description: 'Use a temporary local callback listener instead of copy/paste auth',
    },
    'manual-redirect': {
      type: 'string' as const,
      description: 'Registered HTTPS callback URL for SSH-friendly copy/paste PKCE authorization',
    },
  },
  async run({ args }) {
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const paths = discoverPaths({ ...(args.config === undefined ? {} : { config: args.config }) });
    reportVerbose(args.verbose, output, `Using configuration path: ${paths.config}`);
    const config = await loadConfig(paths.config);
    if (config.isErr()) fail(config.error, output);
    if (args.hosted) {
      const url = config.value.web.externalUrl;
      if (url === undefined) {
        fail(
          new ConfigValidationError({
            issues: ['web.externalUrl'],
            message: 'Hosted authorization requires web.externalUrl in the configuration.',
          }),
          output,
        );
      }
      output.info(`Open ${url} and choose “Renew Spotify authorization”.`);
      output.event({ version: 1, status: 'hosted-authorization', managementUrl: url });
      return;
    }
    const store = new FileCredentialStore(`${paths.stateDir}/credentials.json`);
    if (args.loopback === true && args['manual-redirect'] !== undefined)
      fail(
        new ConfigValidationError({
          issues: ['auth'],
          message: 'Use either --loopback or --manual-redirect, not both.',
        }),
        output,
      );
    const manualRedirect =
      args.loopback === true ? undefined : (args['manual-redirect'] ?? sharedManualRedirect);
    const result =
      manualRedirect === undefined
        ? await authorizeLoopback({
            clientId: config.value.spotify.clientId,
            store,
            openBrowser: args['non-interactive'] !== true,
            onAuthorizationUrl: (url) =>
              output.info(`Open this URL if your browser did not open:\n${url}`),
          })
        : await (async () => {
            let redirectUri: URL;
            try {
              redirectUri = new URL(manualRedirect);
            } catch {
              return fail(
                new ConfigValidationError({
                  issues: ['--manual-redirect'],
                  message: '--manual-redirect must be a valid registered HTTPS callback URL.',
                }),
                output,
              );
            }
            if (redirectUri.protocol !== 'https:')
              return fail(
                new ConfigValidationError({
                  issues: ['--manual-redirect'],
                  message: '--manual-redirect must use HTTPS.',
                }),
                output,
              );
            const session = await beginHostedAuthorization({
              clientId: config.value.spotify.clientId,
              store,
              redirectUri: redirectUri.toString(),
            });
            output.info(`Open this URL in any browser:\n${session.authorizationUrl}`);
            const pasted = await prompts.text({
              message:
                'Paste the compact result from the callback page (or the complete callback URL)',
              validate: (value) =>
                (value ?? '').trim() === '' ? 'A callback URL is required.' : undefined,
            });
            if (prompts.isCancel(pasted))
              return fail(
                new ConfigValidationError({
                  issues: ['authorization callback'],
                  message: 'Authorization cancelled before receiving a callback URL.',
                }),
                output,
              );
            const callback = compactCallback(pasted.trim());
            if (callback === null) {
              return fail(
                new ConfigValidationError({
                  issues: ['authorization callback'],
                  message: 'Paste the compact callback result or complete callback URL.',
                }),
                output,
              );
            }
            return await session.complete(callback);
          })();
    if (result.isErr()) fail(result.error, output);
    const cleared = await new AuthRequiredMarker(paths.stateDir).clear();
    if (cleared.isErr()) fail(cleared.error, output);
    output.success(
      `Spotify authorization saved for ${result.value.spotifyUserId ?? 'the current user'}.`,
    );
    output.event({
      version: 1,
      status: 'authorized',
      spotifyUserId: result.value.spotifyUserId ?? null,
    });
  },
});
