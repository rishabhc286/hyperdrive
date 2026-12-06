# HyperDrive: third-party notices

HyperDrive is free software under the GNU General Public License version 3 only
(`HyperDrive-LICENSE.txt`). Source: https://github.com/rishabhc286/hyperdrive

The Windows installer ships these open-source components. Their licence texts are in this folder
(`resources\licenses` in the installation folder) unless another place is named.

| Component | What it does in HyperDrive | Licence | Licence text |
| --- | --- | --- | --- |
| WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos (https://github.com/winfsp/winfsp) | The driver that shows the read-only drive in Windows; its unmodified MSI installer is run by the HyperDrive installer | GPLv3 with the WinFsp FLOSS exception | `WinFsp-License.txt` |
| Electron (with Chromium and Node.js) | The app window and its main process | MIT (Electron); Chromium and Node.js under their own licences | `LICENSE.electron.txt` and `LICENSES.chromium.html` in the installation folder |
| React, React DOM, Scheduler | The app's screens | MIT | `react-LICENSE.txt`, `react-dom-LICENSE.txt`, `scheduler-LICENSE.txt` |
| Eclipse Temurin (OpenJDK) 21, trimmed with jlink | The Java runtime for the local agent | GPLv2 with the Classpath Exception | `resources\runtime\legal\` |
| Jackson (core, databind, annotations) | JSON in the local agent | Apache License 2.0 | `jackson-*-LICENSE.txt`, `jackson-*-NOTICE.txt` |
| Spring Boot loader and jar-mode tools | Starts the agent from its single jar | Apache License 2.0 | `spring-boot-jarmode-tools-*` files where present; the Apache License 2.0 text is in the Jackson licence files |
| nlohmann/json 3.11.3 | JSON in the drive program | MIT | `nlohmann-json-LICENSE.txt` |

## WinFsp

HyperDrive uses WinFsp under the FLOSS exception in `WinFsp-License.txt`: HyperDrive is
distributed under a free-software licence (GPL-3.0-only), the WinFsp installer is shipped
unmodified as released by the WinFsp project, HyperDrive is not linked or distributed with
proprietary software, and the notice "WinFsp - Windows File System Proxy, Copyright (C) Bill
Zissimopoulos" with a link to https://github.com/winfsp/winfsp is shown in the app (Help → About
HyperDrive) and in the user documentation.
