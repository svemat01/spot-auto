import { expect, test } from 'bun:test';

import { createColorizer, terminalColorsEnabled } from '../../src/output/colors';
import { HumanReporter, JsonReporter, QuietReporter } from '../../src/output/reporter';

test('reporters and colorizer cover every output mode', () => {
  const messages: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.log = (message: unknown) => messages.push(String(message));
  console.warn = (message: unknown) => messages.push(String(message));
  console.error = (message: unknown) => messages.push(String(message));
  try {
    const human = new HumanReporter(false);
    human.info('info');
    human.warn('warn');
    human.success('success');
    human.error('error');
    human.event();

    const json = new JsonReporter();
    json.info();
    json.warn();
    json.success();
    json.error();
    json.event({ version: 1, status: 'event' });

    const quiet = new QuietReporter();
    quiet.info();
    quiet.warn();
    quiet.success();
    quiet.error();
    quiet.event();
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }
  expect(messages.join('\n')).toContain('"status":"event"');
  const colored = createColorizer(true);
  for (const style of [
    'heading',
    'info',
    'success',
    'warn',
    'error',
    'add',
    'remove',
    'keep',
    'exclude',
    'muted',
  ] as const)
    expect(colored('text', style)).toContain('text');
  expect(typeof terminalColorsEnabled()).toBe('boolean');
});
