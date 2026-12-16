Target amd64-unicode
Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestSupportedOS Win10
SetCompressor /FINAL zlib
SetDatablockOptimize off
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WinVer.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DevKilo1.OpenClaw.Bridge"
!define APPROOT "$LOCALAPPDATA\Programs\OpenClaw Bridge"
!define GUID "OpenClawBridge-c1a8bf7227"
Name "OpenClaw Bridge"
OutFile "${OUTPUT}"
InstallDir "${APPROOT}"
BrandingText "Bridge  ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "OpenClaw Bridge"
VIAddVersionKey /LANG=1033 "FileDescription" "OpenClaw Bridge Installer"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Distributed with the included license notices"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ART}"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ART}"
!define MUI_WELCOMEPAGE_TITLE "Install OpenClaw Bridge"
!define MUI_WELCOMEPAGE_TEXT "Bridge brings the desktop app and your OpenClaw gateway together.$\r$\n$\r$\nSetup installs Bridge for this Windows account and adds shortcuts to the desktop and Start menu. Close any running copy of Bridge before continuing.$\r$\n$\r$\nKeep this PC online during the first launch. Bridge will finish preparing the fork and its dependencies.$\r$\n$\r$\nLicense notices are included in the program folder."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Bridge is installed"
!define MUI_FINISHPAGE_TEXT "Launch Bridge to finish setting up OpenClaw. The first launch may take several minutes. Keep the app open until setup is complete.$\r$\n$\r$\nYou can reopen Bridge from the Start menu or your desktop."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Bridge.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Bridge"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "This removes the program files and shortcuts installed by OpenClaw Bridge. Close Bridge before continuing. Your OpenClaw workspace, source checkout, conversations and local profile will be kept."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  SetRegView 64
  SetShellVarContext current
  StrCpy $INSTDIR "${APPROOT}"
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "OpenClaw Bridge requires Windows 10 or later on x64." /SD IDOK
    Abort
  ${EndIf}
  ReadRegStr $0 HKCU "${KEY}" "Owner"
  ${If} $0 != "${GUID}"
    IfFileExists "$INSTDIR\*.*" conflict
    IfFileExists "$DESKTOP\OpenClaw Bridge.lnk" conflict
    IfFileExists "$SMPROGRAMS\OpenClaw Bridge.lnk" conflict
    Goto fresh
    conflict:
      MessageBox MB_OK|MB_ICONSTOP "A folder or shortcut already uses the name OpenClaw Bridge. Setup left it unchanged. Check $INSTDIR and your shortcuts before retrying." /SD IDOK
      Abort
    fresh:
  ${EndIf}
FunctionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext current
  ReadRegStr $0 HKCU "${KEY}" "Owner"
  ${If} $0 != "${GUID}"
  ${OrIf} $INSTDIR != "${APPROOT}"
    MessageBox MB_OK|MB_ICONSTOP "Setup could not confirm this installation. No files were removed." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Section "Bridge"
  SetOutPath "$INSTDIR"
  ClearErrors
  WriteRegStr HKCU "${KEY}" "Owner" "${GUID}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors failed
  WriteRegStr HKCU "${KEY}" "DisplayName" "OpenClaw Bridge"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" ${KIB}
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Bridge.exe,0"
  IfErrors failed
  SetOverwrite on
  !include "${INSTALL}"
  IfErrors failed
  SetOutPath "$INSTDIR"
  CreateShortcut "$SMPROGRAMS\OpenClaw Bridge.lnk" "$INSTDIR\Bridge.exe" "" "$INSTDIR\Bridge.exe" 0
  CreateShortcut "$DESKTOP\OpenClaw Bridge.lnk" "$INSTDIR\Bridge.exe" "" "$INSTDIR\Bridge.exe" 0
  IfErrors failed
  Goto done
  failed:
    MessageBox MB_OK|MB_ICONSTOP "Bridge setup could not finish. Close Bridge and retry from your Windows account." /SD IDOK
    SetErrorLevel 1
    Abort
  done:
SectionEnd

Section "Uninstall"
  SetOutPath "$TEMP"
  ClearErrors
  !include "${DELETE}"
  IfErrors inuse
  Delete "$DESKTOP\OpenClaw Bridge.lnk"
  Delete "$SMPROGRAMS\OpenClaw Bridge.lnk"
  Delete "$INSTDIR\Uninstall.exe"
  DeleteRegKey HKCU "${KEY}"
  RMDir "$INSTDIR"
  Goto done
  inuse:
    MessageBox MB_OK|MB_ICONSTOP "Some program files could not be removed. Close Bridge and run the uninstaller again." /SD IDOK
    SetErrorLevel 1
    Abort
  done:
SectionEnd
