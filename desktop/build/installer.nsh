; HyperDrive installer additions (Batch 18), included by electron-builder (electron-builder.yml, nsis.include).
; Owner decisions 2026-12-06: per-user install (Q2-A); the bundled WinFsp 2.1.25156 is installed quietly when
; WinFsp is missing or older, never downgraded (Q1-A); the uninstaller asks about the cache (default yes),
; accounts/settings/logs (default no) and WinFsp (default no) (Q3-A). Nothing here logs file contents or secrets.

!include "LogicLib.nsh"
!include "WordFunc.nsh"
!include "FileFunc.nsh"
; Needed by electron-builder's default app check, which customCheckAppRunning below still runs.
!include "getProcessInfo.nsh"
Var pid

; The app's file name (electron-builder.yml win.executableName). APP_EXECUTABLE_FILENAME is defined only after this file.
!define HD_APP_EXE "HyperDrive.exe"
!define HD_WINFSP_VERSION "2.1.25156"
!define HD_WINFSP_MSI "${PROJECT_DIR}\installer-staging\winfsp\winfsp.msi"
!define HD_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall"

Var hdWinFspVersion
Var hdWinFspProduct

; Always "only for me": no all-users page and no elevation for HyperDrive itself.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; Finds an installed WinFsp (any version) in the Windows "installed programs" list, both registry views.
; Out: $hdWinFspVersion (highest DisplayVersion, "" if none), $hdWinFspProduct (its MSI product code).
!macro HD_FIND_WINFSP_BODY
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $hdWinFspVersion ""
  StrCpy $hdWinFspProduct ""
  StrCpy $3 0
  hd_view:
    ${If} $3 == 0
      SetRegView 64
    ${Else}
      SetRegView 32
    ${EndIf}
    StrCpy $0 0
  hd_key:
    EnumRegKey $1 HKLM "${HD_UNINSTALL_KEY}" $0
    StrCmp $1 "" hd_view_done
    IntOp $0 $0 + 1
    ReadRegStr $2 HKLM "${HD_UNINSTALL_KEY}\$1" "DisplayName"
    StrCpy $2 $2 7
    StrCmp $2 "WinFsp " 0 hd_key
    ReadRegStr $2 HKLM "${HD_UNINSTALL_KEY}\$1" "DisplayVersion"
    StrCmp $2 "" hd_key
    StrCmp $hdWinFspVersion "" hd_take
    ${VersionCompare} $2 $hdWinFspVersion $4
    StrCmp $4 "1" hd_take hd_key
  hd_take:
    StrCpy $hdWinFspVersion $2
    StrCpy $hdWinFspProduct $1
    Goto hd_key
  hd_view_done:
    IntOp $3 $3 + 1
    IntCmp $3 2 0 hd_view 0
  SetRegView 64
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; Asks HyperDrive to close normally (it turns the drive off and stops its background service), waits up to
; 20 s for HyperDrive.exe, its Java runtime and its drive program in the installation folder to exit, then
; runs electron-builder's own check (which force-closes whatever is left, as Task Manager would).
!macro HD_WAIT_FOR_APP_EXIT_BODY
  Push $0
  Push $1
  StrCpy $1 0
  hd_wait:
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "if ((Get-CimInstance -ClassName Win32_Process | ? { $$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase') -and @('${HD_APP_EXE}','java.exe','hyperdrive-vfs.exe') -contains $$_.Name }).Count -gt 0) { exit 0 } else { exit 1 }"`
    Pop $0
    StrCmp $0 "0" 0 hd_wait_done
    IntOp $1 $1 + 1
    IntCmp $1 20 hd_wait_done
    Sleep 1000
    Goto hd_wait
  hd_wait_done:
  Pop $1
  Pop $0
!macroend

; Runs $5 with parameters $6 elevated ("runas": one UAC prompt) and waits. Out: $7 = its exit code, or
; 1223 when the prompt was refused (another ShellExecute error code otherwise). Uses only NSIS's built-in
; System plugin (StdUtils isn't available to these scripts) and no shell, so paths with spaces or quotes
; in the user name are safe.
!macro HD_RUN_ELEVATED_BODY
  Push $1
  Push $2
  Push $3
  ; SHELLEXECUTEINFOW with SEE_MASK_NOCLOSEPROCESS (0x40); the last member is hProcess.
  System::Call '*(&l4, i 0x40, p $HWNDPARENT, w "runas", w r5, w r6, p 0, i 0, p 0, p 0, p 0, p 0, i 0, p 0, p 0) p .r1'
  System::Call 'shell32::ShellExecuteExW(p r1) i .r2 ?e'
  Pop $7
  ${If} $2 <> 0
    System::Call '*$1(i, i, p, p, p, p, p, i, p, p, p, p, i, p, p .r3)'
    System::Call 'kernel32::WaitForSingleObject(p r3, i -1) i'
    System::Call 'kernel32::GetExitCodeProcess(p r3, *i .r7)'
    System::Call 'kernel32::CloseHandle(p r3)'
  ${ElseIf} $7 == 0
    StrCpy $7 1
  ${EndIf}
  System::Free $1
  Pop $3
  Pop $2
  Pop $1
!macroend

!macro customCheckAppRunning
  nsExec::Exec `"$SYSDIR\cmd.exe" /C taskkill /IM "${HD_APP_EXE}" /FI "USERNAME eq %USERNAME%"`
  Pop $R0
  ${If} $R0 == 0
    DetailPrint "Closing HyperDrive..."
    !ifdef BUILD_UNINSTALLER
      Call un.hdWaitForAppExit
    !else
      Call hdWaitForAppExit
    !endif
  ${EndIf}
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend

!ifndef BUILD_UNINSTALLER

Function hdFindWinFsp
  !insertmacro HD_FIND_WINFSP_BODY
FunctionEnd

Function hdWaitForAppExit
  !insertmacro HD_WAIT_FOR_APP_EXIT_BODY
FunctionEnd

Function hdRunElevated
  !insertmacro HD_RUN_ELEVATED_BODY
FunctionEnd

; WinFsp: installed quietly when missing or older than the bundled one; never downgraded. Runs before any
; HyperDrive file is written, so a refusal or a failure leaves nothing installed.
Function hdEnsureWinFsp
  Call hdFindWinFsp
  ${If} $hdWinFspVersion != ""
    ${VersionCompare} $hdWinFspVersion "${HD_WINFSP_VERSION}" $R0
    ${If} $R0 != "2"
      Return ; same or newer WinFsp already installed: keep it
    ${EndIf}
    StrCpy $R1 "HyperDrive needs a newer version of WinFsp (this PC has $hdWinFspVersion; HyperDrive brings ${HD_WINFSP_VERSION})."
  ${Else}
    StrCpy $R1 "HyperDrive needs WinFsp, a free driver that lets Windows show your Google Drive and Dropbox files as a drive (for example H:)."
  ${EndIf}
  MessageBox MB_OKCANCEL|MB_ICONINFORMATION "$R1$\r$\n$\r$\nWindows will now ask for permission to install it. This is the only step that needs it; HyperDrive itself installs just for you.$\r$\n$\r$\nWinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos$\r$\nhttps://github.com/winfsp/winfsp" /SD IDOK IDOK hd_go
  SetErrorLevel 1602
  Quit
  hd_go:
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=$PLUGINSDIR\winfsp.msi" "${HD_WINFSP_MSI}"
  SetOutPath "$INSTDIR"
  StrCpy $5 "$SYSDIR\msiexec.exe"
  StrCpy $6 '/i "$PLUGINSDIR\winfsp.msi" /qn /norestart /l*v "$TEMP\HyperDrive-WinFsp-install.log"'
  Call hdRunElevated
  StrCpy $R4 $7
  ${If} $R4 == 1223
    MessageBox MB_OK|MB_ICONEXCLAMATION "WinFsp was not installed, so HyperDrive was not installed either. Nothing was changed on this PC.$\r$\n$\r$\nRun the installer again and choose Yes when Windows asks for permission. On a work or school PC, ask your administrator to install WinFsp." /SD IDOK
    SetErrorLevel 1223
    Quit
  ${ElseIf} $R4 == 3010
  ${OrIf} $R4 == 1641
    MessageBox MB_OK|MB_ICONINFORMATION "WinFsp is installed. Windows may need a restart before the HyperDrive drive can be turned on." /SD IDOK
  ${ElseIf} $R4 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "WinFsp could not be installed (error $R4), so HyperDrive was not installed. Nothing else was changed.$\r$\n$\r$\nA PC may block driver installs (for example a work or school PC). Details for support: $TEMP\HyperDrive-WinFsp-install.log" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  Call hdFindWinFsp
  ${If} $hdWinFspVersion == ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "WinFsp did not install correctly, so HyperDrive was not installed. Details for support: $TEMP\HyperDrive-WinFsp-install.log" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
FunctionEnd

!macro customInit
  Call hdEnsureWinFsp
!macroend

; Optional desktop shortcut (Start menu entry is always created). Asked on a new install only; an upgrade
; keeps whatever is there. Silent installs make none.
!macro customInstall
  ${IfNot} ${isUpdated}
  ${AndIfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION "Add a HyperDrive shortcut to the desktop?" IDNO hd_no_shortcut
    CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\${HD_APP_EXE}"
    hd_no_shortcut:
  ${EndIf}
!macroend

!else ; BUILD_UNINSTALLER

Var hdDeleteCache
Var hdDeleteData
Var hdRemoveWinFsp

Function un.hdFindWinFsp
  !insertmacro HD_FIND_WINFSP_BODY
FunctionEnd

Function un.hdWaitForAppExit
  !insertmacro HD_WAIT_FOR_APP_EXIT_BODY
FunctionEnd

Function un.hdRunElevated
  !insertmacro HD_RUN_ELEVATED_BODY
FunctionEnd

; Asks (or, when silent, reads the command line), then removes HyperDrive's own files from this PC.
; Silent defaults = the dialog defaults: cache deleted, accounts/settings/logs kept, WinFsp kept.
; Command-line switches for silent runs: --keep-cache, --delete-app-data, --remove-winfsp.
Function un.hdUninstallCleanup
  StrCpy $hdDeleteCache "1"
  StrCpy $hdDeleteData "0"
  StrCpy $hdRemoveWinFsp "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--keep-cache" $R1
  ${IfNot} ${Errors}
    StrCpy $hdDeleteCache "0"
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${IfNot} ${Errors}
    StrCpy $hdDeleteData "1"
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "--remove-winfsp" $R1
  ${IfNot} ${Errors}
    StrCpy $hdRemoveWinFsp "1"
  ${EndIf}
  Call un.hdFindWinFsp

  ${IfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION "Delete HyperDrive's cache on this PC?$\r$\n$\r$\nThe cache only holds encrypted copies of files you opened, so they open faster next time. Your files in Google Drive and Dropbox are not affected." IDYES hd_q2
    StrCpy $hdDeleteCache "0"
    hd_q2:
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also remove your connected accounts, settings and logs from this PC?$\r$\n$\r$\nChoose No to keep them, so HyperDrive works right away if you install it again.$\r$\nChoose Yes if you are giving this PC away (this also deletes the cache).$\r$\n$\r$\nNothing changes in Google Drive or Dropbox. To also cancel HyperDrive's permission there, see Help in the app before uninstalling." IDNO hd_q3
    StrCpy $hdDeleteData "1"
    hd_q3:
    ${If} $hdWinFspProduct != ""
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also remove WinFsp (version $hdWinFspVersion), the driver HyperDrive uses for its drive?$\r$\n$\r$\nOther programs may use WinFsp too. If you are not sure, choose No." IDNO hd_q_done
      StrCpy $hdRemoveWinFsp "1"
    ${EndIf}
    hd_q_done:
  ${EndIf}
  ${If} $hdDeleteData == "1"
    StrCpy $hdDeleteCache "1"
  ${EndIf}

  ; The app's own cleanup code (old-format files always; the cache when chosen). No window, no network.
  ${If} $hdDeleteCache == "1"
    StrCpy $R1 "--delete-cache"
  ${Else}
    StrCpy $R1 ""
  ${EndIf}
  DetailPrint "Removing HyperDrive's files from this PC..."
  ExecWait '"$INSTDIR\${HD_APP_EXE}" --hyperdrive-uninstall-cleanup $R1' $R2
  DetailPrint "HyperDrive cleanup finished (result $R2)."
  Call un.hdWaitForAppExit

  ${If} $hdDeleteData == "1"
    RMDir /r "$APPDATA\${PRODUCT_NAME}"
  ${EndIf}

  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"

  ${If} $hdRemoveWinFsp == "1"
  ${AndIf} $hdWinFspProduct != ""
    DetailPrint "Removing WinFsp..."
    StrCpy $5 "$SYSDIR\msiexec.exe"
    StrCpy $6 '/x $hdWinFspProduct /qn /norestart'
    Call un.hdRunElevated
    StrCpy $R4 $7
    ${If} $R4 == 1223
      MessageBox MB_OK|MB_ICONINFORMATION "WinFsp was kept (Windows did not give permission). You can remove it in Settings > Apps." /SD IDOK
    ${ElseIf} $R4 != 0
    ${AndIf} $R4 != 3010
      MessageBox MB_OK|MB_ICONEXCLAMATION "WinFsp could not be removed (error $R4). You can remove it in Settings > Apps." /SD IDOK
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Call un.hdUninstallCleanup
  ${EndIf}
!macroend

!endif
