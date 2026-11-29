// Closes every window Boardroom has opened for links and sign-ins, after asking,
// while leaving the main Boardroom window (and its six chats) open.
// Electron pieces are passed in so this can be tested without launching Electron.

function listBrowserWindows(BrowserWindow, mainWindow) {
  return BrowserWindow.getAllWindows().filter(win => win !== mainWindow && !win.isDestroyed());
}

function plural(count) {
  return count === 1 ? '1 browser window' : `${count} browser windows`;
}

async function closeAllBrowserWindows({ BrowserWindow, dialog, mainWindow, forceCloseAfterMs = 1500 }) {
  const windows = listBrowserWindows(BrowserWindow, mainWindow);
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const show = (options) => (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));

  if (windows.length === 0) {
    await show({
      type: 'info',
      buttons: ['OK'],
      message: 'There are no browser windows open.',
      detail: 'Boardroom has not opened any link or sign-in windows that are still open.'
    });
    return { closed: 0, cancelled: false };
  }

  const { response } = await show({
    type: 'warning',
    buttons: ['Cancel', `Close ${plural(windows.length)}`],
    defaultId: 0,
    cancelId: 0,
    message: `Close all ${plural(windows.length)}?`,
    detail: 'This closes every window Boardroom opened for links, including any sign-in windows. ' +
      'The main Boardroom window and your chats stay open.'
  });
  if (response !== 1) {
    return { closed: 0, cancelled: true };
  }

  for (const win of windows) {
    if (!win.isDestroyed()) win.close();
  }

  // A page can refuse to close (a "leave this page?" prompt). The person has
  // already confirmed, so any window still open shortly afterwards is forced shut.
  if (forceCloseAfterMs >= 0) {
    setTimeout(() => {
      for (const win of windows) {
        if (!win.isDestroyed()) win.destroy();
      }
    }, forceCloseAfterMs);
  }

  return { closed: windows.length, cancelled: false };
}

module.exports = {
  closeAllBrowserWindows,
  listBrowserWindows
};
