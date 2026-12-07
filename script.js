const API_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/";
const TIMEOUT_MS = 10000;

// Keys used in localStorage. The "wordLookup." prefix keeps them from
// clashing with anything else saved by other pages on the same site.
const WORDS_KEY = "wordLookup.words";
const THEME_KEY = "wordLookup.theme";
const VALID_THEMES = ["light", "dark"];

const form = document.getElementById("search-form");
const input = document.getElementById("search-input");
const button = document.getElementById("search-button");
const messageEl = document.getElementById("message");
const resultEl = document.getElementById("result");
const wordEl = document.getElementById("word");
const phoneticEl = document.getElementById("phonetic");
const audioButton = document.getElementById("audio-button");
const meaningsEl = document.getElementById("meanings");
const sourceEl = document.getElementById("source");
const saveStatusEl = document.getElementById("save-status");
const storageWarningEl = document.getElementById("storage-warning");
const themeToggle = document.getElementById("theme-toggle");
const myWordsList = document.getElementById("my-words-list");
const myWordsEmpty = document.getElementById("my-words-empty");
const wordCountEl = document.getElementById("word-count");
const clearAllButton = document.getElementById("clear-all");

let audio = null;
let savedWords = [];       // in-memory copy of My Words (the source of truth while the page is open)
let displayedWord = null;  // the word currently shown in the result card
let currentSearchId = 0;   // lets us ignore replies from older, slower searches

/* ---------- Safe localStorage helpers ---------- */
// localStorage can throw errors, for example when the browser blocks storage
// (strict privacy settings, some private windows) or when it is full.
// Every read and write goes through these two functions, which catch those
// errors so a storage problem never crashes the app.

function readStorage(key) {
  try {
    return localStorage.getItem(key); // null if nothing is saved under this key
  } catch (error) {
    showStorageWarning(error);
    return null;
  }
}

// Returns true if the value was saved, false if it wasn't.
function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    showStorageWarning(error);
    return false;
  }
}

function showStorageWarning(error) {
  // Browsers use different names for the "storage is full" error.
  const isFull =
    error && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED");

  storageWarningEl.textContent = isFull
    ? "Your browser's storage is full, so changes to My Words and the theme can't be saved right now."
    : "Your browser is blocking storage, so My Words and your theme choice won't be kept after you leave this page.";
  storageWarningEl.hidden = false;
}

/* ---------- Dark / light mode ---------- */
// The small script in index.html's <head> has already applied the right theme
// before the page appeared. This code keeps the toggle button in sync and
// handles clicks on it.

const darkModeQuery = window.matchMedia("(prefers-color-scheme: dark)");

// Returns "light" or "dark" if the user picked one before, otherwise null.
function getSavedTheme() {
  const saved = readStorage(THEME_KEY);
  return VALID_THEMES.includes(saved) ? saved : null; // invalid values are ignored
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;

  // The button shows the mode you will switch TO.
  const isDark = theme === "dark";
  const label = isDark ? "Switch to light mode" : "Switch to dark mode";
  themeToggle.textContent = isDark ? "☀️" : "🌙";
  themeToggle.setAttribute("aria-label", label);
  themeToggle.title = label;
}

themeToggle.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  // If saving fails, the theme still changes; it just won't be remembered.
  writeStorage(THEME_KEY, next);
});

// If the user never picked a theme, follow the OS when its setting changes.
darkModeQuery.addEventListener("change", (event) => {
  if (!getSavedTheme()) applyTheme(event.matches ? "dark" : "light");
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  hideSuggestions();
  search(input.value);
});

/* ---------- Word predictions (Datamuse API) ---------- */

// Datamuse knows many more words than the Free Dictionary API, so each
// prediction is checked against the dictionary before it is shown. That way
// every prediction you see can actually be looked up.
const SUGGEST_COUNT = 6;   // most predictions to show
const CHECK_COUNT = 10;    // most predictions to check each time you pause typing
// Ask Datamuse for extra results, since multi-word phrases get filtered out.
const SUGGEST_URL = "https://api.datamuse.com/sug?max=15&s=";
const SUGGEST_DELAY_MS = 300; // a slightly longer pause means fewer checks
// The dictionary API allows a limited number of requests. If it says
// "too many requests", stop checking predictions for this long.
const CHECK_PAUSE_MS = 2 * 60 * 1000; // 2 minutes
const suggestionsEl = document.getElementById("suggestions");

