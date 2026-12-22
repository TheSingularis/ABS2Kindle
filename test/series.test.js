const { test } = require("node:test");
const assert = require("node:assert");
const { compareSequence, groupBySeries, booksToSelect } = require("../src/renderer/series");

const book = (id) => ({ id });
const ids = (list) => list.map((b) => b.id);

test("series positions sort as numbers, with unnumbered books last", () => {
  const sorted = [null, "10", "2", "1.5", "", "1", "0"].sort(compareSequence);
  assert.deepStrictEqual(sorted, ["0", "1", "1.5", "2", "10", null, ""]);
});

test("books with no positions keep the server's order", () => {
  const books = ["c", "a", "b"].map(book);
  const series = [{ id: "s", name: "S", books: books.map((b) => ({ id: b.id, sequence: null })) }];
  assert.deepStrictEqual(ids(groupBySeries(books, books, series)[0].shown), ["c", "a", "b"]);
});

test("groups are sorted by name, with books in no series last", () => {
  const books = ["a", "b", "c", "d"].map(book);
  const series = [
    { id: "s2", name: "zebra", books: [{ id: "a", sequence: "1" }] },
    { id: "s1", name: "Apple", books: [{ id: "c", sequence: "2" }, { id: "b", sequence: "1" }] },
  ];
  const groups = groupBySeries(books, books, series);
  assert.deepStrictEqual(groups.map((g) => g.name), ["Apple", "zebra", null]);
  assert.deepStrictEqual(groups.map((g) => ids(g.shown)), [["b", "c"], ["a"], ["d"]]);
  assert.deepStrictEqual(groups[2].sendable, []);
});

test("a filtered series still knows all of its sendable books", () => {
  const [a, b, c] = ["a", "b", "c"].map(book);
  const series = [
    { id: "s", name: "S", books: ["a", "b", "c", "audio"].map((id, i) => ({ id, sequence: `${i + 1}` })) },
    { id: "hidden", name: "Hidden", books: [{ id: "c", sequence: "1" }] },
  ];
  const groups = groupBySeries([b], [a, b, c], series);
  assert.strictEqual(groups.length, 1);
  assert.deepStrictEqual(ids(groups[0].shown), ["b"]);
  assert.deepStrictEqual(ids(groups[0].sendable), ["a", "b", "c"]);
});

test("a book in two series is in both", () => {
  const books = [book("a")];
  const series = ["X", "Y"].map((name) => ({ id: name, name, books: [{ id: "a", sequence: "1" }] }));
  assert.deepStrictEqual(groupBySeries(books, books, series).map((g) => ids(g.shown)), [["a"], ["a"]]);
});

test("selecting a series skips what is already on the Kindle", () => {
  const books = ["a", "b", "c"].map(book);
  const on = (...onIds) => (b) => onIds.includes(b.id);
  assert.deepStrictEqual(ids(booksToSelect(books, on("a"))), ["b", "c"]);
  assert.deepStrictEqual(ids(booksToSelect(books, on())), ["a", "b", "c"]);
  assert.deepStrictEqual(ids(booksToSelect(books, on("a", "b", "c"))), ["a", "b", "c"]);
});
