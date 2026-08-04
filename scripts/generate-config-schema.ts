import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { toJsonSchema } from '@valibot/to-json-schema';

import { configSchema } from '../src/config/schema';

const outputPath = join(import.meta.dir, '../schemas/config.schema.json');

const schema = {
  ...toJsonSchema(configSchema),
  $id: 'https://raw.githubusercontent.com/svemat01/spot-auto/main/schemas/config.schema.json',
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(schema, null, 2)}\n`);
console.log(`Written ${outputPath}`);