let suggestTimer = null;
let suggestRequestId = 0;
let suggestions = [];
let activeIndex = -1;

// Answers we already have from the dictionary, so no word is checked twice.
// knownEntries also lets search() show a checked word instantly, without
// downloading it again.
const knownEntries = new Map(); // "hello" -> the API's reply for it
const missingWords = new Set(); // words the dictionary doesn't have
const pendingChecks = new Map(); // checks still on their way: word -> Promise
let checksPausedUntil = 0;

// Is this word in the dictionary? Resolves to true or false.
// If we can't tell (network trouble, or the API asked us to slow down),
// it resolves to true, so a prediction is shown rather than wrongly hidden.
function isInDictionary(word) {
  const key = word.toLowerCase();
  if (knownEntries.has(key)) return Promise.resolve(true);
  if (missingWords.has(key)) return Promise.resolve(false);
  if (Date.now() < checksPausedUntil) return Promise.resolve(true);
  if (pendingChecks.has(key)) return pendingChecks.get(key);

  const check = (async () => {
    try {
      const response = await fetch(API_URL + encodeURIComponent(key));
      if (response.status === 404) {
        missingWords.add(key);
        return false;
      }
      if (response.status === 429) {
        // 429 = "Too Many Requests". Save the remaining requests for real searches.
        checksPausedUntil = Date.now() + CHECK_PAUSE_MS;
        return true;
      }
      if (!response.ok) return true;

      const data = await response.json();
      if (Array.isArray(data) && data.length > 0) {
        knownEntries.set(key, data);
        return true;
      }
      missingWords.add(key);
      return false;
    } catch {
      return true; // network trouble: don't hide the word
    } finally {
      pendingChecks.delete(key);
    }
  })();

  pendingChecks.set(key, check);
  return check;
}

input.addEventListener("input", () => {
  clearTimeout(suggestTimer);
  const text = input.value.trim();
  if (!text) {
    hideSuggestions();
    return;
  }
  // Wait until the user pauses typing, so we don't call the API on every keystroke.
  suggestTimer = setTimeout(() => fetchSuggestions(text), SUGGEST_DELAY_MS);
});

input.addEventListener("keydown", (event) => {
  if (suggestionsEl.hidden) return;

  if (event.key === "ArrowDown") {
    event.preventDefault();
    setActive((activeIndex + 1) % suggestions.length);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    setActive((activeIndex - 1 + suggestions.length) % suggestions.length);
  } else if (event.key === "Enter" && activeIndex >= 0) {
    event.preventDefault();
    chooseSuggestion(suggestions[activeIndex]);
  } else if (event.key === "Escape") {
    hideSuggestions();
  }
});

// Close the list when clicking anywhere outside the search field.
document.addEventListener("click", (event) => {
  if (!event.target.closest(".search-field")) hideSuggestions();
});

async function fetchSuggestions(text) {
  const requestId = ++suggestRequestId;
  try {
    const response = await fetch(SUGGEST_URL + encodeURIComponent(text));
    if (!response.ok) throw new Error(response.status);
    const data = await response.json();

    // Ignore replies that arrive after the user has typed something newer.
    if (requestId !== suggestRequestId || input.value.trim() !== text) return;

    // Leave out multi-word phrases like "serendipity berry" (hyphenated words are kept).
    const candidates = data
      .map((item) => item.word)
      .filter((word) => !/\s/.test(word))
      .slice(0, CHECK_COUNT);

    // Check all candidates at the same time, then keep only the ones the
    // dictionary has, in Datamuse's order.
    const found = await Promise.all(candidates.map(isInDictionary));
    if (requestId !== suggestRequestId || input.value.trim() !== text) return;

    suggestions = candidates.filter((word, i) => found[i]).slice(0, SUGGEST_COUNT);
    renderSuggestions(text);
  } catch {
    // Predictions are a nice extra: if they fail, quietly hide them.
    if (requestId === suggestRequestId) hideSuggestions();
  }
}

