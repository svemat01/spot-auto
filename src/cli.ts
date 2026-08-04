#!/usr/bin/env bun
import { runCommand, showUsage } from 'citty';

import { isAppError, version } from './cli/context';
import { rootCommand } from './cli/root';
import { exitCodeFor } from './shared/errors';

const rawArgs = process.argv.slice(2);
if (rawArgs.length === 1 && (rawArgs[0] === '--version' || rawArgs[0] === '-v')) {
  console.log(version);
  // if --help or -h is used, or no arguments are provided, show usage
} else if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs.length === 0) {
  const commandName = rawArgs.find((argument) => !argument.startsWith('-'));
  const subCommands = rootCommand.subCommands as Record<string, typeof rootCommand> | undefined;
  const command = commandName === undefined ? undefined : subCommands?.[commandName];
  await showUsage(command ?? rootCommand, command === undefined ? undefined : rootCommand);
} else {
  try {
    await runCommand(rootCommand, { rawArgs });
  } catch (error) {
    if (isAppError(error)) process.exitCode = exitCodeFor(error);
    else {
      console.error(error);
      process.exitCode = 2;
    }
  }
}
