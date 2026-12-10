/**
 * Wiring Studio DA auth handoff (DA app).
 *
 * The Wiring Studio overlay/palette runs on a preview origin where the author
 * cannot sign in to IMS directly (the DA client's redirect is pinned to
 * da.live). This app runs on a da.live origin inside the Experience
 * Workspace host, which supplies the author's IMS bearer through the DA SDK.
 * It only posts the token back to a window on an EDS preview/live origin (or
 * localhost), tagged with the request id it was launched with. The token
 * never touches disk, logs, or URLs.
 *
 * Launched as `https://da.live/app/{org}/{site}/tools/wiring-auth/wiring-auth`
 * with `?ref=&origin=&request=` query params (the host preserves them).
 */

import DA_SDK from 'https://da.live/nx/utils/sdk.js';

const params = new URLSearchParams(window.location.search);
const statusEl = document.getElementById('eds-auth-status');

const setStatus = (text) => { if (statusEl) statusEl.textContent = text; };

/** Only EDS preview/live hosts (and local dev) may receive the token. */
function isAllowedOrigin(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') {
      return /(^|\.)aem\.page$/.test(u.hostname) || /(^|\.)aem\.live$/.test(u.hostname);
    }
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/** Windows that could have launched this app (overlay: top; palette: parent).
 *  postMessage honours targetOrigin, so a post to a non-matching frame is
 *  silently dropped by the browser — posting to every candidate is safe. */
function launchTargets() {
  return [window.parent, window.top].filter((w) => w && w !== window);
}

(async () => {
  const origin = params.get('origin') || '';
  const request = params.get('request') || '';
  const allowed = isAllowedOrigin(origin);
  const reply = (payload) => {
    if (!allowed) return;
    launchTargets().forEach((w) => {
      try { w.postMessage({ type: 'eds-wiring-auth-token', request, ...payload }, origin); } catch { /* dropped */ }
    });
  };
  try {
    setStatus('Requesting a sign-in token from Experience Workspace…');
    const { token } = await DA_SDK;
    if (!token) throw new Error('Experience Workspace did not return a token (sign in to DA and retry)');
    reply({ token });
    setStatus('Signed in — you can close this panel.');
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    reply({ error: `DA sign-in failed: ${message}` });
    setStatus(`Sign-in failed: ${message}`);
  }
  setTimeout(() => { try { window.close(); } catch { /* not a closable window */ } }, 2500);
})();