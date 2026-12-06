// Windows desktop wrapper: opens the bundled game (app/ = a copy of ../dist) in its own window.
const { app, BrowserWindow, Menu } = require('electron');
const path = require('path');

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1280, height: 720, minWidth: 800, minHeight: 450,
    backgroundColor: '#121a3a',
    title: 'Stickman Brawl 3D',
    icon: path.join(__dirname, 'app', 'icon.png'),
    webPreferences: { contextIsolation: true, backgroundThrottling: false, devTools: false },   // no devtools = no console cheats
  });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  // F11 toggles full screen
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
});
app.on('window-all-closed', () => app.quit());
