import { heard } from './text.js';

/** Keeps listening through pauses. Phones end speech recognition at every silence, so it starts again until stopped. */
// Not `continuous`: Chrome on Android repeats words in that mode.
export function dictate(rec, { read, write, visible, done }) {
  let on = true;
  let before = read().trim();
  let error;
  rec.interimResults = true;
  rec.onresult = (e) => write([before, ...[...e.results].map((r) => heard(r[0].transcript))].filter(Boolean).join(' '));
  rec.onerror = (e) => {
    if (e.error === 'no-speech') return;
    on = false;
    error = e.error;
  };
  rec.onend = () => {
    if (!on || !visible()) return done(error);
    before = read().trim();
    rec.start();
  };
  rec.start();
  return {
    stop() {
      on = false;
      rec.stop();
    },
    cancel() {
      on = false;
      rec.onresult = rec.onerror = null;
      rec.abort();
    },
  };
}
