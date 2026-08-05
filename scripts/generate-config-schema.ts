import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { toJsonSchema } from '@valibot/to-json-schema';

import { configSchema } from '../src/config/schema';

const outputPath = join(import.meta.dir, '../schemas/config.schema.json');
const execFileAsync = promisify(execFile);

const schema = {
  ...toJsonSchema(configSchema),
  $id: 'https://raw.githubusercontent.com/svemat01/spot-auto/main/schemas/config.schema.json',
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(schema, null, 2)}\n`);
await execFileAsync(join(import.meta.dir, '../node_modules/.bin/oxfmt'), [outputPath]);
console.log(`Written ${outputPath}`);
