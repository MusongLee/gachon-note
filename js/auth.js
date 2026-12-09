import config from '../config.js';

const SCOPE = 'openid email profile https://www.googleapis.com/auth/drive.file';
const PROFILE = 'gn.profile';
const TOKEN = 'gn.token';

const read = (key) => JSON.parse(localStorage.getItem(key) || 'null');
export const configured = () => Boolean(config.clientId);
export const profile = () => read(PROFILE);

export function token() {
  const t = read(TOKEN);
  return t && t.expires > Date.now() + 30000 ? t.value : null;
}
export const dropToken = () => localStorage.removeItem(TOKEN);

let scriptPromise;
export function loadGoogle() {
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = resolve;
    s.onerror = () => { scriptPromise = null; reject(new Error('Could not load Google sign-in')); };
    document.head.append(s);
  });
  return scriptPromise;
}

export async function signIn() {
  await loadGoogle();
  const known = profile();
  const response = await new Promise((resolve, reject) => {
    google.accounts.oauth2.initTokenClient({
      client_id: config.clientId,
      scope: SCOPE,
      login_hint: known?.email,
      callback: (r) => (r.error ? reject(new Error(r.error)) : resolve(r)),
      error_callback: (e) => reject(new Error(e.type || 'The sign-in window was closed'))
    }).requestAccessToken({ prompt: known ? '' : 'select_account' });
  });
  const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${response.access_token}` }
  }).then((r) => r.json());
  if (!info.email || !info.email_verified) {
    google.accounts.oauth2.revoke(response.access_token, () => {});
    throw new Error('This Google account cannot be used');
  }
  if (known && known.email !== info.email) throw new Error('That is a different account. Sign out first, then sign in again');
  if (!response.scope.includes('drive.file')) throw new Error('Allow Drive access to enable sync');
  localStorage.setItem(TOKEN, JSON.stringify({
    value: response.access_token,
    expires: Date.now() + response.expires_in * 1000
  }));
  localStorage.setItem(PROFILE, JSON.stringify({ email: info.email, name: info.name, picture: info.picture }));
  return profile();
}

export const stale = () => {
  const t = read(TOKEN);
  return Boolean(profile() && (!t || t.expires < Date.now() + 5 * 60000));
};

let renewing = null;
export function renew() {
  renewing ??= (async () => {
    await loadGoogle();
    const known = profile();
    const response = await new Promise((resolve, reject) => {
      google.accounts.oauth2.initTokenClient({
        client_id: config.clientId,
        scope: SCOPE,
        login_hint: known.email,
        callback: (r) => (r.error ? reject(new Error(r.error)) : resolve(r)),
        error_callback: (e) => reject(new Error(e.type || 'renew failed'))
      }).requestAccessToken({ prompt: 'none' });
    });
    if (!response.access_token || !response.scope?.includes('drive.file')) throw new Error('renew failed');
    localStorage.setItem(TOKEN, JSON.stringify({ value: response.access_token, expires: Date.now() + response.expires_in * 1000 }));
  })().finally(() => { renewing = null; });
  return renewing;
}

export async function completeProfile() {
  const known = profile();
  const value = token();
  if (!known || known.picture || !value) return known;
  const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${value}` } }).then((r) => (r.ok ? r.json() : {}));
  if (info.email !== known.email || !info.picture) return known;
  localStorage.setItem(PROFILE, JSON.stringify({ ...known, picture: info.picture }));
  return profile();
}

export function signOut() {
  localStorage.removeItem(TOKEN);
  localStorage.removeItem(PROFILE);
}
