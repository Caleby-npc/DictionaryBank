const API_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/";
const TIMEOUT_MS = 10000;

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

let audio = null;

form.addEventListener("submit", (event) => {
  event.preventDefault();
  hideSuggestions();
  search(input.value);
});

/* ---------- Word predictions (Datamuse API) ---------- */

const SUGGEST_COUNT = 6;
// Ask for extra results, since multi-word phrases get filtered out.
const SUGGEST_URL = "https://api.datamuse.com/sug?max=15&s=";
const SUGGEST_DELAY_MS = 200;
const suggestionsEl = document.getElementById("suggestions");

let suggestTimer = null;
let suggestRequestId = 0;
let suggestions = [];
let activeIndex = -1;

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
    suggestions = data
      .map((item) => item.word)
      .filter((word) => !/\s/.test(word))
      .slice(0, SUGGEST_COUNT);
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

  if (!word) {
    hideResult();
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
    const response = await fetch(API_URL + encodeURIComponent(word), {
      signal: controller.signal,
    });

    if (response.status === 404) {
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

    const data = await response.json();
    if (!Array.isArray(data) || data.length === 0) {
      showMessage(`Sorry, we couldn't find "${word}".`, "error");
      return;
    }

    hideMessage();
    renderResult(data);
  } catch (error) {
    if (error.name === "AbortError") {
      showMessage("The request took too long. Please check your connection and try again.", "error");
    } else if (!navigator.onLine) {
      showMessage("You appear to be offline. Please check your internet connection.", "error");
    } else {
      showMessage("We couldn't reach the dictionary service. Please try again in a moment.", "error");
    }
  } finally {
    clearTimeout(timer);
    button.disabled = false;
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
  if (audio) audio.pause();
}