function renderSuggestions(typed) {
  suggestionsEl.replaceChildren();
  activeIndex = -1;

  if (suggestions.length === 0) {
    hideSuggestions();
    return;
  }

  suggestions.forEach((word, index) => {
    const item = document.createElement("li");
    item.role = "option";
    item.id = `suggestion-${index}`;

    // Like a search engine: the typed part is normal, the predicted rest is bold.
    // Both parts go in one <span> so they stay joined as a single word.
    const label = document.createElement("span");
    if (word.toLowerCase().startsWith(typed.toLowerCase())) {
      const rest = document.createElement("strong");
      rest.textContent = word.slice(typed.length);
      label.append(word.slice(0, typed.length), rest);
    } else {
      label.textContent = word;
    }
    item.appendChild(label);

    // mousedown (not click) so it fires before the input loses focus.
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      chooseSuggestion(word);
    });
    item.addEventListener("mousemove", () => setActive(index));

    suggestionsEl.appendChild(item);
  });

  suggestionsEl.hidden = false;
  input.setAttribute("aria-expanded", "true");
}

function setActive(index) {
  activeIndex = index;
  [...suggestionsEl.children].forEach((item, i) => {
    item.classList.toggle("active", i === index);
  });
  input.setAttribute("aria-activedescendant", `suggestion-${index}`);
}

function chooseSuggestion(word) {
  input.value = word;
  hideSuggestions();
  search(word);
}

function hideSuggestions() {
  clearTimeout(suggestTimer);
  suggestRequestId++; // cancel any reply still on its way
  suggestionsEl.hidden = true;
  suggestionsEl.replaceChildren();
  suggestions = [];
  activeIndex = -1;
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}

audioButton.addEventListener("click", () => {
  if (audio) {
    audio.currentTime = 0;
    audio.play().catch(() => showMessage("Sorry, the pronunciation audio couldn't be played.", "error"));
  }
});

async function search(rawWord) {
  const word = rawWord.trim();

  // Give this search a number. If the user starts another search before this
  // one finishes (e.g. by clicking a saved word), the older reply is ignored.
  const searchId = ++currentSearchId;

  if (!word) {
    hideResult();
    button.disabled = false; // in case this replaced a search that was still running
    showMessage("Please type a word to search for.", "error");
    input.focus();
    return;
  }

  hideResult();
  showMessage(`Looking up "${word}"…`, "loading");
  button.disabled = true;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    // If checking the predictions already downloaded this word, reuse it,
    // so clicking a prediction shows the result instantly.
    let data = knownEntries.get(word.toLowerCase());

    if (!data) {
      const response = await fetch(API_URL + encodeURIComponent(word), {
        signal: controller.signal,
      });
      if (searchId !== currentSearchId) return; // a newer search has started

      if (response.status === 404) {
        missingWords.add(word.toLowerCase());
        showMessage(
          `Sorry, we couldn't find "${word}". Check the spelling or try another word.`,
          "error"
        );
        return;
      }

      if (!response.ok) {
        showMessage(
          `The dictionary service is having trouble right now (error ${response.status}). Please try again later.`,
          "error"
        );
        return;
      }

      data = await response.json();
      if (searchId !== currentSearchId) return;
      if (!Array.isArray(data) || data.length === 0) {
        showMessage(`Sorry, we couldn't find "${word}".`, "error");
        return;
      }
      knownEntries.set(word.toLowerCase(), data); // remember it for next time
    }

    hideMessage();
    renderResult(data);

    // Only a successful search reaches this point, so failed searches
    // (empty input, 404, network errors) never save anything.
    const outcome = saveWord(data, word);
    showSaveStatus(outcome);
  } catch (error) {
    if (searchId !== currentSearchId) return;
    if (error.name === "AbortError") {
      showMessage("The request took too long. Please check your connection and try again.", "error");
    } else if (!navigator.onLine) {
      showMessage("You appear to be offline. Please check your internet connection.", "error");
    } else {
      showMessage("We couldn't reach the dictionary service. Please try again in a moment.", "error");
    }
  } finally {
    clearTimeout(timer);
    // Only the latest search re-enables the button.
    if (searchId === currentSearchId) button.disabled = false;
  }
}

