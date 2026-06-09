// Feeds real project files through the browser analysis logic to verify it.
// Usage: node test.js [project-path]
const fs = require('fs');
const path = require('path');
const { analyzeEntries, SKIP_DIRS } = require('./docs/app.js');

const root = process.argv[2] || path.join(process.env.HOME, 'Documents/projects/pointsprout');
const entries = [];

function walk(dir, prefix) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = prefix ? prefix + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if (!prefix && e.name === '.git') { collectGit(path.join(dir, e.name)); continue; }
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), p);
    } else if (/\.(md|swift)$/i.test(e.name)) {
      const full = path.join(dir, e.name);
      entries.push({ path: p, content: fs.readFileSync(full, 'utf8'), modified: fs.statSync(full).mtimeMs });
    }
  }
}

function collectGit(gitDir) {
  const add = (rel) => {
    const full = path.join(gitDir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      entries.push({ path: '.git/' + rel, content: fs.readFileSync(full, 'utf8') });
    }
  };
  add('HEAD'); add('config'); add('packed-refs'); add('logs/HEAD');
  const walkRefs = (dir, prefix) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walkRefs(path.join(dir, e.name), prefix + e.name + '/');
      else add(prefix + e.name);
    }
  };
  walkRefs(path.join(gitDir, 'refs'), 'refs/');
  walkRefs(path.join(gitDir, 'logs', 'refs'), 'logs/refs/');
}

walk(root, '');
const result = analyzeEntries(entries, path.basename(root));
console.log(JSON.stringify(result, null, 1));
