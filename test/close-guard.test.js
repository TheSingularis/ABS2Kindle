"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createCloseGuard } = require("../src/lib/close-guard");

function setup({ busy = true } = {}) {
  const s = { busy, asked: 0, closed: 0, prevented: 0 };
  const guard = createCloseGuard({
    isBusy: () => s.busy,
    confirmClose: () => {
      s.asked++;
      return new Promise((resolve) => (s.answer = resolve));
    },
    close: () => {
      s.closed++;
      s.tryClose();
    },
  });
  s.tryClose = () => guard({ preventDefault: () => s.prevented++ });
  s.reply = async (ok) => {
    s.answer(ok);
    await new Promise((r) => setImmediate(r));
  };
  return s;
}

test("closes without asking when nothing is being sent", () => {
  const s = setup({ busy: false });
  s.tryClose();
  assert.deepEqual([s.asked, s.prevented], [0, 0]);
});

test("asks once during a send, and stays open if told to keep sending", async () => {
  const s = setup();
  s.tryClose();
  s.tryClose();
  assert.deepEqual([s.asked, s.prevented], [1, 2]);
  await s.reply(false);
  assert.equal(s.closed, 0);
  s.tryClose();
  assert.equal(s.asked, 2, "asks again next time");
});

test("closes during a send when confirmed", async () => {
  const s = setup();
  s.tryClose();
  await s.reply(true);
  assert.deepEqual([s.closed, s.asked, s.prevented], [1, 1, 1]);
});
