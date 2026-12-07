const API_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/";
const TIMEOUT_MS = 10000;

// Keys used in localStorage. The "wordLookup." prefix keeps them from
// clashing with anything else saved by other pages on the same site.
const WORDS_KEY = "wordLookup.words";
const THEME_KEY = "wordLookup.theme";
const VALID_THEMES = ["light", "dark"];

// Flashcard spaced repetition (a simple Leitner system).
// Every card sits in a "box" from 1 to 5. These are how long to wait before
// a card in each box is due for review again. Change them to tweak the schedule.
const MINUTE = 60 * 1000; // in milliseconds
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REVIEW_INTERVALS = {
  1: 10 * MINUTE,
  2: 1 * DAY,
  3: 3 * DAY,
  4: 7 * DAY,
  5: 14 * DAY,
};
const MAX_BOX = 5;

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
const studyButton = document.getElementById("study-button");
const lookupView = document.getElementById("lookup-view");
const reviewEl = document.getElementById("review");
const reviewProgress = document.getElementById("review-progress");
const reviewQuit = document.getElementById("review-quit");
const reviewSession = document.getElementById("review-session");
const cardWord = document.getElementById("card-word");
const cardPhonetic = document.getElementById("card-phonetic");
const cardBack = document.getElementById("card-back");
const cardPos = document.getElementById("card-pos");
const cardDefinition = document.getElementById("card-definition");
const cardExample = document.getElementById("card-example");
const showAnswerButton = document.getElementById("show-answer");
const ratingButtons = document.getElementById("rating-buttons");
const rateGoodButton = document.getElementById("rate-good");
const reviewSummary = document.getElementById("review-summary");
const summaryText = document.getElementById("summary-text");
const reviewBack = document.getElementById("review-back");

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

/* ---------- Pronunciation audio ---------- */
// The Free Dictionary API's own recordings ("…/en/hello-uk.mp3") currently
// fail with "403 Forbidden". They are copies of recordings on Wikimedia Commons
// ("En-uk-hello.ogg"), so we try the Commons file first. If no recording
// works, the browser reads the word out loud with its built-in speech voice.

const COMMONS_FILE_URL = "https://commons.wikimedia.org/wiki/Special:FilePath/";
const canSpeak = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

let audioSources = []; // recordings to try for the word on screen, best first
let spokenWord = "";   // the word to read out if no recording works
let playId = 0;        // a newer click or search cancels an older attempt

// Turn ".../pronunciations/en/hello-uk.mp3" into the Commons address
// for "En-uk-hello.ogg". Returns null if the link has a different shape.
function toCommonsUrl(apiUrl) {
  const match = /\/([^/]+)-([a-z]{2})\.mp3$/i.exec(apiUrl);
  if (!match) return null;
  const [, word, region] = match;
  return `${COMMONS_FILE_URL}En-${region.toLowerCase()}-${word}.ogg`;
}

function stopPronunciation() {
  playId++;
  if (audio) audio.pause();
  audio = null;
  if (canSpeak) speechSynthesis.cancel();
}

async function playPronunciation() {
  stopPronunciation();
  const thisPlay = playId;

  // Try each recording in turn. play() fails if the file can't be loaded.
  for (const src of audioSources) {
    const clip = new Audio(src);
    audio = clip;
    try {
      await clip.play();
      if (thisPlay !== playId) clip.pause(); // a newer click or search took over
      return;
    } catch {
      if (thisPlay !== playId) return;
      // This recording didn't work: try the next one.
    }
  }

  // No recording worked, so let the browser say the word.
  if (canSpeak && spokenWord) {
    const utterance = new SpeechSynthesisUtterance(spokenWord);
    utterance.lang = "en-US";
    utterance.onerror = (event) => {
      if (event.error !== "canceled" && event.error !== "interrupted") {
        showMessage("Sorry, the pronunciation couldn't be played.", "error");
      }
    };
    speechSynthesis.speak(utterance);
    return;
  }

  showMessage("Sorry, the pronunciation couldn't be played.", "error");
}

audioButton.addEventListener("click", playPronunciation);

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

  phoneticEl.textContent = getPhonetic(entries);

  // Pronunciation: make a list of recordings to try, best first.
  // The Wikimedia Commons copies come first, then the API's own links.
  const allPhonetics = entries.flatMap((e) => e.phonetics || []);
  const apiAudio = [...new Set(allPhonetics.map((p) => p.audio).filter(Boolean))];
  audioSources = [...apiAudio.map(toCommonsUrl).filter(Boolean), ...apiAudio];
  spokenWord = first.word;
  stopPronunciation();

  // With the speech fallback, every word can be pronounced.
  audioButton.hidden = audioSources.length === 0 && !canSpeak;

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

