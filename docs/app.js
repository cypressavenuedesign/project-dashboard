// Pure analysis logic for Project Dashboard (browser + Node testable).
// Input: entries = [{ path, content, modified? }] — relative paths, forward slashes.
// Output: same shape the dashboard render() expects.

const SKIP_DIRS = new Set(['node_modules', 'Pods', 'build', 'DerivedData', '.build']);

// First meaningful line of a markdown file: skip headings, blank lines, frontmatter.
function mdDescription(content) {
  const lines = content.split('\n');
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i === 0 && line === '---') { inFrontmatter = true; continue; }
    if (inFrontmatter) { if (line === '---') inFrontmatter = false; continue; }
    if (!line || line.startsWith('#') || line.startsWith('|') || line.startsWith('```')) continue;
    return stripMd(line).slice(0, 180);
  }
  return '(no description found)';
}

function stripMd(s) {
  return s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>]/g, '')
    .trim();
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
        current.items.push(stripMd(bullet[1]).slice(0, 160));
      }
    }
  }
  if (current) sections.push(current);
  return sections.filter(s => s.items.length > 0);
}

// Parse a git reflog (one line per update, newest last).
// Format: <oldsha> <newsha> Author Name <email> <unix-ts> <tz>\t<type>: <message>
function parseReflog(text) {
  return text.trim().split('\n').map(l => {
    const m = l.match(/^([0-9a-f]{4,40}) ([0-9a-f]{4,40}) (.*?) <(.*?)> (\d+) ([+-]\d{4})\t([^:]+): (.*)$/);
    if (!m) return null;
    return { sha: m[2], author: m[3], ts: Number(m[5]) * 1000, type: m[7], message: m[8] };
  }).filter(Boolean);
}

// Parse [remote "origin"] url out of .git/config.
function parseRemoteUrl(config) {
  const m = config.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/);
  return m ? m[1] : null;
}

function shaFromPackedRefs(packed, ref) {
  if (!packed) return null;
  const m = packed.match(new RegExp('^([0-9a-f]{40}) ' + ref.replace(/[/.]/g, '\\$&') + '$', 'm'));
  return m ? m[1] : null;
}

function analyzeGit(byPath) {
  const head = byPath['.git/HEAD'];
  if (!head) return null;
  const branchMatch = head.match(/ref: refs\/heads\/(.+)/);
  const branch = branchMatch ? branchMatch[1].trim() : '(detached)';

  const remoteUrl = parseRemoteUrl(byPath['.git/config'] || '');
  const githubUrl = remoteUrl
    ? remoteUrl.replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, '')
    : null;

  const reflog = parseReflog(byPath['.git/logs/HEAD'] || '');
  const realCommits = reflog.filter(e => /^commit/.test(e.type));
  const lastCommitEntry = realCommits[realCommits.length - 1] || reflog[reflog.length - 1] || null;

  const packed = byPath['.git/packed-refs'];
  const headSha = (byPath['.git/refs/heads/' + branch] || '').trim()
    || shaFromPackedRefs(packed, 'refs/heads/' + branch)
    || (reflog.length ? reflog[reflog.length - 1].sha : null);
  const originSha = (byPath['.git/refs/remotes/origin/' + branch] || '').trim()
    || shaFromPackedRefs(packed, 'refs/remotes/origin/' + branch);

  let sync = 'unknown';
  let ahead = null;
  let lastPush = null;
  if (headSha && originSha) {
    if (headSha === originSha) {
      sync = 'in-sync';
      ahead = 0;
      lastPush = lastCommitEntry;
    } else {
      const idx = reflog.findIndex(e => originSha.startsWith(e.sha) || e.sha.startsWith(originSha));
      if (idx >= 0) {
        sync = 'ahead';
        ahead = reflog.slice(idx + 1).filter(e => /^commit/.test(e.type)).length;
        lastPush = reflog[idx];
      } else {
        sync = 'diverged';
      }
    }
  }

  // Per-branch last activity from .git/logs/refs/heads/<name>.
  const branches = Object.keys(byPath)
    .filter(p => p.startsWith('.git/logs/refs/heads/'))
    .map(p => {
      const log = parseReflog(byPath[p]);
      return {
        name: p.slice('.git/logs/refs/heads/'.length),
        lastActive: log.length ? log[log.length - 1].ts : null,
      };
    })
    .sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0));

  // Commit activity: count per week for the last 8 weeks (index 0 = oldest).
  const now = Date.now();
  const WEEK = 7 * 24 * 3600 * 1000;
  const weeks = new Array(8).fill(0);
  let last30 = 0;
  for (const c of realCommits) {
    const w = Math.floor((now - c.ts) / WEEK);
    if (w >= 0 && w < 8) weeks[7 - w]++;
    if (now - c.ts < 30 * 24 * 3600 * 1000) last30++;
  }

  const fmt = (e) => e ? { hash: e.sha.slice(0, 7), author: e.author, date: e.ts, message: e.message } : null;
  return {
    branch,
    githubUrl,
    lastCommit: fmt(lastCommitEntry),
    lastPush: fmt(lastPush),
    sync, ahead,
    commitCount: realCommits.length,
    recentCommits: realCommits.slice(-5).reverse().map(fmt),
    branches,
    activity: { weeks, last30 },
  };
}

