; Removes the "start when I sign in" entry, which would otherwise point at a missing program.
; An update runs the uninstaller too; the setting is kept then.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "net.clearwrite.desktop"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "net.clearwrite.desktop"
  ${endIf}
!macroend
