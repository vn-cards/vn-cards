// speak.js: saying words aloud with a Vietnamese voice that runs on this device.
// Only on-device voices are used (localService): an online voice, such as desktop Chrome's Google voices, would send
// each word to that company's servers. With no on-device Vietnamese voice the app stays silent and says how to add one.
// iPhone voices are all on-device: Settings → Accessibility → Spoken Content → Voices → Vietnamese. Which of them a
// web page is offered is up to iOS (Siri and downloaded voices may not be): Settings lists what this device offers.

let voice = null;
let wanted = ''; // the voice picked in Settings (its voiceURI); '' = the best one on offer
const listeners = new Map();

const isVi = (v) => !!v && /^vi([-_]|$)/i.test(v.lang || '');

/** The Vietnamese voices in a list: { onDevice (usable, in the browser's order), online (never used; counted only) }. */
export function viVoices(voices) {
  const vi = (voices || []).filter(isVi);
  return { onDevice: vi.filter((v) => v.localService), online: vi.filter((v) => !v.localService) };
}

/** 2 Premium, 1 Enhanced, 0 other: how iPhones and Macs name their higher-quality voices. */
export function voiceQuality(v) {
  const s = `${v.voiceURI || ''} ${v.name || ''}`;
  return /premium/i.test(s) ? 2 : /enhanced/i.test(s) ? 1 : 0;
}

/**
 * The voice to use: the one picked in Settings (want = its voiceURI) if this device offers it, else the best
 * on-device Vietnamese voice (highest quality, then vi-VN, then the browser's order), or null.
 */
export function pickVoice(voices, want = '') {
  const vi = viVoices(voices).onDevice;
  const chosen = want ? vi.find((v) => v.voiceURI === want) : null;
  if (chosen) return chosen;
  const best = Math.max(-1, ...vi.map(voiceQuality));
  const top = vi.filter((v) => voiceQuality(v) === best);
  return top.find((v) => /^vi[-_]VN$/i.test(v.lang)) || top[0] || null;
}

const synth = () => (typeof speechSynthesis !== 'undefined' ? speechSynthesis : null);

/** The Vietnamese voices this device offers now (see viVoices). */
export function voicesOffered() {
  const s = synth();
  return viVoices(s ? s.getVoices() : []);
}

function load() {
  const s = synth();
  voice = s ? pickVoice(s.getVoices(), wanted) : null;
  listeners.forEach((f) => f(voice));
}

/**
 * Look for a voice now and whenever the browser's list changes (it can arrive late). fn(voice) runs on each change;
 * a later fn with the same key replaces the earlier one (a page drawn again doesn't pile up listeners).
 */
export function watchVoices(fn, key = fn) {
  const s = synth();
  if (fn) listeners.set(key, fn);
  if (!s) return null;
  if (!watchVoices.on) { s.addEventListener('voiceschanged', load); watchVoices.on = true; }
  voice = pickVoice(s.getVoices(), wanted);
  return voice;
}

/** Use the voice picked in Settings (a voiceURI; '' = the best on offer). */
export function setVoiceChoice(uri) {
  wanted = typeof uri === 'string' ? uri : '';
  load();
}

export const currentVoice = () => voice;

/**
 * Say a word. Call it straight from a tap or key handler: iPhones only start speech inside one.
 * Returns false if there is no on-device Vietnamese voice, or the browser refuses it.
 */
export function say(text) {
  const s = synth();
  if (!s || !voice || !text) return false;
  try { // a browser that refuses the voice leaves the app silent, not stuck
    const u = new SpeechSynthesisUtterance(String(text).replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s*[/;|]\s*/g, ', ').trim());
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = 0.85;
    s.cancel();
    s.speak(u);
    return true;
  } catch { return false; }
}
