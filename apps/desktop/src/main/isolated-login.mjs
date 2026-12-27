/**
 * Изолированное окно входа (P-002.1) на базе временной partition Electron.
 * - Не использует постоянный профиль и не читает сторонние браузеры/диски.
 * - При закрытии окна очищает cookie/storage временной сессии.
 */

const LOGIN_URL = 'https://www.perplexity.ai/';

/**
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isAllowedLoginNavigation(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

const SESSION_COOKIE_NAMES = [
  '__Secure-next-auth.session-token',
  'next-auth.session-token',
  '__Secure-authjs.session-token',
  'authjs.session-token'
];

/**
 * Извлекает сессионную cookie (включая чанкованный вариант NextAuth/Auth.js `.0`, `.1`...).
 * @param {Electron.Cookie[]} allCookies
 * @returns {{ sessionToken: string, csrfToken: string, fullCookies?: string } | null}
 */
export function extractPerplexitySessionFromCookies(allCookies) {
  const pplxCookies = allCookies.filter((c) => typeof c.domain === 'string' && c.domain.includes('perplexity.ai'));
  if (pplxCookies.length === 0) return null;

  let sessionToken = '';
  for (const name of SESSION_COOKIE_NAMES) {
    const exact = pplxCookies.find((c) => c.name === name && c.value)?.value;
    if (exact) {
      sessionToken = exact;
      break;
    }
    const prefix = `${name}.`;
    const chunks = pplxCookies
      .filter((c) => c.name.startsWith(prefix) && /^\d+$/.test(c.name.slice(prefix.length)) && c.value)
      .sort((a, b) => Number(a.name.slice(prefix.length)) - Number(b.name.slice(prefix.length)));
    if (chunks.length > 0) {
      sessionToken = chunks.map((c) => c.value).join('');
      break;
    }
  }
  if (!sessionToken) return null;

  const csrfCookie = pplxCookies.find(
    (c) =>
      (c.name === 'next-auth.csrf-token' ||
        c.name === '__Host-next-auth.csrf-token' ||
        c.name === 'authjs.csrf-token' ||
        c.name === '__Host-authjs.csrf-token') &&
      c.value
  );
  const fullCookies = pplxCookies.map((c) => `${c.name}=${c.value}`).join('; ');
  return {
    sessionToken,
    csrfToken: csrfCookie ? decodeURIComponent(csrfCookie.value) : 'auto',
    fullCookies: fullCookies || undefined
  };
}

/**
 * @param {{
 *   BrowserWindow: typeof Electron.BrowserWindow,
 *   session: typeof Electron.session,
 *   parent?: Electron.BrowserWindow | null
 * }} deps
 */
export function createElectronIsolatedLoginPort(deps) {
  return {
    /**
     * @param {{ signal?: AbortSignal }} [options]
     * @returns {Promise<{ sessionToken: string, csrfToken?: string, fullCookies?: string } | { cancelled: true }>}
     */
    run(options = {}) {
      return new Promise((resolve) => {
        if (options.signal?.aborted) {
          resolve({ cancelled: true });
          return;
        }
        const partition = `perkilo-login-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const loginSession = deps.session.fromPartition(partition, { cache: false });

        const win = new deps.BrowserWindow({
          width: 520,
          height: 720,
          parent: deps.parent ?? undefined,
          modal: Boolean(deps.parent),
          show: true,
          title: 'Вход в Perplexity (изолированная сессия)',
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            partition
          }
        });

        let settled = false;
        /** @type {ReturnType<typeof setInterval> | null} */
        let pollTimer = null;
        /** @type {Set<string>} */
        const loggedCookies = new Set();

        console.warn('[PerKilo] isolated-login window opened');

        /** @param {{ sessionToken: string, csrfToken?: string, fullCookies?: string } | { cancelled: true }} result */
        const finish = (result) => {
          if (settled) return;
          settled = true;
          if (pollTimer) clearInterval(pollTimer);
          void loginSession.clearStorageData().catch(() => undefined);
          if (!win.isDestroyed()) {
            win.close();
          }
          resolve(result);
        };

        win.webContents.setWindowOpenHandler(({ url }) => {
          if (isAllowedLoginNavigation(url)) {
            return { action: 'allow' };
          }
          return { action: 'deny' };
        });

        win.webContents.on('did-finish-load', () => {
          try {
            const u = new URL(win.webContents.getURL());
            console.warn(`[PerKilo] isolated-login loaded: ${u.origin}${u.pathname}`);
          } catch {
            // ignore
          }
        });

        win.webContents.on('will-navigate', (event, url) => {
          if (!isAllowedLoginNavigation(url)) {
            console.warn('[PerKilo] isolated-login blocked navigation:', url.split('?')[0]);
            event.preventDefault();
          }
        });

        win.on('closed', () => {
          if (settled) return;
          void loginSession.cookies.get({}).then((all) => {
            const names = all
              .filter((c) => typeof c.domain === 'string' && c.domain.includes('perplexity.ai'))
              .map((c) => `${c.name}@${c.domain}`);
            console.warn('[PerKilo] isolated-login closed without session cookie; seen:', JSON.stringify(names));
          }).catch(() => undefined).finally(() => {
            finish({ cancelled: true });
          });
        });

        options.signal?.addEventListener('abort', () => finish({ cancelled: true }), { once: true });

        const checkCookies = async () => {
          if (settled) return;
          try {
            const all = await loginSession.cookies.get({});
            if (settled) return;
            for (const c of all) {
              if (typeof c.domain === 'string' && c.domain.includes('perplexity.ai')) {
                const key = `${c.name}@${c.domain}`;
                if (!loggedCookies.has(key)) {
                  loggedCookies.add(key);
                  console.warn('[PerKilo] isolated-login cookie seen:', key);
                }
              }
            }
            const extracted = extractPerplexitySessionFromCookies(all);
            if (extracted) {
              console.warn('[PerKilo] isolated-login session extracted successfully');
              finish(extracted);
            }
          } catch {
            // Игнорируем временную ошибку чтения cookies до закрытия окна.
          }
        };

        loginSession.cookies.on('changed', () => {
          void checkCookies();
        });

        pollTimer = setInterval(() => {
          void checkCookies();
        }, 600);

        void win.loadURL(LOGIN_URL).catch(() => finish({ cancelled: true }));
      });
    }
  };
}
