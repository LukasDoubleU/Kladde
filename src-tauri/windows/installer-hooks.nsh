; NSIS hooks, wired up through bundle.windows.nsis.installerHooks in tauri.conf.json.

; --- The publisher moved from "github" to "LukasDoubleU" (bundle.publisher) -----------------------------------------
;
; Tauri's template keeps the install folder under Software\<publisher>\<product>, and the publisher used to be taken
; from the app identifier (io.github.lukasdoubleu.kladde), so v0.13.0 and older wrote Software\github\Kladde. The
; Apps & features entry (Software\Microsoft\Windows\CurrentVersion\Uninstall\Kladde) is keyed by the product name, so
; an upgrade keeps overwriting that one entry and only its Publisher changes. The install folder key is the part that
; moves: without a hand-over an upgrade from a custom folder would install a second copy into the default folder, and
; the interactive "uninstall the old version first" step would run the old uninstaller with an empty folder.
;
; This file is included before the template's own definitions, so the names are written out here instead of using
; ${MANUKEY} and ${MAINBINARYNAME}; scripts/check-installer.ps1 and tests/unit/installer.test.mjs keep them in line
; with tauri.conf.json.

; Takes over the install folder of an installation by the old publisher name: writes it to the new key, which the
; template reads back (it is what the reinstall page hands the old uninstaller as its folder), and makes it the
; default folder unless one was chosen. Runs at the first page, which every interactive and passive install passes,
; and again as the first section, which is the only chance of a silent install (it skips the pages).
Function KladdeAdoptOldPublisherKey
  ReadRegStr $R8 SHCTX "Software\LukasDoubleU\Kladde" ""
  ReadRegStr $R9 SHCTX "Software\github\Kladde" ""
  ${If} $R8 == ""
  ${AndIf} $R9 != ""
  ${AndIf} ${FileExists} "$R9\kladde.exe"
    WriteRegStr SHCTX "Software\LukasDoubleU\Kladde" "" $R9
    ${If} $INSTDIR == "$LOCALAPPDATA\Kladde"
      StrCpy $INSTDIR $R9
    ${EndIf}
  ${EndIf}
FunctionEnd

Function KladdeAdoptOldPublisherKeyPage
  Call KladdeAdoptOldPublisherKey
  ; No page of its own.
  Abort
FunctionEnd

Page custom KladdeAdoptOldPublisherKeyPage

Section "-KladdeAdoptOldPublisherKey"
  Call KladdeAdoptOldPublisherKey
SectionEnd

; The old key has been handed over by the time the files are in place. Only an empty parent key is removed with it.
!macro NSIS_HOOK_POSTINSTALL
  DeleteRegKey SHCTX "Software\github\Kladde"
  DeleteRegKey /ifempty SHCTX "Software\github"
!macroend

; Kladde registers itself for "Open with" and Windows' default apps from inside the app (per user). Ask the
; installed exe to take all of that out again before the uninstaller deletes it. An update installs over the old
; files without uninstalling them, and must keep the registration; the uninstaller also skips this with /UPDATE.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --unregister-integration'
  ${EndIf}
!macroend

; The template only forgets the install folder when "delete app data" is ticked, which a silent uninstall never does.
; Nothing of Kladde stays in the registry after an uninstall (an update keeps it): neither the key of the current
; publisher name nor one of the old publisher name that a hand-over has not reached.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
    DeleteRegKey SHCTX "Software\github\Kladde"
    DeleteRegKey /ifempty SHCTX "Software\github"
  ${EndIf}
!macroend
