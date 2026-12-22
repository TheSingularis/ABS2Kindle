// ── Settings cache (for cover URLs etc) ──────────────────────
let settingsForRenderer = {};

async function initSettings() {
  settingsForRenderer = await window.api.getSettings();
}

// ── Icon helper ───────────────────────────────────────────────
// Returns an SVG element referencing the sprite symbol by id.
function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("icon");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#icon-${id}`);
  svg.appendChild(use);
  return svg;
}

// Returns an SVG icon as an HTML string (for innerHTML templates).
function iconHtml(id) {
  return `<svg class="icon"><use href="#icon-${id}"></use></svg>`;
}

// ── Confirm dialog ────────────────────────────────────────────
// Asks a yes/no question in the app's own style. Resolves to true only when
// the confirm button is pressed; Cancel, Escape and a click outside are "no".
function confirmDialog({ title, body, confirmLabel }) {
  const overlay = document.getElementById("confirm-overlay");
  const okBtn = document.getElementById("btn-confirm-ok");
  const cancelBtn = document.getElementById("btn-confirm-cancel");
  document.getElementById("confirm-title").textContent = title;
  document.getElementById("confirm-body").textContent = body;
  okBtn.textContent = confirmLabel;

  const previousFocus = document.activeElement;
  overlay.classList.remove("hidden");
  cancelBtn.focus();

  return new Promise((resolve) => {
    const finish = (answer) => {
      overlay.classList.add("hidden");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      overlay.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey, true);
      previousFocus?.focus?.();
      resolve(answer);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBackdrop = (e) => {
      if (e.target === overlay) finish(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      } else if (e.key === "Tab") {
        // Keep the focus on the dialog's two buttons.
        e.preventDefault();
        (document.activeElement === cancelBtn ? okBtn : cancelBtn).focus();
      }
    };
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    overlay.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey, true);
  });
}

// ── Navigation ────────────────────────────────────────────────
const views = {
  home: document.getElementById("view-home"),
  library: document.getElementById("view-library"),
  settings: document.getElementById("view-settings"),
  kindle: document.getElementById("view-kindle"),
};

let currentView = null;

function showView(name) {
  // Refresh Kindle state when leaving the kindle view
  if (currentView === "kindle" && name !== "kindle" && selectedKindle) {
    refreshKindles();
  }
  currentView = name;
  Object.entries(views).forEach(([k, el]) => {
    el.classList.toggle("hidden", k !== name);
  });
  document
    .getElementById("nav-home")
    .classList.toggle("active", name === "home");
  document
    .getElementById("nav-library")
    .classList.toggle("active", name === "library");
  document
    .getElementById("nav-settings")
    .classList.toggle("active", name === "settings");

  // The selection is shared by every view, so mark it on whichever cards show.
  syncSelectedCards();
}

document.getElementById("nav-library").addEventListener("click", () => {
  showView("library");
  if (allBooks.length === 0) loadLibrary();
});
document.getElementById("nav-home").addEventListener("click", () => {
  showView("home");
  loadHome();
});
document.getElementById("nav-settings").addEventListener("click", () => {
  showView("settings");
  // Re-position the slider now that the panel is visible and has layout.
  requestAnimationFrame(() => {
    const active = document.querySelector(".auth-pill-btn.active");
    if (active) positionPillSlider(active);
  });
});

