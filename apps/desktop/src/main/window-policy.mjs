import { pathToFileURL } from 'node:url';
import { STRICT_CSP } from './constants.mjs';

/**
 * Checks whether a URL is an allowed external HTTP(S) destination.
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isAllowedExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Applies strict CSP headers to local renderer responses.
 * @param {Electron.Session} targetSession
 */
export function installStrictCsp(targetSession) {
  targetSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...(details.responseHeaders ?? {}) };
    responseHeaders['Content-Security-Policy'] = [STRICT_CSP];
    callback({ responseHeaders });
  });
}

/**
 * Creates a hardened BrowserWindow for the PerKilo renderer.
 * @param {{
 *   BrowserWindow: typeof Electron.BrowserWindow,
 *   preloadPath: string,
 *   rendererHtmlPath: string,
 *   show?: boolean,
 *   onExternalBlocked?: (url: string) => void
 * }} options
 * @returns {Electron.BrowserWindow}
 */
export function createHardenedWindow(options) {
  const {
    BrowserWindow,
    preloadPath,
    rendererHtmlPath,
    show = true,
    onExternalBlocked
  } = options;

  const allowedRendererUrl = pathToFileURL(rendererHtmlPath).href;

  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 840,
    minHeight: 560,
    show,
    title: 'PerKilo',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 20, y: 18 },
    backgroundColor: '#090a0f',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false
    }
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (targetUrl !== allowedRendererUrl) {
      event.preventDefault();
      onExternalBlocked?.(targetUrl);
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    onExternalBlocked?.(url);
    return { action: 'deny' };
  });

  return win;
}
