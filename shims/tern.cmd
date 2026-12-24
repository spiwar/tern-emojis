@echo off
setlocal DisableDelayedExpansion
if not defined TERN_EMOJI_BUN set "TERN_EMOJI_BUN=bun"
if not defined TERN_EMOJI_LAUNCHER exit /b 127
"%TERN_EMOJI_BUN%" run "%TERN_EMOJI_LAUNCHER%" --shim tern %*
exit /b %errorlevel%
