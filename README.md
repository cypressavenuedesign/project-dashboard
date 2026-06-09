# Project Dashboard

A dashboard for Xcode project folders: markdown docs with descriptions, git/GitHub status, last commit and push, code stats, and planned features parsed from roadmap/backlog sections.

**Use it online:** https://cypressavenuedesign.github.io/project-dashboard/

Click **Choose Project Folder**, pick a project on your computer, and the page scans it right in your browser. Nothing is uploaded — all files are read locally. The **Refresh** button rescans the same folder to pick up changes. Works best in Chrome or Edge.

## What's in this repo

- `docs/` — the web app published to GitHub Pages (`index.html` + `app.js`). All scanning runs client-side; git info is parsed straight from `.git` files (`HEAD`, `config`, `logs/HEAD`, `refs`).
- `server.js` — an optional local version with the same dashboard. It scans a folder server-side using the real `git` command: `node server.js [path-to-project]`, then open http://localhost:4321 (the browser version is at /site/).
- `test.js` — runs the browser analysis logic in Node against a real project folder: `node test.js [path-to-project]`.

No dependencies, no build step.
