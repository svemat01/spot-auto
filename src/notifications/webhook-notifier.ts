import { Result, type Result as ResultType } from 'better-result';

import { NotificationError } from '../shared/errors';
import type { Notification, Notifier } from './notifier';

export class WebhookNotifier implements Notifier {
  constructor(
    private readonly url: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}
  async send(notification: Notification): Promise<ResultType<void, NotificationError>> {
    const response = await Result.tryPromise({
      try: async () =>
        await this.fetcher(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(notification),
          signal: AbortSignal.timeout(15_000),
        }),
      catch: () => new NotificationError({ message: 'Notification webhook request failed' }),
    });
    if (response.isErr()) return Result.err<void, NotificationError>(response.error);
    return response.value.ok
      ? Result.ok(undefined)
      : Result.err(
          new NotificationError({
            message: `Notification webhook returned HTTP ${response.value.status}`,
          }),
        );
  }
}
