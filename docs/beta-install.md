# Trying HyperDrive (friends beta, v0.1.1)

HyperDrive shows your Google Drive and Dropbox files as a drive letter (H:) in File Explorer. You can open
them with your usual apps. It is **read-only**: it never changes, uploads or deletes anything in your clouds.
Everything runs on your PC; there is no HyperDrive server or HyperDrive account.

## Before you start

- Windows 10 or 11, 64-bit.
- **Google Drive:** HyperDrive is still waiting for Google's approval, so only invited people can connect
  Google Drive. Send the owner the Gmail address you want to use and wait until they say you're added.
  **Dropbox** works for anyone right away.

## Install

1. Download `HyperDrive-Setup-0.1.1.exe` from the link the owner sent (the GitHub release page).
2. Double-click it. Windows shows **"Windows protected your PC"** because the installer isn't signed yet:
   click **More info → Run anyway**.
3. If asked, allow **WinFsp** to install (one admin prompt). WinFsp is the free driver that makes the
   drive letter work. Saying No stops the install and nothing is installed.
4. Finish, and HyperDrive opens. Later, start it from the **Start menu** (right-click → Pin to taskbar if you like).

## Use

1. **Accounts → Connect Google Drive** or **Connect Dropbox**. Your browser opens; sign in and allow access.
   - Google may show **"Google hasn't verified this app"**: that's expected during the beta. Click
     **Continue**, and make sure the **Google Drive** box is ticked.
2. **Home → Turn on drive H:**.
3. Open **H:** in File Explorer and open any file.

Good to know:
- **Google asks you to reconnect about once a week** during the beta (a Google limit for apps that aren't
  approved yet). The app shows **Reconnect** when it's needed.
- Files are downloaded only when you open them. Big videos can take a few seconds to start.

HyperDrive tells you when there is a newer version. Download and run the new installer; your accounts stay.

## Something went wrong?

**Help → Report a problem → Copy log for support**, then paste it in a message to the owner with what you
did and what you saw. The log has no passwords, tokens or file contents.

## Remove it

- To stop HyperDrive's access: **Accounts → Disconnect**. To also cancel the permission at the provider:
  Google: myaccount.google.com → Security → Third-party connections; Dropbox: dropbox.com → Settings →
  Connected apps (or **Remove HyperDrive's access at Dropbox** in the app).
- To uninstall: Windows **Settings → Apps → HyperDrive → Uninstall**. It asks whether to also delete the cache
  and your settings.
