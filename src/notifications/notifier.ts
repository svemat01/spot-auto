import type { Result } from 'better-result';

import type { NotificationError } from '../shared/errors';

export type Notification = {
  title: string;
  summary: string;
  facts: readonly [string, string][];
  action?: string;
  fingerprint: string;
};
export interface Notifier {
  send(notification: Notification): Promise<Result<void, NotificationError>>;
}
