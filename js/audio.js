import * as store from './store.js';
import { getBlob } from './sync.js';
import { uid } from './util.js';

const SEGMENT = 5 * 60 * 1000;
const SAVE_EVERY = 5000;
const DRAFT = 'draft:';
const STALL = 4000;
const REOPEN = 3000;

function hold(id) {
  let release = () => {};
  navigator.locks?.request(DRAFT + id, () => new Promise((resolve) => { release = resolve; }));
  return () => release();
}

async function keep({ id, doc, start, dur, blob }) {
  if (blob.size && !store.get(id)) await store.put([{ id, kind: 'rec', doc, blob: await store.addBlob(blob), start, dur }]);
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

export async function createRecorder(docId, onPause = () => {}) {
  const ios = 'standalone' in navigator;
  let stream;
  let recorder;
  let segment;
  let rotate;
  let saving = Promise.resolve();
  let total = 0;
  let paused = false;
  let resuming = false;
  let ended = false;
  let opened = 0;
  let stalls = 0;

  const live = () => {
    const [track] = stream.getAudioTracks();
    return track.readyState === 'live' && !track.muted;
  };
  const release = () => stream.getTracks().forEach((t) => { t.onmute = t.onunmute = t.onended = null; t.stop(); });
  const open = async () => {
    opened = Date.now();
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const [track] = stream.getAudioTracks();
    track.onmute = track.onended = () => pause();
    track.onunmute = () => resume();
  };
  await open();
  const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));

  const begin = () => {
    const chunks = [];
    const id = uid();
    const start = Date.now();
    const unlock = hold(id);
    const own = { start, last: start, end: null };
    let saved = start;
    let writing = Promise.resolve();
    segment = own;
    recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
    const current = recorder;
    const snapshot = () => ({ id, doc: docId, start, dur: ((own.end ?? Date.now()) - start) / 1000, blob: new Blob(chunks, { type: current.mimeType }) });
    own.draft = () => {
      const draft = snapshot();
      if (draft.blob.size) writing = writing.then(() => store.setMeta(DRAFT + id, draft)).catch(() => {});
    };
    current.ondataavailable = (e) => {
      if (!e.data.size) return;
      chunks.push(e.data);
      own.last = Date.now();
      if (current.state !== 'recording' || (Date.now() - saved < SAVE_EVERY && !document.hidden)) return;
      saved = Date.now();
      own.draft();
    };
    saving = Promise.all([saving, new Promise((resolve) => {
      current.onstop = async () => {
        const last = snapshot();
        await writing;
        await keep(last);
        unlock();
        resolve();
      };
    })]);
    recorder.start(1000);
    rotate = setTimeout(() => { finish(Date.now()); begin(); }, SEGMENT);
  };

  const finish = (at) => {
    clearTimeout(rotate);
    segment.end = at;
    total += at - segment.start;
    segment.draft();
    if (recorder.state !== 'inactive') recorder.stop();
  };

  function pause() {
    if (paused || ended || !segment) return;
    paused = true;
    finish(Math.min(Date.now(), segment.last + 1000));
    onPause(true);
  }

  async function resume() {
    if (!paused || resuming || ended || document.hidden) return;
    resuming = true;
    try {
      if (!live() && Date.now() - opened > REOPEN) {
        release();
        await open();
        if (ended) release();
      }
      if (!ended && live()) {
        paused = false;
        stalls = 0;
        begin();
        onPause(false);
      }
    } catch (error) {
      console.warn(error);
    }
    resuming = false;
  }

  begin();

  const watch = setInterval(() => {
    if (paused || document.hidden || (live() && Date.now() - segment.last < STALL)) stalls = 0;
    else if (++stalls > 1) pause();
  }, 1000);
  const visibility = () => {
    if (!document.hidden) resume();
    else if (ios) pause();
    else if (recorder.state === 'recording') recorder.requestData();
  };
  document.addEventListener('visibilitychange', visibility);
  addEventListener('focus', resume);
  addEventListener('pointerdown', resume, true);

  return {
    get paused() { return paused; },
    get elapsed() { return (total + (paused ? 0 : Date.now() - segment.start)) / 1000; },
    async stop() {
      ended = true;
      clearInterval(watch);
      document.removeEventListener('visibilitychange', visibility);
      removeEventListener('focus', resume);
      removeEventListener('pointerdown', resume, true);
      if (!paused) finish(Date.now());
      await saving;
      release();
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
