import * as sync from './sync.js';
import { signIn, configured } from './auth.js';
import { el, toast } from './util.js';

const LABELS = {
  local: '이 기기에만 저장',
  syncing: '동기화 중',
  synced: '동기화됨',
  offline: '오프라인',
  expired: '다시 연결',
  error: '동기화 재시도 중'
};

export function syncBadge(signal) {
  const button = el('button', {
    class: 'sync',
    onclick: async () => {
      if (sync.getStatus() !== 'expired' || !configured()) return;
      try {
        await signIn();
        sync.poke();
      } catch (error) {
        toast(error.message);
      }
    }
  });
  const off = sync.onStatus((status) => {
    button.textContent = LABELS[status];
    button.dataset.status = status;
  });
  signal.addEventListener('abort', off);
  return button;
}
