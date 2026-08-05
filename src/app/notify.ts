import { Result, type Result as ResultType } from 'better-result';

import { parseDuration } from '../config/duration';
import type { ConfigV1 } from '../config/schema';
import type { Notifier } from '../notifications/notifier';
import { NotificationStateStore } from '../operations/notification-state';
import type { OperationalStatus, StatusStore } from '../operations/status-store';
import { errorReport } from '../output/error-report';
import type { NotificationError, StatusStoreError } from '../shared/errors';

export type NotifyResult = { status: 'sent' | 'suppressed' | 'nothing-to-send'; message: string };
function failure(status: OperationalStatus): boolean {
  return status.status === 'failed' || status.status === 'auth-required';
}
function fingerprint(status: OperationalStatus): string {
  return `${status.status}:${status.errorTag ?? status.reason ?? status.message}`;
}

export async function notifyFromStatus(input: {
  config: ConfigV1;
  statusStore: StatusStore;
  stateStore: NotificationStateStore;
  notifier: Notifier;
  now?: Date;
}): Promise<ResultType<NotifyResult, NotificationError | StatusStoreError>> {
  const status = await input.statusStore.read();
  if (status.isErr()) return Result.err(status.error);
  const state = await input.stateStore.read();
  if (state.isErr()) return Result.err(state.error);
  const now = input.now ?? new Date();
  if (!failure(status.value)) {
    if (state.value.unresolvedFailure === undefined)
      return Result.ok({
        status: 'nothing-to-send',
        message: 'No unresolved failure notification.',
      });
    const sent = await input.notifier.send({
      title: 'Spotauto recovered',
      summary: 'A later synchronization completed successfully.',
      facts: [['Recovered at', now.toISOString()]],
      fingerprint: `recovery:${state.value.unresolvedFailure}`,
    });
    if (sent.isErr())
      return Result.err<NotifyResult, NotificationError | StatusStoreError>(sent.error);
    const written = await input.stateStore.write({ version: 1, lastSentAt: now.toISOString() });
    return written.isErr()
      ? Result.err(written.error)
      : Result.ok({ status: 'sent', message: 'Recovery notification sent.' });
  }
  const current = fingerprint(status.value);
  const interval = parseDuration(
    status.value.status === 'auth-required'
      ? input.config.notifications.authReminderInterval
      : input.config.notifications.duplicateSuppression,
  ).unwrap();
  const elapsed =
    state.value.lastSentAt === undefined
      ? Infinity
      : now.getTime() - new Date(state.value.lastSentAt).getTime();
  if (state.value.lastFingerprint === current && elapsed < interval)
    return Result.ok({ status: 'suppressed', message: 'Duplicate notification suppressed.' });
  const diagnostic = errorReport({
    _tag: status.value.errorTag ?? 'StatusStoreError',
    message: status.value.message,
  } as never);
  const sent = await input.notifier.send({
    title:
      status.value.status === 'auth-required'
        ? 'Spotauto requires Spotify reauthorization'
        : 'Spotauto sync failed',
    summary: diagnostic.summary,
    facts: [
      ...diagnostic.facts,
      ['Occurred at', now.toISOString()],
      ...(status.value.managementUrl === undefined
        ? []
        : [['Open', status.value.managementUrl] as [string, string]]),
    ],
    action: diagnostic.action,
    fingerprint: current,
  });
  if (sent.isErr())
    return Result.err<NotifyResult, NotificationError | StatusStoreError>(sent.error);
  const written = await input.stateStore.write({
    version: 1,
    lastFingerprint: current,
    lastSentAt: now.toISOString(),
    unresolvedFailure: current,
  });
  return written.isErr()
    ? Result.err(written.error)
    : Result.ok({ status: 'sent', message: 'Failure notification sent.' });
}
