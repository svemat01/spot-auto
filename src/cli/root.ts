import { defineCommand } from 'citty';

import { authCommand } from './commands/auth';
import { doctorCommand } from './commands/doctor';
import { initCommand } from './commands/init';
import { logoutCommand } from './commands/logout';
import { migrateEnvCommand } from './commands/migrate-env';
import { notifyCommand } from './commands/notify';
import { planCommand } from './commands/plan';
import { serveCommand } from './commands/serve';
import { syncCommand } from './commands/sync';
import { version } from './context';

export const rootCommand = defineCommand({
  meta: { name: 'spotauto', version, description: 'Maintain a Spotify podcast playlist.' },
  subCommands: {
    init: initCommand,
    auth: authCommand,
    plan: planCommand,
    sync: syncCommand,
    serve: serveCommand,
    notify: notifyCommand,
    'migrate-env': migrateEnvCommand,
    doctor: doctorCommand,
    logout: logoutCommand,
  },
});
