; Versions up to 0.9.7 installed a private Python with PyTorch for the tab recognition (more than
; 1 GB). The tools are Rust programs now; installing over an old version removes the leftovers.
!macro NSIS_HOOK_PREINSTALL
  RMDir /r "$INSTDIR\LoopStudio-tools-runtime\python"
  RMDir /r "$INSTDIR\LoopStudio-tools-runtime\pdf-to-gp5"
  RMDir /r "$INSTDIR\LoopStudio-tools-runtime\omr"
  Delete "$INSTDIR\install-models.py"
!macroend
