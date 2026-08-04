import * as v from 'valibot';

const DURATION_DOC =
  'Duration string with a positive integer and unit suffix: s (seconds), m (minutes), h (hours), or d (days). Examples: 15m, 24h, 30d.';

const STRATEGY_DOC = `Playlist ordering strategy. Applied after per-show selection (take, filters) and before the inProgressFirst reorder and maxItems cap.

round-robin (default): Interleaves episodes across shows in config order. Each round visits every show that still has episodes. Per round, low and normal priority shows contribute one episode; high priority contributes two. Within each show, newest qualifying episodes are consumed first. Good for balancing multiple podcasts in one playlist.

grouped: Clusters episodes by show in config order. All episodes from show 1 appear before show 2, and so on. Within each show, newest episodes are first. Good when you want clear show blocks rather than mixing.

chronological: Sorts every selected episode by release date across all shows, newest first. Ignores which show an episode came from.

oldest-first: Sorts every selected episode by release date, oldest first. Useful for listening queues that advance from the back catalog.

in-progress-first: Sorts episodes with resumed Spotify playback (position > 0, not fully played) ahead of others, then newest release date within each group. This is a strategy mode, not the same as playlist.inProgressFirst (which reorders after strategy runs).`;

const PRIORITY_DOC = `Show weight for round-robin interleaving only. low and normal: one episode slot per round before moving to the next show. high: two slots per round, so high-priority shows appear more often when maxItems trims the list. Does not change take, scanLimit, or per-show filtering.`;

const PLANNING_PIPELINE_DOC =
  'Per show: fetch up to scanLimit recent episodes from Spotify, apply filters (played state, title, age, duplicates), keep up to take qualifiers (newest first). Then apply playlist strategy, optional inProgressFirst reorder, and maxItems truncation.';

const duration = v.pipe(
  v.string(),
  v.regex(/^[1-9][0-9]*(s|m|h|d)$/),
  v.description(DURATION_DOC),
  v.examples(['15m', '24h', '72h', '30d']),
);

const priority = v.pipe(
  v.picklist(['low', 'normal', 'high']),
  v.description(PRIORITY_DOC),
  v.examples(['normal']),
);

const strategy = v.pipe(
  v.picklist(['grouped', 'chronological', 'oldest-first', 'round-robin', 'in-progress-first']),
  v.description(STRATEGY_DOC),
  v.examples(['round-robin']),
);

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
      v.literal(1),
      v.description(
        'Configuration format version. Spotauto v0.1 only accepts version 1. Future versions may require migration.',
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
        strategy,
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
        skipFullyPlayed: v.optional(
          v.pipe(
            v.boolean(),
            v.description(
              'When true, episodes Spotify reports as fully played are excluded unless a show sets includePlayed: true. Playback state comes from Spotify resume-point data during planning.',
            ),
          ),
          true,
        ),
        inProgressFirst: v.optional(
          v.pipe(
            v.boolean(),
            v.description(
              'When true, after strategy ordering, all resumed episodes (playback position > 0, not fully played) move to the front while preserving relative order within the in-progress and non-in-progress groups. Runs before maxItems truncation. Independent of the in-progress-first strategy value.',
            ),
          ),
          true,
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
              'Must be true in v1. Spotauto replaces the entire playlist contents on sync; any episode not in the plan is removed. Non-exclusive playlists are rejected by safety checks.',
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
              'When true and sync applies a playlist change, set the managed playlist description to the Spotauto managed description string.',
            ),
          ),
          true,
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
            take: v.pipe(
              v.number(),
              v.integer(),
              v.minValue(1),
              v.maxValue(100),
              v.description(
                'Maximum qualifying episodes retained from this show after filters. Candidates are considered newest-first; once take is reached, additional matches are recorded as outside-retention exclusions in plan output.',
              ),
              v.examples([5]),
            ),
            scanLimit: v.optional(
              v.pipe(
                v.number(),
                v.integer(),
                v.minValue(1),
                v.maxValue(200),
                v.description(
                  'Hard limit on recent episodes fetched from Spotify per show (paginated, up to 50 per request). Must be >= take. Episodes beyond this window are never seen by the planner. If Spotify has more episodes than scanLimit, plan emits a scan-limit warning for that show index.',
                ),
                v.examples([50]),
              ),
              50,
            ),
            priority: v.optional(priority, 'normal'),
            excludeTitle: v.optional(
              v.pipe(
                v.array(v.pipe(v.string(), v.minLength(1))),
                v.description(
                  'Substring filters on episode titles (case-insensitive). If any term appears in the title, the episode is excluded with reason title-filter. Common use: trailer, preview, advert.',
                ),
                v.examples([['trailer', 'preview']]),
              ),
              [],
            ),
            maxAge: v.optional(
              v.pipe(
                duration,
                v.description(
                  'Exclude episodes whose release date is older than this duration relative to sync time. Omit for no age limit.',
                ),
                v.examples(['30d']),
              ),
            ),
            includePlayed: v.optional(
              v.pipe(
                v.boolean(),
                v.description(
                  'Per-show override: when true, fully played episodes from this show are eligible even if playlist.skipFullyPlayed is true.',
                ),
              ),
              false,
            ),
          }),
          v.description(PLANNING_PIPELINE_DOC),
        ),
      ),
      v.minLength(1),
      v.description(
        'Podcast shows that feed the managed playlist. Order matters for grouped and round-robin strategies. At least one entry is required.',
      ),
    ),
    notifications: v.optional(
      v.pipe(
        v.strictObject({
          enabled: v.optional(
            v.pipe(
              v.boolean(),
              v.description(
                'When true, spotauto notify can send webhook notifications for sync failures, auth-required state, and recovery after failures.',
              ),
            ),
            false,
          ),
          webhookCredential: v.optional(
            v.pipe(
              v.string(),
              v.description(
                'Name of a credential store entry holding the notification webhook URL. Resolved from SPOTAUTO_CREDENTIAL_<NAME>, systemd credentials directory, or SPOTAUTO_NOTIFICATION_WEBHOOK for the default webhook. Never put URLs in YAML.',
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
          'Webhook notification settings for spotauto notify (often triggered by systemd after sync). Requires enabled: true and a provisioned webhook credential.',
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
      'YAML configuration for Spotauto version 1. Describes playlist sourcing, ordering, safety limits, and optional notification/web integration. Secrets (OAuth tokens, webhook URLs, management tokens) belong in the credential store or environment variables, never in this file.',
  }),
);

export type ConfigV1 = v.InferOutput<typeof configSchema>;
