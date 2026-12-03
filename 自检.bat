@echo off
rem ============================================================
rem  MD Studio - quick self-check after building.
rem  Runs MDStudio.exe --no-launch on a sample file, then shows
rem  what it wrote into pending.js.
rem ============================================================
setlocal
chcp 65001 >nul
cd /d "%~dp0"

if not exist "MDStudio.exe" (
  echo [error] MDStudio.exe not found. Run launcher\build.bat first.
  pause
  exit /b 1
)

set "SAMPLE=%TEMP%\mdstudio-selftest.md"
> "%SAMPLE%" echo # Hello
>> "%SAMPLE%" echo.
>> "%SAMPLE%" echo A paragraph with **bold** and $E=mc^2$.
>> "%SAMPLE%" echo.
>> "%SAMPLE%" echo ^| a ^| b ^|
>> "%SAMPLE%" echo ^| --- ^| --- ^|
>> "%SAMPLE%" echo ^| 1 ^| 2 ^|

echo Running: MDStudio.exe --no-launch "%SAMPLE%"
"%~dp0MDStudio.exe" --no-launch "%SAMPLE%"
if errorlevel 1 (
  echo [error] the launcher returned an error.
  del "%SAMPLE%" >nul 2>nul
  pause
  exit /b 1
)

echo.
echo --- pending.js size ---
for %%A in (pending.js) do echo %%~zA bytes
echo.
echo If the size is bigger than 60 bytes, the hand-over worked.
echo Now open index.html in this folder: it should show the sample document.
echo.
del "%SAMPLE%" >nul 2>nul

rem Leave pending.js blank again: it would otherwise keep this sample
rem around, and the launcher only blanks it when a window closes.
> pending.js echo window.__MD_OPEN__ = null;

pause