// ── Settings tabs ─────────────────────────────────────────────
// Server, Comics, Updates and Help each have a tab; the last one picked stays
// open when Settings is shown again.
function showSettingsTab(name) {
  document.querySelectorAll(".settings-tab").forEach((tab) => {
    const on = tab.dataset.tab === name;
    tab.classList.toggle("active", on);
    tab.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll(".settings-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.id !== `settings-panel-${name}`);
  });
  if (name === "server") {
    // The pill slider needs layout to measure its buttons.
    requestAnimationFrame(() => {
      const active = document.querySelector(".auth-pill-btn.active");
      if (active) positionPillSlider(active);
    });
  }
}

document.querySelectorAll(".settings-tab").forEach((tab) =>
  tab.addEventListener("click", () => showSettingsTab(tab.dataset.tab)),
);

// ── Kindle Detection ──────────────────────────────────────────
let detectedKindles = [];
let selectedKindle = null;

// Sanitized stems of files currently on the selected Kindle.
// Updated whenever Kindle books are loaded; used to badge library cards.
let kindleBookStems = new Set();
// Cleanup fn for the current background ASIN resolution listener.
let cancelAsinListener = null;

// Shared sanitizer — matches the filename sanitization used during send.
const sanitizeTitle = (s) => s.replace(/[<>:"/\\|?*]/g, "_");

async function refreshKindles() {
  const list = document.getElementById("device-list");
  list.innerHTML = '<div class="no-device">Scanning…</div>';
  detectedKindles = await window.api.detectKindles();
  console.log("Detected Kindles:", detectedKindles);
  renderKindleSidebar();
}

function renderKindleSidebar() {
  const list = document.getElementById("device-list");

  if (detectedKindles.length === 0) {
    list.innerHTML = '<div class="no-device">No Kindle detected</div>';
    selectedKindle = null;
    kindleBookStems.clear();
    applyFilters();
    updateBottomBar();
    return;
  }

  // Check if any entry is a "busy" error (device seen but USB held by OS daemon)
  const busyEntry = detectedKindles.find((d) => d.error === "busy");
  if (busyEntry) {
    list.innerHTML = `
      <div class="no-device device-busy">
        ${iconHtml("alert")} <strong>${busyEntry.name}</strong> detected but busy<br>
        <span class="device-busy-hint">Another app is using the Kindle.<br>Close it, then unplug and replug the Kindle.</span>
      </div>`;
    selectedKindle = null;
    updateBottomBar();
    return;
  }

  // The scan itself failed, so there may be a Kindle we can't see
  const failedEntry = detectedKindles.find((d) => d.error === "scan-failed");
  if (failedEntry) {
    list.innerHTML = `
      <div class="no-device device-busy">
        ${iconHtml("alert")} <strong>Couldn't check for a Kindle</strong><br>
        <span class="device-busy-hint"></span>
      </div>`;
    list.querySelector(".device-busy-hint").textContent =
      `${failedEntry.detail} Unplug the Kindle, plug it back in, then refresh.`;
    selectedKindle = null;
    updateBottomBar();
    return;
  }

  list.innerHTML = "";
  detectedKindles.forEach((device, i) => {
    const el = document.createElement("div");
    el.className = "device-entry" + (i === 0 ? " selected" : "");
    el.innerHTML = `
      <div class="device-name">${iconHtml("smartphone")} ${device.name}</div>
      <div class="device-sub">${device.bookCount} book${device.bookCount !== 1 ? "s" : ""} on device</div>
    `;
    el.addEventListener("click", () => {
      document
        .querySelectorAll(".device-entry")
        .forEach((d) => d.classList.remove("selected"));
      el.classList.add("selected");
      selectedKindle = device;
      updateBottomBar();
      openKindleView(device);
    });
    list.appendChild(el);

    // Auto-select first device found
    if (i === 0) {
      selectedKindle = device;
      // Load Kindle books in the background immediately so on-Kindle badges
      // are accurate as soon as the device is detected, without waiting for
      // the user to open the Kindle view.
      loadKindleBooks(device).catch(() => {});
    }
  });

  updateBottomBar();
}

document
  .getElementById("refresh-devices")
  .addEventListener("click", refreshKindles);

// Auto-detect on load
refreshKindles();

// ── Kindle Device View ────────────────────────────────────────
async function openKindleView(device) {
  document.getElementById("kindle-view-title").textContent = device.name;
  document.getElementById("kindle-view-subtitle").textContent =
    device.storageName ? device.storageName : "";
  showView("kindle");
  await loadKindleBooks(device);
}

async function loadKindleBooks(device) {
  const listEl = document.getElementById("kindle-book-list");
  listEl.innerHTML = '<div class="empty-state">Loading books…</div>';

  // Cancel any in-flight ASIN resolution from a previous device/load
  if (cancelAsinListener) {
    cancelAsinListener();
    cancelAsinListener = null;
  }

  const result = await window.api.listKindleBooks({ device });

  if (!result.ok) {
    listEl.innerHTML = `<div class="empty-state">Error: ${result.error}</div>`;
    return;
  }

  if (result.files.length === 0) {
    listEl.innerHTML =
      '<div class="empty-state">No books on this Kindle.</div>';
    return;
  }

  // Build lookups for matching Kindle files back to ABS library items.
  // Priority: ASIN (definitive) → sanitized title stem (fallback).
  const bookByAsin = new Map();
  const bookByTitle = new Map();
  for (const book of knownBooks.values()) {
    const asin = book.media?.metadata?.asin;
    const title = book.media?.metadata?.title;
    if (asin) bookByAsin.set(asin, book);
    if (title) bookByTitle.set(sanitizeTitle(title), book);
  }

  // Strip extension from filename to get the safe title key
  const stemFromFilename = (fname) => fname.replace(/\.[^.]+$/, "");

  // Populate the kindle stem set and re-render the library grid so "on Kindle"
  // badges appear immediately without requiring a manual refresh.
  // Track both ASIN and title-stem so renderGrid can match either way.
  kindleBookStems.clear();
  for (const { filename, asin } of result.files) {
    if (asin) {
      // Store the ASIN directly so renderGrid can look it up
      kindleBookStems.add(`asin:${asin}`);
    }
    kindleBookStems.add(stemFromFilename(filename));
  }
  // Re-render badges while preserving any active search/sort/filter.
  applyFilters();

  listEl.innerHTML = "";
  const rowMap = new Map(); // filename → row element, for live ASIN updates
  result.files.forEach(({ filename, asin }) => {
    const stem = stemFromFilename(filename);
    // ASIN match is definitive; fall back to sanitized title stem
    const matchedBook =
      (asin && bookByAsin.get(asin)) ?? bookByTitle.get(stem) ?? null;
    const hasCover = matchedBook && matchedBook.media?.coverPath;
    const displayTitle = matchedBook?.media?.metadata?.title ?? stem;
    const displayAuthor = matchedBook?.media?.metadata?.authorName ?? "";

    const row = document.createElement("div");
    row.className = "kindle-book-row";
    row.dataset.filename = filename;
    row.dataset.inLibrary = matchedBook ? "true" : "false";

    // Cover thumbnail
    const thumbEl = document.createElement("div");
    thumbEl.className = "kindle-book-thumb";
    if (hasCover) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.src = `${settingsForRenderer.serverUrl}/api/items/${matchedBook.id}/cover?token=${settingsForRenderer.authToken}`;
      img.alt = "";
      img.onerror = () => {
        img.remove();
        thumbEl.appendChild(icon("book"));
      };
      thumbEl.appendChild(img);
    } else {
      thumbEl.appendChild(icon("book"));
    }

    // Text block
    const textEl = document.createElement("div");
    textEl.className = "kindle-book-text";

    const nameEl = document.createElement("span");
    nameEl.className = "kindle-book-name";
    nameEl.textContent = displayTitle;
    nameEl.title = filename;
    textEl.appendChild(nameEl);

    if (displayAuthor) {
      const authorEl = document.createElement("span");
      authorEl.className = "kindle-book-author";
      authorEl.textContent = displayAuthor;
      textEl.appendChild(authorEl);
    }

    const removeBtn = document.createElement("button");
    removeBtn.className = "secondary kindle-remove-btn";
    removeBtn.title = "Remove from Kindle";
    removeBtn.setAttribute("aria-label", `Remove ${displayTitle} from Kindle`);
    removeBtn.appendChild(icon("trash"));
    removeBtn.addEventListener("click", async () => {
      // On Windows the match can arrive after the list is drawn, so read the
      // title and the match again now.
      const inLibrary = row.dataset.inLibrary === "true";
      const confirmed = await confirmDialog({
        title: "Remove this book from your Kindle?",
        body:
          `“${nameEl.textContent}” will be deleted from ${device.name}. ` +
          (inLibrary
            ? "It stays in Audiobookshelf, so you can send it again."
            : "It doesn't match a book in your library, so this may be your only copy. You can't undo this."),
        confirmLabel: "Remove",
      });
      if (!confirmed) return;
      removeBtn.disabled = true;
      removeBtn.innerHTML = "";
      removeBtn.appendChild(icon("trash"));
      const res = await window.api.deleteKindleBook({ device, filename });
      if (res.ok) {
        row.classList.add("kindle-row-removed");
        // Fade out then remove
        setTimeout(() => row.remove(), 300);
        // Update book count in sidebar
        device.bookCount = Math.max(0, (device.bookCount ?? 1) - 1);
        document
          .querySelectorAll(".device-entry.selected .device-sub")
          .forEach((el) => {
            el.textContent = `${device.bookCount} book${device.bookCount !== 1 ? "s" : ""} on device`;
          });
      } else {
        removeBtn.disabled = false;
        removeBtn.innerHTML = "";
        removeBtn.appendChild(icon("trash"));
        // Show inline error
        let errEl = row.querySelector(".kindle-remove-error");
        if (!errEl) {
          errEl = document.createElement("span");
          errEl.className = "kindle-remove-error";
          row.appendChild(errEl);
        }
        errEl.textContent = res.error;
      }
    });

    row.appendChild(thumbEl);
    row.appendChild(textEl);
    row.appendChild(removeBtn);
    listEl.appendChild(row);
    rowMap.set(filename, { row, thumbEl, nameEl });
  });

  // Subscribe to background ASIN resolution events (Windows MTP only).
  // As each ASIN arrives, update the cover/title and re-badge the grid.
  let pendingAsin = result.files.filter(
    ({ asin, filename }) => !asin && /\.(azw3|mobi|azw)$/i.test(filename),
  ).length;
  if (pendingAsin > 0) {
    cancelAsinListener = window.api.onKindleAsinResolved(
      ({ filename, asin }) => {
        pendingAsin--;
        if (asin) {
          kindleBookStems.add(`asin:${asin}`);
          applyFilters();
          const entry = rowMap.get(filename);
          const matchedBook = bookByAsin.get(asin);
          if (entry && matchedBook) {
            entry.row.dataset.inLibrary = "true";
            // Swap in cover image
            if (matchedBook.media?.coverPath) {
              const { thumbEl } = entry;
              thumbEl.innerHTML = "";
              const img = document.createElement("img");
              img.loading = "lazy";
              img.src = `${settingsForRenderer.serverUrl}/api/items/${matchedBook.id}/cover?token=${settingsForRenderer.authToken}`;
              img.alt = "";
              img.onerror = () => {
                img.remove();
                thumbEl.appendChild(icon("book"));
              };
              thumbEl.appendChild(img);
            }
            // Update title
            const newTitle = matchedBook.media?.metadata?.title;
            if (newTitle && entry.nameEl) entry.nameEl.textContent = newTitle;
            // Add author if not already present
            const authorName = matchedBook.media?.metadata?.authorName;
            if (authorName) {
              const textEl = entry.row.querySelector(".kindle-book-text");
              if (textEl && !textEl.querySelector(".kindle-book-author")) {
                const authorEl = document.createElement("span");
                authorEl.className = "kindle-book-author";
                authorEl.textContent = authorName;
                textEl.appendChild(authorEl);
              }
            }
          }
        }
        if (pendingAsin <= 0 && cancelAsinListener) {
          cancelAsinListener();
          cancelAsinListener = null;
        }
      },
    );
  }
}

document.getElementById("btn-back-to-library").addEventListener("click", () => {
  showView("library");
});

document
  .getElementById("btn-minimize")
  .addEventListener("click", () => window.api.windowMinimize());
document
  .getElementById("btn-maximize")
  .addEventListener("click", () => window.api.windowMaximize());
document
  .getElementById("btn-close")
  .addEventListener("click", () => window.api.windowClose());

// ── Search / Sort / Filter ───────────────────────────────────
// True when Audiobookshelf has an ebook, comic or PDF for the item. Library
// and shelf lists carry it as `media.ebookFormat` ("epub", "cbz", "pdf"…),
// which is left out for items that only have audio.
function hasEbook(item) {
  return !!(item.media?.ebookFormat || item.media?.ebookFile);
}

function applyFilters() {
  // Until the library has loaded, leave the grid's loading, setup or error
  // message alone.
  if (!libraryLoaded) return;

  const q = document.getElementById("search").value.toLowerCase();
  const sortBy = document.getElementById("sort-by").value;
  const filterBy = document.getElementById("filter-by").value;

  let books = allBooks.filter((b) => {
    const title = b.media?.metadata?.title?.toLowerCase() ?? "";
    const author = b.media?.metadata?.authorName?.toLowerCase() ?? "";
    if (q && !title.includes(q) && !author.includes(q)) return false;
    if (hasEbook(b) === (filterBy === "no-ebook")) return false;
    if (filterBy === "has-asin" && !b.media?.metadata?.asin) return false;
    if (filterBy === "missing-asin" && b.media?.metadata?.asin) return false;
    return true;
  });

  if (sortBy === "title") {
    books = [...books].sort((a, b) =>
      (a.media?.metadata?.title ?? "").localeCompare(
        b.media?.metadata?.title ?? "",
      ),
    );
  } else if (sortBy === "author") {
    books = [...books].sort((a, b) =>
      (a.media?.metadata?.authorName ?? "").localeCompare(
        b.media?.metadata?.authorName ?? "",
      ),
    );
  }
  // "default" preserves server order (date added, newest first)

  renderGrid(books);
}

// Search once typing stops, rather than redrawing the grid for every letter.
const SEARCH_DELAY_MS = 250;
let searchTimer = null;
document.getElementById("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilters, SEARCH_DELAY_MS);
});
document.getElementById("sort-by").addEventListener("change", applyFilters);
document.getElementById("filter-by").addEventListener("change", applyFilters);

// ── Home (Personalized) View ──────────────────────────────────
// Mirrors the ABS Home page: shelves returned by /api/libraries/:id/personalized
// Each shelf has an id, label, type ('book' | 'series' | 'authors'), and entities.

// Shelf IDs that are relevant for ebook readers (skip audio-only shelves).
// We map the ABS shelf IDs to friendly display names where the label differs.
const HOME_SHELF_LABELS = {
  "continue-series": "Continue Series",
  "recently-added": "Recently Added",
  recommended: "Discover",
  "listen-again": "Read Again",
  // Fall through to shelf.label for anything else
};

// Shelves we never want to show regardless of what the server returns.
const HOME_SHELF_HIDDEN = new Set(["recent-series", "newest-authors"]);

let homeLoaded = false;

async function loadHome() {
  const container = document.getElementById("home-shelves");

  // Only fetch the library list if we don't have a library yet.
  if (!currentLibraryId) {
    const { error } = await loadLibraryList();
    if (error) {
      container.innerHTML = `<div class="empty-state">${error}</div>`;
      return;
    }
  }

  container.innerHTML = '<div class="empty-state">Loading…</div>';
  homeLoaded = false;

  const libraryId = currentLibraryId;
  const result = await window.api.getPersonalized({ libraryId });
  // Another library was picked while this one was loading.
  if (libraryId !== currentLibraryId) return;

  if (!result.ok) {
    container.innerHTML = `<div class="empty-state">Error: ${result.error}</div>`;
    return;
  }

  renderHomeShelves(result.shelves, container);
  homeLoaded = true;
}

function renderHomeShelves(shelves, container) {
  container.innerHTML = "";

  // Leave out audiobooks with no ebook: they can't be sent to a Kindle.
  const sendableShelves = shelves.map((s) =>
    s.type === "book"
      ? { ...s, entities: (s.entities ?? []).filter(hasEbook) }
      : s,
  );

  // Filter to shelves we care about; keep original order from the server.
  const visibleShelves = sendableShelves.filter((s) => {
    if (s.entities.length === 0) return false;
    // Skip podcast/episode-only shelves — we only handle ebooks here.
    if (s.type === "episode") return false;
    // Skip explicitly hidden shelves.
    if (HOME_SHELF_HIDDEN.has(s.id)) return false;
    return true;
  });

  if (visibleShelves.length === 0) {
    container.innerHTML =
      '<div class="empty-state">Nothing to show yet. Start reading on ABS to populate your Home page.</div>';
    return;
  }

  for (const shelf of visibleShelves) {
    const label = HOME_SHELF_LABELS[shelf.id] ?? shelf.label;
    const section = document.createElement("section");
    section.className = "home-shelf";
    section.dataset.shelfId = shelf.id;

    const heading = document.createElement("h2");
    heading.className = "home-shelf-heading";
    heading.textContent = label;
    section.appendChild(heading);

    const row = document.createElement("div");
    row.className = "home-shelf-row";

    if (shelf.type === "series") {
      shelf.entities.forEach((series) => {
        row.appendChild(buildSeriesCard(series));
      });
    } else {
      // 'book' type — render normal book cards (selectable for Send to Kindle)
      shelf.entities.forEach((item) => {
        row.appendChild(buildHomeBookCard(item));
      });
    }

    section.appendChild(row);
    container.appendChild(section);
  }
}

// Book card for the home shelves — same selectable behaviour as the library grid.
function buildHomeBookCard(item) {
  const meta = item.media?.metadata ?? {};
  const title = meta.title ?? "Untitled";
  const author = meta.authorName ?? "";
  const hasCover = !!item.media?.coverPath;
  const asin = meta.asin ?? null;

  const card = document.createElement("div");
  card.className = "home-book-card";
  card.classList.toggle("selected", selectedBooks.has(item.id));
  card.dataset.id = item.id;

  // On-Kindle badge check
  const asinKey = asin ? `asin:${asin}` : null;
  const isOnKindle =
    (asinKey !== null && kindleBookStems.has(asinKey)) ||
    kindleBookStems.has(sanitizeTitle(title));

  const coverEl = document.createElement("div");
  coverEl.className = "home-book-cover";
  if (hasCover) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.src = `${settingsForRenderer.serverUrl}/api/items/${item.id}/cover?token=${settingsForRenderer.authToken}`;
    img.alt = "";
    img.addEventListener("error", () => {
      img.remove();
      coverEl.classList.add("home-book-cover--placeholder");
      coverEl.appendChild(icon("book"));
    });
    coverEl.appendChild(img);
  } else {
    coverEl.classList.add("home-book-cover--placeholder");
    coverEl.appendChild(icon("book"));
  }

  // ASIN status badge (top-right) — same logic as the library grid
  const asinState = asin ? "ok" : "missing";
  const asinLabel = asin ? "ASIN present" : "No ASIN in metadata";
  const asinBadge = document.createElement("div");
  asinBadge.className = `asin-badge asin-${asinState}`;
  asinBadge.setAttribute("aria-label", asinLabel);
  asinBadge.innerHTML =
    `<svg viewBox="0 0 16 16"><use href="#icon-asin-${asinState}"></use></svg>` +
    `<span class="asin-badge-label">${asinLabel}</span>`;
  coverEl.appendChild(asinBadge);

  if (isOnKindle) {
    const badge = document.createElement("div");
    badge.className = "on-kindle-badge";
    badge.setAttribute("aria-label", "Already on Kindle");
    badge.innerHTML =
      `<svg viewBox="0 0 16 16"><use href="#icon-smartphone"></use></svg>` +
      `<span class="on-kindle-badge-label">On Kindle</span>`;
    coverEl.appendChild(badge);
  }

  const titleEl = document.createElement("div");
  titleEl.className = "home-book-title";
  titleEl.title = title;
  titleEl.textContent = title;

  const authorEl = document.createElement("div");
  authorEl.className = "home-book-author";
  authorEl.textContent = author;

  card.appendChild(coverEl);
  card.appendChild(titleEl);
  if (author) card.appendChild(authorEl);

  card.addEventListener("click", () => toggleBookSelection(item));

  return card;
}

