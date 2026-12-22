const { app, safeStorage } = require("electron");
const path = require("path");
const fs = require("fs");

const SETTINGS_PATH = path.join(app.getPath("userData"), "settings.json");

// Kept out of settings.json as plain text. On disk they are one encrypted
// JSON object, base64 encoded, under `secrets`.
const SECRET_KEYS = ["apiKey", "accessToken", "refreshToken"];

// Exported as a plain object so all modules share the same reference.
// loadSettings() and saveSettings() mutate it in-place. Secrets are plain
// text in here; they are only encrypted on disk.
const settingsStore = {};

// Encrypted secrets that couldn't be read, for example because the keyring
// is locked. They stay in the file until the user signs in again.
let lockedSecrets = null;

/**
 * True when the system can protect the secrets: DPAPI on Windows, KWallet or
 * the Secret Service on Linux. Without a keyring, Chromium falls back to a
 * password that is the same everywhere ("basic_text"), which protects
 * nothing, so the secrets then stay readable in a file only the user can open.
 */
function canEncrypt() {
  try {
    if (!safeStorage?.isEncryptionAvailable?.()) return false;
    if (process.platform !== "linux") return true;
    const backend = safeStorage.getSelectedStorageBackend();
    return backend !== "basic_text" && backend !== "unknown";
  } catch {
    return false;
  }
}

function encryptSecrets(secrets) {
  if (!canEncrypt()) return null;
  try {
    const text = JSON.stringify(secrets);
    const encrypted = safeStorage.encryptString(text);
    // Never replace a working sign-in with something that can't be read back.
    if (safeStorage.decryptString(encrypted) !== text) return null;
    return encrypted.toString("base64");
  } catch (e) {
    console.warn("Could not encrypt the sign-in:", e.message);
    return null;
  }
}

function decryptSecrets(encoded) {
  try {
    const text = safeStorage.decryptString(Buffer.from(encoded, "base64"));
    return JSON.parse(text);
  } catch {
    // Not the error itself: a parse error quotes the text it read.
    console.warn("Could not decrypt the saved sign-in");
    return null;
  }
}

/**
 * Replace the settings file in one step, readable by this user only. A crash
 * while writing leaves the old file as it was.
 */
function writeSettingsFile(data) {
  let target = SETTINGS_PATH;
  try {
    target = fs.realpathSync(SETTINGS_PATH); // may be a link to another folder
  } catch {}
  const tmp = `${target}.tmp`;
  fs.rmSync(tmp, { force: true });
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, target);
}

function writeSettings() {
  const data = { ...settingsStore };
  const secrets = {};
  for (const key of SECRET_KEYS) {
    if (data[key] !== undefined) secrets[key] = data[key];
  }
  if (Object.values(secrets).some(Boolean)) lockedSecrets = null;

  if (lockedSecrets) {
    data.secrets = lockedSecrets;
  } else if (Object.keys(secrets).length > 0) {
    const encrypted = encryptSecrets(secrets);
    if (encrypted) {
      for (const key of SECRET_KEYS) delete data[key];
      data.secrets = encrypted;
    }
  }
  writeSettingsFile(data);
}

/** Call after the app's ready event: the keyring isn't available before. */
function loadSettings() {
  let data;
  try {
    if (!fs.existsSync(SETTINGS_PATH)) return;
    data = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8"));
  } catch {
    return; // leave settingsStore empty
  }

  const { secrets, ...rest } = data;
  if (secrets) {
    const decrypted = decryptSecrets(secrets);
    if (decrypted) Object.assign(settingsStore, decrypted);
    else lockedSecrets = secrets;
  }
  // Plain secrets come from an older version, so they are the newer ones if
  // the file has both.
  Object.assign(settingsStore, rest);

  // Encrypt a sign-in saved as plain text, and close the file to other users.
  try {
    if (SECRET_KEYS.some((key) => rest[key] !== undefined)) writeSettings();
    else fs.chmodSync(SETTINGS_PATH, 0o600);
  } catch (e) {
    console.warn("Could not protect the settings file:", e.message);
  }
}

function saveSettings(data) {
  Object.assign(settingsStore, data);
  writeSettings();
}

/** True when a saved sign-in exists but the system wouldn't unlock it. */
function isSignInLocked() {
  return lockedSecrets !== null;
}

module.exports = { settingsStore, loadSettings, saveSettings, isSignInLocked };
