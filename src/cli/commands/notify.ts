import { defineCommand } from 'citty';

import { notifyFromStatus } from '../../app/notify';
import { DiscordNotifier } from '../../notifications/discord-notifier';
import { NotificationStateStore } from '../../operations/notification-state';
import { StatusStore } from '../../operations/status-store';
import { common, fail, loadApp, reporter, reportVerbose } from '../context';

export const notifyCommand = defineCommand({
  meta: { name: 'notify', description: 'Send a deduplicated notification for the latest run.' },
  args: {
    ...common,
    source: { type: 'string' as const, description: 'Failed service or trigger source' },
  },
  async run({ args }) {
    const output = reporter(args.json, args.quiet, args['no-color'] === true);
    const loadedResult = await loadApp(args.config);
    if (loadedResult.isErr()) fail(loadedResult.error, output);
    const loaded = loadedResult.value;
    reportVerbose(args.verbose, output, `Using configuration path: ${loaded.paths.config}`);
    if (!loaded.config.notifications.enabled) {
      output.info('Notifications are disabled.');
      output.event({
        version: 1,
        status: 'nothing-to-send',
        message: 'Notifications are disabled.',
      });
      return;
    }
    const webhook = loaded.config.notifications.webhook;
    if (webhook === undefined || webhook === '') {
      output.error('Notifications are enabled but notifications.webhook is not configured.');
      process.exitCode = 1;
      return;
    }
    const result = await notifyFromStatus({
      config: loaded.config,
      statusStore: new StatusStore(loaded.paths.stateDir),
      stateStore: NotificationStateStore.inStateDirectory(loaded.paths.stateDir),
      notifier: new DiscordNotifier(webhook),
    });
    if (result.isErr()) fail(result.error, output);
    if (!args.json) {
      if (result.value.status === 'sent') output.success(result.value.message);
      else output.info(result.value.message);
    }
    output.event({
      version: 1,
      ...result.value,
      ...(args.source === undefined ? {} : { source: args.source }),
    });
  },
});
