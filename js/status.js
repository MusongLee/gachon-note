import * as sync from './sync.js';
import { signIn, configured } from './auth.js';
import { el, toast } from './util.js';

const LABELS = {
  local: 'On this device',
  syncing: 'Syncing',
  synced: 'Synced',
  offline: 'Offline',
  expired: 'Reconnect',
  error: 'Retrying sync'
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
