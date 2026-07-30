import type { Result } from 'better-result';

import type { NotificationError } from '../shared/errors';

export type Notification = { title: string; message: string; fingerprint: string };
export interface Notifier {
  send(notification: Notification): Promise<Result<void, NotificationError>>;
}
