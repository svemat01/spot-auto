import type { Result as ResultType } from 'better-result';

import type { OperationalStatus, StatusStore } from '../operations/status-store';
import type { PlaylistPlan } from '../playlist/types';
import type { AppError } from '../shared/errors';

export type ManagementAuthStatus = {
  state: 'authorized' | 'auth-required';
  spotifyUserId?: string;
  refreshTokenExpiresAt?: string;
  grantedScopes: readonly string[];
  requiredScopes: readonly string[];
};

type Operations = {
  auth?: {
    start: () => Promise<ResultType<{ authorizationUrl: string }, AppError>>;
    complete: (input: {
      code: string | null;
      error: string | null;
      state: string | null;
    }) => Promise<ResultType<unknown, AppError>>;
  };
  doctor: () => Promise<
    ResultType<{ checks: readonly { status: string; message: string }[] }, AppError>
  >;
  plan: () => Promise<ResultType<PlaylistPlan, AppError>>;
  sync: () => Promise<ResultType<{ status: string; added: number; removed: number }, AppError>>;
};
export type ManagementServerInput = {
  statusStore: StatusStore;
  operations: Operations;
  managementToken?: string;
  secureCookies: boolean;
  authStatus?: () => Promise<ResultType<ManagementAuthStatus, AppError>>;
  hasActiveOAuth?: () => boolean;
};

