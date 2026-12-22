// Series helpers for the library grid. No DOM here, so the tests can load this
// file in Node; the app loads it with a <script> tag before app.js.

// Orders series positions as Audiobookshelf stores them: text such as "1",
// "2.5" or "10". Books with no position go last.
function compareSequence(a, b) {
  const na = parseFloat(a);
  const nb = parseFloat(b);
  if (Number.isNaN(na) || Number.isNaN(nb)) {
    return Number(Number.isNaN(na)) - Number(Number.isNaN(nb));
  }
  return na - nb || String(a).localeCompare(String(b));
}

// Groups the books shown in the grid by series.
//
// shown      the books that pass the search and filter
// sendable   every book in the library with an ebook
// series     [{ id, name, books: [{ id, sequence }] }] from the server
//
// Returns [{ id, name, shown, sendable }] sorted by name, with both lists in
// reading order. `sendable` is the whole series, whatever is filtered out of
// `shown`. A book in two series is in both groups. Books in no series come
// last, in a group whose id and name are null.
function groupBySeries(shown, sendable, series) {
  const shownById = new Map(shown.map((b) => [b.id, b]));
  const sendableById = new Map(sendable.map((b) => [b.id, b]));
  const inSeries = new Set();
  const groups = [];

  for (const s of series) {
    const ids = [...s.books]
      .sort((a, b) => compareSequence(a.sequence, b.sequence))
      .map((b) => b.id);
    ids.forEach((id) => inSeries.add(id));
    const pick = (byId) => ids.filter((id) => byId.has(id)).map((id) => byId.get(id));
    const group = {
      id: s.id,
      name: s.name,
      shown: pick(shownById),
      sendable: pick(sendableById),
    };
    if (group.shown.length > 0) groups.push(group);
  }

  groups.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );

  const rest = shown.filter((b) => !inSeries.has(b.id));
  if (rest.length > 0) {
    groups.push({ id: null, name: null, shown: rest, sendable: [] });
  }
  return groups;
}

// What a series' button selects: the books still missing from the Kindle, or
// the whole series when none (or all) of it is there.
function booksToSelect(sendable, isOnKindle) {
  const missing = sendable.filter((b) => !isOnKindle(b));
  return missing.length > 0 ? missing : sendable;
}

if (typeof module !== "undefined") {
  module.exports = { compareSequence, groupBySeries, booksToSelect };
}