// Series card — shows a mosaic of up to 4 book covers, series name, book count.
function buildSeriesCard(series) {
  const card = document.createElement("div");
  card.className = "home-series-card";

  const mosaic = document.createElement("div");
  mosaic.className = "home-series-mosaic";

  const books = series.books ?? [];
  const previewBooks = books.slice(0, 4);

  if (previewBooks.length === 0) {
    mosaic.classList.add("home-series-mosaic--empty");
    mosaic.appendChild(icon("book"));
  } else {
    previewBooks.forEach((b) => {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.src = `${settingsForRenderer.serverUrl}/api/items/${b.id}/cover?token=${settingsForRenderer.authToken}`;
      img.alt = "";
      img.addEventListener("error", () => {
        img.remove();
        const ph = document.createElement("div");
        ph.className = "home-series-mosaic-ph";
        ph.appendChild(icon("book"));
        mosaic.appendChild(ph);
      });
      mosaic.appendChild(img);
    });
  }

  const nameEl = document.createElement("div");
  nameEl.className = "home-series-name";
  nameEl.title = series.name;
  nameEl.textContent = series.name;

  const countEl = document.createElement("div");
  countEl.className = "home-series-count";
  const n = books.length;
  countEl.textContent = `${n} book${n !== 1 ? "s" : ""}`;

  card.appendChild(mosaic);
  card.appendChild(nameEl);
  card.appendChild(countEl);
  return card;
}

