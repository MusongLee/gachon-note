import * as store from './store.js';
import { getBlob } from './sync.js';
import { uid } from './util.js';

const SEGMENT = 5 * 60 * 1000;

export async function createRecorder(docId) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));
  let recorder;
  let rotate;
  let saving = Promise.resolve();

  const begin = () => {
    const chunks = [];
    const start = Date.now();
    recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const current = recorder;
    saving = Promise.all([saving, new Promise((resolve) => {
      current.onstop = async () => {
        const dur = (Date.now() - start) / 1000;
        const blob = await store.addBlob(new Blob(chunks, { type: current.mimeType }));
        await store.put([{ id: uid(), kind: 'rec', doc: docId, blob, start, dur }]);
        resolve();
      };
    })]);
    recorder.start(1000);
    rotate = setTimeout(() => { current.stop(); begin(); }, SEGMENT);
  };
  begin();

  return {
    startedAt: Date.now(),
    async stop() {
      clearTimeout(rotate);
      recorder.stop();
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