// Find the newest dated entry in a handoff/journal file:
// entries look like "### 2026-05-27 — Title", body follows until the next heading.
const NEXT_STEPS_MARK = /what to do next|next steps?\b/i;
function parseHandoff(content, fileName) {
  const lines = content.split('\n');
  const entries = [];
  let cur = null;
  for (const raw of lines) {
    const h = raw.match(/^###\s+(.*)/);
    if (h) {
      if (cur) entries.push(cur);
      const dm = h[1].match(/(\d{4}-\d{2}-\d{2})/);
      cur = dm ? { date: dm[1], title: stripMd(h[1].replace(dm[1], '').replace(/^[\s—–:-]+/, '')), body: [] } : null;
      continue;
    }
    if (/^##\s/.test(raw) && cur) { entries.push(cur); cur = null; continue; }
    if (cur) cur.body.push(raw);
  }
  if (cur) entries.push(cur);
  if (!entries.length) return null;

  entries.sort((a, b) => b.date.localeCompare(a.date));
  const e = entries[0];

  let summary = '';
  for (const raw of e.body) {
    const line = raw.trim();
    if (!line || /^(?:[-*+]\s|\d+\.\s|#|```)/.test(line)) {
      if (summary) break;
      continue;
    }
    summary += (summary ? ' ' : '') + stripMd(line);
    if (summary.length > 240) break;
  }

  // Next steps from the newest entry that has a "what to do next" list —
  // the latest entry doesn't always carry one, but an older list may still be open.
  const stepsOf = (entry) => {
    const steps = [];
    let inNext = false;
    for (const raw of entry.body) {
      if (NEXT_STEPS_MARK.test(raw)) { inNext = true; continue; }
      if (!inNext) continue;
      const bullet = raw.match(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ x]\]\s*)?(.*)/);
      if (bullet && bullet[1].trim()) {
        steps.push(stripMd(bullet[1]).slice(0, 160));
        if (steps.length >= 5) break;
      } else if (raw.trim()) {
        break;
      }
    }
    return steps;
  };
  let nextSteps = [];
  let nextStepsDate = null;
  for (const entry of entries) {
    const steps = stepsOf(entry);
    if (steps.length) { nextSteps = steps; nextStepsDate = entry.date; break; }
  }

  return { file: fileName, date: e.date, title: e.title || '(untitled entry)', summary: summary.slice(0, 280), nextSteps, nextStepsDate, entryCount: entries.length };
}

// Tag a backlog item with a priority badge based on cues in its own text.
function badgeFor(text) {
  if (/blocked/i.test(text)) return { label: 'blocked', kind: 'blocked' };
  if (/required|before submission|before launch|urgent|asap|must\b/i.test(text)) return { label: 'needed soon', kind: 'soon' };
  if (/shelved|post-launch|someday|later\b|v\d|phase \d/i.test(text)) return { label: 'later', kind: 'later' };
  return null;
}