// ── Library ───────────────────────────────────────────────────
let allBooks = [];
// True once allBooks holds the picked library, even if that library is empty.
let libraryLoaded = false;
// Every book seen in any library since the app started, by item id. Books on
// the Kindle are matched against these, not only the library being shown.
const knownBooks = new Map();
// Item id → item. Kept while searching, filtering and changing view or library.
const selectedBooks = new Map();
let currentLibraryId = null;

// Fetches the book libraries, fills the picker and sets currentLibraryId: the
// one already in use, else the one remembered from last time, else the first.
// Audiobook libraries are left out, unless no library has any ebooks.
async function loadLibraryList() {
  const libraries = await window.api.getLibraries();
  if (libraries?.error) return { error: `Error: ${libraries.error}` };

  const allBookLibs = (libraries || []).filter((l) => l.mediaType === "book");
  const withEbooks = allBookLibs.filter((l) => l.hasEbooks);
  const bookLibs = withEbooks.length > 0 ? withEbooks : allBookLibs;
  if (bookLibs.length === 0) return { error: "No book libraries found." };

  const wanted = [currentLibraryId, settingsForRenderer.libraryId];
  currentLibraryId =
    wanted.find((id) => id && bookLibs.some((l) => l.id === id)) ??
    bookLibs[0].id;

  const picker = document.getElementById("library-picker");
  picker.replaceChildren(
    ...bookLibs.map((l) => new Option(l.name, l.id)),
  );
  picker.value = currentLibraryId;
  // With one library there is nothing to pick.
  picker.classList.toggle("hidden", bookLibs.length < 2);
  return {};
}

document.getElementById("library-picker").addEventListener("change", (e) => {
  currentLibraryId = e.target.value;
  settingsForRenderer.libraryId = currentLibraryId;
  window.api.saveSettings({ libraryId: currentLibraryId });

  allBooks = [];
  libraryLoaded = false;
  loadLibrary();
  if (currentView === "home") loadHome();
});

async function loadLibrary() {
  const grid = document.getElementById("book-grid");
  const isFirstLoad = allBooks.length === 0;

  // On first load show a placeholder; on subsequent refreshes keep the
  // existing cards visible so the search filter isn't blown away.
  if (isFirstLoad) {
    grid.innerHTML = '<div class="empty-state">Loading libraries…</div>';
  }

  const { error } = await loadLibraryList();
  if (error) {
    grid.innerHTML = `<div class="empty-state">${error}</div>`;
    return;
  }

  if (isFirstLoad) {
    grid.innerHTML = '<div class="empty-state">Loading books…</div>';
  }

  const libraryId = currentLibraryId;
  const result = await window.api.getBooks({ libraryId });
  // Another library was picked while this one was loading.
  if (libraryId !== currentLibraryId) return;

  if (result?.error) {
    grid.innerHTML = `<div class="empty-state">Error: ${result.error}</div>`;
    return;
  }

  allBooks = result.results ?? [];
  libraryLoaded = true;
  for (const book of allBooks) knownBooks.set(book.id, book);
  applyFilters();
}

function renderGrid(books) {
  const grid = document.getElementById("book-grid");

  if (books.length === 0) {
    grid.innerHTML = `<div class="empty-state">${
      allBooks.some(hasEbook) ? "No books found." : "No ebooks in this library."
    }</div>`;
    return;
  }

  grid.innerHTML = "";
  books.forEach((book) => {
    const meta = book.media?.metadata ?? {};
    const title = meta.title ?? "Untitled";
    const author = meta.authorName ?? "Unknown";
    const hasCover = !!book.media?.coverPath;

    // ── ASIN badge state ─────────────────────────────────────
    // 'ok'      → ASIN present (green check)
    // 'missing' → no ASIN (amber dash)
    // 'error'   → reserved for future use, e.g. malformed ASIN (red ×)
    const asinState = meta.asin ? "ok" : "missing";
    const asinBadgeIcon = {
      ok: "asin-ok",
      missing: "asin-missing",
      error: "asin-error",
    }[asinState];
    const asinLabel = {
      ok: "ASIN present",
      missing: "No ASIN in metadata",
      error: "Metadata error",
    }[asinState];

    const card = document.createElement("div");
    card.className = "book-card";
    card.classList.toggle("selected", selectedBooks.has(book.id));
    card.classList.toggle("no-ebook", !hasEbook(book));
    card.dataset.id = book.id;

    // ── On-Kindle indicator ──────────────────────────────────
    // Match by ASIN first (definitive), fall back to sanitized title stem.
    const asinKey = meta.asin ? `asin:${meta.asin}` : null;
    const isOnKindle =
      (asinKey !== null && kindleBookStems.has(asinKey)) ||
      kindleBookStems.has(sanitizeTitle(title));

    // Cover element — use <img> with SVG icon fallback, or just the icon
    const coverEl = document.createElement("div");
    coverEl.className = "book-cover-wrap";
    if (hasCover) {
      const img = document.createElement("img");
      img.className = "book-cover";
      img.loading = "lazy";
      img.src = `${settingsForRenderer.serverUrl}/api/items/${book.id}/cover?token=${settingsForRenderer.authToken}`;
      img.alt = "";
      img.addEventListener("error", () => {
        img.remove();
        coverEl.classList.add("book-cover-placeholder");
        coverEl.appendChild(icon("book"));
      });
      coverEl.appendChild(img);
    } else {
      coverEl.classList.add("book-cover-placeholder");
      coverEl.appendChild(icon("book"));
    }

    // ASIN status badge (top-right of cover)
    const badge = document.createElement("div");
    badge.className = `asin-badge asin-${asinState}`;
    badge.setAttribute("aria-label", asinLabel);
    badge.innerHTML =
      `<svg viewBox="0 0 16 16"><use href="#icon-${asinBadgeIcon}"></use></svg>` +
      `<span class="asin-badge-label">${asinLabel}</span>`;
    coverEl.appendChild(badge);

    // On-Kindle badge (bottom-left of cover)
    if (isOnKindle) {
      const kindleBadge = document.createElement("div");
      kindleBadge.className = "on-kindle-badge";
      kindleBadge.setAttribute("aria-label", "Already on Kindle");
      kindleBadge.innerHTML =
        `<svg viewBox="0 0 16 16"><use href="#icon-smartphone"></use></svg>` +
        `<span class="on-kindle-badge-label">On Kindle</span>`;
      coverEl.appendChild(kindleBadge);
    }

    const titleEl = document.createElement("div");
    titleEl.className = "book-title";
    titleEl.title = title;
    titleEl.textContent = title;

    const authorEl = document.createElement("div");
    authorEl.className = "book-author";
    authorEl.textContent = author;

    card.appendChild(coverEl);
    card.appendChild(titleEl);
    card.appendChild(authorEl);

    card.addEventListener("click", () => toggleBookSelection(book));
    grid.appendChild(card);
  });
}

async function toggleBookSelection(book) {
  if (selectedBooks.has(book.id)) {
    selectedBooks.delete(book.id);
  } else {
    // An item with no main ebook can still have a comic as an extra file. The
    // library list doesn't say, so look at the item itself.
    if (!hasEbook(book)) {
      const res = await window.api.hasSendableFile({ itemId: book.id });
      if (!res.ok) {
        document.getElementById("selection-label").textContent =
          res.error ?? "This audiobook has no ebook to send";
        return;
      }
    }
    selectedBooks.set(book.id, book);
  }
  syncSelectedCards();
  updateBottomBar();
}

// Marks the cards of selected books, in the grid and on the Home shelves.
function syncSelectedCards() {
  document.querySelectorAll(".book-card, .home-book-card").forEach((card) => {
    card.classList.toggle("selected", selectedBooks.has(card.dataset.id));
  });
}

function clearSelection() {
  selectedBooks.clear();
  syncSelectedCards();
  document.getElementById("btn-clear-selection").classList.add("hidden");
}

document
  .getElementById("btn-clear-selection")
  .addEventListener("click", () => {
    clearSelection();
    updateBottomBar();
  });

