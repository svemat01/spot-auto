import { defineCommand } from 'citty';

import { authorizeLoopback } from '../../auth/authenticate';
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
    const result = await authorizeLoopback({
      clientId: config.value.spotify.clientId,
      store: new FileCredentialStore(`${paths.stateDir}/credentials.json`),
      openBrowser: args['non-interactive'] !== true,
      onAuthorizationUrl: (url) =>
        output.info(`Open this URL if your browser did not open:\n${url}`),
    });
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
