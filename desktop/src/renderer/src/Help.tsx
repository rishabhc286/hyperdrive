import type { ReactNode } from 'react';
import type { DiagnosticsApi } from '../../shared/diagnostics';
import { ReportProblemCard } from './SupportLog';

/**
 * Help (Batch UI-1): plain answers to the questions people ask most. Facts only: everything here
 * matches docs/privacy-notes.md, docs/sign-in.md and the app's behaviour. Uses the browser's own
 * <details>/<summary>, which work with the keyboard and screen readers without extra code.
 */
export type HelpTarget = 'home' | 'accounts' | 'settings';

interface Question {
  readonly id: string;
  readonly q: string;
  readonly a: (go: (target: HelpTarget) => void) => ReactNode;
}

const GoButton = ({ to, label, go }: { to: HelpTarget; label: string; go: (target: HelpTarget) => void }) => (
  <button type="button" className="button button-secondary button-small" onClick={() => go(to)}>
    {label}
  </button>
);

export const HELP: readonly Question[] = [
  {
    id: 'what',
    q: 'What does HyperDrive do?',
    a: (go) => (
      <>
        <p>
          It shows your Google Drive and Dropbox files as one drive (H: unless you choose another letter) in File Explorer.
          A file is downloaded when you open it, so the files don’t take space on your PC.
        </p>
        <GoButton to="home" label="Go to Home" go={go} />
      </>
    )
  },
  {
    id: 'safe',
    q: 'Is it safe? What can HyperDrive see?',
    a: () => (
      <>
        <p>
          HyperDrive has no server and no HyperDrive account. It talks straight from this PC to Google and Dropbox, with
          read-only permission: it can list and open your files, never change or delete them.
        </p>
        <p>
          Your sign-in stays on this PC, encrypted for your Windows user. HyperDrive sends no analytics or crash reports. Once a day it asks
          GitHub for the newest version number (you can turn that off in Settings).
        </p>
      </>
    )
  },
  {
    id: 'read-only',
    q: 'Why can’t I change, rename or delete files on the drive?',
    a: () => (
      <p>
        The drive is read-only, so nothing you do on it can harm your cloud files. To edit a file, copy it to your PC first
        (for example to your Desktop), or change it in Google Drive or Dropbox itself.
      </p>
    )
  },
  {
    id: 'offline',
    q: 'Can I open files without the internet?',
    a: () => (
      <p>
        No. Files are downloaded when you open them, so you need an internet connection and a connected account. Files
        you opened before can open faster because HyperDrive keeps encrypted pieces of them (the cache), but that
        isn’t offline access.
      </p>
    )
  },
  {
    id: 'google-week',
    q: 'Why does Google ask me to reconnect every week?',
    a: (go) => (
      <>
        <p>
          HyperDrive is still in Google’s testing stage. While it is, Google ends the connection after about 7 days. Your
          files are fine: click Reconnect on the Accounts screen and allow access again; it takes a few seconds.
        </p>
        <GoButton to="accounts" label="Go to Accounts" go={go} />
      </>
    )
  },
  {
    id: 'winfsp',
    q: 'What is WinFsp?',
    a: () => (
      <p>
        A free, open-source Windows component that lets programs create drives. HyperDrive needs it to create its drive,
        and the HyperDrive installer installs it for you. If Home says it’s missing, run the HyperDrive installer again (or
        install WinFsp from winfsp.dev) and restart HyperDrive.
      </p>
    )
  },
  {
    id: 'where',
    q: 'Where does HyperDrive keep my data on this PC?',
    a: (go) => (
      <>
        <ul>
          <li>
            Your sign-in for each account: <code>%APPDATA%\HyperDrive\accounts</code>, encrypted for your Windows user.
          </li>
          <li>
            The cache (pieces of files you opened): <code>%LOCALAPPDATA%\HyperDrive\cache</code> unless you chose another folder in
            Settings. It is encrypted, and its file names don’t show your file names.
          </li>
          <li>
            Settings such as the drive letter and cache size: <code>%APPDATA%\HyperDrive</code>.
          </li>
          <li>
            The log (for troubleshooting, without sign-in codes or file names): <code>%APPDATA%\HyperDrive\logs</code>, at
            most about 20 MB.
          </li>
        </ul>
        <GoButton to="settings" label="Go to Settings" go={go} />
      </>
    )
  },
  {
    id: 'remove',
    q: 'How do I remove HyperDrive’s access?',
    a: (go) => (
      <>
        <ul>
          <li>
            <strong>Disconnect</strong> (Accounts) deletes the account’s sign-in and cache from this PC.
          </li>
          <li>
            Dropbox: <strong>Remove access at Dropbox</strong> (Accounts) also asks Dropbox to cancel HyperDrive’s
            permission. You can check it in Dropbox under Settings → Connected apps.
          </li>
          <li>
            Google: open myaccount.google.com/permissions and remove HyperDrive. That removes it for that Google account on
            all your PCs.
          </li>
          <li>
            Giving away this PC? Use <strong>Remove all accounts from this PC</strong> in Settings.
          </li>
        </ul>
        <GoButton to="accounts" label="Go to Accounts" go={go} />
      </>
    )
  },
  {
    id: 'trouble',
    q: 'Something isn’t working. What can I try?',
    a: (go) => (
      <>
        <ol>
          <li>On Home, turn the drive off and on again.</li>
          <li>On Accounts, reconnect any account that says “Needs reconnect” or “Can’t open files”.</li>
          <li>In Settings → Advanced, restart the background service.</li>
          <li>Close HyperDrive and open it again.</li>
        </ol>
        <p>
          When you report a problem, open <strong>Show details</strong> on the message and include the short code and time
          it shows, and use <strong>Copy log for support</strong> below. Never share passwords or codes from your browser.
        </p>
        <GoButton to="home" label="Go to Home" go={go} />
      </>
    )
  }
];

export function Help({
  onNavigate,
  diagnostics
}: {
  onNavigate: (target: HelpTarget) => void;
  diagnostics?: DiagnosticsApi | undefined;
}) {
  return (
    <section aria-labelledby="help-title">
      <h1 id="help-title">Help</h1>
      <p className="muted">Answers to common questions. Select a question to open it.</p>
      <div className="faq">
        {HELP.map((item) => (
          <details key={item.id} className="faq-item">
            <summary>{item.q}</summary>
            <div className="faq-answer">{item.a(onNavigate)}</div>
          </details>
        ))}
      </div>
      <ReportProblemCard diagnostics={diagnostics} />
      <AboutCard />
    </section>
  );
}

/**
 * Batch 18: credits for the open-source parts HyperDrive ships with. The WinFsp notice and repository
 * link are a condition of WinFsp's FLOSS exception (its License.txt) and must stay visible here.
 */
export function AboutCard() {
  return (
    <article className="card" aria-labelledby="about-title">
      <h2 id="about-title">About HyperDrive</h2>
      <p>
        HyperDrive is free, open-source software under the GNU General Public License version 3:
        github.com/rishabhc286/hyperdrive
      </p>
      <p>
        <strong>WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos</strong>
        <br />
        github.com/winfsp/winfsp
      </p>
      <p className="muted">
        HyperDrive also includes Electron, Chromium, Node.js, React, a Java runtime (Eclipse Temurin, OpenJDK), Jackson
        and nlohmann/json. Their licences are in the <code>resources\licenses</code> folder where HyperDrive is
        installed.
      </p>
    </article>
  );
}
