import { expect, test } from 'bun:test';

const root = new URL('../../', import.meta.url);

async function deploymentFile(path: string): Promise<string> {
  return await Bun.file(new URL(path, root)).text();
}

test('sync and notification units preserve unattended-operation and hardening contracts', async () => {
  const [sync, timer, notify] = await Promise.all([
    deploymentFile('deploy/systemd/spotauto-sync.service'),
    deploymentFile('deploy/systemd/spotauto-sync.timer'),
    deploymentFile('deploy/systemd/spotauto-notify@.service'),
  ]);

  expect(sync).toContain('Type=oneshot');
  expect(sync).toContain('ExecStart=/usr/local/bin/spotauto sync --json --non-interactive');
  expect(sync).toContain('OnFailure=spotauto-notify@%n.service');
  expect(sync).toContain('ConfigurationDirectory=spotauto');
  expect(sync).toContain('StateDirectory=spotauto');
  expect(sync).toContain('RuntimeDirectory=spotauto');
  expect(sync).toContain('NoNewPrivileges=true');
  expect(sync).toContain('ProtectSystem=strict');
  expect(sync).toContain('ProtectHome=true');
  expect(sync).toContain('RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6');

  expect(timer).toContain('OnCalendar=*-*-* 21:00:00');
  expect(timer).toContain('Persistent=true');
  expect(timer).toContain('RandomizedDelaySec=2m');
  expect(timer).toContain('Unit=spotauto-sync.service');

  expect(notify).toContain(
    'ExecStart=/usr/local/bin/spotauto notify --source %i --non-interactive',
  );
  expect(notify).toContain('ConfigurationDirectory=spotauto');
  expect(notify).toContain('StateDirectory=spotauto');
  expect(notify).toContain('ProtectSystem=strict');
});

test('web units retain systemd socket activation through the Unix backend', async () => {
  const [socket, proxy, backend] = await Promise.all([
    deploymentFile('deploy/systemd/spotauto-web.socket'),
    deploymentFile('deploy/systemd/spotauto-web-proxy.service'),
    deploymentFile('deploy/systemd/spotauto-web-backend.service'),
  ]);

  expect(socket).toContain('ListenStream=127.0.0.1:8787');
  expect(socket).toContain('Service=spotauto-web-proxy.service');
  expect(socket).toContain('Accept=no');
  expect(proxy).toContain('Requires=spotauto-web-backend.service');
  expect(proxy).toContain('After=spotauto-web-backend.service');
  expect(proxy).toContain(
    'systemd-socket-proxyd --exit-idle-time=15min unix:/run/spotauto/backend.sock',
  );
  expect(backend).toContain('RuntimeDirectory=spotauto');
  expect(backend).toContain('spotauto serve --unix /run/spotauto/backend.sock --idle-timeout 15m');
  expect(backend).toContain('ProtectSystem=strict');
});

test('live smoke script proves first activation, idle exit, and reactivation', async () => {
  const smoke = await deploymentFile('scripts/systemd-smoke.sh');
  expect(smoke).toContain('systemd-analyze verify');
  expect(smoke).toContain('request_health');
  expect(smoke).toContain('wait_for_idle');
  expect(smoke).toContain('SPOTAUTO_SYSTEMD_SMOKE_IDLE_WAIT_SECONDS');
  expect((smoke.match(/request_health/g) ?? []).length).toBeGreaterThanOrEqual(3);
});
