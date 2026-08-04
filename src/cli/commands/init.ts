import { exists } from 'node:fs/promises';

import * as prompts from '@clack/prompts';
import { defineCommand } from 'citty';

import { runDoctor } from '../../app/doctor';
import { renderInitialConfig, resolveInitialPlaylist } from '../../app/init';
import { buildRemotePlaylistPlan } from '../../app/plan';
import { synchronize } from '../../app/sync';
import { authorizeLoopback } from '../../auth/authenticate';
import { FileCredentialStore } from '../../auth/credential-store';
import { TokenManager } from '../../auth/token-manager';
import { loadConfig } from '../../config/load';
import { discoverPaths } from '../../config/paths';
import { atomicWrite } from '../../shared/atomic-write';
import { ConfigValidationError } from '../../shared/errors';
import { SpotifyHttpClient } from '../../spotify/http-client';
import { common, fail, reporter, reportVerbose } from '../context';

export const initCommand = defineCommand({
  meta: { name: 'init', description: 'Interactively create a Spotauto configuration.' },
  args: { ...common },
  async run({ args }) {
    if (args['non-interactive']) {
      process.exitCode = 2;
      return;
    }
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    prompts.intro('Spotauto setup');
    const ask = async (message: string, initialValue?: string): Promise<string> => {
      const value = await prompts.text({
        message,
        ...(initialValue === undefined ? {} : { initialValue }),
        validate: (input) => (input?.trim() === '' ? 'Required' : undefined),
      });
      if (prompts.isCancel(value)) {
        prompts.cancel('Setup cancelled.');
        process.exit(0);
      }
      return value as string;
    };
    const clientId = await ask('Spotify client ID');
    const paths = discoverPaths({ ...(args.config === undefined ? {} : { config: args.config }) });
    reportVerbose(args.verbose, output, `Using configuration path: ${paths.config}`);
    if (await exists(paths.config)) {
      prompts.cancel(`Refusing to overwrite existing configuration: ${paths.config}`);
      process.exitCode = 2;
      return;
    }
    const store = new FileCredentialStore(`${paths.stateDir}/credentials.json`);
    prompts.log.step('Authorize Spotify to create or adopt the managed playlist.');
    const authorized = await authorizeLoopback({
      clientId,
      store,
      onAuthorizationUrl: (url) =>
        prompts.log.info(`Open this URL if your browser did not open:\n${url}`),
    });
    if (authorized.isErr()) fail(authorized.error, output);
    const spotify = new SpotifyHttpClient(fetch, new TokenManager(clientId, store));
    const playlistMode = await prompts.select({
      message: 'Managed playlist',
      initialValue: 'create',
      options: [
        { value: 'create', label: 'Create a dedicated managed playlist' },
        { value: 'adopt', label: 'Adopt an existing playlist (replaces all contents)' },
      ],
    });
    if (prompts.isCancel(playlistMode)) {
      prompts.cancel('Setup cancelled. Spotify authorization was kept.');
      process.exit(0);
    }
    let playlistId: string;
    if (playlistMode === 'create') {
      const name = await ask('New playlist name', 'Spotauto podcast episodes');
      const created = await resolveInitialPlaylist(spotify, { kind: 'create', name });
      if (created.isErr()) fail(created.error, output);
      playlistId = created.value;
      prompts.log.success(`Created private managed playlist ${playlistId}.`);
    } else {
      const source = await ask('Existing playlist ID, Spotify URI, or URL');
      const confirmed = await prompts.confirm({
        message: 'Spotauto will replace every item in this playlist. Continue?',
        initialValue: false,
      });
      if (prompts.isCancel(confirmed) || !confirmed) {
        prompts.cancel('Setup cancelled. Spotify authorization was kept.');
        process.exit(0);
      }
      const adopted = await resolveInitialPlaylist(spotify, { kind: 'adopt', source });
      if (adopted.isErr()) fail(adopted.error, output);
      playlistId = adopted.value;
    }
    const showSources = await ask('Spotify show IDs, URIs, or URLs (comma separated)');
    const nicknameText = await ask(
      'Nickname per show (comma separated, optional, same order as shows)',
      '',
    );
    const nicknames =
      nicknameText.trim() === '' ? [] : nicknameText.split(',').map((value) => value.trim());
    const takeText = await ask('Episodes per show', '5');
    const take = Number(takeText);
    if (!Number.isInteger(take) || take < 1) {
      prompts.cancel('Episodes per show must be a positive integer.');
      process.exitCode = 2;
      return;
    }
    const scanLimitText = await ask('Recent episodes to scan per show', '50');
    const scanLimit = Number(scanLimitText);
    if (!Number.isInteger(scanLimit) || scanLimit < take || scanLimit > 200) {
      prompts.cancel('Scan limit must be an integer from the take value through 200.');
      process.exitCode = 2;
      return;
    }
    const strategyValue = await prompts.select({
      message: 'Ordering strategy',
      initialValue: 'round-robin',
      options: [
        { value: 'round-robin', label: 'Round robin' },
        { value: 'grouped', label: 'Grouped by show' },
        { value: 'chronological', label: 'Newest first' },
        { value: 'oldest-first', label: 'Oldest first' },
        { value: 'in-progress-first', label: 'In-progress first' },
      ],
    });
    if (prompts.isCancel(strategyValue)) {
      prompts.cancel('Setup cancelled.');
      process.exit(0);
    }
    const skipFullyPlayed = await prompts.confirm({
      message: 'Exclude completed episodes?',
      initialValue: true,
    });
    if (prompts.isCancel(skipFullyPlayed)) {
      prompts.cancel('Setup cancelled.');
      process.exit(0);
    }
    const enableWeb = await prompts.confirm({
      message: 'Configure a hosted management URL?',
      initialValue: false,
    });
    if (prompts.isCancel(enableWeb)) {
      prompts.cancel('Setup cancelled.');
      process.exit(0);
    }
    let web: { externalUrl: string; managementTokenCredential: string } | undefined;
    if (enableWeb) {
      const externalUrl = await ask('Public HTTPS management URL');
      if (!externalUrl.startsWith('https://')) {
        prompts.cancel('The hosted management URL must start with https://.');
        process.exitCode = 2;
        return;
      }
      const managementTokenCredential = await ask(
        'Management-token credential name',
        'management-token',
      );
      web = { externalUrl, managementTokenCredential };
      prompts.log.info(
        `Provision the “${managementTokenCredential}” credential before exposing the UI.`,
      );
    }
    const config = renderInitialConfig({
      clientId,
      playlistId,
      shows: showSources.split(',').map((source, index) => ({
        source,
        take,
        scanLimit,
        ...(nicknames[index] === undefined || nicknames[index] === ''
          ? {}
          : { nickname: nicknames[index] }),
      })),
      strategy: strategyValue as
        | 'grouped'
        | 'chronological'
        | 'oldest-first'
        | 'round-robin'
        | 'in-progress-first',
      skipFullyPlayed,
      ...(web === undefined ? {} : { web }),
    });
    if (config.isErr()) fail(config.error, output);
    const written = await atomicWrite(paths.config, config.value, 0o600);
    if (written.isErr())
      fail(
        new ConfigValidationError({
          issues: [paths.config],
          message: 'Could not write configuration.',
        }),
        output,
      );
    const configured = await loadConfig(paths.config);
    if (configured.isErr()) fail(configured.error, output);
    const doctor = await runDoctor({
      config: configured.value,
      credentials: store,
      spotify,
      stateDir: paths.stateDir,
      configPath: paths.config,
      runtimeDir: paths.runtimeDir,
    });
    if (doctor.isErr()) fail(doctor.error, output);
    for (const check of doctor.value.checks) {
      if (check.status === 'ok') prompts.log.success(check.message);
      else prompts.log.warn(check.message);
    }
    const plan = await buildRemotePlaylistPlan(spotify, configured.value);
    if (plan.isErr()) fail(plan.error, output);
    prompts.log.info(
      `Initial plan: ${plan.value.desired.length} episodes (+${plan.value.added.length} / -${plan.value.removed.length}, ${plan.value.retained.length} kept).`,
    );
    for (const entry of plan.value.removed)
      prompts.log.info(
        `  - ${entry.title ?? entry.uri}${entry.nickname === undefined ? '' : ` · ${entry.nickname}`}`,
      );
    for (const episode of plan.value.added)
      prompts.log.info(
        `  + ${episode.title}${episode.nickname === undefined ? '' : ` · ${episode.nickname}`} (${episode.releaseDate})`,
      );
    const syncNow = await prompts.confirm({
      message: 'Perform the first sync now?',
      initialValue: true,
    });
    if (prompts.isCancel(syncNow)) {
      prompts.outro(`Configuration written to ${paths.config}.`);
      return;
    }
    if (syncNow) {
      const firstSync = await synchronize(spotify, configured.value);
      if (firstSync.isErr()) fail(firstSync.error, output);
      prompts.log.success(
        `First sync ${firstSync.value.status}: ${firstSync.value.previousCount} → ${firstSync.value.currentCount} episodes (+${firstSync.value.added} / -${firstSync.value.removed}).`,
      );
    }
    prompts.outro(`Configuration written to ${paths.config}.`);
  },
});
