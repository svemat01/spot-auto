import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { version as packageVersion } from '../../package.json';

async function runCli(
  args: readonly string[],
  env: Record<string, string | undefined> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const child = Bun.spawn(['bun', 'run', 'src/cli.ts', ...args], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

async function writeConfig(path: string): Promise<void> {
  await writeFile(
    path,
    `version: 2
spotify:
  clientId: client
playlist:
  id: 0123456789abcdefghijkl
  maxItems: 50
  ordering: {}
shows:
  - key: show
    source: 0123456789abcdefghijkl
    allocation: {}
    eligibility: {}
notifications:
  enabled: false
web:
  enabled: false
`,
  );
}

function stripAnsi(str: string): string {
  // Matches ANSI escape sequences
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1B\[[0-9;]*m/g, '');
}

test('CLI exposes help and version', async () => {
  const help = await runCli(['--help']);
  const commandHelp = await runCli(['sync', '--help']);
  const version = await runCli(['--version']);

  const helpOut = stripAnsi(help.stdout);
  const commandHelpOut = stripAnsi(commandHelp.stdout);
  const versionOut = stripAnsi(version.stdout);

  expect(help.exitCode).toBe(0);
  expect(helpOut).toContain('USAGE spotauto');
  expect(commandHelpOut).toContain('--verbose');
  expect(commandHelpOut).toContain('--quiet');
  expect(commandHelpOut).toContain('--no-color');
  expect(version.exitCode).toBe(0);
  expect(versionOut.trim()).toBe(packageVersion);
});

test('quiet human output suppresses a command error', async () => {
  const result = await runCli([
    'plan',
    '--config',
    '/private/tmp/spotauto-does-not-exist.yaml',
    '--quiet',
    '--no-color',
  ]);
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('');
});

test('CLI emits a stable JSON error and configured exit code', async () => {
  const result = await runCli([
    'plan',
    '--config',
    '/private/tmp/spotauto-does-not-exist.yaml',
    '--json',
  ]);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual({
    version: 1,
    status: 'failed',
    errorTag: 'ConfigNotFoundError',
    message: 'Configuration not found: /private/tmp/spotauto-does-not-exist.yaml',
    error: {
      summary: 'Configuration not found: /private/tmp/spotauto-does-not-exist.yaml',
      facts: [['Searched', '/private/tmp/spotauto-does-not-exist.yaml']],
      action: 'Create a configuration with spotauto init or pass --config with the correct path.',
    },
  });
});

test('noninteractive doctor records missing authorization without opening OAuth', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spotauto-cli-auth-'));
  try {
    const configPath = join(directory, 'config.yaml');
    const stateDir = join(directory, 'state');
    await writeConfig(configPath);
    const result = await runCli(['doctor', '--config', configPath, '--json', '--non-interactive'], {
      SPOTAUTO_STATE_DIR: stateDir,
    });
    expect(result.exitCode).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'failed',
      errorTag: 'AuthRequiredError',
    });
    expect(JSON.parse(await readFile(join(stateDir, 'status.json'), 'utf8'))).toMatchObject({
      status: 'auth-required',
      reason: 'missing-credentials',
    });
    expect(await readFile(join(stateDir, 'auth-required'), 'utf8')).toBe('missing-credentials\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('noninteractive plan and sync persist missing authorization failures', async () => {
  for (const command of ['plan', 'sync'] as const) {
    const directory = await mkdtemp(join(tmpdir(), `spotauto-cli-${command}-`));
    try {
      const configPath = join(directory, 'config.yaml');
      const stateDir = join(directory, 'state');
      await writeConfig(configPath);
      const result = await runCli(
        [command, '--config', configPath, '--json', '--non-interactive'],
        {
          SPOTAUTO_STATE_DIR: stateDir,
          SPOTAUTO_RUNTIME_DIR: join(directory, 'runtime'),
        },
      );
      expect(result.exitCode).toBe(3);
      expect(JSON.parse(result.stdout)).toMatchObject({ errorTag: 'AuthRequiredError' });
      expect(JSON.parse(await readFile(join(stateDir, 'status.json'), 'utf8'))).toMatchObject({
        status: 'auth-required',
        reason: 'missing-credentials',
      });
      expect(await readFile(join(stateDir, 'auth-required'), 'utf8')).toBe('missing-credentials\n');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