function updateBottomBar() {
  const label = document.getElementById("selection-label");
  const btn = document.getElementById("btn-send");
  const count = selectedBooks.size;

  if (count === 0) {
    label.textContent = "No books selected";
  } else if (!selectedKindle) {
    label.textContent = `${count} book${count > 1 ? "s" : ""} selected — connect a Kindle to send`;
  } else {
    label.textContent = `Send ${count} book${count > 1 ? "s" : ""} to ${selectedKindle.name}`;
  }

  btn.disabled = count === 0 || !selectedKindle;
  document
    .getElementById("btn-clear-selection")
    .classList.toggle("hidden", count === 0);
}

// ── Transfer Progress Overlay ─────────────────────────────────
// Maps itemId → { rowEl, stepEl, iconEl } for live updates.
const txferRowMap = new Map();

// Step labels shown in each book row as the transfer advances.
const TXFER_STEP_LABELS = {
  downloading: "Downloading…",
  converting: "Converting for Kindle…",
  copying: "Copying to Kindle…",
  done: "Done",
  error: "Error",
  "dolphin-blocking": "Device busy",
  "calibre-missing": "Calibre not found",
};

// Icon id for each step state.
const TXFER_STEP_ICON = {
  downloading: "download",
  converting: "refresh", // spinner
  copying: "copy",
  done: "check",
  error: "x",
  "dolphin-blocking": "alert",
  "calibre-missing": "alert",
};

function showTransferOverlay(itemIds) {
  const overlay = document.getElementById("transfer-overlay");
  const listEl = document.getElementById("transfer-book-list");
  const fill = document.getElementById("transfer-progress-fill");
  const countLabel = document.getElementById("transfer-count-label");
  const titleEl = document.getElementById("transfer-title");
  const footer = document.getElementById("transfer-footer");

  txferRowMap.clear();
  listEl.innerHTML = "";
  fill.style.width = "0%";
  titleEl.textContent = "Sending to Kindle…";
  countLabel.textContent = `0 / ${itemIds.length}`;
  footer.classList.add("hidden");
  overlay.classList.remove("hidden");

  for (const id of itemIds) {
    const book = selectedBooks.get(id);
    const title = book?.media?.metadata?.title ?? id;

    const row = document.createElement("div");
    row.className = "txfer-row";

    const iconWrap = document.createElement("div");
    iconWrap.className = "txfer-icon";
    iconWrap.appendChild(icon("refresh"));

    const textWrap = document.createElement("div");
    textWrap.className = "txfer-text";

    const titleEl2 = document.createElement("div");
    titleEl2.className = "txfer-title";
    titleEl2.title = title;
    titleEl2.textContent = title;

    const stepEl = document.createElement("div");
    stepEl.className = "txfer-step";
    stepEl.textContent = "Waiting…";

    textWrap.appendChild(titleEl2);
    textWrap.appendChild(stepEl);
    row.appendChild(iconWrap);
    row.appendChild(textWrap);
    listEl.appendChild(row);

    txferRowMap.set(id, { row, iconWrap, stepEl });
  }
}

function updateTransferRow(itemId, status, title, error, current, total) {
  const entry = txferRowMap.get(itemId);
  const fill = document.getElementById("transfer-progress-fill");
  const countLabel = document.getElementById("transfer-count-label");

  if (entry) {
    const { row, iconWrap, stepEl } = entry;

    // Update step label
    if (status === "calibre-missing") {
      stepEl.innerHTML = `Calibre not found — <a href="https://calibre-ebook.com/download" target="_blank">download Calibre</a>`;
    } else {
      stepEl.textContent =
        status === "error" && error
          ? error
          : (TXFER_STEP_LABELS[status] ?? status);
    }

    // Swap icon
    const iconId = TXFER_STEP_ICON[status] ?? "refresh";
    iconWrap.innerHTML = "";
    const svgEl = icon(iconId);
    if (status === "converting") {
      svgEl.classList.add("txfer-icon-spin");
    }
    iconWrap.appendChild(svgEl);

    // Row colour state
    row.classList.remove("txfer-active", "txfer-done", "txfer-error");
    if (status === "done") {
      row.classList.add("txfer-done");
    } else if (
      status === "error" ||
      status === "dolphin-blocking" ||
      status === "calibre-missing"
    ) {
      row.classList.add("txfer-error");
    } else {
      row.classList.add("txfer-active");
    }

    // Use the title from the event if we have it (more reliable than the
    // pre-populated placeholder which might be the raw ABS item id)
    if (title) {
      const titleEl2 = row.querySelector(".txfer-title");
      if (titleEl2) titleEl2.textContent = title;
    }
  }

  // Update overall progress bar — count how many rows are terminal
  const doneCount = Array.from(txferRowMap.values()).filter(
    (e) =>
      e.row.classList.contains("txfer-done") ||
      e.row.classList.contains("txfer-error"),
  ).length;

  if (total > 0) {
    fill.style.width = `${Math.round((doneCount / total) * 100)}%`;
    countLabel.textContent = `${doneCount} / ${total}`;
  }
}

function finalizeTransferOverlay(succeeded, failed) {
  const titleEl = document.getElementById("transfer-title");
  const footer = document.getElementById("transfer-footer");
  const fill = document.getElementById("transfer-progress-fill");
  const total = txferRowMap.size;

  fill.style.width = "100%";

  const dolphinBlocking = failed.some((r) => r.error === "dolphin-blocking");
  const calibreMissing = failed.some((r) => r.error === "calibre-missing");
  if (dolphinBlocking) {
    titleEl.textContent = "Device busy — close Dolphin and retry";
  } else if (calibreMissing) {
    titleEl.textContent =
      "Calibre is required — see download link in book rows";
  } else if (failed.length === 0) {
    titleEl.textContent = `${succeeded.length} book${succeeded.length > 1 ? "s" : ""} sent successfully`;
  } else if (succeeded.length === 0) {
    titleEl.textContent = `All ${failed.length} transfers failed`;
  } else {
    titleEl.textContent = `${succeeded.length} sent, ${failed.length} failed`;
  }

  footer.classList.remove("hidden");
}

document.getElementById("btn-transfer-close").addEventListener("click", () => {
  document.getElementById("transfer-overlay").classList.add("hidden");
});

document.getElementById("btn-send").addEventListener("click", async () => {
  if (selectedBooks.size === 0 || !selectedKindle) return;

  const btn = document.getElementById("btn-send");
  const label = document.getElementById("selection-label");
  btn.disabled = true;

  const itemIds = Array.from(selectedBooks.keys());
  showTransferOverlay(itemIds);

  const removeListener = window.api.onTransferProgress(
    ({ current, total, itemId, status, title, error }) => {
      updateTransferRow(itemId, status, title, error, current, total);

      // Keep the bottom bar label updated as a brief summary
      if (status === "done") {
        label.innerHTML = `${iconHtml("check")} ${current} of ${total} done`;
      } else if (status === "error") {
        label.innerHTML = `${iconHtml("x")} Error on ${current} of ${total}`;
      } else if (status === "dolphin-blocking") {
        label.innerHTML = `${iconHtml("alert")} Device busy`;
      }
    },
  );

  try {
    const results = await window.api.sendToKindle({
      itemIds,
      kindleDocumentsPath: selectedKindle.documentsPath,
      device: selectedKindle,
    });

    removeListener();

    const succeeded = results.results.filter((r) => r.ok);
    const failed = results.results.filter((r) => !r.ok);
    const dolphinBlocking = failed.some((r) => r.error === "dolphin-blocking");

    finalizeTransferOverlay(succeeded, failed);

    if (dolphinBlocking) {
      label.innerHTML = `${iconHtml("alert")} Dolphin may be holding the device. Close any Dolphin windows showing your Kindle and try again.`;
    } else if (failed.length === 0) {
      label.innerHTML = `${iconHtml("check")} ${succeeded.length} book${succeeded.length > 1 ? "s" : ""} sent to ${selectedKindle.name}`;
    } else if (succeeded.length === 0) {
      label.innerHTML = `${iconHtml("x")} All ${failed.length} transfers failed`;
    } else {
      label.innerHTML = `${iconHtml("check")} ${succeeded.length} sent  ${iconHtml("x")} ${failed.length} failed`;
    }

    // Optimistically mark successfully-sent books as on-Kindle and re-render
    // badges immediately — no network refresh needed.
    const succeededIds = new Set(succeeded.map((r) => r.itemId));
    for (const book of selectedBooks.values()) {
      if (!succeededIds.has(book.id)) continue;
      const title = book.media?.metadata?.title;
      const asin = book.media?.metadata?.asin;
      if (asin) kindleBookStems.add(`asin:${asin}`);
      if (title) kindleBookStems.add(sanitizeTitle(title));
    }

    if (succeededIds.size > 0) {
      // Re-render in place so on-Kindle badges appear immediately,
      // preserving whatever search/sort/filter is active.
      applyFilters();
    }
  } catch (e) {
    removeListener();
    label.innerHTML = `${iconHtml("x")} Transfer failed: ${e.message}`;
    finalizeTransferOverlay([], [{ error: e.message }]);
  }

  // Clear selection regardless of outcome
  clearSelection();
  btn.disabled = true;

  // Refresh Kindle sidebar book count to reflect new files
  refreshKindles();
});

