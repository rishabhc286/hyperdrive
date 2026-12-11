/*
 * DEV-ONLY (Batch UI-1): captures every screen and state in light and dark mode, at 100 % and at 125/150 %
 * zoom, using Electron's own BrowserWindow.capturePage (no extra dependency). It loads the BUILT renderer
 * (run `npm run build` first) with a fake bridge (preload.cjs, example data only: no accounts, tokens,
 * agent or WinFsp involved).
 *
 *   npm run build
 *   npx electron scripts/ui-screenshots/main.mjs <output folder>
 *
 * (Remove ELECTRON_RUN_AS_NODE from the environment first if it is set.)
 */
import { app, BrowserWindow, nativeTheme } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const renderer = join(here, '..', '..', 'out', 'renderer', 'index.html');
const scriptIndex = process.argv.findIndex((a) => a.endsWith('main.mjs'));
const outDir = resolve(process.argv[scriptIndex + 1] ?? 'ui-screenshots');

const nav = (label) => `[...document.querySelectorAll('nav button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`;
const click = (name) =>
  `(() => { const b = [...document.querySelectorAll('button, a')].find((e) => (e.getAttribute('aria-label') || e.textContent.trim()) === ${JSON.stringify(name)}); if (!b) throw new Error('no button ' + ${JSON.stringify(name)}); b.click(); })()`;
