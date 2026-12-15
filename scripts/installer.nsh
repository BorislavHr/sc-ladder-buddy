; Uninstalling also takes away "Open when StarCraft starts" (main.ts); an update keeps it.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SC Ladder buddy"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "SC Ladder buddy"
  ${endIf}
!macroend