// Pick the most curated planned-features source for the "Next up" card.
const CURATED_ORDER = ['claude.md', 'roadmap.md', 'todo.md', 'readme.md', 'agents.md'];
function pickNextUp(mdFiles) {
  const withPlans = mdFiles.filter(m => m.planned.length > 0);
  if (!withPlans.length) return null;
  withPlans.sort((a, b) => {
    const ra = CURATED_ORDER.indexOf(a.name.toLowerCase());
    const rb = CURATED_ORDER.indexOf(b.name.toLowerCase());
    return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb);
  });
  const src = withPlans[0];
  const items = src.planned[0].items.slice(0, 6).map(text => {
    let title = text.split(/\s+—\s+/)[0];
    // Don't cut inside an open parenthesis — extend to the closing one.
    if ((title.match(/\(/g) || []).length > (title.match(/\)/g) || []).length) {
      const close = text.indexOf(')', title.length);
      if (close > 0 && close < 100) title = text.slice(0, close + 1);
    }
    return { title: title.slice(0, 100), badge: badgeFor(text) };
  });
  return { file: src.name, heading: src.planned[0].heading, items };
}

function inSkippedDir(path) {
  return path.split('/').some(part => SKIP_DIRS.has(part) || (part.startsWith('.') && part !== '.git'));
}

function analyzeEntries(entries, projectName) {
  const byPath = {};
  for (const e of entries) byPath[e.path] = e.content;

  const mdFiles = entries
    .filter(e => e.path.toLowerCase().endsWith('.md') && !e.path.startsWith('.git/') && !inSkippedDir(e.path))
    .map(e => ({
      name: e.path.split('/').pop(),
      relPath: e.path,
      modified: e.modified || null,
      sizeKB: Math.round(e.content.length / 102.4) / 10,
      description: mdDescription(e.content),
      planned: plannedFeatures(e.content),
    }))
    .sort((a, b) => (b.modified || 0) - (a.modified || 0));

  const swift = entries.filter(e => e.path.toLowerCase().endsWith('.swift') && !inSkippedDir(e.path));
  let swiftLines = 0;
  for (const f of swift) swiftLines += f.content.split('\n').length;

  const git = analyzeGit(byPath);

  // Latest handoff/journal entry, if the project keeps one.
  let handoff = null;
  const handoffFile = entries.find(e =>
    /handoff|journal|worklog|devlog/i.test(e.path.split('/').pop())
    && e.path.toLowerCase().endsWith('.md') && !inSkippedDir(e.path));
  if (handoffFile) handoff = parseHandoff(handoffFile.content, handoffFile.path);

  // Files touched after the last commit — likely uncommitted work.
  let modifiedSinceCommit = null;
  if (git && git.lastCommit) {
    const changed = entries
      .filter(e => e.modified && !e.path.startsWith('.git/') && !inSkippedDir(e.path) && e.modified > git.lastCommit.date + 60000)
      .sort((a, b) => b.modified - a.modified);
    modifiedSinceCommit = { count: changed.length, files: changed.slice(0, 3).map(e => e.path) };
  }

  const nextUp = pickNextUp(mdFiles);

  // One suggested next action, picked by simple rules.
  let nextAction = null;
  if (git && git.sync === 'ahead' && git.ahead > 0) {
    nextAction = `Push your ${git.ahead} unpushed commit${git.ahead === 1 ? '' : 's'} to GitHub`;
  } else if (modifiedSinceCommit && modifiedSinceCommit.count > 0) {
    nextAction = `${modifiedSinceCommit.count} file${modifiedSinceCommit.count === 1 ? '' : 's'} changed since your last commit — consider committing (newest: ${modifiedSinceCommit.files[0]})`;
  } else if (handoff && handoff.nextSteps.length) {
    nextAction = `Pick up where you left off: ${handoff.nextSteps[0]}`;
  } else if (nextUp && nextUp.items.length) {
    // Prefer urgent items, then unscheduled ones, over "later"/"blocked".
    const pick = nextUp.items.find(i => i.badge && i.badge.kind === 'soon')
      || nextUp.items.find(i => !i.badge)
      || nextUp.items[0];
    nextAction = `Next on your backlog: ${pick.title}`;
  }

  return {
    projectName: projectName || 'Project',
    scannedAt: null, // caller stamps this
    git,
    handoff,
    modifiedSinceCommit,
    nextUp,
    nextAction,
    markdown: mdFiles.map(({ planned, ...rest }) => rest),
    planned: mdFiles.filter(m => m.planned.length > 0).map(m => ({ file: m.name, sections: m.planned })),
    code: {
      swiftFiles: swift.length,
      swiftLines,
      testFiles: swift.filter(f => /test/i.test(f.path)).length,
    },
  };
}