/** Types into a React-controlled input (sets the value the way a keyboard would, then fires "input"). */
const typeInto = (selector, text) =>
  `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const openQuestion = (text) =>
  `[...document.querySelectorAll('summary')].find((s) => s.textContent === ${JSON.stringify(text)}).click()`;
const scrollTo = (selector) => `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'start' })`;

/**
 * name, scenario (preload.cjs), steps run in the page, optional zoom, window width/height and text to wait for.
 * Not captured here: the keyboard focus ring (a hidden window has no keyboard focus); see docs/ui.md checklist.
 */
const SHOTS = [
  { name: '01-home-first-run', scenario: 'empty', steps: [] },
  { name: '02-home-connecting-browser-open', scenario: 'connecting', steps: [click('Connect Dropbox')] },
  { name: '03-home-drive-off', scenario: 'connected', steps: [] },
  { name: '04-home-drive-turning-on', scenario: 'mounting', steps: [] },
  { name: '05-home-drive-on', scenario: 'mounted', steps: [click('Show activity')] },
  { name: '06-home-drive-error-details', scenario: 'failed', steps: [click('Show details')] },
  { name: '07-home-winfsp-missing', scenario: 'prereq', steps: [] },
  { name: '08-home-needs-reconnect', scenario: 'accounts', steps: [] },
  { name: '09-accounts-states', scenario: 'accounts', steps: [nav('Accounts')], height: 1000 },
  { name: '10-accounts-disconnect-confirm', scenario: 'connected', steps: [nav('Accounts'), click('Disconnect Google Drive alex@example.com')], height: 1000 },
  { name: '11-accounts-dropbox-remove-access-confirm', scenario: 'connected', steps: [nav('Accounts'), click('Remove HyperDrive’s access at Dropbox and disconnect alex.box@example.com')], height: 1100 },
  { name: '12-accounts-connect-failed', scenario: 'connect-fails', steps: [nav('Accounts'), click('Connect Dropbox')], until: 'was not connected' },
  { name: '13-accounts-empty', scenario: 'empty', steps: [nav('Accounts')] },
  { name: '14-files', scenario: 'connected', steps: [nav('Files')] },
  { name: '15-files-empty', scenario: 'empty', steps: [nav('Files')] },
  { name: '16-settings', scenario: 'connected', steps: [nav('Settings')], height: 1150 },
  { name: '17-settings-low-disk', scenario: 'lowdisk', steps: [nav('Settings')], height: 1150 },
  { name: '18-settings-clear-cache-confirm', scenario: 'connected', steps: [nav('Settings'), click('Clear cache…')], height: 1150 },
  { name: '19-settings-remove-all-confirm', scenario: 'connected', steps: [nav('Settings'), click('Remove all accounts…')], height: 1150 },
  { name: '20-settings-advanced', scenario: 'connected', steps: [nav('Settings'), `document.querySelector('[aria-controls="advanced-settings"]').click()`, scrollTo('#advanced-settings')] },
  { name: '21-home-125pct', scenario: 'mounted', steps: [], zoom: 1.25 },
  { name: '22-home-150pct', scenario: 'mounted', steps: [], zoom: 1.5 },
  { name: '23-accounts-150pct', scenario: 'accounts', steps: [nav('Accounts')], zoom: 1.5 },
  // Maximized on a 1920 x 1080 screen: the layout must use the width (two columns, side-by-side cards).
  { name: '24-wide-first-run', scenario: 'empty', steps: [], width: 1920, height: 1040 },
  { name: '25-wide-home', scenario: 'accounts', steps: [], width: 1920, height: 1040 },
  { name: '26-wide-accounts', scenario: 'accounts', steps: [nav('Accounts')], width: 1920, height: 1040 },
  { name: '27-wide-settings', scenario: 'connected', steps: [nav('Settings')], width: 1920, height: 1040 },
  { name: '28-wide-files', scenario: 'connected', steps: [nav('Files')], width: 1920, height: 1040 },
  // Added with the second UI-1 round: Files icons and filter, first-run next step, "all set", toast, Help.
  { name: '29-files-folder', scenario: 'connected', steps: [nav('Files'), click('Open Dropbox — alex.box@example.com')], until: 'Old backups.zip', height: 900 },
  { name: '30-files-filter', scenario: 'connected', steps: [nav('Files'), click('Open Dropbox — alex.box@example.com'), typeInto('#files-filter', 'o')], until: 'shown' },
  { name: '31-home-next-step', scenario: 'connect-completes', steps: [click('Connect Dropbox')], until: 'Next step' },
  { name: '32-home-all-set', scenario: 'connected', steps: [click('Turn on drive H:')], until: 'all set' },
  { name: '33-settings-toast', scenario: 'connected', steps: [nav('Settings'), click('20 GB')], until: 'Cache limit set' },
  { name: '34-help', scenario: 'connected', steps: [nav('Help'), openQuestion('Is it safe? What can HyperDrive see?'), openQuestion('Where does HyperDrive keep my data on this PC?')], height: 1000 },
  { name: '35-wide-files-folder', scenario: 'connected', steps: [nav('Files'), click('Open Dropbox — alex.box@example.com')], until: 'Old backups.zip', width: 1920, height: 1040 },
  { name: '37-update-available', scenario: 'update', steps: [] },
  { name: '38-settings-updates', scenario: 'update', steps: [nav('Settings')], height: 1250 },
  { name: '36-narrow-home', scenario: 'mounted', steps: [], width: 600, height: 780 },
];

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function capture(theme, shot) {
  const win = new BrowserWindow({
    width: shot.width ?? 1200,
    height: shot.height ?? 780,
    show: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: theme === 'dark' ? '#0e1117' : '#f3f5f9',
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }
  });
  try {
    await win.loadFile(renderer, { query: { scenario: shot.scenario } });
    win.webContents.setZoomFactor(shot.zoom ?? 1);
    for (let i = 0; i < 50; i++) {
      if (await win.webContents.executeJavaScript(`!!document.querySelector('nav') && !document.body.textContent.includes('Checking the drive')`)) break;
      await delay(100);
    }
    await delay(300);
    for (const step of shot.steps) {
      await win.webContents.executeJavaScript(step);
      await delay(400);
    }
    if (shot.until) {
      let seen = false;
      for (let i = 0; i < 150 && !seen; i++) {
        seen = await win.webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(shot.until)})`);
        if (!seen) await delay(100);
      }
      if (!seen) throw new Error(`"${shot.until}" did not appear`);
    }
    // Wait until nothing on the page is still loading (hidden windows paint lazily).
    for (let i = 0; i < 30; i++) {
      if (await win.webContents.executeJavaScript(`!/Loading|Checking the drive/.test(document.body.textContent)`)) break;
      await delay(100);
    }
    // A hidden window can keep showing an old frame: force a repaint, then capture.
    win.webContents.invalidate();
    await delay(500);
    await win.webContents.capturePage(); // throwaway: makes the hidden window produce a fresh frame
    win.webContents.invalidate();
    await delay(500);
    const image = await win.webContents.capturePage();
    const file = join(outDir, `${theme}-${shot.name}.png`);
    writeFileSync(file, image.toPNG());
    return file;
  } finally {
    win.destroy();
  }
}

// Each capture uses a fresh window; don't quit when one closes.
app.on('window-all-closed', () => undefined);

app.whenReady().then(async () => {
  mkdirSync(outDir, { recursive: true });
  let failures = 0;
  for (const theme of ['light', 'dark']) {
    nativeTheme.themeSource = theme; // the app's "System" theme follows this, like Windows' setting
    for (const shot of SHOTS.filter((s) => !process.env.HD_SHOT || s.name.startsWith(process.env.HD_SHOT))) {
      try {
        console.log('captured', await capture(theme, shot));
      } catch (error) {
        failures++;
        console.error('FAILED', theme, shot.name, error instanceof Error ? error.message : error);
      }
    }
  }
  console.log(failures ? `${failures} screenshot(s) failed` : 'all screenshots captured');
  app.exit(failures ? 1 : 0);
});
