/**
 * Ask before the window closes while books are being sent.
 *
 * Returns a handler for the window's "close" event. `isBusy()` says whether a
 * send is running, and `confirmClose()` resolves to true to close anyway.
 */
function createCloseGuard({ isBusy, confirmClose, close }) {
  let confirmed = false;
  let asking = false;

  return (event) => {
    if (confirmed || !isBusy()) return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    confirmClose()
      .then((ok) => {
        if (!ok) return;
        confirmed = true;
        close();
      })
      .catch((e) => console.error("Close confirmation failed:", e.message))
      .finally(() => (asking = false));
  };
}

module.exports = { createCloseGuard };
