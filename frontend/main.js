import { app, BrowserWindow, dialog } from 'electron';
import fs from 'fs';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';

// ES Module equivalents for __filename and __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow;
let djangoProcess;
let ownsBackendProcess = false;
let backendLaunchError;
let backendStderrTail = '';
let closeConfirmed = false;
let closeCheckPending = false;
const BACKEND_HEALTH_URL = 'http://127.0.0.1:8000/api/health/';
const BACKEND_START_TIMEOUT_MS = 20000;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function isBackendHealthy() {
  try {
    const response = await fetch(BACKEND_HEALTH_URL, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return false;
    const health = await response.json();
    return health?.status === 'ok';
  } catch {
    return false;
  }
}

async function waitForBackendReady() {
  const deadline = Date.now() + BACKEND_START_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (backendLaunchError) {
      throw backendLaunchError;
    }
    if (
      ownsBackendProcess &&
      (!djangoProcess || djangoProcess.exitCode !== null || djangoProcess.signalCode !== null)
    ) {
      const detail = backendStderrTail.trim() ? `\n\nDetails:\n${backendStderrTail.trim()}` : '';
      throw new Error(
        'The backend process exited before its health check passed. ' +
        `Make sure no other program is using 127.0.0.1:8000.${detail}`,
      );
    }

    if (await isBackendHealthy()) {
      return;
    }

    await delay(250);
  }

  throw new Error(`The backend did not become ready within ${BACKEND_START_TIMEOUT_MS / 1000} seconds.`);
}

function stopBackendProcess() {
  if (!ownsBackendProcess || !djangoProcess) return;
  const proc = djangoProcess;
  djangoProcess = null;
  ownsBackendProcess = false;

  if (proc.exitCode !== null || proc.signalCode !== null) return;

  if (process.platform === 'win32' && proc.pid) {
    execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    proc.kill();
  }
}

function resolveWindowIcon() {
  const candidates = [
    path.join(__dirname, 'build', 'icon.ico'),
    path.join(__dirname, 'build', 'icon.png'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function createWindow() {
  const iconPath = resolveWindowIcon();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: 'लिपिAI — Nepali Writing Studio',
    ...(iconPath ? { icon: iconPath } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Load the compiled React frontend
  mainWindow.loadFile(path.join(__dirname, 'dist', 'index.html'));

  // Intercept the window close event to warn about unsaved changes
  mainWindow.on('close', async (e) => {
    if (closeConfirmed) return;
    e.preventDefault();
    if (closeCheckPending) return;
    closeCheckPending = true;
    try {
      const isDirty = await mainWindow.webContents.executeJavaScript('window.isAppDirty === true');
      if (isDirty) {
        const choice = dialog.showMessageBoxSync(mainWindow, {
          type: 'question',
          buttons: ['Save (Export)', "Don't Save", 'Cancel'],
          title: 'लिपिAI - Unsaved Changes',
          message: 'You have unsaved work. Export a copy before exiting?',
          defaultId: 0,
          cancelId: 2,
        });

        if (choice === 0) {
          const exported = await mainWindow.webContents.executeJavaScript(
            'window.triggerExport ? window.triggerExport() : false',
          );
          if (exported === true) {
            closeConfirmed = true;
            mainWindow.destroy();
          }
        } else if (choice === 1) {
          await mainWindow.webContents.executeJavaScript(
            "localStorage.removeItem('lipiai.wordDraft.v1')",
          );
          closeConfirmed = true;
          mainWindow.destroy();
        }
      } else {
        closeConfirmed = true;
        mainWindow.destroy();
      }
    } catch {
      dialog.showErrorBox(
        'Unable to confirm save',
        'The app could not check whether your work is saved. Keep the window open and try again.',
      );
    } finally {
      closeCheckPending = false;
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    try {
      const alreadyRunning = await isBackendHealthy();
      if (!alreadyRunning) {
        const backendPath = app.isPackaged
          ? path.join(process.resourcesPath, 'backend_api', 'backend_api.exe')
          : path.join(__dirname, '..', 'backend', 'dist', 'backend_api', 'backend_api.exe');

        djangoProcess = spawn(backendPath, [], {
          detached: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        ownsBackendProcess = true;

        // Drain child output continuously so OS pipe buffers never block requests.
        djangoProcess.stdout?.resume();
        djangoProcess.stderr?.on('data', (chunk) => {
          backendStderrTail = (backendStderrTail + chunk.toString('utf8')).slice(-2000);
        });
        djangoProcess.once('error', (error) => {
          backendLaunchError = error;
        });

        await waitForBackendReady();
      }

      createWindow();
    } catch (error) {
      stopBackendProcess();
      dialog.showErrorBox(
        'लिपिAI could not start',
        `The local backend failed to start. ${error.message}\n\nTry reinstalling the app or contact support.`,
      );
      app.quit();
    }
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  stopBackendProcess();
});

