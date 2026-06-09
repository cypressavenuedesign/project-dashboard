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

// Parse .git/logs/HEAD — one line per ref update, newest last.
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
  const commits = reflog.filter(e => /^commit/.test(e.type) || /^(clone|pull|merge)/.test(e.type));
  const realCommits = reflog.filter(e => /^commit/.test(e.type));
  const lastCommitEntry = realCommits[realCommits.length - 1] || commits[commits.length - 1] || null;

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

  const fmt = (e) => e ? { hash: e.sha.slice(0, 7), author: e.author, date: e.ts, message: e.message } : null;
  return {
    branch,
    githubUrl,
    lastCommit: fmt(lastCommitEntry),
    lastPush: fmt(lastPush),
    sync, ahead,
    commitCount: realCommits.length,
    recentCommits: realCommits.slice(-5).reverse().map(fmt),
  };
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

  return {
    projectName: projectName || 'Project',
    scannedAt: null, // caller stamps this
    git: analyzeGit(byPath),
    markdown: mdFiles.map(({ planned, ...rest }) => rest),
    planned: mdFiles.filter(m => m.planned.length > 0).map(m => ({ file: m.name, sections: m.planned })),
    code: {
      swiftFiles: swift.length,
      swiftLines,
      testFiles: swift.filter(f => /test/i.test(f.path)).length,
    },
  };
}

if (typeof module !== 'undefined') {
  module.exports = { analyzeEntries, SKIP_DIRS };
}
