@echo off
rem ============================================================
rem  MD Studio - build the launcher
rem  Requires the Rust toolchain (cargo on PATH or in D:\Rust).
rem  Output: ..\MDStudio.exe
rem ============================================================
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where cargo >nul 2>nul
if errorlevel 1 (
  if exist "D:\Rust\cargo\bin\cargo.exe" (
    set "PATH=D:\Rust\cargo\bin;%PATH%"
  ) else (
    echo [error] cargo not found. Install Rust from https://rustup.rs
    pause
    exit /b 1
  )
)

echo Building MD Studio launcher...
cargo build --release
if errorlevel 1 (
  echo.
  echo [error] build failed - see the output above.
  pause
  exit /b 1
)

copy /y "target\release\MDStudio.exe" "..\MDStudio.exe" >nul
if errorlevel 1 (
  echo [error] could not copy the exe to the parent folder.
  pause
  exit /b 1
)

echo.
echo Done: %~dp0..\MDStudio.exe
pause
