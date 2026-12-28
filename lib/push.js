import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';

const read = (f, fallback) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : fallback);

export function createPush(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const keyFile = path.join(dir, 'push-keys.json');
  const subFile = path.join(dir, 'push-phones.json');
  const keys = read(keyFile, null) ?? webpush.generateVAPIDKeys();
  fs.writeFileSync(keyFile, JSON.stringify(keys));
  let subs = read(subFile, []);
  const save = () => fs.writeFileSync(subFile, JSON.stringify(subs));
  const vapidDetails = { subject: 'https://github.com/qsinded/eris', ...keys };

  return {
    publicKey: keys.publicKey,
    add(sub) {
      if (!/^https:\/\//.test(sub?.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return false;
      subs = [...subs.filter((s) => s.endpoint !== sub.endpoint), sub];
      save();
      return true;
    },
    async send(message) {
      for (const sub of subs) {
        try {
          await webpush.sendNotification(sub, JSON.stringify(message), { vapidDetails, TTL: 3600, urgency: 'high' });
        } catch (e) {
          if (e.statusCode === 404 || e.statusCode === 410) {
            subs = subs.filter((s) => s !== sub);
            save();
          } else console.error('Notification not sent:', e.statusCode ?? e.message);
        }
      }
    },
  };
}
