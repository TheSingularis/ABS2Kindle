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
  // Server certificates: look at one, trust the one that was shown, and hear
  // about requests refused because of one.
  checkCertificate: (opts) => ipcRenderer.invoke("check-certificate", opts),
  trustCertificate: (opts) => ipcRenderer.invoke("trust-certificate", opts),
  onCertificateUntrusted: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("certificate-untrusted", handler);
    return () => ipcRenderer.removeListener("certificate-untrusted", handler);
  },
  checkCalibre: () => ipcRenderer.invoke("check-calibre"),
  checkKcc: (opts) => ipcRenderer.invoke("check-kcc", opts),
  onCalibreStatus: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on("calibre-status", handler);
    return () => ipcRenderer.removeListener("calibre-status", handler);
  },

  // SSO sign-in in the system browser. startOidcLogin resolves when the
  // sign-in has succeeded, failed or been cancelled.
  startOidcLogin: (opts) => ipcRenderer.invoke("start-oidc-login", opts),
  cancelOidcLogin: () => ipcRenderer.invoke("cancel-oidc-login"),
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