function html(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Spotauto</title><style>body{background:#101816;color:#e8f0ec;font:16px Georgia,serif;margin:0 auto;max-width:760px;padding:3rem}h1{color:#b8e986}section{border-top:1px solid #506058;padding:1rem 0}button{background:#b8e986;border:0;padding:.55rem .8rem;font:inherit}code{color:#b8e986}small{color:#aab8af}</style><body>${body}</body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } },
  );
}
function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;',
    };
    return entities[character] ?? character;
  });
}
function statusView(status: OperationalStatus): string {
  return `<h1>Spotauto</h1><p><strong>${escapeHtml(status.status)}</strong> — ${escapeHtml(status.message)}</p><section><dl><dt>Last completion</dt><dd>${escapeHtml(status.completedAt ?? 'never')}</dd><dt>Playlist items</dt><dd>${status.currentCount ?? 'unknown'}</dd><dt>Last change</dt><dd>${status.added ?? 0} added, ${status.removed ?? 0} removed, ${status.retained ?? 0} retained</dd></dl></section>`;
}
function authView(status: ManagementAuthStatus): string {
  const expires = status.refreshTokenExpiresAt ?? 'not supplied by Spotify';
  const user = status.spotifyUserId ?? 'not yet verified';
  return `<section><h2>Spotify authorization</h2><p><strong>${escapeHtml(status.state)}</strong> — ${escapeHtml(user)}</p><dl><dt>Refresh-token expiry</dt><dd>${escapeHtml(expires)}</dd><dt>Required scopes</dt><dd>${escapeHtml(status.requiredScopes.join(', '))}</dd><dt>Granted scopes</dt><dd>${escapeHtml(status.grantedScopes.join(', ') || 'none')}</dd></dl></section>`;
}
function doctorView(checks: readonly { status: string; message: string }[]): string {
  return `<h1>Doctor</h1><ul>${checks
    .map(
      (check) =>
        `<li><strong>${escapeHtml(check.status)}</strong> — ${escapeHtml(check.message)}</li>`,
    )
    .join('')}</ul><p><a href="/">Back</a></p>`;
}
function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url');
}
function cookie(request: Request, name: string): string | undefined {
  return request.headers
    .get('cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

export function createManagementHandler(
  input: ManagementServerInput,
): (request: Request) => Promise<Response> {
  const sessions = new Map<string, string>();
  const cookieFlags = `HttpOnly; SameSite=Strict; Path=/${input.secureCookies ? '; Secure' : ''}`;
  const protectedRoute = async (
    request: Request,
  ): Promise<{ csrf: string; setCookie?: string } | Response> => {
    if (input.managementToken === undefined) {
      const csrf = cookie(request, 'spotauto-csrf');
      if (csrf !== undefined) return { csrf };
      const generatedCsrf = randomToken();
      return {
        csrf: generatedCsrf,
        setCookie: `spotauto-csrf=${generatedCsrf}; ${cookieFlags}`,
      };
    }
    const session = cookie(request, 'spotauto-session');
    const csrf = session === undefined ? undefined : sessions.get(session);
    return csrf === undefined
      ? html(
          '<h1>Spotauto</h1><form method="post" action="/session"><label>Management token <input type="password" name="token"></label><button>Sign in</button></form>',
          401,
        )
      : { csrf };
  };
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ version: 1, status: 'ok' });
    if (url.pathname === '/auth/callback' && request.method === 'GET') {
      if (input.operations.auth === undefined)
        return html('<p>Hosted authorization is unavailable.</p>', 404);
      const completed = await input.operations.auth.complete({
        code: url.searchParams.get('code'),
        error: url.searchParams.get('error'),
        state: url.searchParams.get('state'),
      });
      return completed.isErr()
        ? html(`<h1>Authorization failed</h1><p>${escapeHtml(completed.error.message)}</p>`, 400)
        : html('<h1>Spotify authorization complete</h1><p>You can close this window.</p>');
    }
    if (url.pathname === '/session' && request.method === 'POST') {
      const form = await request.formData();
      if (typeof form.get('token') !== 'string' || form.get('token') !== input.managementToken)
        return html('<p>Invalid management token.</p>', 403);
      const session = randomToken();
      const csrf = randomToken();
      sessions.set(session, csrf);
      return new Response(null, {
        status: 303,
        headers: {
          location: '/',
          'set-cookie': `spotauto-session=${session}; ${cookieFlags}, spotauto-csrf=${csrf}; ${cookieFlags}`,
        },
      });
    }
    const access = await protectedRoute(request);
    if (access instanceof Response) return access;
    if (url.pathname === '/' && request.method === 'GET') {
      const status = await input.statusStore.read();
      if (status.isErr()) return html('<p>Unable to read operational status.</p>', 500);
      const auth = input.authStatus === undefined ? undefined : await input.authStatus();
      const authSection =
        auth === undefined
          ? ''
          : auth.isErr()
            ? '<section><h2>Spotify authorization</h2><p>Authorization status is unavailable.</p></section>'
            : authView(auth.value);
      return html(
        `${statusView(status.value)}${authSection}<section>${input.operations.auth === undefined ? '' : `<form method="post" action="/auth/start"><input type="hidden" name="csrf" value="${access.csrf}"><button>Renew Spotify authorization</button></form>`}<form method="post" action="/doctor"><input type="hidden" name="csrf" value="${access.csrf}"><button>Run doctor</button></form><form method="post" action="/plan"><input type="hidden" name="csrf" value="${access.csrf}"><button>Preview sync</button></form><form method="post" action="/sync"><input type="hidden" name="csrf" value="${access.csrf}"><button>Run sync</button></form></section>`,
        200,
        access.setCookie === undefined ? {} : { 'set-cookie': access.setCookie },
      );
    }
    if (url.pathname === '/api/status' && request.method === 'GET') {
      const status = await input.statusStore.read();
      return status.isErr()
        ? Response.json({ version: 1, status: 'error' }, { status: 500 })
        : Response.json(status.value);
    }
    if (url.pathname === '/runs/latest' && request.method === 'GET') {
      const status = await input.statusStore.read();
      return status.isErr()
        ? html('<p>Unable to read the latest run.</p>', 500)
        : html(`${statusView(status.value)}<p><a href="/">Back</a></p>`);
    }
    if (
      (url.pathname === '/auth/start' ||
        url.pathname === '/doctor' ||
        url.pathname === '/plan' ||
        url.pathname === '/sync') &&
      request.method === 'POST'
    ) {
      const form = await request.formData();
      if (form.get('csrf') !== access.csrf) return html('<p>Invalid CSRF token.</p>', 403);
      if (url.pathname === '/auth/start') {
        if (input.operations.auth === undefined)
          return html('<p>Hosted authorization is unavailable.</p>', 404);
        const started = await input.operations.auth.start();
        return started.isErr()
          ? html(`<p>${escapeHtml(started.error.message)}</p>`, 429)
          : new Response(null, {
              status: 303,
              headers: { location: started.value.authorizationUrl },
            });
      }
      if (url.pathname === '/doctor') {
        const result = await input.operations.doctor();
        return result.isErr()
          ? html(`<p>${escapeHtml(result.error.message)}</p>`, 500)
          : html(doctorView(result.value.checks));
      }
      if (url.pathname === '/plan') {
        const result = await input.operations.plan();
        return result.isErr()
          ? html(`<p>${escapeHtml(result.error.message)}</p>`, 500)
          : html(
              `<p>Plan: ${result.value.desired.length} desired episodes.</p><p><a href="/">Back</a></p>`,
            );
      }
      const result = await input.operations.sync();
      return result.isErr()
        ? html(`<p>${escapeHtml(result.error.message)}</p>`, 500)
        : html(
            `<p>Sync ${result.value.status}: ${result.value.added} added, ${result.value.removed} removed.</p><p><a href="/">Back</a></p>`,
          );
    }
    return html('<p>Not found.</p>', 404);
  };
}
