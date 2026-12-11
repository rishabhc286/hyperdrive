# App UI and UX (Batch UI-1)

Batch UI-1 makes the desktop app clear for people who aren't technical, without changing what it
does. Only the renderer changed: no IPC, storage, provider, cache or security behaviour. The one
new piece of saved state is the theme choice. It lives in the app window's own `localStorage` under
`hyperdrive.theme`, and nothing else is stored there (owner decision A, 2026-12-03).

## Screens

| Screen | What it holds |
| --- | --- |
| **Home** | First run: "Welcome to HyperDrive" with 3 steps (connect an account, turn on the drive, open it in File Explorer); Connect buttons are in step 1. With an account: the **Drive** card (Turn on / Turn off, Open H: in File Explorer, drive letter, Show activity) and an accounts summary with status chips and Reconnect |
| **Accounts** | Each account with a chip (*Connected*, *Needs reconnect*, *Can't open files*), the reason in one sentence, Reconnect, Disconnect…, Dropbox's Remove access at Dropbox…; Add an account |
| **Files** | Browsing with file-type icons (drawn in the app, no dependency), folders first, dates as “Today, 3:05 PM” / “Yesterday” / “3 Feb”, a **Filter this folder** box (searches the loaded items by name), status chips on All storage. The old Cache column is gone: the list can’t know what is cached, and it said “Not cached” for everything. Opening files is done through the drive |
| **Settings** | Cache (usage bar, presets, custom size, folder, Clear cache…), Updates (Batch 20), Appearance (System / Light / Dark), Remove all accounts from this PC, and **Advanced (for troubleshooting)**, collapsed: streaming settings, local agent, performance counters, About this build |
| **Help** | Plain answers: what HyperDrive does, is it safe, why read-only, offline, Google’s weekly reconnect, WinFsp, where data is kept on this PC, how to remove access, what to try when something doesn’t work. Native `<details>` questions, with buttons to the right screen |
| Bottom of the menu (every screen) | Drive status pill (*Drive off*, *Turning on H:…*, *H: is on*, *Drive problem*; click = Home) and a quick light/dark switch |

**Window size:** the page grows with the window (content up to 72rem wide, centred beyond that). From 70rem (1120 px) wide, Settings shows Cache on the left and Appearance / Drive / Updates / Remove all on the right, first-run step 1 sits beside steps 2 and 3, and account cards on Accounts go side by side when there is room. Narrow windows (under 720 px) move the menu to the top.

"Turn on / Turn off" is the UI word for mount / unmount; "background service" is the local agent.

**The drive panel (2026-12-10 visual refresh):** Home leads with a panel showing the connected clouds feeding one drive. It is
plain while the drive is off and turns solid blue, with a green LED, while the drive is on. The picture
(`DriveMap.tsx`) is decorative (`aria-hidden`); the text next to it says the same. Its lines move only while the drive is
on or turning on, never with Windows animations off. The picture is hidden in windows narrower than 56rem. Menu icons are drawn in the
app (`icons.tsx`, no dependency); on/off settings are real checkboxes drawn as switches. The "Development build" badge
appears only under `npm run dev`.

## Wording rules

- Say what happened, then what to do next, in one or two sentences. No error codes in the main text.
- Problems use one pattern (`Problem.tsx`): message, optional buttons, and **Show details**. Details
  show only HyperDrive's own short code and the time it was shown. Anything that isn't a short
  identifier, or looks like a token (`ya29.`, `sl.`), is never shown (`safeCode`).
- Destructive actions (Disconnect, Remove access at Dropbox, Clear cache, Change folder, Remove all
  accounts) use one confirmation (`ConfirmPanel.tsx`) with two lists: **Removed from this PC** and
  **Not affected**, plus a short note. It takes focus when it opens, Escape cancels, and focus goes
  back to the button that opened it.
- Google's Testing mode: "Google asks you to reconnect about once a week while HyperDrive is in
  testing … Click Reconnect: it takes a few seconds."
- No wording from the old server design ("sign in again", "session expired", "backend").
- **Done messages** ("Cache limit set to 20 GB.", "… was disconnected…", "Removed 2 accounts…") are short toasts in the bottom-right corner (`Toasts.tsx`): read out by screen readers, kept while the pointer or focus is on them, dismissable, gone after 5–12 s depending on length, at most three. **Warnings and problems are never toasts**: they stay next to what they are about.
- **First run:** right after the first account is connected, the Drive card is marked **Next step**. When the user turns the drive on there, it says “You’re all set!” and keyboard focus moves to **Open H: in File Explorer** (the button they pressed is gone by then).

## Style guide

Tokens live in `desktop/src/renderer/src/styles.css`. The light theme is the default; the dark
block appears twice (explicit *Dark*, and *System* while Windows is dark).
`src/main/renderer-styles.test.ts` checks that the two dark blocks match and that every text
colour pair reaches 4.5:1 in both themes. A control run with a too-pale colour made it fail.

| Token | Light | Dark |
| --- | --- | --- |
| Background / card / raised | `#f3f5f9` / `#ffffff` / `#e9edf4` | `#0e1117` / `#171b24` / `#222835` |
| Text / muted | `#161a22` / `#566072` | `#edf0f5` / `#9ca6b8` |
| Accent (links, selected icon) | `#0b57d0` | `#82b1ff` |
| Primary buttons / lit drive panel | `#0b57d0` / `#0b4fc0` | `#2a66dc` / `#164299` |
| OK / warning / problem | `#17753a` / `#8a5c00` / `#c62828` | `#56cf95` / `#efbf5c` / `#ff8a80` |
| Focus ring (2 px, 2 px offset) | `#0b57d0` | `#ffd166` |

- Type: Segoe UI Variable (Segoe UI on older Windows); body 15 px, page titles 30 px, all in `rem`, so Windows display scaling applies.
- Spacing: 4 / 8 / 12 / 16 / 24 / 32 px. Radius: 14 px for cards, 8 px for buttons.
- Buttons: primary (accent), secondary (neutral outline), danger (solid red only on the final confirmation; the button that opens it is red text), at least 32 px tall at 100 %.
- Theme switch: an ink-style circle that spreads from the click point (View Transitions API, built
  into Electron; no dependency). It switches instantly when Windows animations are off
  (`prefers-reduced-motion`) or when the visible theme doesn't change.
- Accessibility: "Skip to main content" link; focus moves to the page heading after switching
  screens; status changes use live regions (`role="status"` / `alert`); every control has a label.

## Screenshots (dev only)

`desktop/scripts/ui-screenshots/` captures every screen and state in light and dark mode (38 shots
per theme, including 125 % and 150 % zoom, a maximized 1920 × 1080 window, Files with icons and the
filter, the first-run next step, “You’re all set”, a toast and Help). It loads the **built** renderer with a fake bridge
(made-up example data: no accounts, tokens, agent or WinFsp) and uses Electron's own
`capturePage`. It is never shipped.

```powershell
cd desktop
npm run build
npx electron scripts/ui-screenshots/main.mjs <output folder>   # remove ELECTRON_RUN_AS_NODE first if set
# $env:HD_SHOT = '12' captures only shots whose name starts with 12
```

Limits: a hidden window has no keyboard focus, so the focus ring isn't captured, and animations
don't run (a toast can look half faded in). Zoom 125/150 %
approximates Windows display scaling but isn't the same thing.

## Batch UI-2: Windows integration (owner approved 2026-12-03)

These change the main process, IPC and two small settings files (approved by the owner; still no
change to accounts, tokens, the cache, provider access or the drive's read path).

- **Window memory** (`main/window-state.ts`): size, position and maximized state are saved in
  `%APPDATA%\HyperDrive\window-state.json` half a second after a change and when the window closes
  (never while minimized). A saved position is reused only if the window's title bar lands on a
  display that exists now (a monitor may have been unplugged); otherwise Windows centres it. Minimum
  window size: 560 × 480.
- **Title bar and background follow the theme** (`main/appearance.ts`, IPC
  `hyperdrive:appearance:set-theme` with exactly `{ theme: 'system' | 'light' | 'dark' }`): the
  renderer sends the choice at start and on every change; main sets `nativeTheme.themeSource` (the
  Windows title bar follows) and the window's background colour, and keeps the choice in
  `appearance.json` so the next start uses the right colours before the page paints (no dark flash in
  light mode).
- **Turn on the drive when HyperDrive starts** (Settings → Drive; off by default; `autoStart` in
  `virtual-drive.json`; IPC `hyperdrive:vfs:get-auto-start` / `set-auto-start` with exactly
  `{ enabled: boolean }`; `main/vfs/auto-start.ts`): at most once per start, only after the agent
  and the accounts are ready, within 2 minutes of start, and never after the user turned the drive on
  or off or changed the letter. A failure shows on Home like any other and isn't retried.
- **Not done: the see-through "Mica" background.** A test window on this PC (Windows 11) showed that
  Mica doesn't appear behind a solid window background, and a fully transparent window didn't show at
  all. Checking it properly needs a look at the real screen, so it was left out.

Checks: `src/main/window-ui2.test.ts` (window state, theme file and IPC payloads, drive settings,
auto-start rules; a control run with a broken rule failed), renderer tests for the Settings → Drive
card and the theme message. The real app was started and closed once (development build, 2026-12-03):
no errors in its log, `appearance.json` written with the theme, `window-state.json` written at close,
the agent stopped normally.

## Manual checklist (light and dark)

Do each row twice: once with Windows in light mode and once in dark mode (Settings →
Personalization → Colors), with the app's theme on *System*. Label each result *Passed live*,
*Failed* or *Not executed*.

| # | Do this | Expected |
| --- | --- | --- |
| 1 | Start the app with no accounts | Home shows "Welcome to HyperDrive" and 3 steps; the pill says *Drive off* |
| 2 | Step 1 → **Connect Dropbox**, finish in the browser | "Your browser opened…" with Cancel, then "Dropbox connected. Next: turn on the drive below." |
| 3 | **Turn on drive H:** | "Turning on drive H:…", then "Drive H: is on"; the pill says *H: is on* on every screen |
| 4 | **Open H: in File Explorer** | Explorer opens at H: |
| 5 | **Turn off** | "Drive H: is off" |
| 6 | While the drive is off, pick a letter that's already in use (for example a USB stick's or DVD drive's letter) and turn on | Plain message ("already used by another drive…") + **Show details** (code and time only) |
| 7 | Accounts → **Disconnect…** → read, press **Escape** | Two lists; Escape closes it and focus returns to Disconnect… |
| 8 | Settings → **Clear cache…** → **Keep cache** | Two lists with the cache size; nothing deleted |
| 9 | Settings → **Remove all accounts…** → **Cancel** | Two lists; nothing removed |
| 10 | Settings → Appearance → **Light**, **Dark**, **System** | Ink-style switch from the clicked button; System follows Windows again |
| 11 | Windows → Accessibility → Visual effects → Animation effects **off**, switch theme | Instant switch, no animation |
| 12 | Keyboard only: Tab from the start | "Skip to main content" first, then the menu; a visible ring on every control; Enter opens a screen and focus lands on its heading |
| 13 | Windows display scaling 125 % and 150 % (Settings → System → Display) | Nothing cut off or overlapping on Home, Accounts and Settings |
| 13b | Maximize the window, then make it small again | Maximized: the page fills the screen (two columns on Home and Settings); small: one column, nothing cut off |
| 14 | Narrator (Win + Ctrl + Enter) on Home and Accounts | Headings, buttons and status changes are read out |
| 14b | Files → open an account → type in **Filter this folder** | Only matching names stay; “N of M shown”; opening another folder clears the filter |
| 14c | Settings → press **20 GB** | “Cache limit set to 20 GB.” appears bottom right and fades after a few seconds; it stays while the pointer is on it |
| 14d | Help → open a few questions; press **Go to Accounts** | Answers are readable; the button opens Accounts |
| 14e | With no accounts: connect one on Home, then **Turn on drive H:** | Drive card marked **Next step**; after turning on: “You’re all set!” and focus on **Open H: in File Explorer** |
| 15 | Settings → **Advanced (for troubleshooting)** | Streaming, local agent, counters and About appear; collapsed again after a restart |
| 15b | Resize and move the window, close HyperDrive, open it again; then maximize, close, open | Opens at the same size and place; then maximized |
| 15c | Settings → Appearance → **Light** with Windows in dark mode, close, open | The title bar is light, and the window doesn't flash dark at start |
| 15d | Settings → Drive → tick **Turn on the drive when HyperDrive starts**, close, open | The drive turns on by itself once the accounts are ready (pill: *H: is on*); untick it and it stays off next time |
| 16 | Clean install (owner, when the installer exists) | Everything above on a PC that never had HyperDrive |
