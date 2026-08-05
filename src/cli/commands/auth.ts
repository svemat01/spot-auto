import * as prompts from '@clack/prompts';
import { defineCommand } from 'citty';

import { authorizeLoopback, beginHostedAuthorization } from '../../auth/authenticate';
import { FileCredentialStore } from '../../auth/credential-store';
import { loadConfig } from '../../config/load';
import { discoverPaths } from '../../config/paths';
import { AuthRequiredMarker } from '../../operations/auth-required-marker';
import { ConfigValidationError } from '../../shared/errors';
import { common, fail, reporter, reportVerbose } from '../context';

export const authCommand = defineCommand({
  meta: { name: 'auth', description: 'Authorize Spotify using a local PKCE callback.' },
  args: {
    ...common,
    hosted: {
      type: 'boolean' as const,
      description: 'Use the configured management UI authorization flow',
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
    const manualRedirect = args['manual-redirect'];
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
              message: 'Paste the complete URL you were redirected to',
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
            let callback: URL;
            try {
              callback = new URL(pasted.trim());
            } catch {
              return fail(
                new ConfigValidationError({
                  issues: ['authorization callback'],
                  message: 'Paste the complete callback URL, not only the authorization code.',
                }),
                output,
              );
            }
            if (
              callback.origin !== redirectUri.origin ||
              callback.pathname !== redirectUri.pathname
            )
              return fail(
                new ConfigValidationError({
                  issues: ['authorization callback'],
                  message: 'The pasted callback does not match --manual-redirect.',
                }),
                output,
              );
            return await session.complete({
              code: callback.searchParams.get('code'),
              error: callback.searchParams.get('error'),
              state: callback.searchParams.get('state'),
            });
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
