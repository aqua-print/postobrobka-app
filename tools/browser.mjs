// Browser for the checks (e2e, screenshots): Firefox from Playwright. No Chromium, no Edge.
//
// Why: headless Edge, and then Playwright's Chromium too (even with the password manager switched off by
// flags), on our login form asked Windows for the account password — failed Windows logons in the Security
// log (4625, Logon Type 2, Advapi/Negotiate, msedge.exe / chrome.exe), and once the account got locked (4740).
//
// Firefox from Playwright (`npm install`, then `npx playwright install firefox`), a fresh temporary profile,
// saving / filling / generating passwords, form history, address and card autofill and every OS re-auth off.
//
// The checks were written for the Chrome DevTools Protocol; openPage() gives the same small set of calls
// (cdp('Runtime.evaluate' | 'Page.navigate' | 'Page.captureScreenshot' | 'Emulation.setDeviceMetricsOverride' …))
// on top of Playwright, so the checks themselves did not change.
// Same file in postobrobka-app and postobrobka-dashboard.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALL_HINT = 'Потрібен Firefox для перевірок. У папці репозиторію:\n  npm install\n  npx playwright install firefox';

/** Nothing to save, fill in, generate or re-authenticate with: no reason to touch Windows credentials. */
export const FIREFOX_PREFS = {
  'signon.rememberSignons': false,
  'signon.autofillForms': false,
  'signon.autofillForms.http': false,
  'signon.formlessCapture.enabled': false,
  'signon.generation.enabled': false,
  'signon.firefoxRelay.feature': 'disabled',
  'signon.management.page.os-auth.enabled': false,
  'signon.management.page.os-auth.optout': true,
  'signon.storeWhenAutocompleteOff': false,
  'signon.showAutoCompleteFooter': false,
  'browser.formfill.enable': false,
  'extensions.formautofill.addresses.enabled': false,
  'extensions.formautofill.creditCards.enabled': false,
  'extensions.formautofill.reauth.enabled': false,
  'extensions.formautofill.creditCards.reauth.optout': true,
  // no Windows integrated sign-in anywhere, no Windows certificate store
  'network.negotiate-auth.trusted-uris': '',
  'network.automatic-ntlm-auth.trusted-uris': '',
  'network.automatic-ntlm-auth.allow-non-fqdn': false,
  'network.http.windows-sso.enabled': false,
  'security.osclientcerts.autoload': false,
  'security.enterprise_roots.enabled': false,
  // quiet: no updates, telemetry or first-run pages
  'app.update.enabled': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.enabled': false,
  'browser.shell.checkDefaultBrowser': false
};

async function loadPlaywright() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  try {
    return createRequire(path.join(here, '..', 'package.json'))('playwright');
  } catch (e) {
    console.error(INSTALL_HINT);
    process.exit(2);
  }
}

/**
 * Opens one page in a new headless Firefox. Returns:
 *   cdp(method, params) — the DevTools calls the checks use, done with Playwright;
 *   errors — JavaScript errors and console.error of the page;
 *   kill() / close() — closes the browser (the temporary profile goes with it).
 * opts: { width, height, touch }
 */
export async function openPage(opts = {}) {
  const { firefox } = await loadPlaywright();
  let browser;
  try {
    browser = await firefox.launch({ headless: true, firefoxUserPrefs: FIREFOX_PREFS });
  } catch (e) {
    console.error(String(e.message || e).split('\n')[0] + '\n' + INSTALL_HINT);
    process.exit(2);
  }
  const context = await browser.newContext({
    viewport: { width: opts.width || 1440, height: opts.height || 1000 },
    hasTouch: !!opts.touch,
    locale: 'uk-UA',
    timezoneId: 'Europe/Kyiv'
  });
  const page = await context.newPage();
  const errors = [];
  const listeners = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    listeners.forEach((fn) => fn({ method: 'Runtime.exceptionThrown', params: { exceptionDetails: { text: e.message, exception: { description: e.message } } } }));
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    errors.push(m.text());
    listeners.forEach((fn) => fn({ method: 'Runtime.consoleAPICalled', params: { type: 'error', args: [{ value: m.text() }] } }));
  });

  /** An evaluate that lands during a navigation is tried again on the new document. */
  async function evaluate(expression) {
    for (let i = 0; ; i++) {
      try {
        return { result: { value: await page.evaluate(expression) } };
      } catch (e) {
        const msg = String(e.message || e);
        if (i < 20 && /context was destroyed|navigation|Target closed|Cannot find context/i.test(msg)) { await page.waitForTimeout(100); continue; }
        // a page error thrown by the expression itself → like CDP's exceptionDetails
        const text = msg.replace(/^page\.evaluate:\s*/, '').split('\n    at ')[0];
        return { exceptionDetails: { text, exception: { description: text } } };
      }
    }
  }

  async function cdp(method, params = {}) {
    switch (method) {
      case 'Runtime.enable': case 'Page.enable':
      case 'Emulation.setFocusEmulationEnabled': // Playwright pages behave as focused
        return {};
      case 'Emulation.setTouchEmulationEnabled':
        if (!!params.enabled !== !!opts.touch) throw new Error('Дотик задається при відкритті: openPage({ touch: true })');
        return {};
      case 'Emulation.setDeviceMetricsOverride':
        // deviceScaleFactor / mobile are fixed per context in Playwright (and Firefox has no «mobile»); the width is what matters
        await page.setViewportSize({ width: params.width, height: params.height });
        return {};
      case 'Page.navigate':
        await page.goto(params.url, { waitUntil: 'commit' });
        return { frameId: 'main' };
      case 'Runtime.evaluate':
        return evaluate(params.expression);
      case 'Page.captureScreenshot': {
        const buf = await page.screenshot({ fullPage: !!params.captureBeyondViewport, type: 'png' });
        return { data: buf.toString('base64') };
      }
      default:
        throw new Error('browser.mjs: виклик ' + method + ' не підтримується');
    }
  }

  let closed = false;
  const close = async () => { if (closed) return; closed = true; try { await browser.close(); } catch (e) { /* already closed */ } };
  return {
    cdp, errors, page,
    onEvent: (fn) => listeners.push(fn),
    close,
    kill: () => { close(); } // for the scripts' cleanup() lists
  };
}