// ── Settings & Auth ───────────────────────────────────────────

// ── Pill toggle ───────────────────────────────────────────────
// Positions the sliding highlight under the active pill button.
function positionPillSlider(activeBtn) {
  const track = activeBtn.closest(".auth-pill-track");
  const slider = track.querySelector(".auth-pill-slider");
  slider.style.width = `${activeBtn.offsetWidth}px`;
  slider.style.transform = `translateX(${activeBtn.offsetLeft - 3}px)`;
}

function setAuthMethod(method) {
  const isOidc = method === "oidc";
  const apikeyBtn = document.getElementById("pill-btn-apikey");
  const oidcBtn = document.getElementById("pill-btn-oidc");
  const track = document.getElementById("auth-panels-track");
  const oidcLoginBtn = document.getElementById("btn-oidc-login");

  apikeyBtn.classList.toggle("active", !isOidc);
  oidcBtn.classList.toggle("active", isOidc);
  track.classList.toggle("show-oidc", isOidc);
  // Hide the SSO button when the API Key panel is active
  oidcLoginBtn.classList.toggle("hidden", !isOidc);

  positionPillSlider(isOidc ? oidcBtn : apikeyBtn);
}

// Enable or disable the "Sign in with SSO" button based on server capability.
// The pill toggle itself is always clickable; the button inside the OIDC panel
// is what gets greyed out when the server doesn't have OIDC configured.
function setOidcPillAvailable(available) {
  const oidcLoginBtn = document.getElementById("btn-oidc-login");
  const oidcResult = document.getElementById("oidc-result");
  oidcLoginBtn.disabled = !available;
  if (!available) {
    oidcResult.innerHTML = `${iconHtml("x")} This server doesn't have OpenID Connect turned on. An admin can set it up in Audiobookshelf under Settings → Authentication.`;
    oidcResult.className = "err";
  } else {
    // Clear any stale "not configured" message; leave success messages intact.
    if (
      oidcResult.className === "err" &&
      oidcResult.textContent.includes("OIDC")
    ) {
      oidcResult.textContent = "";
      oidcResult.className = "";
    }
  }
}

// Pill button clicks
document.getElementById("pill-btn-apikey").addEventListener("click", () => {
  setAuthMethod("apikey");
});
document.getElementById("pill-btn-oidc").addEventListener("click", () => {
  setAuthMethod("oidc");
});

// ── Server certificate ────────────────────────────────────────
// Asks before using a server whose certificate the computer doesn't trust.
const CERTIFICATE_UNTRUSTED = "certificate-untrusted";
// One check per server at a time; callers share its answer.
const trustChecks = new Map();
// Servers the user chose not to trust. Background requests don't ask again.
const trustDeclined = new Set();

function serverOrigin(serverUrl) {
  try {
    return new URL(serverUrl).origin;
  } catch {
    return serverUrl;
  }
}

/** Resolves with true when the server can be used, false if it was declined. */
function ensureServerTrusted(serverUrl) {
  const origin = serverOrigin(serverUrl);
  if (!trustChecks.has(origin)) {
    const check = askToTrust(origin).finally(() => trustChecks.delete(origin));
    trustChecks.set(origin, check);
  }
  return trustChecks.get(origin);
}

async function askToTrust(origin) {
  const res = await window.api.checkCertificate({ serverUrl: origin });
  // Can't be reached: let the request itself report that.
  if (!res.ok || res.trusted) return true;
  const cert = res.certificate;
  const accepted = await showTrustDialog(cert);
  if (!accepted) {
    trustDeclined.add(origin);
    return false;
  }
  trustDeclined.delete(origin);
  const saved = await window.api.trustCertificate({
    key: cert.key,
    fingerprint: cert.fingerprint,
  });
  return saved.ok;
}

function showTrustDialog(cert) {
  const text = (id, value) =>
    (document.getElementById(id).textContent = value);
  text(
    "trust-title-text",
    cert.changed
      ? "This server's certificate has changed"
      : "This server's certificate isn't trusted",
  );
  text(
    "trust-text",
    cert.changed
      ? `This isn't the certificate you trusted before. ${cert.reason} That is normal if you renewed it. If you didn't, someone may be posing as your server to get your sign-in.`
      : `${cert.reason} That is normal for a home server you set up yourself. If you didn't expect it, someone may be posing as your server to get your sign-in.`,
  );
  text("trust-host", cert.host);
  text("trust-subject", cert.subject);
  text("trust-issuer", cert.issuer);
  text(
    "trust-valid",
    cert.validTo
      ? new Date(cert.validTo).toLocaleDateString(undefined, {
          dateStyle: "long",
        })
      : "Not given",
  );
  text("trust-fingerprint", cert.fingerprint || "Not given");

  const overlay = document.getElementById("trust-overlay");
  const accept = document.getElementById("btn-trust-accept");
  const cancel = document.getElementById("btn-trust-cancel");
  const previousFocus = document.activeElement;
  overlay.classList.remove("hidden");
  cancel.focus();

  return new Promise((resolve) => {
    const onKey = (e) => {
      if (e.key === "Escape") close(false);
      if (e.key === "Tab") {
        // Two buttons: keep the focus on them.
        e.preventDefault();
        (document.activeElement === cancel ? accept : cancel).focus();
      }
    };
    const close = (accepted) => {
      overlay.classList.add("hidden");
      document.removeEventListener("keydown", onKey);
      accept.onclick = cancel.onclick = null;
      previousFocus?.focus?.();
      resolve(accepted);
    };
    accept.onclick = () => close(true);
    cancel.onclick = () => close(false);
    document.addEventListener("keydown", onKey);
  });
}

// A request to the saved server was refused because of its certificate, for
// example at start-up. Ask, then load what failed.
window.api.onCertificateUntrusted(async ({ origin }) => {
  if (origin !== serverOrigin(settingsForRenderer.serverUrl)) return;
  if (trustDeclined.has(origin) || trustChecks.has(origin)) return;
  if (!(await ensureServerTrusted(origin))) return;
  await initSettings();
  checkOidcForSavedServer();
  await loadLibrary();
  if (currentView === "home") loadHome();
});

// ── URL auto-save ─────────────────────────────────────────────
let urlSaveTimer = null;
const urlSavedBadge = document.getElementById("url-saved-badge");

function flashUrlSaved(ok) {
  urlSavedBadge.classList.remove("visible", "err");
  // Swap the icon to match the outcome.
  urlSavedBadge
    .querySelector("use")
    .setAttribute("href", ok ? "#icon-check" : "#icon-x");
  // Force reflow so re-adding the class re-triggers the CSS transition.
  void urlSavedBadge.offsetWidth;
  urlSavedBadge.classList.toggle("err", !ok);
  urlSavedBadge.classList.add("visible");
  clearTimeout(urlSavedBadge._hideTimer);
  urlSavedBadge._hideTimer = setTimeout(() => {
    urlSavedBadge.classList.remove("visible");
  }, 2000);
}

