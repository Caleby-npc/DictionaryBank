# Word Lookup

## Overview

Word Lookup is a simple web app that looks up English word definitions, showing the pronunciation, each part of speech, definitions and example sentences. Every word you search for is saved in the browser, so your list of words is still there the next time you open the app.

## Live demo

👉 **[Open Word Lookup](https://caleby-npc.github.io/DictionaryBank/)**: https://caleby-npc.github.io/DictionaryBank/

## Features

- **Search any English word** and see its definitions grouped by part of speech (noun, verb, …), with example sentences and synonyms when available.
- **Word predictions** appear below the search bar as you type. Pick one with the mouse or the arrow keys and Enter.
- **Phonetic spelling and audio:** see how a word is pronounced, and play the recording when one is available.
- **My Words:** every successful search is saved automatically with `localStorage`, with no duplicates. The list shows newest first, has a count badge, lets you delete single words or clear all (with a confirmation), and re-searches a word when you click it.
- **Dark / light mode:** a 🌙 / ☀️ toggle that remembers your choice. It follows your system setting until you pick one, with no flash of the wrong theme on reload.
- **Friendly messages** for empty searches, words that aren't found, network problems, and browsers that block storage.
- **Responsive layout** that works on phones and desktops.

## Technologies used

- HTML5
- CSS3 (CSS variables for theming, Flexbox, responsive layout with media queries)
- JavaScript (ES6+, `fetch` with `async`/`await`, DOM manipulation)
- [Free Dictionary API](https://dictionaryapi.dev/) for definitions, phonetics and audio
- [Datamuse API](https://www.datamuse.com/api/) for word predictions
- Browser `localStorage` for saved words and the theme choice
- Git and GitHub
- GitHub Pages for hosting

## Screenshot

_Screenshot coming soon._

<!-- To add one: save an image as docs/screenshot.png, then replace the line above with:
![Word Lookup showing the definition of a word, with the My Words list below](docs/screenshot.png)
-->

## Run locally

Download or clone this repository, then open `index.html` in any modern web browser. No installation is needed, but you need an internet connection to look up words.
