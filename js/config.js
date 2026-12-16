// config.js: the app's name and version, in one place.
// Every release bumps VERSION here AND in sw.js (tools/check_release.py refuses a commit where they differ):
// the phone only fetches new files when the service worker's version changes.

export const APP = 'vn-cards';
export const VERSION = '0.10.0';
