import { defineCommand } from 'citty';

import { FileCredentialStore } from '../../auth/credential-store';
import { discoverPaths } from '../../config/paths';
import { AuthRequiredMarker } from '../../operations/auth-required-marker';
import { common, fail, reporter } from '../context';

export const logoutCommand = defineCommand({
  meta: { name: 'logout', description: 'Remove local Spotify credentials.' },
  args: common,
  async run({ args }) {
    const paths = discoverPaths({ ...(args.config === undefined ? {} : { config: args.config }) });
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const removed = await new FileCredentialStore(`${paths.stateDir}/credentials.json`).remove();
    if (removed.isErr()) fail(removed.error, output);
    const marked = await new AuthRequiredMarker(paths.stateDir).create('logged out');
    if (marked.isErr()) fail(marked.error, output);
    output.success('Local Spotify credentials removed.');
  },
});