// Find a phonetic spelling (e.g. "/həˈləʊ/") anywhere in the API reply, or "".
function getPhonetic(entries) {
  const fromEntry = entries.map((e) => e.phonetic).find(Boolean);
  const allPhonetics = entries.flatMap((e) => e.phonetics || []);
  const fromList = (allPhonetics.find((p) => p.text) || {}).text;
  return fromEntry || fromList || "";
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
  stopPronunciation();
}

/* ---------- My Words (saved in localStorage) ---------- */
// Each saved record looks like this:
// { word: "hello", phonetic: "/həˈləʊ/", partOfSpeech: "noun", definition: "...", example: "",
//   savedAt: 1733650000000,
//   box: 1, dueAt: 1733650000000, reviews: 0 }   <- flashcard fields
//
// Words saved before flashcards existed don't have the last three fields
// (or phonetic). loadWords() adds them automatically; see "MIGRATION" below.

// Checks used to decide whether a record's flashcard fields are usable.
const isValidBox = (box) => Number.isInteger(box) && box >= 1 && box <= MAX_BOX;
const isValidReviews = (reviews) => Number.isInteger(reviews) && reviews >= 0;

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
  const now = Date.now();
  const words = data.map((item) => ({
    word: item.word.trim().toLowerCase(),
    phonetic: typeof item.phonetic === "string" ? item.phonetic : "",
    partOfSpeech: typeof item.partOfSpeech === "string" ? item.partOfSpeech : "",
    definition: typeof item.definition === "string" ? item.definition : "",
    example: typeof item.example === "string" ? item.example : "",
    savedAt: typeof item.savedAt === "number" ? item.savedAt : 0,
    // MIGRATION: older records have no flashcard fields. They start in
    // box 1, due right now, with no reviews, and no saved word is lost.
    box: isValidBox(item.box) ? item.box : 1,
    dueAt: Number.isFinite(item.dueAt) ? item.dueAt : now,
    reviews: isValidReviews(item.reviews) ? item.reviews : 0,
  }));

  // If any record had to be upgraded, save the upgraded list straight away,
  // so localStorage is in the new format from now on.
  const needsUpgrade = data.some(
    (item) =>
      typeof item.phonetic !== "string" ||
      !isValidBox(item.box) ||
      !Number.isFinite(item.dueAt) ||
      !isValidReviews(item.reviews)
  );
  if (needsUpgrade) writeStorage(WORDS_KEY, JSON.stringify(words));

  return words;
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

  const now = Date.now();
  return {
    word: (entries[0].word || searchedWord).trim().toLowerCase(),
    phonetic: getPhonetic(entries),
    partOfSpeech: meaning && meaning.partOfSpeech ? meaning.partOfSpeech : "",
    definition: firstDef ? firstDef.definition : "",
    example: firstDef && firstDef.example ? firstDef.example : "",
    savedAt: now,
    // A new flashcard starts in box 1 and is due immediately.
    box: 1,
    dueAt: now,
    reviews: 0,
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

  updateStudyButton(); // the number of due cards may have changed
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

/* ---------- Flashcard review (spaced repetition) ---------- */
// How it works (a Leitner system):
// - Every saved word is a card in a box from 1 to 5.
// - "Good" moves a card up one box, "Easy" up two, "Again" back to box 1.
// - Higher boxes wait longer before the card is due again (REVIEW_INTERVALS).
// So words you know well come up rarely, and tricky words come up often.

const RATING_LABELS = { again: "Again", good: "Good", easy: "Easy" };
const RATING_KEYS = { 1: "again", 2: "good", 3: "easy" }; // keyboard shortcuts

// The running review session, or null when not reviewing. Looks like:
// { cards: [...], index: 0, revealed: false, finished: false,
//   counts: { again: 0, good: 0, easy: 0 } }
let session = null;

// All cards whose review time has arrived, the most overdue first.
function getDueCards() {
  const now = Date.now();
  return savedWords
    .filter((card) => card.dueAt <= now)
    .sort((a, b) => a.dueAt - b.dueAt);
}

function updateStudyButton() {
  const dueCount = getDueCards().length;
  studyButton.disabled = dueCount === 0;
  studyButton.textContent = dueCount === 0 ? "Nothing due" : `Study (${dueCount} due)`;
}

// Which box a card moves to for a rating (never above MAX_BOX).
function nextBox(box, rating) {
  if (rating === "again") return 1;
  if (rating === "good") return Math.min(box + 1, MAX_BOX);
  return Math.min(box + 2, MAX_BOX); // "easy"
}

// Turn milliseconds into friendly text: "10 min", "1 day", "3 days".
function formatInterval(ms) {
  const plural = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (ms < HOUR) return `${Math.round(ms / MINUTE)} min`;
  if (ms < DAY) return plural(Math.round(ms / HOUR), "hour");
  return plural(Math.round(ms / DAY), "day");
}

function startReview() {
  const cards = getDueCards();
  if (cards.length === 0) return;

  hideSuggestions();
  stopPronunciation();

  // The session covers the cards that are due right now. A card rated
  // "Again" comes back in a later session, once its 10 minutes are up.
  session = { cards, index: 0, revealed: false, finished: false, counts: { again: 0, good: 0, easy: 0 } };

  lookupView.hidden = true;
  reviewEl.hidden = false;
  reviewSession.hidden = false;
  reviewSummary.hidden = true;
  reviewQuit.hidden = false;
  window.scrollTo({ top: 0 });
  showCard();
}

// Show the front of the current card.
function showCard() {
  const card = session.cards[session.index];
  session.revealed = false;

  reviewProgress.textContent = `Card ${session.index + 1} of ${session.cards.length}`;
  cardWord.textContent = card.word;
  cardPhonetic.textContent = card.phonetic;

  // Fill in the back now, but keep it hidden until "Show answer".
  cardPos.textContent = card.partOfSpeech;
  cardDefinition.textContent = card.definition || "No definition was saved for this word.";
  cardExample.textContent = card.example ? `“${card.example}”` : "";

  cardBack.hidden = true;
  ratingButtons.hidden = true;
  showAnswerButton.hidden = false;
  showAnswerButton.focus();
}

function revealAnswer() {
  if (!session || session.finished || session.revealed) return;
  session.revealed = true;

  // Label each rating button with when the card would come back,
  // e.g. "Good (1 day)".
  const card = session.cards[session.index];
  for (const rateButton of ratingButtons.children) {
    const rating = rateButton.dataset.rating;
    const wait = REVIEW_INTERVALS[nextBox(card.box, rating)];
    rateButton.textContent = `${RATING_LABELS[rating]} (${formatInterval(wait)})`;
  }

  cardBack.hidden = false;
  showAnswerButton.hidden = true;
  ratingButtons.hidden = false;
  rateGoodButton.focus();
}

function rateCard(rating) {
  if (!session || session.finished || !session.revealed) return;

  // "card" is the same object as in savedWords, so changing it here
  // changes the saved list too.
  const card = session.cards[session.index];
  card.box = nextBox(card.box, rating);
  card.dueAt = Date.now() + REVIEW_INTERVALS[card.box]; // "Again" -> box 1 -> 10 min
  card.reviews += 1;
  session.counts[rating] += 1;

  // Save after every rating, so progress survives a refresh mid-session.
  storeWords();

  session.index += 1;
  if (session.index < session.cards.length) {
    showCard();
  } else {
    showSummary();
  }
}

function showSummary() {
  session.finished = true;
  const reviewed = session.index;

  reviewProgress.textContent = "";
  reviewSession.hidden = true;
  reviewQuit.hidden = true;
  reviewSummary.hidden = false;

  summaryText.textContent = `You reviewed ${reviewed} card${reviewed === 1 ? "" : "s"}.`;
  document.getElementById("summary-again").textContent = session.counts.again;
  document.getElementById("summary-good").textContent = session.counts.good;
  document.getElementById("summary-easy").textContent = session.counts.easy;
  reviewBack.focus();
}

// Leave review mode (from Quit, the summary's Back button, or Esc).
// Ratings were already saved, so quitting early loses nothing.
function closeReview() {
  session = null;
  reviewEl.hidden = true;
  lookupView.hidden = false;
  renderMyWords(); // refresh the list and the "Study (n due)" count
  studyButton.focus();
}

studyButton.addEventListener("click", startReview);
showAnswerButton.addEventListener("click", revealAnswer);
ratingButtons.addEventListener("click", (event) => {
  const rateButton = event.target.closest("[data-rating]");
  if (rateButton) rateCard(rateButton.dataset.rating);
});
reviewQuit.addEventListener("click", closeReview);
reviewBack.addEventListener("click", closeReview);

// Keyboard shortcuts. They only work while a review session is open.
document.addEventListener("keydown", (event) => {
  if (!session) return;
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;

  if (event.key === "Escape") {
    event.preventDefault();
    closeReview();
    return;
  }
  if (session.finished) return; // on the summary, Enter just presses the focused button

  if (!session.revealed && (event.key === " " || event.key === "Enter")) {
    // If another button (like Quit) has focus, let Space/Enter press that button.
    const focusedButton = event.target.closest && event.target.closest("button");
    if (focusedButton && focusedButton !== showAnswerButton) return;
    event.preventDefault(); // stop the page scrolling on Space
    revealAnswer();
    return;
  }

  const rating = RATING_KEYS[event.key];
  if (session.revealed && rating) {
    event.preventDefault();
    rateCard(rating);
  }
});

// Cards become due as time passes (e.g. 10 minutes after "Again"),
// so refresh the Study button's count every 30 seconds.
setInterval(() => {
  if (!session) updateStudyButton();
}, 30 * 1000);

/* ---------- Start-up ---------- */
// Sync the toggle button with the theme the <head> script already applied,
// then restore My Words from localStorage so it survives a refresh.
applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
savedWords = loadWords();
renderMyWords();
