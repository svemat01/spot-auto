import { Result, type Result as ResultType } from 'better-result';

import { NotificationError } from '../shared/errors';
import type { Notification, Notifier } from './notifier';

const COMPONENTS_V2 = 1 << 15;

function accentColor(title: string): number {
  if (title.includes('recovered')) return 0x57f287;
  if (title.includes('warning')) return 0xfee75c;
  return 0xed4245;
}

export function discordComponentsV2Payload(notification: Notification): object {
  const details = notification.facts.map(([label, value]) => `**${label}:** ${value}`).join('\n');
  return {
    flags: COMPONENTS_V2,
    allowed_mentions: { parse: [] },
    components: [
      {
        type: 17,
        accent_color: accentColor(notification.title),
        components: [
          { type: 10, content: `## ${notification.title}` },
          { type: 14, divider: true, spacing: 1 },
          { type: 10, content: notification.summary.slice(0, 2_000) },
          ...(details === '' ? [] : [{ type: 10, content: details.slice(0, 1_500) }]),
          ...(notification.action === undefined
            ? []
            : [{ type: 10, content: `**Next:** ${notification.action}`.slice(0, 500) }]),
        ],
      },
    ],
  };
}

export class DiscordNotifier implements Notifier {
  constructor(
    private readonly webhookUrl: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(notification: Notification): Promise<ResultType<void, NotificationError>> {
    const url = new URL(this.webhookUrl);
    url.searchParams.set('wait', 'true');
    url.searchParams.set('with_components', 'true');
    const response = await Result.tryPromise({
      try: async () =>
        await this.fetcher(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(discordComponentsV2Payload(notification)),
          signal: AbortSignal.timeout(15_000),
        }),
      catch: () => new NotificationError({ message: 'Discord webhook request failed' }),
    });
    if (response.isErr()) return Result.err<void, NotificationError>(response.error);
    return response.value.ok
      ? Result.ok(undefined)
      : Result.err(
          new NotificationError({
            message: `Discord webhook returned HTTP ${response.value.status}`,
          }),
        );
  }
}
