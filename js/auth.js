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
    s.onerror = () => { scriptPromise = null; reject(new Error('구글 로그인 스크립트를 불러오지 못했습니다')); };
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
      hd: config.domain,
      login_hint: known?.email,
      callback: (r) => (r.error ? reject(new Error(r.error)) : resolve(r)),
      error_callback: (e) => reject(new Error(e.type || '로그인 창이 닫혔습니다'))
    }).requestAccessToken({ prompt: known ? '' : 'select_account' });
  });
  const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${response.access_token}` }
  }).then((r) => r.json());
  if (info.hd !== config.domain || !info.email?.endsWith(`@${config.domain}`) || !info.email_verified) {
    google.accounts.oauth2.revoke(response.access_token, () => {});
    throw new Error(`@${config.domain} 계정만 사용할 수 있습니다`);
  }
  if (known && known.email !== info.email) throw new Error('다른 계정입니다. 로그아웃한 뒤 다시 로그인하세요');
  if (!response.scope.includes('drive.file')) throw new Error('드라이브 권한을 체크해야 동기화할 수 있습니다');
  localStorage.setItem(TOKEN, JSON.stringify({
    value: response.access_token,
    expires: Date.now() + response.expires_in * 1000
  }));
  localStorage.setItem(PROFILE, JSON.stringify({ email: info.email, name: info.name }));
  return profile();
}

export function signOut() {
  localStorage.removeItem(TOKEN);
  localStorage.removeItem(PROFILE);
}
