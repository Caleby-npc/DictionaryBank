# Word Lookup

## Overview

Word Lookup is a simple web app that looks up English word definitions, showing the pronunciation, each part of speech, definitions and example sentences. Every word you search for is saved in the browser, so your list of words is still there the next time you open the app.

## Live demo

👉 **[Open Word Lookup](https://caleby-npc.github.io/DictionaryBank/)**: https://caleby-npc.github.io/DictionaryBank/

## Features

- **Search any English word** and see its definitions grouped by part of speech (noun, verb, …), with example sentences and synonyms when available.
- **Word predictions** appear below the search bar as you type. Pick one with the mouse or the arrow keys and Enter.
- **Phonetic spelling and audio:** see how a word is pronounced, and play the recording when one is available.
- **My Words:** every successful search is saved automatically with `localStorage`, with no duplicates. The list shows newest first, has a count badge, lets you delete single words or clear all (with a confirmation), and re-searches a word when you click it. You can study it, studying model works just like Anki.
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

<img width="1006" height="667" alt="image" src="https://github.com/user-attachments/assets/7d9ecda1-a9bb-4d46-8b77-bd9c0582089e" />
<img width="997" height="691" alt="image" src="https://github.com/user-attachments/assets/a05a729b-7a43-49c8-a0e4-3c454147746a" />
<img width="1002" height="632" alt="image" src="https://github.com/user-attachments/assets/08210b87-8e1e-4a6e-b7e2-16b0d93c0576" />
<img width="982" height="722" alt="image" src="https://github.com/user-attachments/assets/d1be1ab4-c327-4ceb-84ce-f5b8b6325d99" />


## Run locally

Download or clone this repository, then open `index.html` in any modern web browser. No installation is needed, but you need an internet connection to look up words.
