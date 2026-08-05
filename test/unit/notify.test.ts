import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Result, type Result as ResultType } from 'better-result';

import { notifyFromStatus } from '../../src/app/notify';
import type { ConfigV1 } from '../../src/config/schema';
import type { Notification, Notifier } from '../../src/notifications/notifier';
import { NotificationStateStore } from '../../src/operations/notification-state';
import { StatusStore } from '../../src/operations/status-store';
import type { NotificationError } from '../../src/shared/errors';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) => await rm(directory, { recursive: true, force: true })),
  );
});
const config: ConfigV1 = {
  version: 2,
  spotify: { clientId: 'client' },
  playlist: {
    id: '0123456789abcdefghijkl',
    maxItems: 50,
    ordering: {
      tiers: [{ name: 'remainder', tagsAny: [] }],
      sequence: { mode: 'smooth-weighted-fair', direction: 'newest-first' },
      inProgress: 'always',
      maxConsecutiveSameShow: 1,
      minimizeMoves: false,
      preserveInProgressPosition: false,
    },
    allowEmpty: false,
    exclusive: true,
    maxRemovalRatio: 0.8,
    updateDescription: true,
  },
  shows: [
    {
      key: 'show',
      source: '0123456789abcdefghijkl',
      scanLimit: 1,
      allocation: { min: 0, target: 1, max: 1, weight: 1 },
      tags: [],
      eligibility: { includePlayed: false, excludeTitle: [] },
    },
  ],
  notifications: { enabled: true, duplicateSuppression: '24h', authReminderInterval: '72h' },
  web: { enabled: false, idleTimeout: '15m' },
};
class MemoryNotifier implements Notifier {
  readonly notifications: Notification[] = [];
  async send(notification: Notification): Promise<ResultType<void, NotificationError>> {
    this.notifications.push(notification);
    return Result.ok(undefined);
  }
}

test('suppresses duplicate failures and sends a later recovery', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-notify-'));
  directories.push(directory);
  const statusStore = new StatusStore(directory);
  const stateStore = NotificationStateStore.inStateDirectory(directory);
  const notifier = new MemoryNotifier();
  await statusStore.write({
    version: 1,
    status: 'failed',
    message: 'Spotify is unavailable',
    errorTag: 'SpotifyNetworkError',
  });
  expect(
    (
      await notifyFromStatus({
        config,
        statusStore,
        stateStore,
        notifier,
        now: new Date('2026-01-01T00:00:00Z'),
      })
    ).unwrap().status,
  ).toBe('sent');
  expect(
    (
      await notifyFromStatus({
        config,
        statusStore,
        stateStore,
        notifier,
        now: new Date('2026-01-01T01:00:00Z'),
      })
    ).unwrap().status,
  ).toBe('suppressed');
  await statusStore.write({ version: 1, status: 'success', message: 'updated' });
  expect(
    (
      await notifyFromStatus({
        config,
        statusStore,
        stateStore,
        notifier,
        now: new Date('2026-01-02T00:00:00Z'),
      })
    ).unwrap().status,
  ).toBe('sent');
  expect(notifier.notifications.map((notification) => notification.title)).toEqual([
    'Spotauto sync failed',
    'Spotauto recovered',
  ]);
  expect(notifier.notifications[0]).toMatchObject({
    summary: 'Spotify is unavailable',
    facts: expect.arrayContaining([['Occurred at', '2026-01-01T00:00:00.000Z']]),
    action: expect.any(String),
  });
});
