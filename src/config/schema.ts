import * as v from 'valibot';

const DURATION_DOC =
  'Duration string with a positive integer and unit suffix: s (seconds), m (minutes), h (hours), or d (days). Examples: 15m, 24h, 30d.';

const PLANNING_PIPELINE_DOC =
  'Episodes first pass declarative eligibility rules, then receive per-show allocation slots, and finally enter ordered tiers. Ties are deterministic: configuration order, release date, then URI.';

const duration = v.pipe(
  v.string(),
  v.regex(/^[1-9][0-9]*(s|m|h|d)$/),
  v.description(DURATION_DOC),
  v.examples(['15m', '24h', '72h', '30d']),
);

const allocation = v.pipe(
  v.strictObject({
    min: v.optional(
      v.pipe(
        v.number(),
        v.integer(),
        v.minValue(0),
        v.maxValue(100),
        v.description('Reserved episode slots for this show when eligible episodes are available.'),
        v.examples([1]),
      ),
      0,
    ),
    target: v.optional(
      v.pipe(
        v.number(),
        v.integer(),
        v.minValue(0),
        v.maxValue(100),
        v.description(
          'Soft allocation goal. Sources below target are preferred before sources already at target.',
        ),
        v.examples([5]),
      ),
      5,
    ),
    max: v.optional(
      v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(100),
        v.description('Hard maximum number of eligible episodes retained from this show.'),
        v.examples([10]),
      ),
      10,
    ),
    weight: v.optional(
      v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(100),
        v.description(
          'Relative share used by deterministic smooth weighted fairness after reservations.',
        ),
        v.examples([2]),
      ),
      1,
    ),
  }),
  v.description(
    'Per-show capacity and fairness controls. Runtime validation requires min <= target <= max.',
  ),
  v.examples([{ min: 1, target: 5, max: 10, weight: 2 }]),
);
const eligibility = v.pipe(
  v.strictObject({
    includePlayed: v.optional(
      v.pipe(v.boolean(), v.description('Include episodes Spotify reports as fully played.')),
      false,
    ),
    excludeTitle: v.optional(
      v.pipe(
        v.array(v.pipe(v.string(), v.minLength(1))),
        v.description(
          'Case-insensitive title substrings that exclude an episode, such as trailers.',
        ),
        v.examples([['trailer', 'preview']]),
      ),
      [],
    ),
    maxAge: v.optional(
      v.pipe(
        duration,
        v.description('Exclude episodes older than this duration at planning time.'),
      ),
    ),
  }),
  v.description('Eligibility filters evaluated before allocation and tier sequencing.'),
);
const tier = v.pipe(
  v.strictObject({
    name: v.pipe(
      v.string(),
      v.minLength(1),
      v.description('Stable, human-readable name included in decision traces.'),
      v.examples(['resume']),
    ),
    playback: v.optional(
      v.pipe(
        v.picklist(['in-progress', 'unplayed', 'completed', 'unknown']),
        v.description('Optional playback state required for episodes in this tier.'),
      ),
    ),
    tagsAny: v.optional(
      v.pipe(
        v.array(v.pipe(v.string(), v.minLength(1))),
        v.description(
          'Match a show when it has at least one of these tags; empty matches all shows.',
        ),
        v.examples([['news', 'daily']]),
      ),
      [],
    ),
    limit: v.optional(
      v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(100),
        v.description(
          'Maximum episodes this tier may contribute before later tiers are considered.',
        ),
        v.examples([10]),
      ),
    ),
    perShowLimit: v.optional(
      v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(100),
        v.description(
          'Maximum episodes each matching show may contribute to this tier before its remaining episodes continue to later tiers.',
        ),
        v.examples([1]),
      ),
    ),
  }),
  v.description(
    'Ordered match rule. Earlier tiers take precedence; episodes are assigned to the first matching tier.',
  ),
);
const sequence = v.pipe(
  v.strictObject({
    mode: v.optional(
      v.pipe(
        v.picklist(['smooth-weighted-fair', 'release-date', 'source']),
        v.description(
          'How episodes are sequenced within each tier: balanced interleaving, global release date, or source blocks.',
        ),
        v.examples(['smooth-weighted-fair']),
      ),
      'smooth-weighted-fair',
    ),
    direction: v.optional(
      v.pipe(
        v.picklist(['newest-first', 'oldest-first']),
        v.description('Release-date direction for release-date and source sequencing.'),
        v.examples(['newest-first']),
      ),
      'newest-first',
    ),
  }),
  v.description(
    'Within-tier sequencing rule. Smooth weighted fairness is the recommended default.',
  ),
);
const ordering = v.strictObject({
  tiers: v.optional(
    v.pipe(
      v.array(tier),
      v.minLength(1),
      v.description('Priority-ordered tier rules. An episode enters the first tier it matches.'),
      v.examples([
        [
          { name: 'resume', playback: 'in-progress', tagsAny: [] },
          { name: 'fresh', playback: 'unplayed', tagsAny: [] },
          { name: 'remainder', tagsAny: [] },
        ],
      ]),
    ),
    [
      { name: 'resume', playback: 'in-progress', tagsAny: [] },
      { name: 'fresh', playback: 'unplayed', tagsAny: [] },
      { name: 'remainder', tagsAny: [] },
    ],
  ),
  sequence: v.optional(sequence, { mode: 'smooth-weighted-fair', direction: 'newest-first' }),
  inProgress: v.optional(
    v.pipe(
      v.picklist(['always', 'latest-from-show', 'never']),
      v.description(
        'How in-progress episodes enter in-progress tiers: always prioritize them, prioritize only when they are the newest eligible episode from their show, or never prioritize them.',
      ),
      v.examples(['latest-from-show']),
    ),
    'always',
  ),
  maxConsecutiveSameShow: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(100),
      v.description(
        'Avoid more than this many adjacent episodes from one show when another eligible show exists.',
      ),
      v.examples([1]),
    ),
    1,
  ),
  minimizeMoves: v.optional(
    v.pipe(
      v.boolean(),
      v.description(
        'Preserve the relative order of retained episodes within a tier where possible.',
      ),
    ),
    true,
  ),
  preserveInProgressPosition: v.optional(
    v.pipe(
      v.boolean(),
      v.description(
        'Preserve the current relative positions of retained in-progress episodes within a tier.',
      ),
    ),
    true,
  ),
});

