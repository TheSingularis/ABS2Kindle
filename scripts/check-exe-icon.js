// Fail when a Windows .exe doesn't contain the app icon. build.yml runs it on
// the packaged app and its installer:
//   node scripts/check-exe-icon.js <file.exe> [...]

const fs = require("fs");
const path = require("path");

const ico = fs.readFileSync(path.join(__dirname, "..", "build", "icon.ico"));

/** The images in an .ico file: 16-byte directory entries after a 6-byte header. */
function images(buf) {
  return Array.from({ length: buf.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + i * 16;
    const size = buf.readUInt32LE(entry + 8);
    const offset = buf.readUInt32LE(entry + 12);
    return { width: buf[entry] || 256, data: buf.subarray(offset, offset + size) };
  });
}

const files = process.argv.slice(2);
if (!files.length) throw new Error("Name at least one .exe");
for (const file of files) {
  const exe = fs.readFileSync(file);
  const missing = images(ico).filter(({ data }) => !exe.includes(data));
  if (missing.length) {
    console.error(`${file}: icon missing at ${missing.map((m) => m.width).join(", ")} px`);
    process.exitCode = 1;
  } else {
    console.log(`${file}: app icon found`);
  }
}
