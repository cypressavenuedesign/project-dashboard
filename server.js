// Project Dashboard — scans an Xcode/git project folder and serves metrics as JSON + a dashboard page.
// Zero dependencies: run with `node server.js [path-to-project]`, then open http://localhost:4321

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PORT = process.env.PORT || 4321;
const DEFAULT_PROJECT = process.argv[2] || path.join(process.env.HOME, 'Documents/projects/pointsprout');

const SKIP_DIRS = new Set(['.git', 'node_modules', 'Pods', 'build', 'DerivedData', '.build']);

function git(projectDir, args) {
  try {
    return execFileSync('git', args, { cwd: projectDir, encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

function walk(dir, ext, results = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return results; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(full, ext, results);
    } else if (e.name.toLowerCase().endsWith(ext)) {
      results.push(full);
    }
  }
  return results;
}

// First meaningful line of a markdown file: skip headings, blank lines, frontmatter.
function mdDescription(content) {
  const lines = content.split('\n');
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i === 0 && line === '---') { inFrontmatter = true; continue; }
    if (inFrontmatter) { if (line === '---') inFrontmatter = false; continue; }
    if (!line || line.startsWith('#') || line.startsWith('|') || line.startsWith('```')) continue;
    return line.replace(/[*_`>]/g, '').slice(0, 180);
  }
  return '(no description found)';
}

// Find headings that look like a roadmap/backlog and collect bullets beneath them.
const PLAN_HEADING = /plan|roadmap|future|backlog|next steps|todo|upcoming/i;
function plannedFeatures(content) {
  const lines = content.split('\n');
  const sections = [];
  let current = null;
  let currentLevel = 0;
  for (const raw of lines) {
    const heading = raw.match(/^(#{1,4})\s+(.*)/);
    if (heading) {
      const level = heading[1].length;
      if (current && level <= currentLevel) { sections.push(current); current = null; }
      if (!current && PLAN_HEADING.test(heading[2])) {
        current = { heading: heading[2].trim(), items: [] };
        currentLevel = level;
      }
      continue;
    }
    if (current) {
      const bullet = raw.match(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ x]\]\s*)?(.*)/);
      if (bullet && bullet[1].trim()) {
        current.items.push(bullet[1].replace(/[*_`]/g, '').trim().slice(0, 160));
      }
    }
  }
  if (current) sections.push(current);
  return sections.filter(s => s.items.length > 0);
}

function scanProject(projectDir) {
  if (!fs.existsSync(projectDir)) return { error: `Folder not found: ${projectDir}` };

  // --- Markdown files ---
  const mdFiles = walk(projectDir, '.md').map(f => {
    const content = fs.readFileSync(f, 'utf8');
    const stat = fs.statSync(f);
    return {
      name: path.basename(f),
      relPath: path.relative(projectDir, f),
      modified: stat.mtime,
      sizeKB: Math.round(stat.size / 102.4) / 10,
      description: mdDescription(content),
      planned: plannedFeatures(content),
    };
  }).sort((a, b) => new Date(b.modified) - new Date(a.modified));

  // --- Git info ---
  const branch = git(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const lastCommit = git(projectDir, ['log', '-1', '--format=%h%x09%an%x09%ar%x09%aI%x09%s']);
  const remoteUrl = git(projectDir, ['remote', 'get-url', 'origin']);
  let githubUrl = null;
  if (remoteUrl) {
    githubUrl = remoteUrl.replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, '');
  }
  let lastPush = null, ahead = null, behind = null;
  if (branch) {
    lastPush = git(projectDir, ['log', '-1', '--format=%h%x09%ar%x09%aI%x09%s', `origin/${branch}`]);
    const counts = git(projectDir, ['rev-list', '--left-right', '--count', `origin/${branch}...HEAD`]);
    if (counts) [behind, ahead] = counts.split('\t').map(Number);
  }
  const commitCount = git(projectDir, ['rev-list', '--count', 'HEAD']);
  const recentCommits = git(projectDir, ['log', '-5', '--format=%h%x09%ar%x09%s']);

  const parseCommit = (line) => {
    if (!line) return null;
    const parts = line.split('\t');
    return parts.length >= 5
      ? { hash: parts[0], author: parts[1], relDate: parts[2], date: parts[3], message: parts[4] }
      : { hash: parts[0], relDate: parts[1], date: parts[2], message: parts[3] };
  };

  // --- Code stats ---
  const swiftFiles = walk(projectDir, '.swift');
  let swiftLines = 0;
  for (const f of swiftFiles) {
    try { swiftLines += fs.readFileSync(f, 'utf8').split('\n').length; } catch {}
  }
  const testFiles = swiftFiles.filter(f => /test/i.test(f));

  // --- Planned features aggregated across files ---
  const planned = mdFiles
    .filter(m => m.planned.length > 0)
    .map(m => ({ file: m.name, sections: m.planned }));

  return {
    projectDir,
    projectName: path.basename(projectDir),
    scannedAt: new Date().toISOString(),
    git: {
      branch,
      lastCommit: parseCommit(lastCommit),
      lastPush: parseCommit(lastPush),
      ahead, behind,
      commitCount: commitCount ? Number(commitCount) : null,
      githubUrl,
      recentCommits: recentCommits ? recentCommits.split('\n').map(l => {
        const [hash, relDate, ...msg] = l.split('\t');
        return { hash, relDate, message: msg.join('\t') };
      }) : [],
    },
    markdown: mdFiles.map(({ planned, ...rest }) => rest),
    planned,
    code: {
      swiftFiles: swiftFiles.length,
      swiftLines,
      testFiles: testFiles.length,
    },
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === '/api/scan') {
    const dir = url.searchParams.get('path') || DEFAULT_PROJECT;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scanProject(path.resolve(dir.replace(/^~/, process.env.HOME)))));
    return;
  }
  if (url.pathname === '/site') {
    res.writeHead(301, { Location: '/site/' });
    res.end();
    return;
  }
  if (url.pathname === '/site/' || url.pathname === '/site/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(__dirname, 'docs', 'index.html')));
    return;
  }
  if (url.pathname === '/site/app.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    res.end(fs.readFileSync(path.join(__dirname, 'docs', 'app.js')));
    return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`Project Dashboard running at http://localhost:${PORT}`);
  console.log(`Scanning: ${DEFAULT_PROJECT}`);
});
