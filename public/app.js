import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';
import { dictate } from './mic.js';
import { mediaPaths, splitPictures, spoken } from './text.js';

const $ = (id) => document.getElementById(id);
const wide = matchMedia('(min-width: 56rem)');
const EMPTY = { id: null, items: [], partial: '', running: false, background: 0, pending: [] };

let chat = structuredClone(EMPTY);
let chats = [];
let online = false;
let loading = null; // events that arrive while a chat is being fetched
let loadNo = 0;
let wanted = null; // the chat being opened, which a reconnect must not undo
let lastSign = 0;
let events;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

async function api(url, body, timeout = 15_000) {
  let res;
  try {
    res = await fetch(url, {
      signal: timeout ? AbortSignal.timeout(timeout) : undefined,
      ...(body && { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    });
  } catch {
    throw new Error("Can't reach your PC. Check that it's on, Eris is running, and Tailscale is connected.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== '/api/pair') showPair();
  if (!res.ok) throw new Error(data.error ?? "Your PC didn't answer. Check that Eris is running there.");
  return data;
}

function problem(message) {
  $('problem').hidden = !message;
  $('problem').textContent = message ?? '';
}
const attempt = (fn) => async (...args) => {
  problem();
  try {
    return await fn(...args);
  } catch (e) {
    problem(e.message);
  }
};

/* ---------- Drawing ---------- */

DOMPurify.addHook('afterSanitizeAttributes', (n) => {
  if (n.tagName === 'A') {
    n.target = '_blank';
    n.rel = 'noopener noreferrer';
  }
});

function markdown(text) {
  const box = el('div', { className: 'claude' });
  box.innerHTML = DOMPurify.sanitize(marked.parse(text), {
    FORBID_TAGS: ['img', 'style', 'form', 'input', 'button', 'svg', 'math', 'video', 'audio'],
    FORBID_ATTR: ['style', 'id', 'class', 'name'],
  });
  for (const t of box.querySelectorAll('table')) {
    const wrap = el('div', { className: 'table' });
    t.replaceWith(wrap);
    wrap.append(t);
  }
  return box;
}

function media(path) {
  const src = `/api/file?path=${encodeURIComponent(path)}`;
  const name = path.split('\\').pop();
  const caption = el('figcaption', { textContent: name });
  const view = /\.(mp4|webm|mov)$/i.test(path)
    ? el('video', { src, controls: true, preload: 'metadata', playsInline: true })
    : /\.(mp3|wav|m4a)$/i.test(path)
      ? el('audio', { src, controls: true, preload: 'none' })
      : el('img', { src, alt: name, loading: 'lazy' });
  const save = el('a', { href: src, download: name, textContent: 'Save to phone' });
  save.setAttribute('aria-label', `Save ${name} to phone`);
  view.onerror = () => {
    view.remove();
    save.remove();
    caption.textContent = `${name} couldn't be opened. It may have been moved or deleted.`;
  };
  return el('figure', { className: 'media' }, view, caption, save);
}

const fieldList = (fields) =>
  el('dl', { className: 'fields' }, ...fields.map((f) => el('div', {}, el('dt', { textContent: f.label.replaceAll('_', ' ') }), el('dd', {}, el('pre', { textContent: f.value })))));

const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
};

function draw(item) {
  if (item.role === 'claude') {
    const box = markdown(item.text);
    box.append(...mediaPaths(item.text).map(media));
    return box;
  }
  if (item.role === 'user') {
    const { words, files } = splitPictures(item.text);
    const bubble = el('div', { className: 'user', textContent: words });
    return files.length ? el('div', { className: 'sent' }, ...files.map(media), bubble) : bubble;
  }
  if (item.role !== 'tool') return el('div', { className: item.role, textContent: item.text });
  const label = { running: 'Working', waiting: 'Waiting for you', done: 'Done', failed: 'Failed', stopped: 'Stopped' }[item.state];
  const box = el(
    'details',
    { className: 'tool' },
    el('summary', {}, el('span', { textContent: item.title }), el('span', { className: 'state', textContent: label }), icon('down')),
    fieldList([...item.fields, ...(item.output ? [{ label: 'Result', value: item.output }] : [])]),
  );
  box.dataset.state = item.state;
  return box;
}

const nearEnd = () => $('scroll').scrollHeight - $('scroll').scrollTop - $('scroll').clientHeight < 120;
const toEnd = () => ($('scroll').scrollTop = $('scroll').scrollHeight);
let follow = true;
// Keeps the newest message in view when replies grow, pictures load or the violet sheet opens.
new ResizeObserver(() => {
  if (follow) toEnd();
  $('latest').hidden = nearEnd();
}).observe($('log'));
new ResizeObserver(() => follow && toEnd()).observe($('scroll'));

function putItem(item) {
  const old = document.getElementById(`m-${item.id}`);
  const node = draw(item);
  node.id = `m-${item.id}`;
  if (old) {
    if (old.open) node.open = true;
    old.replaceWith(node);
  } else $('log').insertBefore(node, $('partial'));
}

let partialQueued = false;
function drawPartial() {
  if (partialQueued) return;
  partialQueued = true;
  requestAnimationFrame(() => {
    partialQueued = false;
    $('partial')?.remove();
    if (!chat.partial) return;
    const node = markdown(chat.partial);
    node.id = 'partial';
    $('log').append(node);
  });
}

// Eris looks happy for a moment after a finished reply, but not after an error or a stop.
let happy = false;
let happyTimer;
function cheer() {
  if (chat.items.at(-1)?.role !== 'claude') return;
  happy = true;
  clearTimeout(happyTimer);
  happyTimer = setTimeout(() => {
    happy = false;
    drawStatus();
  }, 5000);
}
$('empty').prepend(Object.assign($('face').cloneNode(true), { id: '' }));

function drawStatus() {
  const [state, text] = !online
    ? ['offline', "Can't reach your PC"]
    : chat.pending.length
      ? ['waiting', 'Waiting for you']
      : chat.running
        ? ['working', 'Working on your PC']
        : chat.background
          ? ['working', 'Still running something in the background']
          : ['ready', 'Ready'];
  $('status').dataset.state = state;
  $('app').dataset.state = happy && state === 'ready' ? 'done' : state;
  if ($('status').textContent !== text) $('status').textContent = text;
  $('stop').hidden = !chat.running && !chat.background;
  $('empty').hidden = chat.items.length > 0 || chat.running;
  $('title').textContent = chats.find((c) => c.id === chat.id)?.title ?? splitPictures(chat.items.find((i) => i.role === 'user')?.text ?? 'New chat').words;
  $('open-chats').classList.toggle('waiting', chats.some((c) => c.waiting && c.id !== chat.id));
  drawTurn();
}

function drawAll() {
  $('log').replaceChildren(...chat.items.map((i) => Object.assign(draw(i), { id: `m-${i.id}` })));
  drawPartial();
  drawStatus();
  follow = true;
  toEnd();
  $('latest').hidden = true;
}

/* ---------- Violet: your turn ---------- */

function drawTurn() {
  const card = chat.pending[0];
  $('composer').hidden = $('pictures').hidden = !!card;
  if (card) showPictureMenu(false);
  const shown = $('turn').firstElementChild;
  if (shown?.dataset.id === card?.requestId) {
    const more = shown?.querySelector('.more');
    if (more && !shown.querySelector('.yes').disabled) more.textContent = moreText();
    return;
  }
  $('turn').replaceChildren();
  if (!card) return;

  const node = el('form', { className: 'turn' });
  node.dataset.id = card.requestId;
  const question = card.kind === 'question';
  const no = el('button', { type: 'button', textContent: question ? 'Skip' : 'Deny' });
  const yes = el('button', { className: 'yes', textContent: question ? 'Send answer' : 'Allow' });
  const body = el('div', { className: 'body', tabIndex: 0 }, ...(question ? card.questions.map(drawQuestion) : [card.reason && el('p', { textContent: card.reason }), fieldList(card.fields)]));
  node.append(
    el('h2', { textContent: question ? 'Claude has a question' : `Allow this? ${card.title}` }),
    body,
    el('p', { className: 'more', role: 'status', textContent: moreText() }),
    el('div', { className: 'actions' }, no, yes),
  );

  const reply = async (allow) => {
    let answers;
    if (question && allow) {
      answers = readAnswers(node, card.questions);
      if (!answers) return (node.querySelector('.more').textContent = 'Answer every question first, or tap Skip.');
    }
    no.disabled = yes.disabled = true;
    try {
      await api('/api/answer', { id: chat.id, requestId: card.requestId, allow, answers });
    } catch (e) {
      problem(e.message);
      no.disabled = yes.disabled = false;
      load(chat.id);
    }
  };
  no.onclick = () => reply(false);
  node.onsubmit = (e) => {
    e.preventDefault();
    reply(true);
  };
  // The sheet appears where the send button was, so ignore a tap already on its way.
  // Allow also waits until the end has been on screen, so nothing can hide below the fold.
  no.disabled = yes.disabled = true;
  let ready = false;
  const unlock = () => {
    const read = question || body.scrollHeight - body.scrollTop - body.clientHeight < 8;
    if (ready && read) {
      yes.disabled = false;
      body.onscroll = null;
      node.querySelector('.more').textContent = moreText();
    } else if (!read) node.querySelector('.more').textContent = 'Scroll to the end to allow this.';
  };
  body.onscroll = unlock;
  $('turn').append(node);
  unlock();
  setTimeout(() => {
    ready = true;
    no.disabled = false;
    unlock();
  }, 700);
  navigator.vibrate?.(60);
}

const moreText = () => (chat.pending.length > 1 ? `${chat.pending.length - 1} more after this` : '');

function drawQuestion(q, i) {
  return el(
    'fieldset',
    {},
    el('legend', { textContent: q.question }),
    ...q.options.map((o) =>
      el('label', { className: 'option' }, el('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: `q${i}`, value: o.label }), el('span', {}, el('strong', { textContent: o.label }), o.description)),
    ),
    el('input', { className: 'other', name: `other${i}`, placeholder: 'Or type your own answer', ariaLabel: `Your own answer to: ${q.question}` }),
  );
}

function readAnswers(form, questions) {
  const data = new FormData(form);
  const out = {};
  for (const [i, q] of questions.entries()) {
    const own = data.get(`other${i}`).trim();
    const picked = data.getAll(`q${i}`);
    const all = own ? (q.multiSelect ? [...picked, own] : [own]) : picked;
    if (!all.length) return null;
    out[q.question] = all.join(', ');
  }
  return out;
}

/* ---------- Chats and live events ---------- */

async function load(id) {
  const mine = ++loadNo;
  wanted = id;
  loading = [];
  try {
    const next = id ? await api(`/api/chat?id=${encodeURIComponent(id)}`) : structuredClone(EMPTY);
    if (mine !== loadNo) return;
    chat = next;
    happy = false;
    history.replaceState(null, '', id ? `#${id}` : '/');
    drawAll();
  } finally {
    if (mine === loadNo) {
      const missed = loading;
      loading = null;
      missed.forEach(onEvent);
    }
  }
}

async function loadChats() {
  chats = await api('/api/chats');
  $('chat-list').replaceChildren(
    ...chats.map((c) => {
      const state = c.waiting ? 'waiting' : c.running ? 'running' : '';
      const b = el(
        'button',
        { onclick: () => pick(c.id) },
        el('strong', { textContent: splitPictures(c.title).words }),
        el('small', { className: state, textContent: c.waiting ? 'Waiting for you' : c.running ? 'Working' : ago(c.at) }),
      );
      b.setAttribute('aria-current', c.id === chat.id);
      return el('li', {}, b);
    }),
  );
  drawStatus();
}

function ago(at) {
  const mins = Math.round((at - Date.now()) / 60_000);
  const f = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (mins > -1) return 'just now';
  if (mins > -60) return f.format(mins, 'minute');
  if (mins > -1440) return f.format(Math.round(mins / 60), 'hour');
  return f.format(Math.round(mins / 1440), 'day');
}

const pick = attempt(async (id) => {
  if (!wide.matches) $('chats').close();
  speechSynthesis?.cancel();
  await load(id);
  await loadChats();
});

function onEvent(e) {
  if (['running', 'pending', 'settled'].includes(e.type)) refreshChats();
  if (loading) return loading.push(e);
  if (!e.chat || e.chat !== chat.id) return;
  if (e.type === 'item') {
    const at = chat.items.findIndex((i) => i.id === e.item.id);
    if (at < 0) chat.items.push(e.item);
    else chat.items[at] = e.item;
    if (e.item.role === 'claude') chat.partial = '';
    if (!chat.partial) $('partial')?.remove();
    putItem(e.item);
  }
  if (e.type === 'delta') {
    if (e.start > chat.partial.length) return void attempt(load)(chat.id);
    chat.partial = chat.partial.slice(0, e.start) + e.text;
    drawPartial();
    return;
  }
  if (e.type === 'pending' && !chat.pending.some((p) => p.requestId === e.card.requestId)) chat.pending.push(e.card);
  if (e.type === 'settled') chat.pending = chat.pending.filter((p) => p.requestId !== e.requestId);
  if (e.type === 'background') chat.background = e.count;
  if (e.type === 'running') {
    if (chat.running && !e.running) {
      readAloud();
      cheer();
    }
    chat.running = e.running;
  }
  drawStatus();
}

let chatsTimer;
function refreshChats() {
  clearTimeout(chatsTimer);
  chatsTimer = setTimeout(() => loadChats().catch(() => {}), 300);
}

let retry;
function connect() {
  clearTimeout(retry);
  events?.close();
  lastSign = Date.now();
  events = new EventSource('/api/events');
  events.onmessage = (m) => {
    const e = JSON.parse(m.data);
    lastSign = Date.now();
    if (e.type === 'beat') return;
    if (e.type !== 'hello') return onEvent(e);
    online = true;
    problem();
    attempt(async () => {
      await load(wanted);
      await loadChats();
    })();
  };
  events.onerror = () => {
    online = false;
    drawStatus();
    events.close();
    retry = setTimeout(connect, 3000);
  };
}

// The PC says something every 20 seconds. Silence means it slept or lost its connection.
setInterval(() => {
  if (document.hidden || $('app').hidden || Date.now() - lastSign < 45_000) return;
  online = false;
  drawStatus();
  connect();
}, 5000);

/* ---------- Writing and speaking ---------- */

let draft; // keeps its ids on a retry, so the PC can tell it is the same message

const send = attempt(async () => {
  const text = $('text').value.trim();
  if (addingPictures) throw new Error('Your picture is still loading. Try again in a moment.');
  const sending = pictures;
  if (!text && !sending.length) return;
  listening?.cancel();
  const from = chat.id;
  if (draft?.text !== text || draft.from !== from || draft.pictures !== sending) draft = { from, text, pictures: sending, id: from ?? crypto.randomUUID(), messageId: crypto.randomUUID() };
  const { id, messageId } = draft;
  $('send').disabled = true;
  try {
    await api('/api/send', { id, text, messageId, pictures: sending.map((p) => p.slice(p.indexOf(',') + 1)) }, 0);
    draft = null;
    if ($('text').value.trim() === text) $('text').value = '';
    if (pictures === sending) setPictures([]);
    if (!from && chat.id === from) await load(id);
    follow = true;
    toEnd();
  } finally {
    $('send').disabled = false;
  }
});

$('composer').onsubmit = (e) => {
  e.preventDefault();
  send();
};
$('text').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    send();
  }
};
$('stop').onclick = attempt(() => api('/api/stop', { id: chat.id }));

/* ---------- Pictures ---------- */

const MAX_PICTURES = 4; // the PC refuses more
let pictures = []; // JPEG data URLs; replaced, never changed in place, so a retry can tell
let addingPictures = false;

function showPictureMenu(open) {
  $('picture-menu').hidden = !open;
  $('add-picture').setAttribute('aria-expanded', open);
}

function setPictures(next) {
  pictures = next;
  $('pictures').replaceChildren(
    ...pictures.map((src, i) => {
      const remove = el('button', { type: 'button', className: 'icon', onclick: () => setPictures(pictures.filter((p) => p !== src)) }, icon('close'));
      remove.setAttribute('aria-label', `Remove picture ${i + 1}`);
      return el('li', {}, el('img', { src, alt: `Picture ${i + 1} to send` }), remove);
    }),
  );
}

// Phone photos are far bigger than Claude can use, so they are made smaller before they travel.
async function shrink(file) {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error(`${file.name} couldn't be opened as a picture.`);
  });
  const scale = Math.min(1, 2000 / Math.max(picture.width, picture.height));
  const canvas = el('canvas', { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff'; // JPEG has no see-through parts; they would turn black
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

const addPictures = attempt(async (input) => {
  const files = [...input.files];
  input.value = ''; // so the same picture can be picked again
  showPictureMenu(false);
  addingPictures = true;
  try {
    for (const file of files) {
      if (pictures.length >= MAX_PICTURES) throw new Error(`You can send ${MAX_PICTURES} pictures at a time.`);
      const picture = await shrink(file);
      if (!pictures.includes(picture)) setPictures([...pictures, picture]);
    }
  } finally {
    addingPictures = false;
  }
});
$('add-picture').onclick = () => showPictureMenu($('picture-menu').hidden);
for (const [button, input] of [['take-photo', 'camera'], ['choose-pictures', 'gallery']]) {
  $(button).onclick = () => $(input).click();
  $(input).onchange = () => addPictures($(input));
}

const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
let listening;
$('mic').hidden = !Recognition;
$('mic').onclick = () => {
  if (listening) return listening.stop();
  problem();
  speechSynthesis?.cancel();
  const rec = new Recognition();
  rec.lang = navigator.language;
  // A dark screen would end the listening while you think.
  const awake = navigator.wakeLock?.request('screen').catch(() => {});
  listening = dictate(rec, {
    read: () => $('text').value,
    write: (text) => ($('text').value = text),
    visible: () => !document.hidden,
    done: (error) => {
      listening = null;
      $('mic').setAttribute('aria-pressed', 'false');
      awake?.then((lock) => lock?.release());
      if (error === 'not-allowed') problem('Eris needs the microphone. Allow it in this app’s settings on your phone.');
      else if (error === 'network') problem('Your phone couldn’t turn that into text. Check its internet and try again.');
      else if (error) problem('Your phone turned the microphone off. Tap the mic to go on.');
    },
  });
  $('mic').setAttribute('aria-pressed', 'true');
};

let aloud = localStorage.getItem('aloud') === '1';
const showAloud = () => $('speak').setAttribute('aria-pressed', aloud);
const say = (s) => speechSynthesis.speak(new SpeechSynthesisUtterance(s));
function readAloud() {
  const last = chat.items.findLast((i) => i.role === 'claude');
  if (aloud && last && !listening) spoken(last.text).forEach(say);
}
$('speak').hidden = !('speechSynthesis' in window);
$('speak').onclick = () => {
  aloud = !aloud;
  localStorage.setItem('aloud', aloud ? '1' : '0');
  showAloud();
  speechSynthesis.cancel();
  if (aloud) say('I will read replies aloud.'); // also unlocks sound on the phone
};
showAloud();

/* ---------- Notifications ---------- */

async function showAlerts() {
  const usable = 'PushManager' in window && 'serviceWorker' in navigator;
  const on = usable && Notification.permission === 'granted' && (await (await navigator.serviceWorker.ready).pushManager.getSubscription());
  $('alerts').hidden = !usable || !!on;
  $('alerts-note').textContent = on ? 'Notifications are on.' : usable ? '' : 'This browser can’t show notifications.';
}
$('alerts').onclick = async () => {
  try {
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked. Allow them for Eris in your phone’s settings.');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api('/api/push-key');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('/api/push', sub.toJSON());
    await showAlerts();
  } catch (e) {
    $('alerts-note').textContent = e.message;
  }
};

/* ---------- Start ---------- */

function showPair() {
  events?.close();
  clearTimeout(retry);
  $('app').hidden = true;
  $('pair').hidden = false;
  $('code').focus();
}

function placeChats() {
  $('chats').close();
  if (wide.matches) $('chats').open = true; // show() would steal the focus
}

// A tapped clip notification carries `clip:` and the file instead of a chat id.
function openClip(target) {
  if (!target.startsWith('clip:')) return false;
  showClip('Clip done', { path: decodeURIComponent(target.slice(5)) });
  return true;
}
function showClip(heading, clip) {
  $('clip-title').textContent = heading;
  $('clip-view').replaceChildren(
    media(clip.path),
    ...[
      clip.blocked && el('p', { className: 'blocked', textContent: 'Your notes say: do not post' }),
      clip.title && el('p', {}, el('strong', { textContent: clip.title })),
      clip.description && el('p', { textContent: clip.description }),
    ].filter(Boolean),
  );
  if (!$('clip').open) $('clip').showModal();
}

let clips = [];
let folder = 'All';
// Only pictures on screen are loaded: a phone can hold just a few videos open at once.
const thumbs = new IntersectionObserver(
  (seen) => {
    for (const { target: v, isIntersecting } of seen) {
      if (isIntersecting) v.src = v.dataset.src;
      else if (v.src) {
        v.removeAttribute('src');
        v.load();
      }
    }
  },
  { root: $('clip-list'), rootMargin: '150px' },
);
function drawClips() {
  const folders = ['All', ...new Set(clips.map((c) => c.folder))];
  if (!folders.includes(folder)) folder = 'All';
  $('folders').replaceChildren(
    ...folders.map((name) => {
      const count = name === 'All' ? clips.length : clips.filter((c) => c.folder === name).length;
      const b = el('button', { textContent: `${name} ${count}`, onclick: () => ((folder = name), drawClips()) });
      b.setAttribute('aria-pressed', name === folder);
      return b;
    }),
  );
  $('folders').querySelector('[aria-pressed=true]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  clearClips();
  $('clip-list').replaceChildren(
    ...clips.filter((c) => folder === 'All' || c.folder === folder).map((c) => {
      const v = el('video', { muted: true, playsInline: true, preload: 'metadata', tabIndex: -1 });
      v.dataset.src = `/api/file?path=${encodeURIComponent(c.path)}#t=1`;
      thumbs.observe(v);
      const note = el('small', { className: c.blocked ? 'blocked' : '', textContent: c.blocked ? 'Do not post' : `${c.folder}, ${ago(c.at)}` });
      return el('li', {}, el('button', { onclick: () => showClip(c.folder, c) }, v, el('strong', { textContent: c.title ?? c.name.replace(/\.mp4$/i, '') }), note));
    }),
  );
  $('clip-list').scrollTop = 0;
}
function clearClips() {
  thumbs.disconnect();
  for (const v of $('clip-list').querySelectorAll('video[src]')) {
    v.removeAttribute('src');
    v.load();
  }
  $('clip-list').replaceChildren();
}
$('open-library').onclick = async () => {
  if (!wide.matches) $('chats').close();
  $('library').showModal();
  $('library-note').textContent = clips.length ? '' : 'Loading your clips';
  try {
    clips = await api('/api/clips');
    if (!$('library').open) return;
    drawClips();
    $('library-note').textContent = clips.length ? '' : 'No finished clips yet. New ones from your PC show up here.';
  } catch (e) {
    $('library-note').textContent = e.message;
  }
};
$('close-library').onclick = () => $('library').close();
$('library').onclose = clearClips;
$('close-clip').onclick = () => $('clip').close();
$('clip').onclose = () => $('clip-view').replaceChildren(); // also stops the sound

/* ---------- Desktop ---------- */

// Asks for one picture at a time, so a slow connection skips pictures instead of falling behind.
async function watchDesktop(signal) {
  const canvas = $('screen');
  let after = 0;
  while (!signal.aborted) {
    if (document.hidden) {
      await new Promise((r) => document.addEventListener('visibilitychange', r, { once: true }));
      continue;
    }
    try {
      const res = await fetch(`/api/desktop?after=${after}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
      if (res.status === 401) {
        $('desktop').close();
        return showPair();
      }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error);
      if (res.status === 204) continue;
      const picture = await createImageBitmap(await res.blob());
      if (signal.aborted) return picture.close();
      if (canvas.width !== picture.width || canvas.height !== picture.height) Object.assign(canvas, { width: picture.width, height: picture.height });
      canvas.getContext('2d').drawImage(picture, 0, 0);
      picture.close();
      after = Number(res.headers.get('X-Frame'));
      canvas.hidden = false;
      $('desktop-note').textContent = 'Live. You can look, not click.';
    } catch (e) {
      if (signal.aborted) return;
      canvas.hidden = true; // an old picture must not pass for a live one
      after = 0;
      const known = e.name === 'Error' && e.message;
      $('desktop-note').textContent = `${known || "Can't reach your PC."} Trying again.`;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
let watching;
$('open-desktop').onclick = () => {
  if (!wide.matches) $('chats').close();
  $('screen').hidden = true;
  $('desktop-note').textContent = 'Connecting to your desktop';
  $('desktop').showModal();
  watching = new AbortController();
  watchDesktop(watching.signal);
};
$('close-desktop').onclick = () => $('desktop').close();
$('desktop').onclose = () => watching.abort();

function showApp() {
  $('pair').hidden = true;
  $('app').hidden = false;
  placeChats();
  const at = location.hash.slice(1);
  chat.id = wanted = openClip(at) ? null : at || null;
  connect();
  showAlerts();
}

async function start() {
  try {
    await api('/api/hello', undefined, 5000);
  } catch {
    if (!$('pair').hidden) return;
  }
  showApp(); // also when the PC is off: the app then says so and keeps trying
}

$('pair-form').onsubmit = async (e) => {
  e.preventDefault();
  $('pair-error').textContent = '';
  try {
    await api('/api/pair', { code: $('code').value });
    showApp();
  } catch (err) {
    $('pair-error').textContent = err.message;
  }
};
$('open-chats').onclick = () => {
  $('chats').showModal();
  loadChats().catch(() => {});
};
$('close-chats').onclick = () => $('chats').close();
$('chats').onclick = (e) => e.target === $('chats') && !wide.matches && $('chats').close();
$('new-chat').onclick = () => pick(null).then(() => $('text').focus());
$('latest').onclick = toEnd;
$('scroll').onscroll = () => ($('latest').hidden = follow = nearEnd());
wide.onchange = placeChats;
document.onvisibilitychange = () => {
  if (!document.hidden && !$('app').hidden) connect(); // phones drop the stream while asleep
};

navigator.serviceWorker?.register('sw.js');
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data.open && !openClip(e.data.open)) pick(e.data.open);
});
start();
