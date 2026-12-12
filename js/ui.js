// ui.js: small page helpers. All text is set with textContent, never innerHTML (tools/check_release.py bans it).

/**
 * Make an element: h('p', { class: 'muted', text: 'Hi' }), h('button', { onclick: fn }, 'Save'), h('ul', {}, items).
 * attrs: class, text (textContent), on<event> (a function only: a string is ignored, never written as an attribute),
 * anything else becomes an attribute (true = present, null / undefined / false = left out).
 * Children: nodes or text; arrays are flattened; null / undefined / false are skipped.
 */
export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) { if (typeof v === 'function') e.addEventListener(k.slice(2), v); }
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids.flat()) {
    if (k === null || k === undefined || k === false) continue;
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}

export const view = () => document.getElementById('view');

/** Replace the page's content. */
export const setView = (...kids) => view().replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));

/** A short message above the tab bar. */
export function toast(msg, ms = 4000) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

export const pad = (n) => String(n).padStart(2, '0');

/** 20261212, for file names. */
export function stamp(d = new Date()) { return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; }

/** Save a text file: download it (a computer), or hand it to the caller to share. */
export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * On a phone, open the share menu with the file (Save to Files, a cloud drive, AirDrop…); elsewhere, or if the menu
 * can't open, download it. Returns 'shared', 'downloaded' or 'cancelled' (the person closed the menu: nothing saved).
 */
export async function shareOrDownload(name, text, type) {
  if (matchMedia('(pointer: coarse)').matches && typeof File === 'function' && navigator.canShare) {
    const file = new File([text], name, { type });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return 'shared'; } catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
    }
  }
  download(name, text, type);
  return 'downloaded';
}
