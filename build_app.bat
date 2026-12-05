@echo off
setlocal

set "PROJECT_ROOT=%~dp0"
set "PYTHON=%PROJECT_ROOT%.venv\Scripts\python.exe"

cd /d "%PROJECT_ROOT%"
if errorlevel 1 goto :fail

if not exist "%PYTHON%" (
    echo Creating the project Python environment...
    python -m venv .venv
    if errorlevel 1 goto :fail
)

echo Installing pinned backend dependencies...
"%PYTHON%" -m pip install -r backend\requirements.txt
if errorlevel 1 goto :fail

echo Generating the Windows application icon...
"%PYTHON%" frontend\scripts\generate_icon.py
if errorlevel 1 goto :fail

echo Building the frozen Django backend...
pushd backend
if errorlevel 1 goto :fail
"%PYTHON%" -m PyInstaller --noconfirm backend_api.spec
if errorlevel 1 goto :fail_popd
popd

echo Installing locked frontend dependencies...
pushd frontend
if errorlevel 1 goto :fail
call npm ci
if errorlevel 1 goto :fail_popd

echo Building the installer...
call npm run app:build
if errorlevel 1 goto :fail_popd
popd

echo.
echo Build complete. Installer output is in frontend\release\
exit /b 0

:fail_popd
popd
:fail
echo Build failed. Review the error above.
exit /b 1
