"""Release guard. Run before publishing; also the git pre-commit hook (tools/new_app.py installs it).

Fails (exit 1) if the files that would be published:
  - include a file type that isn't on the allow-list, a data file not on ALLOWED_DATA, or a private path
  - contain any string from .private/never-publish.txt (one per line; never committed, and must not be empty)
  - contain a personal folder path (C:\\Users\\..., /Users/..., /home/...) or an e-mail address other than noreply ones
  - let the app or its test pages reference an outside address, or use innerHTML / eval-like calls, a way to build
    a page from text, a way to send data other than fetch (which the CSP keeps on this site), or a way to leave the page
  - hold a file in vendor/ whose SHA-256 isn't the one pinned in VENDOR_SHA256 (third-party code changes only on purpose)
  - put a frame, plugin, form, <base> or timed redirect in a page, or leave out the no-referrer meta
  - carry a Content Security Policy with any directive or source not on the allow-list below, or load anything before it
  - leave an app file out of the service worker's offline list, or list a file that doesn't exist
  - let the service worker's cache version drift from js/config.js (APP + VERSION)
  - leave a module in js/ (other than app.js) out of the tests
With --staged (the pre-commit hook), staged files are checked as staged, not as they are on disk.
Usage: python tools/check_release.py [--staged]

Loosen a rule only on purpose, here and in one place: an app that needs the microphone adds "media-src": {"'self'", "blob:"}
to CSP_ALLOWED (and to its pages); one that ships a model adds its files to ALLOWED_DATA.
"""
from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALLOWED_EXT = {".html", ".js", ".css", ".md", ".py", ".json", ".webmanifest", ".png", ".txt"}
ALLOWED_NAMES = {".gitignore", ".gitattributes", ".nojekyll"}
ALLOWED_DATA = {"manifest.webmanifest"}
BINARY_EXT = {".png"}
APP_FILES = ["index.html", "sw.js", "manifest.webmanifest", "app.css"]
SW_MUST_CACHE = ("js/", "icons/", "vendor/")  # every published file under these folders must be in sw.js FILES
TEST_EXEMPT = {"js/app.js"}  # runs the app when imported; everything else in js/ is imported by tests/tests.js
CODE_BAN = [
    # text run as a page or as code
    r"\.innerHTML\b", r"\.outerHTML\b", r"insertAdjacentHTML", r"document\.write", r"\beval\s*\(", r"new\s+Function\s*\(",
    r"\[\s*['\"`](?:inner|outer)HTML", r"setHTMLUnsafe", r"createContextualFragment", r"parseFromString", r"srcdoc",
    r"javascript:", r"set(?:Timeout|Interval)\s*\(\s*['\"`]", r"\bimport\s*\(", r"importScripts",
    # ways out that aren't fetch (the CSP's connect-src covers most; WebRTC and leaving the page it can't)
    r"XMLHttpRequest", r"WebSocket", r"EventSource", r"sendBeacon", r"RTCPeerConnection",
    r"window\.open\s*\(", r"location\.(?:assign|replace)\s*\(", r"location(?:\.href)?\s*=[^=]",
]
# Third-party code, pinned: SHA-256 of each file in vendor/ (line ends as LF). To update one on purpose: replace the
# file, check it against its source (THIRD_PARTY_NOTICES.md), then put the new hash here.
VENDOR_SHA256 = {
    "vendor/ts-fsrs.js": "ad4a4b3b7e259fcbf02764454c8f9db4ea3bf5aae2f473198129ecb7728f1a19",
}
HTML_BAN = [r"<(?:iframe|frame|object|embed|base|form)\b", r"http-equiv=[\"']?refresh"]
REFERRER = '<meta name="referrer" content="no-referrer">'
CSP_ALLOWED = {
    "default-src": {"'none'"}, "script-src": {"'self'"}, "style-src": {"'self'"}, "img-src": {"'self'"},
    "connect-src": {"'self'", "https://api.github.com/repos/"}, "worker-src": {"'self'"}, "manifest-src": {"'self'"},
    "base-uri": {"'none'"}, "form-action": {"'none'"}, "object-src": {"'none'"},
}
CSP_REQUIRED = {"default-src", "script-src", "connect-src", "base-uri", "form-action", "object-src"}
OK_URLS = {"http://www.w3.org/2000/svg"}
# GitHub's API, for the optional cloud sync: named only where it is used (cloud.js) and allowed (the CSP, repository paths only)
FILE_URLS = {"js/cloud.js": {"https://api.github.com"}, "index.html": {"https://api.github.com/repos/"}}
# something shaped like a GitHub access key (fine-grained github_pat_..., or classic ghp_ / gho_ / ghu_ / ghs_ / ghr_)
KEY_LIKE = re.compile(r"github_pat_[A-Za-z0-9_]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}")
OK_EMAILS = {"noreply@anthropic.com"}


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout


def published_files(staged: bool) -> tuple[list[str], set[str]]:
    """The files that would be published, and which of them should be read from the index (staged) rather than disk."""
    if staged:
        changed = set(git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n")) - {""}
        deleted = set(git("diff", "--cached", "--name-only", "--diff-filter=D").split("\n")) - {""}
        files = (set(git("ls-files").split("\n")) - {""} - deleted) | changed
        return sorted(files), changed
    files = set(git("ls-files", "--cached", "--others", "--exclude-standard").split("\n")) - {""}
    return sorted(f for f in files if (ROOT / f).is_file()), set()


def read_bytes(f: str, from_index: bool) -> bytes:
    if from_index:
        return subprocess.run(["git", "show", f":{f}"], cwd=ROOT, capture_output=True, check=True).stdout
    return (ROOT / f).read_bytes()


def check_csp(html_name: str, t: str, errors: list[str]) -> None:
    m = re.search(r'Content-Security-Policy" content="([^"]+)"', t)
    if not m:
        errors.append(f"no Content Security Policy in {html_name}")
        return
    seen = set()
    for part in [p.strip() for p in m.group(1).split(";") if p.strip()]:
        name, *srcs = part.split()
        if name not in CSP_ALLOWED:
            errors.append(f"CSP in {html_name}: directive not on the allow-list: {name}")
            continue
        seen.add(name)
        for s in srcs:
            if s not in CSP_ALLOWED[name]:
                errors.append(f"CSP in {html_name}: source not allowed in {name}: {s}")
    for d in CSP_REQUIRED - seen:
        errors.append(f"CSP in {html_name}: missing {d}")
    first_load = min([i for i in (t.find("<script"), t.find("<link")) if i >= 0] or [len(t)])
    if t.find("Content-Security-Policy") > first_load:
        errors.append(f"CSP in {html_name} comes after a script or stylesheet")
    if re.search(r"<script(?![^>]*\bsrc=)[^>]*>", t):
        errors.append(f"inline script in {html_name}")
    if re.search(r"\son[a-z]+=", t):
        errors.append(f"inline event handler in {html_name}")
    if re.search(r"\sstyle=", t) or "<style" in t:
        errors.append(f"inline style in {html_name} (the CSP blocks it: use the stylesheet)")
    for pat in HTML_BAN:
        if re.search(pat, t, re.I):
            errors.append(f"banned markup {pat} in {html_name}")
    if REFERRER not in t:
        errors.append(f"no no-referrer meta in {html_name}")


def main() -> int:
    staged = "--staged" in sys.argv
    files, from_index = published_files(staged)
    errors: list[str] = []
    texts: dict[str, str] = {}

    for f in files:
        p = Path(f)
        if f.startswith((".private/", ".claude/")) or "/.private/" in f or "/.claude/" in f:
            errors.append(f"private path would be published: {f}")
        ext = p.suffix.lower()
        if p.name not in ALLOWED_NAMES and ext not in ALLOWED_EXT:
            errors.append(f"file type not on the allow-list: {f}")
        if ext == ".json" and f not in ALLOWED_DATA:
            errors.append(f"data file not on the allow-list: {f}")
        try:
            data = read_bytes(f, f in from_index)
        except (OSError, subprocess.CalledProcessError):
            continue
        if len(data) > 5 * 1024 * 1024:
            errors.append(f"file over 5 MB: {f}")
        if ext not in BINARY_EXT:
            texts[f] = data.decode("utf-8", errors="replace")
        if f.startswith("vendor/") and hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest() != VENDOR_SHA256.get(f):
            errors.append(f"{f} is not the pinned copy (VENDOR_SHA256): third-party code changed, or a new file isn't pinned")

    np_file = ROOT / ".private" / "never-publish.txt"
    never = []
    if np_file.exists():
        never = [ln.strip() for ln in np_file.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.startswith("#")]
    if not never:
        errors.append(".private/never-publish.txt is missing or empty (the list of personal strings to block)")

    home_path = re.compile(r"(?:[A-Za-z]:)?[\\/]+(?:Users|home)[\\/]+[A-Za-z0-9._ -]+[\\/]", re.I)
    email = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
    for f, t in texts.items():
        if KEY_LIKE.search(t):  # every text file: an access key must never be published
            errors.append(f"something shaped like a GitHub access key in {f}")
        for s in never:  # every text file, third-party ones included
            if re.search(r"(?<![A-Za-z0-9])" + re.escape(s) + r"(?![A-Za-z0-9])", t, re.I):
                errors.append(f"blocked personal string in {f}")
        if f.startswith(("vendor/", "LICENSES/")):
            continue  # third-party text: checked for personal strings only
        if home_path.search(t):
            errors.append(f"personal folder path in {f}")
        for m in email.findall(t):
            if not m.endswith("@users.noreply.github.com") and m not in OK_EMAILS:
                errors.append(f"e-mail address in {f}: {m}")

    pages = [f for f in texts if (f.startswith("js/") and f.endswith(".js")) or f in APP_FILES
             or (f.startswith("tests/") and f.endswith((".html", ".js", ".css")))]
    for f in [f for f in texts if f.startswith("vendor/") and f.endswith(".js")]:  # third-party code runs in the app too
        for pat in CODE_BAN:
            if re.search(pat, texts[f]):
                errors.append(f"banned call {pat} in {f}")
    for f in pages:
        t = texts[f]
        for u in re.findall(r"(?:https?|wss?|ftp)://[^\s'\"`)]+", t, re.I):
            if u.rstrip(";") not in OK_URLS | FILE_URLS.get(f, set()):  # a CSP source list ends a source with ';'
                errors.append(f"outside address in {f}: {u}")
        if re.search(r"""(?:src=|href=|url\(|['"`])\s*//[A-Za-z0-9]""", t):
            errors.append(f"protocol-relative (//host) address in {f}")
        if f.endswith(".js"):
            for pat in CODE_BAN:
                if re.search(pat, t):
                    errors.append(f"banned call {pat} in {f}")

    for f in [f for f in texts if f.endswith(".html")]:
        check_csp(f, texts[f], errors)

    # the service worker: every app file cached, every cached file present, version in step with js/config.js
    sw = texts.get("sw.js", "")
    listed = re.findall(r"^\s+'([^']+)',$", sw, re.M)
    for f in files:
        if (f.startswith(SW_MUST_CACHE) or f in APP_FILES) and f != "sw.js" and not f.endswith(".py") and f not in listed:
            errors.append(f"service worker does not cache {f}")
    for f in VENDOR_SHA256:
        if f not in files:
            errors.append(f"VENDOR_SHA256 pins {f}, which isn't published")
    for f in listed:
        if f != "./" and f not in files:
            errors.append(f"service worker lists {f}, which isn't published (its install would fail)")
    cfg = texts.get("js/config.js", "")
    app = re.search(r"export const APP = '([a-z0-9-]+)'", cfg)
    ver = re.search(r"export const VERSION = '([0-9]+\.[0-9]+\.[0-9]+)'", cfg)
    swv = re.search(r"const VERSION = '([a-z0-9-]+)-v([0-9.]+)'", sw)
    if not app or not ver or not swv or (swv.group(1), swv.group(2)) != (app.group(1), ver.group(1)):
        errors.append("sw.js VERSION must be '<APP>-v<VERSION>' from js/config.js (bump both for every release)")

    # every module is tested (a new file once went untested for three releases)
    tests_js = texts.get("tests/tests.js", "")
    for f in files:
        if f.startswith("js/") and f.endswith(".js") and f not in TEST_EXEMPT and f"'../{f}'" not in tests_js:
            errors.append(f"tests/tests.js does not import {f}")

    email_cfg = subprocess.run(["git", "config", "user.email"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    if not email_cfg.endswith("@users.noreply.github.com"):
        errors.append("git user.email is not a GitHub noreply address")

    if errors:
        print("RELEASE CHECK FAILED:")
        for e in sorted(set(errors)):
            print("  -", e)
        return 1
    print(f"release check passed ({len(files)} files)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