function renderResult(entries) {
  const first = entries[0];
  wordEl.textContent = first.word;

  // Prefer a phonetic text from any entry, and an audio clip if one exists.
  const allPhonetics = entries.flatMap((e) => e.phonetics || []);
  const phoneticText =
    first.phonetic ||
    entries.map((e) => e.phonetic).find(Boolean) ||
    (allPhonetics.find((p) => p.text) || {}).text ||
    "";
  phoneticEl.textContent = phoneticText;

  const audioSrc = (allPhonetics.find((p) => p.audio) || {}).audio;
  if (audioSrc) {
    audio = new Audio(audioSrc);
    audioButton.hidden = false;
  } else {
    audio = null;
    audioButton.hidden = true;
  }

  // Group meanings by part of speech across all entries.
  const groups = new Map();
  for (const entry of entries) {
    for (const meaning of entry.meanings || []) {
      const pos = meaning.partOfSpeech || "other";
      if (!groups.has(pos)) groups.set(pos, { definitions: [], synonyms: new Set() });
      const group = groups.get(pos);
      group.definitions.push(...(meaning.definitions || []));
      (meaning.synonyms || []).forEach((s) => group.synonyms.add(s));
    }
  }

  meaningsEl.replaceChildren();
  for (const [pos, group] of groups) {
    meaningsEl.appendChild(buildMeaning(pos, group));
  }

  const sourceUrl = (first.sourceUrls || [])[0];
  sourceEl.replaceChildren();
  if (sourceUrl) {
    const link = document.createElement("a");
    link.href = sourceUrl;
    link.textContent = sourceUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    sourceEl.append("Source: ", link);
  }

  resultEl.hidden = false;
}

function buildMeaning(partOfSpeech, group) {
  const section = document.createElement("div");
  section.className = "meaning";

  const heading = document.createElement("h3");
  heading.className = "part-of-speech";
  heading.textContent = partOfSpeech;
  section.appendChild(heading);

  const list = document.createElement("ol");
  list.className = "definitions";

  for (const def of group.definitions) {
    const item = document.createElement("li");
    item.textContent = def.definition;

    if (def.example) {
      const example = document.createElement("p");
      example.className = "example";
      example.textContent = `“${def.example}”`;
      item.appendChild(example);
    }
    list.appendChild(item);
  }
  section.appendChild(list);

  if (group.synonyms.size > 0) {
    const synonyms = document.createElement("p");
    synonyms.className = "synonyms";
    const words = document.createElement("span");
    words.textContent = [...group.synonyms].slice(0, 8).join(", ");
    synonyms.append("Synonyms: ", words);
    section.appendChild(synonyms);
  }

  return section;
}

function showMessage(text, type = "info") {
  messageEl.textContent = text;
  messageEl.className = `message ${type}`;
  messageEl.hidden = false;
}

function hideMessage() {
  messageEl.hidden = true;
}

function hideResult() {
  resultEl.hidden = true;
  displayedWord = null;
  if (audio) audio.pause();
}

/* ---------- My Words (saved in localStorage) ---------- */
// Each saved record looks like this:
// { word: "hello", partOfSpeech: "noun", definition: "...", example: "", savedAt: 1733650000000 }

// Read the saved list from localStorage. If anything is wrong with it,
// ignore it and start with an empty list instead of crashing.
function loadWords() {
  const raw = readStorage(WORDS_KEY);
  if (raw === null) return []; // nothing saved yet (or storage blocked)

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    console.warn("Saved words were not valid JSON. Starting with an empty list.");
    return [];
  }

  // It must be an array, and every entry must have a non-empty "word" string.
  const isValid =
    Array.isArray(data) &&
    data.every(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        typeof item.word === "string" &&
        item.word.trim() !== ""
    );
  if (!isValid) {
    console.warn("Saved words were in the wrong format. Starting with an empty list.");
    return [];
  }

  // Fill in any other missing fields so the rest of the code can rely on them.
  return data.map((item) => ({
    word: item.word.trim().toLowerCase(),
    partOfSpeech: typeof item.partOfSpeech === "string" ? item.partOfSpeech : "",
    definition: typeof item.definition === "string" ? item.definition : "",
    example: typeof item.example === "string" ? item.example : "",
    savedAt: typeof item.savedAt === "number" ? item.savedAt : 0,
  }));
}

// Write the in-memory list to localStorage. Returns true if it worked.
function storeWords() {
  return writeStorage(WORDS_KEY, JSON.stringify(savedWords));
}