document.getElementById("input-url").addEventListener("input", () => {
  clearTimeout(urlSaveTimer);
  // Hide badge while the user is still typing.
  urlSavedBadge.classList.remove("visible");
  // A sign-in in progress belongs to the address it was started with.
  window.api.cancelOidcLogin();
  // Immediately disable OIDC pill whenever the URL changes — it will be
  // re-enabled only if the new URL turns out to be a valid ABS server with
  // OIDC configured.
  setOidcPillAvailable(false);

  urlSaveTimer = setTimeout(async () => {
    const serverUrl = document
      .getElementById("input-url")
      .value.trim()
      .replace(/\/$/, "");

    if (!serverUrl) return;

    // Validate that the URL points to a real ABS instance before saving.
    let ping = await window.api.pingServer({ serverUrl });
    if (
      ping.code === CERTIFICATE_UNTRUSTED &&
      (await ensureServerTrusted(serverUrl))
    ) {
      ping = await window.api.pingServer({ serverUrl });
    }
    if (!ping.ok) {
      flashUrlSaved(false);
      return;
    }

    // Check whether the server has OIDC enabled and update the pill accordingly.
    const oidcCheck = await window.api.checkOidcAvailable({ serverUrl });
    setOidcPillAvailable(oidcCheck.available);

    const currentMethod = document
      .getElementById("pill-btn-oidc")
      .classList.contains("active")
      ? "oidc"
      : "apikey";
    await window.api.saveSettings({ serverUrl, authMethod: currentMethod });
    flashUrlSaved(true);
  }, 800);
});

// ── API Key panel ─────────────────────────────────────────────
document.getElementById("btn-save").addEventListener("click", async () => {
  const serverUrl = document
    .getElementById("input-url")
    .value.trim()
    .replace(/\/$/, "");
  const apiKey = document.getElementById("input-apikey").value.trim();
  await window.api.saveSettings({ serverUrl, apiKey, authMethod: "apikey" });
  settingsForRenderer = await window.api.getSettings();
  document.getElementById("test-result").textContent = "Saved.";
  document.getElementById("test-result").className = "ok";
});

document.getElementById("btn-test").addEventListener("click", async () => {
  const el = document.getElementById("test-result");
  el.textContent = "Testing…";
  el.className = "";
  const serverUrl = document
    .getElementById("input-url")
    .value.trim()
    .replace(/\/$/, "");
  const apiKey = document.getElementById("input-apikey").value.trim();
  let result = await window.api.testConnection({ serverUrl, apiKey });
  if (
    result.code === CERTIFICATE_UNTRUSTED &&
    (await ensureServerTrusted(serverUrl))
  ) {
    result = await window.api.testConnection({ serverUrl, apiKey });
  }
  if (result.ok) {
    el.innerHTML = `${iconHtml("check")} Connected — ${result.count} librar${result.count === 1 ? "y" : "ies"} found`;
    el.className = "ok";
  } else {
    el.innerHTML = `${iconHtml("x")} ${result.error}`;
    el.className = "err";
  }
});

// ── OIDC panel ────────────────────────────────────────────────
document
  .getElementById("btn-oidc-login")
  .addEventListener("click", async () => {
    const btn = document.getElementById("btn-oidc-login");
    const el = document.getElementById("oidc-result");
    const serverUrl = document
      .getElementById("input-url")
      .value.trim()
      .replace(/\/$/, "");

    if (!serverUrl) {
      el.innerHTML = `${iconHtml("x")} Enter the Server URL first.`;
      el.className = "err";
      return;
    }

    btn.disabled = true;
    el.textContent = "Contacting the server…";
    el.className = "";

    if (!(await ensureServerTrusted(serverUrl))) {
      btn.disabled = false;
      el.innerHTML = `${iconHtml("x")} This server's certificate isn't trusted.`;
      el.className = "err";
      return;
    }

    const cancelBtn = document.getElementById("btn-oidc-cancel");
    cancelBtn.classList.remove("hidden");
    el.textContent =
      "Sign in on the page in your web browser. If it asks, allow it to open ABS2Kindle.";

    const result = await window.api.startOidcLogin({ serverUrl });

    btn.disabled = false;
    cancelBtn.classList.add("hidden");
    if (result.cancelled) {
      el.textContent = "";
      return;
    }

    if (result.ok) {
      // The main process has saved the SSO tokens; the API key is left as is.
      settingsForRenderer = await window.api.getSettings();
      el.innerHTML = `${iconHtml("check")} Signed in successfully.`;
      el.className = "ok";
      // Trigger library load now that we have a valid token.
      loadLibrary();
    } else {
      el.innerHTML = `${iconHtml("x")} ${result.error}`;
      el.className = "err";
    }
  });

document
  .getElementById("btn-oidc-cancel")
  .addEventListener("click", () => window.api.cancelOidcLogin());

// ── Startup ───────────────────────────────────────────────────
async function loadSettingsIntoForm() {
  settingsForRenderer = await window.api.getSettings();
  if (settingsForRenderer.serverUrl) {
    document.getElementById("input-url").value = settingsForRenderer.serverUrl;
  }
  if (settingsForRenderer.apiKey) {
    document.getElementById("input-apikey").value = settingsForRenderer.apiKey;
  }
  // Restore whichever auth method was saved last.
  // Use rAF so the pill buttons have a valid offsetWidth even when the
  // settings view is initially hidden (the nav click will also reposition).
  const restoredMethod =
    settingsForRenderer.authMethod === "oidc" ? "oidc" : "apikey";
  requestAnimationFrame(() => setAuthMethod(restoredMethod));

  initComicSettings();

  // Check OIDC availability and update pill state.
  // Do this after rAF so setAuthMethod has already run.
  checkOidcForSavedServer();
}

function checkOidcForSavedServer() {
  if (!settingsForRenderer.serverUrl) return;
  window.api
    .checkOidcAvailable({ serverUrl: settingsForRenderer.serverUrl })
    .then((r) => setOidcPillAvailable(r.available));
}

// ── Comic settings ────────────────────────────────────────────
// Each control saves as soon as it changes.
let comicSettingsWired = false;

// Set once the Settings nav warning exists; marks it when comics are set to
// KCC only and KCC can't be found, because sending a comic would then fail.
let onKccRequiredMissing = null;

// KCC is optional, so a missing KCC is a suggestion, unless the converter
// is "KCC only", where it is a problem.
function setKccBanner(found) {
  const required =
    document.getElementById("select-comic-converter").value === "kcc";
  const banner = document.getElementById("kcc-banner");
  banner.classList.toggle("hidden", found);
  banner.classList.toggle("neutral", !required);
  document
    .getElementById("kcc-banner-icon")
    .setAttribute("href", required ? "#icon-alert" : "#icon-info");
  document.getElementById("kcc-banner-text").innerHTML = required
    ? "Comics are set to use KCC only, so sending a comic will fail. Install KCC's command-line tool, <code>kcc-c2e</code>, or choose another comic converter."
    : "Comics are still sent, converted with Calibre. Install KCC's command-line tool, <code>kcc-c2e</code>, for sharper, full-screen comic pages.";
  onKccRequiredMissing?.(required && !found);
}

async function refreshKccStatus() {
  const el = document.getElementById("kcc-status");
  const kccPath = document.getElementById("input-kcc-path").value.trim();
  const { found, path: foundPath } = await window.api.checkKcc({ kccPath });
  setKccBanner(found);
  if (found) {
    el.textContent = `KCC found: ${foundPath}`;
    el.className = "settings-hint ok";
  } else if (kccPath) {
    el.textContent = "Nothing found at the KCC command path.";
    el.className = "settings-hint";
  } else {
    // The banner above says KCC is missing and what happens instead.
    el.textContent = "";
    el.className = "settings-hint hidden";
  }
}

async function initComicSettings() {
  const s = settingsForRenderer;
  const converter = document.getElementById("select-comic-converter");
  const profile = document.getElementById("select-kcc-profile");
  const kccPath = document.getElementById("input-kcc-path");
  const manga = document.getElementById("chk-comic-manga");
  const color = document.getElementById("chk-comic-color");

  const { profiles } = await window.api.checkKcc({ kccPath: s.kccPath || "" });
  if (!profile.options.length) {
    for (const [id, label] of Object.entries(profiles || {})) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = label;
      profile.appendChild(opt);
    }
  }

  converter.value = s.comicConverter || "auto";
  profile.value = s.kccProfile || "KPW5";
  kccPath.value = s.kccPath || "";
  manga.checked = !!s.comicManga;
  color.checked = !!s.comicColor;
  refreshKccStatus();

  if (comicSettingsWired) return;
  comicSettingsWired = true;

  const save = async (data) => {
    await window.api.saveSettings(data);
    Object.assign(settingsForRenderer, data);
  };
  converter.addEventListener("change", () => {
    save({ comicConverter: converter.value });
    refreshKccStatus();
  });
  profile.addEventListener("change", () => save({ kccProfile: profile.value }));
  manga.addEventListener("change", () => save({ comicManga: manga.checked }));
  color.addEventListener("change", () => save({ comicColor: color.checked }));
  let kccPathTimer = null;
  kccPath.addEventListener("input", () => {
    clearTimeout(kccPathTimer);
    kccPathTimer = setTimeout(async () => {
      await save({ kccPath: kccPath.value.trim() });
      refreshKccStatus();
    }, 500);
  });
}

