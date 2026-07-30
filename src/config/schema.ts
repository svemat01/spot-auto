import * as v from 'valibot';

const duration = v.pipe(v.string(), v.regex(/^[1-9][0-9]*(s|m|h|d)$/));
const priority = v.picklist(['low', 'normal', 'high']);
const strategy = v.picklist([
  'grouped',
  'chronological',
  'oldest-first',
  'round-robin',
  'in-progress-first',
]);

export const configSchema = v.strictObject({
  version: v.literal(1),
  spotify: v.strictObject({
    clientId: v.pipe(v.string(), v.minLength(1)),
    market: v.optional(v.pipe(v.string(), v.regex(/^[A-Za-z]{2}$/))),
  }),
  playlist: v.strictObject({
    id: v.pipe(v.string(), v.minLength(1)),
    strategy,
    maxItems: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
    skipFullyPlayed: v.optional(v.boolean(), true),
    inProgressFirst: v.optional(v.boolean(), true),
    allowEmpty: v.optional(v.boolean(), false),
    exclusive: v.optional(v.boolean(), true),
    maxRemovalRatio: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1)), 0.8),
    updateDescription: v.optional(v.boolean(), true),
  }),
  shows: v.pipe(
    v.array(
      v.strictObject({
        source: v.pipe(v.string(), v.minLength(1)),
        take: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
        scanLimit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200)), 50),
        priority: v.optional(priority, 'normal'),
        excludeTitle: v.optional(v.array(v.pipe(v.string(), v.minLength(1))), []),
        maxAge: v.optional(duration),
        includePlayed: v.optional(v.boolean(), false),
      }),
    ),
    v.minLength(1),
  ),
  notifications: v.optional(
    v.strictObject({
      enabled: v.optional(v.boolean(), false),
      webhookCredential: v.optional(v.string()),
      duplicateSuppression: v.optional(duration, '24h'),
      authReminderInterval: v.optional(duration, '72h'),
    }),
    { enabled: false, duplicateSuppression: '24h', authReminderInterval: '72h' },
  ),
  web: v.optional(
    v.strictObject({
      enabled: v.optional(v.boolean(), false),
      externalUrl: v.optional(v.pipe(v.string(), v.url())),
      idleTimeout: v.optional(duration, '15m'),
      managementTokenCredential: v.optional(v.string()),
    }),
    { enabled: false, idleTimeout: '15m' },
  ),
});

export type ConfigV1 = v.InferOutput<typeof configSchema>;
