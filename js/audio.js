import * as store from './store.js';
import { getBlob } from './sync.js';
import { uid } from './util.js';

const SEGMENT = 5 * 60 * 1000;
const SAVE_EVERY = 5000;
const DRAFT = 'draft:';

function hold(id) {
  let release = () => {};
  navigator.locks?.request(DRAFT + id, () => new Promise((resolve) => { release = resolve; }));
  return () => release();
}

async function keep({ id, doc, start, dur, blob }) {
  if (!store.get(id)) await store.put([{ id, kind: 'rec', doc, blob: await store.addBlob(blob), start, dur }]);
  await store.deleteMeta(DRAFT + id);
}

export async function recoverRecordings() {
  let count = 0;
  for (const draft of await store.metaList(DRAFT)) {
    const restore = async (lock) => {
      if (lock === null || !store.get(draft.doc)) return;
      await keep(draft);
      count++;
    };
    if (navigator.locks) await navigator.locks.request(DRAFT + draft.id, { ifAvailable: true }, restore);
    else await restore();
  }
  return count;
}

export async function createRecorder(docId) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  let recorder;
  let rotate;
  let saving = Promise.resolve();

  const begin = () => {
    const chunks = [];
    const id = uid();
    const start = Date.now();
    const release = hold(id);
    let saved = start;
    let writing = Promise.resolve();
    recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
    const current = recorder;
    const snapshot = () => ({ id, doc: docId, start, dur: (Date.now() - start) / 1000, blob: new Blob(chunks, { type: current.mimeType }) });
    current.ondataavailable = (e) => {
      if (!e.data.size) return;
      chunks.push(e.data);
      if (current.state !== 'recording' || (Date.now() - saved < SAVE_EVERY && !document.hidden)) return;
      saved = Date.now();
      const draft = snapshot();
      writing = writing.then(() => store.setMeta(DRAFT + id, draft)).catch(() => {});
    };
    saving = Promise.all([saving, new Promise((resolve) => {
      current.onstop = async () => {
        const last = snapshot();
        await writing;
        await keep(last);
        release();
        resolve();
      };
    })]);
    recorder.start(1000);
    rotate = setTimeout(() => { current.stop(); begin(); }, SEGMENT);
  };
  begin();

  const flush = () => { if (document.hidden && recorder.state === 'recording') recorder.requestData(); };
  document.addEventListener('visibilitychange', flush);

  return {
    startedAt: Date.now(),
    async stop() {
      document.removeEventListener('visibilitychange', flush);
      clearTimeout(rotate);
      if (recorder.state !== 'inactive') recorder.stop();
      await saving;
      stream.getTracks().forEach((t) => t.stop());
    }
  };
}

export function createPlayer(onTick) {
  const audio = new Audio();
  let current = null;
  const report = () => onTick(current && { rec: current, time: current.start + audio.currentTime * 1000, paused: audio.paused });
  audio.addEventListener('timeupdate', report);
  audio.addEventListener('pause', report);
  audio.addEventListener('play', report);
  audio.addEventListener('seeked', report);
  async function load(rec) {
    if (current?.id === rec.id) return;
    const blob = await getBlob(rec.blob);
    URL.revokeObjectURL(audio.src);
    audio.src = URL.createObjectURL(blob);
    current = rec;
  }
  return {
    audio,
    get current() { return current; },
    async play(rec) {
      await load(rec);
      await audio.play();
    },
    async seek(rec, seconds) {
      const playing = !audio.paused;
      await load(rec);
      const apply = () => { audio.currentTime = seconds; };
      if (audio.readyState) apply();
      else audio.addEventListener('loadedmetadata', apply, { once: true });
      if (playing && audio.paused) await audio.play();
    },
    stop() {
      audio.pause();
      current = null;
      onTick(null);
    }
  };
}
