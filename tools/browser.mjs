// Browser for the checks (e2e, screenshots): a separate Chromium, never the system Edge/Chrome.
//
// Why: the system Edge, headless, on our login form, asked Windows for the account password before
// autofill (password manager re-auth). Each try was a failed Windows logon (Security log 4625,
// Logon Type 2, msedge.exe) and Windows locked the account (4740).
//
// So: Chromium installed by Playwright (`npx playwright install chromium`), a fresh temporary profile,
// password manager and autofill off (flags + profile preferences), profile deleted afterwards.
// Same file in postobrobka-app and postobrobka-dashboard.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const INSTALL_HINT = 'Встановіть окремий Chromium для перевірок:  npx playwright install chromium\n' +
  '(або вкажіть BROWSER=<шлях до Chromium / Chrome for Testing>; системний Edge не використовується).';

/** System browsers with the user's settings and password manager: refused. */
function isSystemBrowser(p) {
  const s = p.replace(/\\/g, '/').toLowerCase();
  return /msedge(\.exe)?$/.test(s) || s.includes('/microsoft/edge/') ||
    s.includes('/google/chrome/application/') || s.includes('/applications/google chrome.app/') || s === '/usr/bin/google-chrome';
}

function playwrightChromium() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
  ].filter(Boolean);
  const exes = [
    ['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe'], ['chrome-linux64', 'chrome'], ['chrome-linux', 'chrome'],
    ['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
    ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium']
  ];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const dirs = fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])); // newest first
    for (const d of dirs) {
      for (const parts of exes) {
        const p = path.join(root, d, ...parts);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return '';
}

export function findBrowser() {
  const env = process.env.BROWSER;
  if (env) {
    if (isSystemBrowser(env)) { console.error('BROWSER=' + env + ' — системний браузер не використовується.\n' + INSTALL_HINT); process.exit(2); }
    if (!fs.existsSync(env)) { console.error('Не знайдено BROWSER=' + env); process.exit(2); }
    return env;
  }
  const p = playwrightChromium();
  if (!p) { console.error('Не знайдено Chromium для перевірок.\n' + INSTALL_HINT); process.exit(2); }
  return p;
}

/** Preferences of the temporary profile: nothing to save, fill in or check passwords with. */
const PREFS = {
  credentials_enable_service: false,
  credentials_enable_autosignin: false,
  profile: { password_manager_enabled: false, password_manager_leak_detection: false },
  autofill: { enabled: false, profile_enabled: false, credit_card_enabled: false },
  password_manager: { os_authentication_enabled: false }
};

const FLAGS = [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--password-store=basic', '--use-mock-keychain',
  '--disable-features=PasswordManagerOnboarding,AutofillServerCommunication,PasswordLeakDetection,' +
    'PasswordManagerReauthentication,BiometricAuthenticationForFilling,AutofillEnableAccountWalletStorage',
  '--disable-sync', '--disable-background-networking', '--disable-component-update', '--disable-default-apps'
];

/**
 * Starts the browser with the DevTools port. Returns { proc, profile, kill() }.
 * kill() stops it and deletes the profile; it also runs on process exit.
 */
export function launchBrowser({ port, prefix = 'pb-e2e-' }) {
  const exe = findBrowser();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify(PREFS));
  const proc = spawn(exe, [...FLAGS, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let done = false;
  const kill = () => {
    if (done) return;
    done = true;
    try { proc.kill(); } catch (e) { /* already closed */ }
    // the profile may stay locked for a moment after kill
    for (let i = 0; i < 20; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
    }
  };
  process.on('exit', kill);
  return { proc, profile, exe, kill };
}
