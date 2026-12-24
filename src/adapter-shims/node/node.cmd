@echo off
setlocal DisableDelayedExpansion
set "PATH=%TERN_EMOJI_ADAPTER_PATH%"
"%TERN_EMOJI_BUN%" run "%TERN_EMOJI_ACP%" "%TERN_EMOJI_REAL_NODE%" %*
exit /b %errorlevel%
