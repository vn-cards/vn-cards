// speak.js: saying words aloud with a Vietnamese voice that runs on this device.
// Only on-device voices are used (localService): an online voice, such as desktop Chrome's Google voices, would send
// each word to that company's servers. With no on-device Vietnamese voice the app stays silent and says how to add one.
// iPhone voices are all on-device: Settings → Accessibility → Spoken Content → Voices → Vietnamese.

let voice = null;
const listeners = [];

/** The best Vietnamese on-device voice in a list, or null. */
export function pickVoice(voices) {
  const vi = (voices || []).filter((v) => v && v.localService && /^vi([-_]|$)/i.test(v.lang || ''));
  return vi.find((v) => /^vi[-_]VN$/i.test(v.lang)) || vi[0] || null;
}

const synth = () => (typeof speechSynthesis !== 'undefined' ? speechSynthesis : null);

/** Look for a voice now and whenever the browser's list changes (it can arrive late). fn(voice) runs on each change. */
export function watchVoices(fn) {
  const s = synth();
  if (fn) listeners.push(fn);
  if (!s) return null;
  const load = () => { voice = pickVoice(s.getVoices()); listeners.forEach((f) => f(voice)); };
  if (!watchVoices.on) { s.addEventListener('voiceschanged', load); watchVoices.on = true; }
  voice = pickVoice(s.getVoices());
  return voice;
}

export const currentVoice = () => voice;

/**
 * Say a word. Call it straight from a tap or key handler: iPhones only start speech inside one.
 * Returns false if there is no on-device Vietnamese voice.
 */
export function say(text) {
  const s = synth();
  if (!s || !voice || !text) return false;
  const u = new SpeechSynthesisUtterance(String(text).replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s*[/;|]\s*/g, ', ').trim());
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = 0.85;
  s.cancel();
  s.speak(u);
  return true;
}
