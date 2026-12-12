// swipe.js: taps and sideways swipes on a card, with pointer events (a finger, a pen or a mouse). Up-and-down drags
// are left to the page, so it still scrolls (the card needs `touch-action: pan-y` in the CSS for that).
// Used by Meaning cards: a tap flips the card; once the meaning shows, a swipe right = Good and a swipe left = Again.

export const SWIPE_MIN = 80; // px sideways: a release past this counts as a swipe
export const TAP_MAX = 10; // px: a press that moved less than this either way is a tap
const SIDEWAYS = 1.2; // a drag counts as sideways when it has moved this many times further across than up or down

/** What a press that ended (dx, dy) px from where it started means: 'tap', 'right', 'left', or null (nothing). */
export function swipeVerdict(dx, dy) {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax < TAP_MAX && ay < TAP_MAX) return 'tap';
  if (ax < SWIPE_MIN || ax <= ay * SIDEWAYS) return null;
  return dx > 0 ? 'right' : 'left';
}

/**
 * Watch `el` for taps and sideways swipes. Handlers: enabled() → true to watch this press (asked at each press);
 * onTap(); onDrag(dx) while a sideways drag is under way; onCancel() when a sideways drag ends without a swipe (snap
 * back); onSwipe('right' | 'left'). A press that starts on a button, link or text box is left alone.
 * Returns a function that stops watching.
 */
export function watchSwipe(el, { enabled, onTap, onDrag, onCancel, onSwipe }) {
  let press = null; // { id, x, y, sideways }
  const down = (e) => {
    if (press || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target.closest('button, a, input, textarea, select, label') || !enabled()) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, sideways: false };
  };
  const move = (e) => {
    if (!press || e.pointerId !== press.id) return;
    const dx = e.clientX - press.x, dy = e.clientY - press.y;
    if (!press.sideways && Math.abs(dx) >= TAP_MAX && Math.abs(dx) > Math.abs(dy) * SIDEWAYS) {
      press.sideways = true;
      try { el.setPointerCapture(e.pointerId); } catch { /* the press already ended */ }
    }
    if (press.sideways) onDrag(dx);
  };
  const up = (e) => {
    if (!press || e.pointerId !== press.id) return;
    const p = press;
    press = null;
    const v = swipeVerdict(e.clientX - p.x, e.clientY - p.y);
    if (p.sideways) { if (v === 'right' || v === 'left') onSwipe(v); else onCancel(); return; }
    if (v === 'tap') onTap();
  };
  const cancel = (e) => {
    if (!press || e.pointerId !== press.id) return;
    if (press.sideways) onCancel();
    press = null;
  };
  const on = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: cancel };
  for (const [k, f] of Object.entries(on)) el.addEventListener(k, f);
  return () => { for (const [k, f] of Object.entries(on)) el.removeEventListener(k, f); };
}