const spotifyIdOrUri = v.pipe(
  v.string(),
  v.minLength(1),
  v.description(
    'Spotify identifier. Accepts a raw 22-character ID, a spotify:show: or spotify:playlist: URI, or an open.spotify.com URL.',
  ),
);

export const configSchema = v.pipe(
  v.strictObject({
    version: v.pipe(
      v.literal(2),
      v.description(
        'Configuration format version. Spotauto accepts declarative policy version 2 only.',
      ),
    ),
    spotify: v.pipe(
      v.strictObject({
        clientId: v.pipe(
          v.string(),
          v.minLength(1),
          v.description(
            'Spotify application client ID from the Spotify Developer Dashboard. Used for OAuth and API calls. Pair with spotauto auth; tokens live in the credential store, not in this file.',
          ),
          v.examples(['your-spotify-client-id']),
        ),
        market: v.optional(
          v.pipe(
            v.string(),
            v.regex(/^[A-Za-z]{2}$/),
            v.description(
              'Optional ISO 3166-1 alpha-2 market code passed to Spotify when fetching show episodes (e.g. availability and metadata). Omit to use Spotify account defaults.',
            ),
            v.examples(['SE', 'US']),
          ),
        ),
      }),
      v.description(
        'Spotify API client settings. Does not contain secrets; authorization is stored separately.',
      ),
    ),
    playlist: v.pipe(
      v.strictObject({
        id: v.pipe(
          spotifyIdOrUri,
          v.description(
            'Playlist Spotauto fully manages. Sync replaces the entire track list with the planned episode set. Accepts playlist ID, URI, or URL.',
          ),
          v.examples(['https://open.spotify.com/playlist/0123456789abcdefghijkl']),
        ),
        maxItems: v.pipe(
          v.number(),
          v.integer(),
          v.minValue(1),
          v.maxValue(100),
          v.description(
            'Maximum episodes in the managed playlist after ordering. Spotify playlist replacement is capped at 100 items. Episodes beyond this limit are dropped from the tail of the ordered list.',
          ),
          v.examples([50]),
        ),
        allowEmpty: v.optional(
          v.pipe(
            v.boolean(),
            v.description(
              'When false, sync refuses to run if planning yields zero episodes (safety check). Set true only if an empty managed playlist is acceptable.',
            ),
          ),
          false,
        ),
        exclusive: v.optional(
          v.pipe(
            v.boolean(),
            v.description(
              'Must be true. Spotauto replaces the entire playlist contents on sync; any episode not in the plan is removed. Non-exclusive playlists are rejected by safety checks.',
            ),
          ),
          true,
        ),
        maxRemovalRatio: v.optional(
          v.pipe(
            v.number(),
            v.minValue(0),
            v.maxValue(1),
            v.description(
              'Safety threshold for playlists with at least 5 items: sync aborts when removed occurrences divided by the complete current playlist length exceeds this ratio. This is removal protection, not only shrink protection.',
            ),
            v.examples([0.8]),
          ),
          0.8,
        ),
        maxChurnRatio: v.optional(
          v.pipe(
            v.number(),
            v.minValue(0),
            v.maxValue(2),
            v.description(
              'Optional maximum total playlist churn: additions plus removals divided by the larger of current and desired lengths. Unlike maxRemovalRatio, this also limits wholesale replacement with same-size output.',
            ),
          ),
        ),
        minRetainedItems: v.optional(
          v.pipe(
            v.number(),
            v.integer(),
            v.minValue(0),
            v.description(
              'Optional minimum number of existing playlist occurrences that must remain.',
            ),
          ),
        ),
        maxUnknownRemovals: v.optional(
          v.pipe(
            v.number(),
            v.integer(),
            v.minValue(0),
            v.description(
              'Maximum removable non-episode, unavailable, or unsupported playlist occurrences. Defaults to zero for conservative complete-sequence safety.',
            ),
          ),
        ),
        updateDescription: v.optional(
          v.pipe(
            v.boolean(),
            v.description(
              'When true, write Spotauto’s managed-playlist summary (episode count, show count, and sync date) after a successful content change or when replacing an older description.',
            ),
          ),
          true,
        ),
        ordering: v.optional(
          v.pipe(
            ordering,
            v.description(
              'Optional tiered sequencing policy. Defaults to resume-first, smooth weighted newest-first fairness, no adjacent shows when alternatives exist, and stable retained ordering.',
            ),
          ),
          {
            tiers: [
              { name: 'resume', playback: 'in-progress', tagsAny: [] },
              { name: 'fresh', playback: 'unplayed', tagsAny: [] },
              { name: 'remainder', tagsAny: [] },
            ],
            sequence: { mode: 'smooth-weighted-fair', direction: 'newest-first' },
            inProgress: 'always',
            maxConsecutiveSameShow: 1,
            minimizeMoves: true,
            preserveInProgressPosition: true,
          },
        ),
      }),
      v.description(
        'Managed playlist behavior. plan shows the computed order without writing; sync applies it after safety validation.',
      ),
    ),
    shows: v.pipe(
      v.array(
        v.pipe(
          v.strictObject({
            key: v.optional(
              v.pipe(
                v.string(),
                v.minLength(1),
                v.description('Optional short identifier used in reports when no nickname is set.'),
                v.examples(['tech-talk']),
              ),
            ),
            source: v.pipe(
              spotifyIdOrUri,
              v.description('Podcast show to source episodes from.'),
              v.examples(['https://open.spotify.com/show/0123456789abcdefghijkl']),
            ),
            nickname: v.optional(
              v.pipe(
                v.string(),
                v.minLength(1),
                v.description(
                  'Short display name for this show in CLI output and logs. Does not affect Spotify API calls.',
                ),
                v.examples(['Tech Talk', 'Daily News']),
              ),
            ),
            scanLimit: v.optional(
              v.pipe(
                v.number(),
                v.integer(),
                v.minValue(1),
                v.maxValue(200),
                v.description(
                  'Hard limit on recent episodes fetched from Spotify per show (paginated, up to 50 per request). Episodes beyond this window are never seen by the planner. If Spotify has more episodes than scanLimit, plan emits a scan-limit warning for that show index.',
                ),
                v.examples([50]),
              ),
              50,
            ),
            allocation: v.optional(
              v.pipe(
                allocation,
                v.description(
                  'Optional per-show capacity and fairness controls. Defaults to min 0, target 5, max 10, weight 1.',
                ),
              ),
              { min: 0, target: 5, max: 10, weight: 1 },
            ),
            tags: v.optional(
              v.pipe(
                v.array(v.pipe(v.string(), v.minLength(1))),
                v.description(
                  'Labels used to select shows into ordering tiers; they do not affect Spotify API requests.',
                ),
                v.examples([['news', 'daily']]),
              ),
              [],
            ),
            eligibility: v.optional(
              v.pipe(
                eligibility,
                v.description(
                  'Optional playback, title, and age filters. Defaults to excluding completed episodes and otherwise accepting available episodes.',
                ),
              ),
              { includePlayed: false, excludeTitle: [] },
            ),
          }),
          v.description(PLANNING_PIPELINE_DOC),
        ),
      ),
      v.minLength(1),
      v.description(
        'Podcast shows that feed the managed playlist. Configuration order provides deterministic source tie-breaking. At least one entry is required.',
      ),
    ),
    notifications: v.optional(
      v.pipe(
        v.strictObject({
          enabled: v.optional(
            v.pipe(
              v.boolean(),
              v.description(
                'When true, spotauto notify can send Discord notifications for sync failures, auth-required state, and recovery after failures.',
              ),
            ),
            false,
          ),
          webhookCredential: v.optional(
            v.pipe(
              v.string(),
              v.description(
                'Name of a credential store entry holding a Discord incoming-webhook URL. Resolved from SPOTAUTO_CREDENTIAL_<NAME>, systemd credentials directory, or SPOTAUTO_NOTIFICATION_WEBHOOK for the default webhook. Never put URLs in YAML.',
              ),
              v.examples(['notification-webhook']),
            ),
          ),
          duplicateSuppression: v.optional(
            v.pipe(
              duration,
              v.description(
                'For repeated sync failures with the same fingerprint, minimum time before another webhook is sent. Recovery notifications are not subject to this interval.',
              ),
            ),
            '24h',
          ),
          authReminderInterval: v.optional(
            v.pipe(
              duration,
              v.description(
                'When operational status is auth-required, minimum interval between reauthorization reminder webhooks (uses duplicateSuppression timing logic with this duration instead).',
              ),
            ),
            '72h',
          ),
        }),
        v.description(
          'Discord notification settings for spotauto notify (often triggered by systemd after sync). Messages use Discord Components V2 and require enabled: true plus an incoming-webhook credential.',
        ),
      ),
      { enabled: false, duplicateSuppression: '24h', authReminderInterval: '72h' },
    ),
    web: v.optional(
      v.pipe(
        v.strictObject({
          enabled: v.optional(
            v.pipe(
              v.boolean(),
              v.description(
                'When true, spotauto serve exposes the management web UI and API. Requires externalUrl and managementTokenCredential when serving behind a reverse proxy.',
              ),
            ),
            false,
          ),
          externalUrl: v.optional(
            v.pipe(
              v.string(),
              v.url(),
              v.description(
                'Public HTTPS URL where users open the management UI (e.g. Tailscale or reverse-proxy URL). Used in notification links and UI configuration; must match how clients reach the server.',
              ),
              v.examples(['https://spotauto.example.ts.net']),
            ),
          ),
          idleTimeout: v.optional(
            v.pipe(
              duration,
              v.description(
                'Close idle management UI browser sessions after this duration of inactivity.',
              ),
            ),
            '15m',
          ),
          managementTokenCredential: v.optional(
            v.pipe(
              v.string(),
              v.description(
                'Credential store entry name for the management API bearer token. Clients must present this token. Resolved like other named credentials; SPOTAUTO_MANAGEMENT_TOKEN is a legacy env fallback. Never put the token in YAML.',
              ),
              v.examples(['management-token']),
            ),
          ),
        }),
        v.description('Hosted management UI settings for spotauto serve and auth --hosted flows.'),
      ),
      { enabled: false, idleTimeout: '15m' },
    ),
  }),
  v.metadata({
    title: 'Spotauto configuration',
    description:
      'YAML configuration for Spotauto version 2. Describes playlist sourcing, declarative policy, safety limits, and optional notification/web integration. Secrets (OAuth tokens, webhook URLs, management tokens) belong in the credential store or environment variables, never in this file.',
  }),
);

export type ConfigV2 = v.InferOutput<typeof configSchema>;
export type Config = ConfigV2;
/** @deprecated Use Config. This is a TypeScript name migration only; v1 input is rejected. */
export type ConfigV1 = Config;
