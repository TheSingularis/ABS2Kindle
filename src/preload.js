const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  ping: () => ipcRenderer.invoke("ping"),
  windowMinimize: () => ipcRenderer.send("window-minimize"),
  windowMaximize: () => ipcRenderer.send("window-maximize"),
  windowClose: () => ipcRenderer.send("window-close"),

  // Settings
  getSettings: () => ipcRenderer.invoke("get-settings"),
  saveSettings: (data) => ipcRenderer.invoke("save-settings", data),
  pingServer: (opts) => ipcRenderer.invoke("ping-server", opts),
  testConnection: (opts) => ipcRenderer.invoke("test-connection", opts),
  checkOidcAvailable: (opts) =>
    ipcRenderer.invoke("check-oidc-available", opts),
  checkCalibre: () => ipcRenderer.invoke("check-calibre"),
  checkKcc: (opts) => ipcRenderer.invoke("check-kcc", opts),
  onCalibreStatus: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("calibre-status", handler);
    return () => ipcRenderer.removeListener("calibre-status", handler);
  },

  // OIDC auth — opens a modal browser window with the ABS OIDC flow
  startOidcLogin: (opts) => ipcRenderer.invoke("start-oidc-login", opts),
  // The SSO access token was renewed (or a new sign-in happened).
  onAuthTokenChanged: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("auth-token-changed", handler);
    return () => ipcRenderer.removeListener("auth-token-changed", handler);
  },
  // The SSO session can't be renewed: the user has to sign in again.
  onAuthSignInRequired: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("auth-sign-in-required", handler);
    return () => ipcRenderer.removeListener("auth-sign-in-required", handler);
  },

  // Updates
  getUpdateState: () => ipcRenderer.invoke("get-update-state"),
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  restartToUpdate: () => ipcRenderer.invoke("restart-to-update"),
  onUpdateState: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("update-state", handler);
    return () => ipcRenderer.removeListener("update-state", handler);
  },

  // Diagnostics
  copyDiagnostics: () => ipcRenderer.invoke("copy-diagnostics"),
  openLogFolder: () => ipcRenderer.invoke("open-log-folder"),

  // Libraries
  getLibraries: () => ipcRenderer.invoke("get-libraries"),
  getBooks: (opts) => ipcRenderer.invoke("get-books", opts),
  hasSendableFile: (opts) => ipcRenderer.invoke("has-sendable-file", opts),
  getPersonalized: (opts) => ipcRenderer.invoke("get-personalized", opts),

  // Kindle
  detectKindles: () => ipcRenderer.invoke("detect-kindles"),
  sendToKindle: (opts) => ipcRenderer.invoke("send-to-kindle", opts),
  listKindleBooks: (opts) => ipcRenderer.invoke("list-kindle-books", opts),
  deleteKindleBook: (opts) => ipcRenderer.invoke("delete-kindle-book", opts),
  // A Kindle was plugged in or removed: gets the new device list.
  onKindlesChanged: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("kindles-changed", handler);
    return () => ipcRenderer.removeListener("kindles-changed", handler);
  },
  // Whether the app is using the Kindle: { busy, kind }.
  getKindleActivity: () => ipcRenderer.invoke("get-kindle-activity"),
  onKindleActivity: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("kindle-activity", handler);
    return () => ipcRenderer.removeListener("kindle-activity", handler);
  },
  onTransferProgress: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("transfer-progress", handler);
    return () => ipcRenderer.removeListener("transfer-progress", handler);
  },
  onKindleAsinResolved: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("kindle-asin-resolved", handler);
    return () => ipcRenderer.removeListener("kindle-asin-resolved", handler);
  },
});