// Turn the API's reply into one small record to save.
function buildRecord(entries, searchedWord) {
  // Find the first meaning that actually has a definition.
  const meanings = entries.flatMap((entry) => entry.meanings || []);
  const hasDefinition = (def) => def && typeof def.definition === "string" && def.definition;
  const meaning = meanings.find((m) => (m.definitions || []).some(hasDefinition));
  const firstDef = meaning ? meaning.definitions.find(hasDefinition) : null;

  return {
    word: (entries[0].word || searchedWord).trim().toLowerCase(),
    partOfSpeech: meaning && meaning.partOfSpeech ? meaning.partOfSpeech : "",
    definition: firstDef ? firstDef.definition : "",
    example: firstDef && firstDef.example ? firstDef.example : "",
    savedAt: Date.now(),
  };
}

// Save a word after a successful search.
// Returns "saved", "exists" (already in the list) or "failed" (storage problem).
function saveWord(entries, searchedWord) {
  const record = buildRecord(entries, searchedWord);
  displayedWord = record.word;

  // No duplicates: words are stored in lowercase, so compare in lowercase.
  if (savedWords.some((item) => item.word === record.word)) return "exists";

  // Add it to the list on the page even if storage fails, so it still
  // works for this visit.
  savedWords.push(record);
  renderMyWords();
  return storeWords() ? "saved" : "failed";
}

function showSaveStatus(outcome) {
  const messages = {
    saved: "✓ Saved to My Words",
    exists: "Already in My Words",
    failed: "Added to My Words for this visit only (storage unavailable)",
  };
  saveStatusEl.textContent = messages[outcome];
  saveStatusEl.className = `save-status ${outcome}`;
  saveStatusEl.hidden = false;
}

function deleteWord(word) {
  savedWords = savedWords.filter((item) => item.word !== word);
  storeWords();
  renderMyWords();
  // If that word is on screen, its "Saved" status is no longer true.
  if (displayedWord === word) saveStatusEl.hidden = true;
}

clearAllButton.addEventListener("click", () => {
  const count = savedWords.length;
  if (count === 0) return;

  const plural = count === 1 ? "word" : "words";
  if (!confirm(`Delete all ${count} saved ${plural}? This can't be undone.`)) return;

  savedWords = [];
  storeWords();
  renderMyWords();
  saveStatusEl.hidden = true;
});

// Redraw the whole My Words section from the savedWords array.
function renderMyWords() {
  wordCountEl.textContent = savedWords.length;
  myWordsEmpty.hidden = savedWords.length > 0;
  clearAllButton.hidden = savedWords.length === 0;

  // Newest first. Copy the array with [...] so sorting doesn't change the original.
  const newestFirst = [...savedWords].sort((a, b) => b.savedAt - a.savedAt);

  myWordsList.replaceChildren();
  for (const item of newestFirst) {
    myWordsList.appendChild(buildSavedWordItem(item));
  }
}

// Build one row of the list. Text from storage goes in with textContent only.
function buildSavedWordItem(item) {
  const row = document.createElement("li");
  row.className = "saved-word";

  // The main part is a <button>, so it also works with the keyboard.
  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.className = "saved-word-open";
  openButton.title = `Look up "${item.word}" again`;

  const title = document.createElement("span");
  title.className = "saved-word-title";
  title.textContent = item.word;

  if (item.partOfSpeech) {
    const pos = document.createElement("em");
    pos.className = "saved-word-pos";
    pos.textContent = item.partOfSpeech;
    title.appendChild(pos);
  }

  const definition = document.createElement("span");
  definition.className = "saved-word-definition";
  definition.textContent = item.definition;

  openButton.append(title, definition);
  openButton.addEventListener("click", () => {
    input.value = item.word;
    hideSuggestions();
    search(item.word);
    window.scrollTo({ top: 0, behavior: "smooth" }); // results are above the list
  });

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "saved-word-delete";
  deleteButton.textContent = "×";
  deleteButton.title = "Delete";
  deleteButton.setAttribute("aria-label", `Delete "${item.word}" from My Words`);
  deleteButton.addEventListener("click", () => deleteWord(item.word));

  row.append(openButton, deleteButton);
  return row;
}

/* ---------- Start-up ---------- */
// Sync the toggle button with the theme the <head> script already applied,
// then restore My Words from localStorage so it survives a refresh.
applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
savedWords = loadWords();
renderMyWords();
