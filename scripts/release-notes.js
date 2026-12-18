// Prints the GitHub release body for a tag: that version's CHANGELOG block
// (every Added / Changed / Fixed / Removed item, as CLAUDE.md requires) plus
// install notes. Used by .github/workflows/release.yml.
//
//   node scripts/release-notes.js v0.2.5 > notes.md

const fs = require("fs");
const path = require("path");

const tag = process.argv[2];
if (!tag) {
  console.error("usage: node scripts/release-notes.js <tag>");
  process.exit(2);
}

const changelog = fs.readFileSync(
  path.join(__dirname, "..", "CHANGELOG.md"),
  "utf8",
);
const heading = `## [${tag}]`;
const start = changelog.indexOf(heading);
if (start === -1) {
  console.error(`CHANGELOG.md has no "${heading}" block`);
  process.exit(1);
}
const afterHeading = changelog.indexOf("\n", start) + 1;
const end = changelog.indexOf("\n---", afterHeading);
const block = changelog.slice(afterHeading, end === -1 ? undefined : end).trim();

process.stdout.write(`${block}

### Install
- **Windows:** run \`ABS2Kindle-win-Setup.exe\`. It replaces an older version and keeps your settings, and from then on ABS2Kindle updates itself.
- **Any Linux:** \`ABS2Kindle.AppImage\` (\`chmod +x\`, then run it). It updates itself too.
- **Debian / Ubuntu, Fedora / openSUSE, Arch:** the \`.deb\`, \`.rpm\` and \`.pkg.tar.zst\` packages. They tell you when a new version is out, but don't update themselves.

You also need [Calibre](https://calibre-ebook.com/download). ABS2Kindle is not affiliated with or endorsed by Amazon or the Audiobookshelf project.
`);
