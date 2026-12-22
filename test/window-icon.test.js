"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");

const { ICON_PATH, setWindowIcons } = require("../src/lib/window-icon");

function openWindow(platform) {
  const app = new EventEmitter();
  setWindowIcons(app, platform);
  const icons = [];
  const win = new EventEmitter();
  win.setIcon = (icon) => icons.push(icon);
  app.emit("browser-window-created", {}, win);
  return { win, icons };
}

test("a Linux window gets the icon when created and each time it is shown", () => {
  const { win, icons } = openWindow("linux");
  assert.deepStrictEqual(icons, [ICON_PATH]);
  win.emit("show");
  assert.deepStrictEqual(icons, [ICON_PATH, ICON_PATH]);
});

test("a Windows window keeps the icon from the .exe", () => {
  const { win, icons } = openWindow("win32");
  win.emit("show");
  assert.deepStrictEqual(icons, []);
});

test("the window icon matches the packaged app icon", () => {
  const packaged = path.join(__dirname, "../build/icons/256x256.png");
  assert.ok(fs.readFileSync(ICON_PATH).equals(fs.readFileSync(packaged)));
});