// ---- GitHub API source (for browsers that can't read local .git, e.g. Safari) ----
// Reads public repos with no token; private repos need a read-only token.
// The token is only ever sent to api.github.com via the Authorization header.

function parseRepoSlug(url) {
  if (!url) return null;
  const s = url.trim();
  let m = s.match(/github\.com[:/]+([^/]+)\/([^/#?]+)/i);
  if (!m) m = s.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/, '') };
}

const ghFirstLine = (s) => (s || '').split('\n')[0].slice(0, 200);

// Pure: build the same `git` shape render() expects from GitHub API JSON.
// `commits` should be a sizable recent slice (we ask for up to 100) so the
// weekly chart and 30-day count can be bucketed straight from commit dates —
// more reliable than GitHub's stats endpoint, which is async and often 202s.
function mapGithubGit({ repo, commits, branches, commitCount }) {
  const cm = (c) => ({
    hash: (c.sha || '').slice(0, 7),
    author: (c.commit && c.commit.author && c.commit.author.name) || (c.author && c.author.login) || '',
    date: (c.commit && c.commit.author && Date.parse(c.commit.author.date)) || null,
    message: ghFirstLine(c.commit && c.commit.message),
  });
  const mapped = (commits || []).map(cm);
  const last = mapped[0] || null;

  const now = Date.now();
  const WEEK = 7 * 24 * 3600 * 1000;
  const weeks = new Array(8).fill(0);
  let last30 = 0;
  for (const c of mapped) {
    if (!c.date) continue;
    const w = Math.floor((now - c.date) / WEEK);
    if (w >= 0 && w < 8) weeks[7 - w]++;
    if (now - c.date < 30 * 24 * 3600 * 1000) last30++;
  }

  return {
    source: 'github',
    private: !!repo.private,
    branch: repo.default_branch,
    githubUrl: repo.html_url,
    lastCommit: last,
    lastPush: last,            // on GitHub, HEAD of the default branch is the pushed state
    sync: 'remote',
    ahead: null,
    commitCount: commitCount != null ? commitCount : mapped.length,
    recentCommits: mapped.slice(0, 5),
    branches: (branches || []).slice().sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0)),
    activity: { weeks, last30 },
    pushedAt: Date.parse(repo.pushed_at),
  };
}

