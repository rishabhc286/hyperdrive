# Troubleshooting HyperDrive

Something isn't working? Go through these in order. Nothing here can harm your files in Google Drive
or Dropbox: the drive is read-only.

## 1. Check these first

1. **Is the internet working?** Files are downloaded when you open them, so HyperDrive needs a
   connection. Open a website to check.
2. **Home: is the drive on?** If Home says the drive is off, click **Turn on drive H:**. If it shows a
   problem, do what the message says.
3. **Accounts: does an account say "Needs reconnect"?** Click **Reconnect** and allow access again.
   Google asks for this about every 7 days while HyperDrive is in Google's testing stage; that is
   normal.
4. **Turn the drive off and on again** (Home).
5. **Restart the background service:** Settings → Advanced → **Restart agent**.
6. **Close HyperDrive and open it again.** If HyperDrive was closed with Task Manager, wait 15
   seconds first so its parts can stop.
7. **Restart Windows** if the drive still won't turn on, especially right after installing WinFsp.

## 2. Common messages

| Message (short) | What to do |
| --- | --- |
| "HyperDrive needs WinFsp … isn't installed" | Run the HyperDrive installer again (it installs WinFsp; choose **Yes** when Windows asks for permission), or install WinFsp from winfsp.dev, then restart HyperDrive |
| The installer says "WinFsp was not installed, so HyperDrive was not installed either" | Run the installer again and choose **Yes** when Windows asks. On a work or school PC, ask your administrator to install WinFsp. The details are in `%TEMP%\HyperDrive-WinFsp-install.log` |
| "Windows didn't let WinFsp create the drive" | Restart Windows. On a work or school PC, drivers may be blocked: ask your administrator to allow WinFsp |
| "That drive letter is already used" | Choose another letter on Home, then turn the drive on |
| "Check your internet connection" | Wait until the connection is back, then try again |
| "Needs reconnect" on an account | Accounts → Reconnect |
| "Cache paused: low disk space" | Free some space on that drive, or choose a smaller cache in Settings. Files still open; they just aren't kept |
| "A file changed in the cloud while it was open" | Close the file and open it again |

Every message has **Show details** with a short code and the time. Include both when you ask for
help.

## 3. Find the log

HyperDrive keeps a log of what it did, on your PC only:

- **Help → Report a problem → Open logs folder**, or
- press Windows + R, type `%APPDATA%\HyperDrive\logs` and press Enter.

The current file is `hyperdrive.log`. Older ones are `hyperdrive.1.log`, `hyperdrive.2.log` and
`hyperdrive.3.log`. All together they never pass about 20 MB.

## 4. Send the log safely

1. Help → Report a problem → **Copy log for support**.
2. Paste it into a text editor (Notepad) and **read it over**. HyperDrive has already removed sign-in
   codes, tokens, email addresses, file and folder names and your Windows user name. If you still see
   something private, delete that line.
3. Paste it into your message (for example a GitHub issue), together with the code and time from
   **Show details**.

HyperDrive never uploads the log. **Never share passwords, or codes and links from your browser's
sign-in pages.**

## 5. If support asks for more detail

Settings → Advanced → **Detailed logging** → on, restart HyperDrive, do what went wrong again, then
copy the log as above. Turn detailed logging off afterwards: the log fills up faster with it.

## For developers

The failure cases and how they're tested: [reliability-checklist.md](reliability-checklist.md).
How the log works: [ADR 0013](adr/0013-local-diagnostics-log.md).
