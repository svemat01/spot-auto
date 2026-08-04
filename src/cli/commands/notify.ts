import { defineCommand } from 'citty';

import { notifyFromStatus } from '../../app/notify';
import { WebhookNotifier } from '../../notifications/webhook-notifier';
import { NotificationStateStore } from '../../operations/notification-state';
import { StatusStore } from '../../operations/status-store';
import { readCredentialValue } from '../../shared/credential-value';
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
    const configuredWebhook = loaded.config.notifications.webhookCredential;
    let configuredWebhookValue: string | null = null;
    if (configuredWebhook !== undefined) {
      const credential = await readCredentialValue(configuredWebhook);
      if (credential.isErr()) fail(credential.error, output);
      configuredWebhookValue = credential.value;
    }
    const webhook = configuredWebhookValue ?? process.env['SPOTAUTO_NOTIFICATION_WEBHOOK'];
    if (webhook === undefined || webhook === '') {
      output.error('Notifications are enabled but SPOTAUTO_NOTIFICATION_WEBHOOK is not set.');
      process.exitCode = 1;
      return;
    }
    const result = await notifyFromStatus({
      config: loaded.config,
      statusStore: new StatusStore(loaded.paths.stateDir),
      stateStore: NotificationStateStore.inStateDirectory(loaded.paths.stateDir),
      notifier: new WebhookNotifier(webhook),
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