function ghApi(slug, path, token) {
  const headers = { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return fetch('https://api.github.com/repos/' + slug.owner + '/' + slug.repo + path, { headers });
}

async function fetchGitFromGitHub(url, token) {
  const slug = parseRepoSlug(url);
  if (!slug) throw new Error('bad-url');

  const repoRes = await ghApi(slug, '', token);
  if (repoRes.status === 401) throw new Error('bad-token');
  if (repoRes.status === 404) throw new Error(token ? 'not-found-or-no-access' : 'not-found-or-private');
  if (repoRes.status === 403) throw new Error('rate-limit');
  if (!repoRes.ok) throw new Error('http-' + repoRes.status);
  const repo = await repoRes.json();

  // Up to 100 recent commits — drives recent list, the weekly chart, and 30-day count.
  const commitsRes = await ghApi(slug, '/commits?per_page=100', token);
  const commits = commitsRes.ok ? await commitsRes.json() : [];

  // Total commit count: from the Link header's rel="last" page number, or the
  // length we already have when the repo has 100 commits or fewer.
  let commitCount = Array.isArray(commits) ? commits.length : null;
  try {
    const link = commitsRes.headers.get('Link');
    const m = link && link.match(/[?&]page=(\d+)>;\s*rel="last"/);
    if (m) commitCount = Number(m[1]) * 100; // ~upper bound; refined below if exact
    const c1 = await ghApi(slug, '/commits?per_page=1', token);
    const l1 = c1.headers.get('Link');
    const m1 = l1 && l1.match(/[?&]page=(\d+)>;\s*rel="last"/);
    if (m1) commitCount = Number(m1[1]);
  } catch {}

  // Branches + last-activity date (capped to keep request count reasonable).
  let branches = [];
  try {
    const b = await ghApi(slug, '/branches?per_page=20', token);
    if (b.ok) {
      const list = (await b.json()).slice(0, 12);
      branches = await Promise.all(list.map(async (br) => {
        let lastActive = null;
        try {
          const c = await ghApi(slug, '/commits/' + br.commit.sha, token);
          if (c.ok) { const cj = await c.json(); lastActive = Date.parse(cj.commit.author.date); }
        } catch {}
        return { name: br.name, lastActive };
      }));
    }
  } catch {}

  return mapGithubGit({ repo, commits, branches, commitCount });
}

// ---- App icon discovery (Xcode AppIcon.appiconset) ----
// Pure: given the .png files found under any *.appiconset and the Contents.json
// of those sets, return the path of the best icon to display, or null.

function appiconsetDir(path) {
  const m = path.match(/^(.*\.appiconset)\//i);
  return m ? m[1] : null;
}

// Largest icon in one appiconset: prefer the highest-resolution entry in
// Contents.json that has a filename (dark/tinted variants often have none),
// then fall back to the biggest PNG by byte size.
function bestPngInDir(dir, pngs, contentsText) {
  const inDir = pngs.filter(p => appiconsetDir(p.path) === dir);
  if (!inDir.length) return null;
  if (contentsText) {
    try {
      const json = JSON.parse(contentsText);
      let bestName = null, bestPx = -1;
      for (const img of json.images || []) {
        if (!img.filename) continue;
        const dim = parseFloat(String(img.size || '').split('x')[0]) || 0;
        const scale = parseInt(String(img.scale || '1x'), 10) || 1;
        const px = dim * scale;
        if (px > bestPx) { bestPx = px; bestName = img.filename; }
      }
      if (bestName) {
        const hit = inDir.find(p => p.path.split('/').pop() === bestName);
        if (hit) return hit.path;
      }
    } catch {}
  }
  return inDir.slice().sort((a, b) => (b.size || 0) - (a.size || 0))[0].path;
}

function pickAppIcon({ pngs = [], contents = [] } = {}) {
  const dirs = [...new Set(pngs.map(p => appiconsetDir(p.path)).filter(Boolean))];
  if (!dirs.length) return null;
  // Prefer a set literally named AppIcon.appiconset; deprioritize watch icons;
  // prefer shallower paths. Among ties, stable by name.
  const score = (dir) => {
    let s = dir.split('/').pop().toLowerCase() === 'appicon.appiconset' ? 100 : 0;
    if (/watch/i.test(dir)) s -= 10;
    s -= dir.split('/').length * 0.1;
    return s;
  };
  dirs.sort((a, b) => score(b) - score(a) || a.localeCompare(b));
  const dir = dirs[0];
  const c = contents.find(x => appiconsetDir(x.path) === dir);
  return bestPngInDir(dir, pngs, c && c.text);
}

if (typeof module !== 'undefined') {
  module.exports = { analyzeEntries, SKIP_DIRS, parseRepoSlug, mapGithubGit, fetchGitFromGitHub, pickAppIcon };
}