// ── Updates ─────────────────────────────────────────────────
// Velopack builds (Windows installer, AppImage) download updates by
// themselves and show "Restart to Update". Other builds only link to the
// release page. Development runs show the version and nothing else.
function renderUpdateState(st) {
  if (!st) return;
  const hint = document.getElementById("update-version-hint");
  const status = document.getElementById("update-status");
  const checkBtn = document.getElementById("btn-check-updates");
  const restartBtn = document.getElementById("btn-restart-update");
  const link = document.getElementById("link-update-download");
  const nav = document.getElementById("nav-update");
  const navLabel = document.getElementById("nav-update-label");

  const auto = document.getElementById("chk-auto-update").closest("label");
  if (st.mode === "off") {
    hint.textContent = `Version ${st.currentVersion}. Updates are turned off in development builds.`;
    checkBtn.closest(".form-row").classList.add("hidden");
    auto.classList.add("hidden");
    return;
  }
  hint.textContent =
    st.mode === "velopack"
      ? `Version ${st.currentVersion}. New versions download in the background and install when you restart ABS2Kindle.`
      : `Version ${st.currentVersion}. This copy can't update itself. When a new version is out, download it from the releases page.`;

  const busy = st.status === "checking" || st.status === "downloading";
  checkBtn.disabled = busy;
  restartBtn.classList.toggle("hidden", st.status !== "ready");
  link.classList.toggle("hidden", st.status !== "available");
  if (st.url) link.href = st.url;

  const messages = {
    idle: "",
    checking: "Checking for updates…",
    "up-to-date": "ABS2Kindle is up to date.",
    downloading: `Downloading version ${st.version}… ${Math.round(st.progress || 0)}%`,
    ready: `Version ${st.version} is ready. Restart ABS2Kindle to finish updating.`,
    available: `Version ${st.version} is available.`,
    error: `Couldn't check for updates: ${st.error}`,
  };
  status.textContent = messages[st.status] || "";
  status.className =
    st.status === "ready" || st.status === "available"
      ? "settings-hint ok"
      : "settings-hint";

  const showNav = st.status === "ready" || st.status === "available";
  nav.classList.toggle("hidden", !showNav);
  navLabel.textContent =
    st.status === "ready" ? "Update ready" : "Update available";
}

async function initUpdates() {
  const chk = document.getElementById("chk-auto-update");
  chk.checked = settingsForRenderer.autoCheckUpdates !== false;
  chk.addEventListener("change", async () => {
    await window.api.saveSettings({ autoCheckUpdates: chk.checked });
    settingsForRenderer.autoCheckUpdates = chk.checked;
  });

  document
    .getElementById("btn-check-updates")
    .addEventListener("click", () => window.api.checkForUpdates());

  document
    .getElementById("btn-restart-update")
    .addEventListener("click", async () => {
      const res = await window.api.restartToUpdate();
      if (!res.ok) {
        const status = document.getElementById("update-status");
        status.textContent = res.error;
        status.className = "settings-hint";
      }
    });

  document
    .getElementById("nav-update")
    .addEventListener("click", () => {
      document.getElementById("nav-settings").click();
      showSettingsTab("updates");
    });

  window.api.onUpdateState(renderUpdateState);
  renderUpdateState(await window.api.getUpdateState());
}

// ── Help: diagnostics ───────────────────────────────────────
function initDiagnostics() {
  const status = document.getElementById("diagnostics-status");
  const copyBtn = document.getElementById("btn-copy-diagnostics");
  const show = (text, ok) => {
    status.textContent = text;
    status.className = ok ? "settings-hint ok" : "settings-hint";
  };

  copyBtn.addEventListener("click", async () => {
    copyBtn.disabled = true;
    show("Collecting diagnostics…", false);
    try {
      await window.api.copyDiagnostics();
      show("Copied. Read it through, then paste it into your report.", true);
    } catch {
      show("Couldn't copy the diagnostics. Use Open Log Folder instead.", false);
    } finally {
      copyBtn.disabled = false;
    }
  });

  document.getElementById("btn-open-log").addEventListener("click", async () => {
    const res = await window.api.openLogFolder();
    show(res.ok ? "" : `Couldn't open the log folder: ${res.error}`, false);
  });
}

window.addEventListener("DOMContentLoaded", async () => {
  initDiagnostics();
  await initSettings();
  loadSettingsIntoForm();
  initUpdates();
  // An expired SSO session still loads, so the library shows why it can't.
  const hasSsoSession =
    settingsForRenderer.authMethod === "oidc" &&
    typeof settingsForRenderer.accessToken === "string";
  if (
    settingsForRenderer.serverUrl &&
    (settingsForRenderer.authToken || hasSsoSession)
  ) {
    loadLibrary();
  }

  // ── Config warnings (extensible) ────────────────────────────
  // Add a key to this Set to mark a warning as active; remove it when
  // resolved. Any active warning shows an amber dot on the Settings nav
  // item so the user is guided there to fix it.
  const configWarnings = new Set();

  function setConfigWarning(key, active) {
    if (active) configWarnings.add(key);
    else configWarnings.delete(key);
    document
      .getElementById("nav-settings")
      .classList.toggle("has-warnings", configWarnings.size > 0);
  }

  // KCC set as the only comic converter but not installed.
  onKccRequiredMissing = (missing) => setConfigWarning("kcc", missing);
  refreshKccStatus();

  // ── SSO session ─────────────────────────────────────────────
  // Covers use the access token in their URL, so keep it current.
  window.api.onAuthTokenChanged(({ authToken }) => {
    settingsForRenderer.accessToken = authToken;
    setConfigWarning("sso", false);
    setConfigWarning("locked", false);
    if (settingsForRenderer.authMethod !== "oidc") return;
    settingsForRenderer.authToken = authToken;
  });
  window.api.onAuthSignInRequired(() => {
    settingsForRenderer.authToken = "";
    settingsForRenderer.accessToken = "";
    setConfigWarning("sso", true);
    const el = document.getElementById("oidc-result");
    el.innerHTML = `${iconHtml("x")} Your SSO session has expired. Sign in again.`;
    el.className = "err";
  });
  if (
    settingsForRenderer.authMethod === "oidc" &&
    settingsForRenderer.accessToken === ""
  ) {
    setConfigWarning("sso", true);
  }

  // ── Locked sign-in ──────────────────────────────────────────
  // The saved sign-in is encrypted and the system wouldn't unlock it.
  if (settingsForRenderer.signInLocked) {
    setConfigWarning("locked", true);
    const message =
      "Your saved sign-in couldn't be unlocked. Unlock your system's keyring or wallet and restart ABS2Kindle, or sign in again.";
    for (const id of ["test-result", "oidc-result"]) {
      const el = document.getElementById(id);
      el.innerHTML = `${iconHtml("x")} ${message}`;
      el.className = "err";
    }
    document.getElementById("book-grid").innerHTML =
      `<div class="empty-state">${message}</div>`;
    document.getElementById("btn-save").addEventListener("click", () => {
      if (document.getElementById("input-apikey").value.trim())
        setConfigWarning("locked", false);
    });
  }

  // ── Calibre presence banner ─────────────────────────────────
  // The main process probes for ebook-convert at startup and fires
  // calibre-status once the renderer is ready. We also re-check on demand
  // when the user navigates to Settings (covers the "just installed" case).
  function setCalibreBanner(found, downloadUrl) {
    document
      .getElementById("calibre-banner")
      .classList.toggle("hidden", found);
    setConfigWarning("calibre", !found);
    if (downloadUrl) {
      document.getElementById("calibre-banner-link").href = downloadUrl;
    }
  }

  window.api.onCalibreStatus(({ found, downloadUrl }) =>
    setCalibreBanner(found, downloadUrl)
  );

  // Re-check every time the user opens Settings so a freshly installed
  // Calibre is reflected without needing a full app restart.
  document.getElementById("nav-settings").addEventListener("click", async () => {
    const { found, downloadUrl } = await window.api.checkCalibre();
    setCalibreBanner(found, downloadUrl);
  }, { capture: true });
});
