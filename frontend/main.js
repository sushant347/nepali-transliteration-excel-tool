import { app, BrowserWindow, dialog } from 'electron';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

// ES Module equivalents for __filename and __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow;
let djangoProcess;
let backendLaunchError;
let closeConfirmed = false;
let closeCheckPending = false;
const BACKEND_HEALTH_URL = 'http://127.0.0.1:8000/api/health/';
const BACKEND_START_TIMEOUT_MS = 20000;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForBackendReady() {
  const deadline = Date.now() + BACKEND_START_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (backendLaunchError) {
      throw backendLaunchError;
    }
    if (!djangoProcess || djangoProcess.exitCode !== null || djangoProcess.signalCode !== null) {
      throw new Error('The backend process exited before its health check passed.');
    }

    try {
      const response = await fetch(BACKEND_HEALTH_URL, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        const health = await response.json();
        if (health.status === 'ok') return;
      }
    } catch {
      // The backend may still be starting; retry until the deadline.
    }

    await delay(250);
  }

  throw new Error(`The backend did not become ready within ${BACKEND_START_TIMEOUT_MS / 1000} seconds.`);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    }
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
          cancelId: 2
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
    } catch (err) {
      dialog.showErrorBox(
        'Unable to confirm save',
        'The app could not check whether your work is saved. Keep the window open and try again.',
      );
    } finally {
      closeCheckPending = false;
    }
  });
}

app.whenReady().then(() => {
  // 1. Locate the packaged Django executable
  const backendPath = app.isPackaged
    ? path.join(process.resourcesPath, 'backend_api', 'backend_api.exe')
    : path.join(__dirname, '..', 'backend', 'dist', 'backend_api', 'backend_api.exe');

  // 2. Start Django in the background silently
  djangoProcess = spawn(backendPath, [], { detached: false, windowsHide: true });
  djangoProcess.once('error', (error) => {
    backendLaunchError = error;
  });

  // Show the UI only after its local API is responding.
  waitForBackendReady()
    .then(createWindow)
    .catch((error) => {
      dialog.showErrorBox(
        'लिपिAI could not start',
        `The local backend failed to start. ${error.message}\n\nTry reinstalling the app or contact support.`,
      );
      app.quit();
    });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  if (djangoProcess) {
    djangoProcess.kill();
  }
});
