# Open Shelf Cut-outs

## Files
- `index.html`: the page. Loads React and Tailwind from CDNs, then `css/styles.css` and `js/app.js`.
- `css/styles.css`: all styles.
- `js/app.tsx`: the application source (TypeScript + JSX), readable and editable.
- `js/app.js`: the compiled version of `app.tsx` that `index.html` runs. Opens with a double-click, no server needed.
- `dev.html`: same page, but compiles `js/app.tsx` in the browser so you can edit and reload. Needs a local server, e.g. `python3 -m http.server 8000` in this folder, then open http://localhost:8000/dev.html

## Running
Double-click `index.html`. An internet connection is needed for React, Tailwind and the fonts (CDNs), and for live Open Library book data.

## Debug mode
Add `?debug` to the address, or press Ctrl+Alt+D. `?idle=5` makes idle mode start after 5 seconds.

## After editing app.tsx
`index.html` runs `js/app.js`, so either test with `dev.html`, or recompile `app.tsx` to `app.js` (TypeScript, JSX mode "react", target ES2019).
