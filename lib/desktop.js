import { spawn } from 'node:child_process';
import { UserError } from './chats.js';

const END = Buffer.from([0xff, 0xd9]); // closes every JPEG and cannot appear inside one
// mpdecimate drops frames where nothing changed, so a still desktop uses almost no mobile data.
const ARGS = [
  '-hide_banner', '-loglevel', 'error', '-f', 'gdigrab', '-framerate', '10', '-i', 'desktop',
  '-vf', 'mpdecimate=max=20', '-fps_mode', 'passthrough',
  '-c:v', 'mjpeg', '-q:v', '7', '-f', 'image2pipe', '-',
];
const capture = () => spawn('ffmpeg', ARGS, { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });

/** Records the screen only while someone asks for pictures. `idle` must be longer than `wait`. */
export function createDesktop({ start = capture, wait = 8000, idle = 15_000 } = {}) {
  let run = null;
  let latest = null;
  let count = 0;
  let idleTimer;
  const waiting = new Set();
  const settle = (error) => {
    for (const w of waiting) w(error);
    waiting.clear();
  };

  function open() {
    const mine = (run = start());
    let rest = Buffer.alloc(0);
    mine.stdout.on('data', (chunk) => {
      if (run !== mine) return;
      rest = Buffer.concat([rest, chunk]);
      for (let at; (at = rest.indexOf(END)) >= 0; rest = rest.subarray(at + 2)) {
        latest = { n: ++count, jpeg: rest.subarray(0, at + 2) };
        settle();
      }
    });
    const ended = (message) => {
      if (run !== mine) return;
      run = latest = null;
      clearTimeout(idleTimer);
      settle(new UserError(message));
    };
    mine.on('error', () => ended("Eris couldn't start ffmpeg, which it needs to show the desktop. Install ffmpeg on the PC."));
    mine.on('exit', () => ended("Eris can't see the desktop right now. The PC may be locked."));
  }
  function close() {
    const old = run;
    run = latest = null;
    old?.kill();
  }

  /** The newest picture, once it differs from number `after`. Null if nothing changed for a while. */
  return async function frame(after) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(close, idle);
    idleTimer.unref();
    if (!run) open();
    if (!latest || latest.n === after) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => done(), wait);
        const done = (error) => {
          clearTimeout(timer);
          waiting.delete(done);
          if (error) reject(error);
          else resolve();
        };
        waiting.add(done);
      });
    }
    return latest && latest.n !== after ? latest : null;
  };
}
