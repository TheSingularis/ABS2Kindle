// Temporary: does a real device change on Windows reach watchForChanges?
const { app, BrowserWindow } = require("electron");
const { execFile } = require("child_process");
const fs = require("fs");
const { watchForChanges } = require("../../src/lib/kindle-watch");
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  let checks = 0;
  watchForChanges(win, () => { checks++; });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await sleep(5000);
  const before = checks;
  const vhd = process.env.TEMP + "\\t.vhd";
  fs.writeFileSync(process.env.TEMP + "\\a.txt", `create vdisk file="${vhd}" maximum=20\nselect vdisk file="${vhd}"\nattach vdisk\n`);
  await new Promise((r) => execFile("diskpart", ["/s", process.env.TEMP + "\\a.txt"], (e, o) => { console.log(o, e || ""); r(); }));
  await sleep(6000);
  console.log(`RESULT checks before=${before} after=${checks}`);
  app.exit(checks > before ? 0 : 1);
});
