const MEDIA = /(?:\b([A-Za-z]):[\\/]|(?<![\w/.:])\/([a-z])\/)((?:[^\n"'<>|?*`:()]|\([^\n"'<>|?*`:()]*\))+?\.(png|jpe?g|gif|webp|mp4|webm|mov|mp3|wav|m4a))\b/gi;

/** Windows paths of pictures, clips and sounds mentioned in a reply, without repeats. */
export const mediaPaths = (text) => [
  ...new Set([...text.matchAll(MEDIA)].map((m) => `${(m[1] ?? m[2]).toUpperCase()}:\\${m[3].replace(/[\\/]+/g, '\\')}`)),
];

/** A message with the pictures sent with it. Claude opens them from their paths. */
export const withPictures = (text, files) => [text || 'Look at this and help me.', ...files.map((f) => `[Picture from my phone: ${f}]`)].join('\n');

/** Splits such a message back into its words and its pictures. */
export const splitPictures = (text) => {
  const files = [];
  const words = text.replace(/\n\[Picture from my phone: (.+?\.jpg)\]/g, (_, file) => (files.push(file), ''));
  return { words, files };
};

/** Speech as text, with the app's name put right: phones hear "Eris" as "Aries" or "Ares". */
// shortcut: the star sign Aries also becomes Eris when spoken, type it if you ever need it
export const heard = (text) => text.trim().replace(/\b(aries|ares|eris)\b/gi, 'Eris');

/** A reply as it should be read aloud, in pieces short enough for the phone's voice. */
export const spoken = (text) =>
  text
    .replace(/```[\s\S]*?(```|$)/g, ' Code is on the screen. ')
    .replace(/^\s*\|.*\|\s*$/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/[*_`#>|]/g, '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
