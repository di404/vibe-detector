// ==UserScript==
// @name         Vibe Detector
// @namespace    vibe-detector
// @version      1.0
// @description  See how much of a GitHub profile is vibe coded
// @match        https://github.com/*
// @homepageURL  https://github.com/di404/vibe-detector
// @updateURL    https://raw.githubusercontent.com/di404/vibe-detector/main/vibe-detector.user.js
// @downloadURL  https://raw.githubusercontent.com/di404/vibe-detector/main/vibe-detector.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  // Detection rules
  // Only signature lines, generator markers and author identity count. A tool merely mentioned in a message does not.
  // who: matched against signature lines (Co-authored-by etc.) and the author's "Name <email>".
  // text: matched against the whole commit message.
  const TOOLS = [
    { name: 'Claude', who: /@anthropic\.com|\bclaude (code|opus|sonnet|haiku|fable)\b|\bclaude(\[bot\])? *(<[^>]*noreply[^>]*>|$)/i, text: /generated (with|by) \[?claude|^claude-session:/im },
    { name: 'Copilot', who: /\+copilot@users\.noreply|copilot-swe-agent|copilot@github\.com|\bgithub copilot\b|^copilot\b/i },
    { name: 'Cursor', who: /cursoragent|@cursor\.com|^cursor( agent)? *(<|$)/i, text: /(made|generated) (with|by) \[?cursor\b/i },
    { name: 'Codex', who: /@openai\.com|chatgpt-codex|^(openai )?codex\b/i, text: /generated (with|by) \[?(openai )?codex/i },
    { name: 'Gemini', who: /gemini-code-assist|gemini-cli|^gemini\b|google-labs-jules/i, text: /generated (with|by) \[?gemini/i },
    { name: 'Devin', who: /devin-ai-integration|@cognition\.ai|^devin ai\b/i, text: /generated (with|by) \[?devin/i },
    { name: 'Aider', who: /\(aider\)|@aider\.chat|^aider\b/i },
    { name: 'OpenCode', who: /@opencode\.ai|^opencode\b/i, text: /generated (with|by) \[?opencode/i },
    { name: 'Amp', who: /@ampcode\.com/i, text: /^amp-thread-id:/im },
    { name: 'OpenHands', who: /openhands@|@all-hands\.dev/i },
    { name: 'Replit', text: /^replit-commit-author: *agent/im },
    { name: 'Qwen Code', who: /qwen-coder/i },
    { name: 'Droid', who: /factory-droid/i },
    { name: 'Windsurf', who: /@windsurf\.com|@codeium\.com|^windsurf\b/i },
  ];
  const SIGNATURE = /^[ \t]*(?:co-authored-by|assisted-by|generated-by|co-developed-by|ai-assistant)[ \t]*:[ \t]*(.+?)[ \t]*$/gim;
  const AGENT_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.cursorrules', '.github/copilot-instructions.md'];

  function detectTools(message, author = '') {
    const people = [...message.matchAll(SIGNATURE)].map((m) => m[1]);
    if (author) people.push(author);
    return TOOLS.filter((t) => (t.who && people.some((p) => t.who.test(p))) || (t.text && t.text.test(message))).map((t) => t.name);
  }

  // Statistics
  // days: [{ date, count }], ascending. Splits into n periods with roughly equal contributions.
  function splitDays(days, n) {
    const active = days.filter((d) => d.count > 0);
    const total = active.reduce((s, d) => s + d.count, 0);
    const parts = [];
    let sum = 0;
    for (const d of active) {
      const k = Math.min(n - 1, Math.floor((sum / total) * n));
      const last = parts[parts.length - 1];
      if (last && last.k === k) { last.to = d.date; last.weight += d.count; } else parts.push({ k, from: d.date, to: d.date, weight: d.count });
      sum += d.count;
    }
    return parts;
  }

  // Reorders a list so that any leading part of it is spread across the whole: ends, middle, quarters and so on.
  function spread(list) {
    const bits = Math.ceil(Math.log2(list.length || 1));
    const rank = (i) => { let v = 0; for (let b = 0; b < bits; b++) v = v * 2 + ((i >> b) & 1); return v; };
    return list.map((item, i) => [rank(i), item]).sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  }

  // Each period gets its own ratio, then is weighted by contributions, so busy or heavily forked periods do not dominate.
  function summarize(commits, parts) {
    const share = { marked: 0, likely: 0, none: 0 };
    let used = 0;
    for (const p of parts) {
      const inPart = commits.filter((c) => c.date >= p.from && c.date <= p.to);
      if (!inPart.length) continue;
      used += p.weight;
      for (const c of inPart) share[c.kind] += p.weight / inPart.length;
    }
    for (const k of Object.keys(share)) share[k] = used ? share[k] / used : 0;

    const tools = {}, days = {};
    for (const c of commits) {
      for (const t of c.tools) tools[t] = (tools[t] || 0) + 1;
      const d = (days[c.date] ||= [0, 0]);
      d[1]++;
      if (c.kind !== 'none') d[0]++;
    }
    return { share, days, tools: Object.entries(tools).sort((a, b) => b[1] - a[1]), count: commits.length };
  }

  // Rounds shares to whole percentages that always add up to 100 (largest remainder method).
  function roundShares(share) {
    const out = {};
    for (const k of Object.keys(share)) out[k] = Math.floor(share[k] * 100 + 1e-9);
    const left = 100 - Object.values(out).reduce((a, b) => a + b, 0);
    Object.keys(share).sort((a, b) => (share[b] * 100 - out[b]) - (share[a] * 100 - out[a])).slice(0, left).forEach((k) => out[k]++);
    return out;
  }

  // Agents writing whole commits became common after Claude Code launched, so that month splits before and after.
  const TURN = '2025-02';
  const MILESTONES = { '2024-06': ['Claude 3.5 Sonnet', 21], '2025-02': ['Claude Code', 24], '2025-11': ['Claude Opus 4.5', 24] }; // month: [label, day]
  const monthsBetween = (from, to) => {
    const out = [];
    for (let [y, m] = from.split('-').map(Number); ; m === 12 ? (y++, m = 1) : m++) {
      const k = `${y}-${String(m).padStart(2, '0')}`;
      if (k > to) return out;
      out.push(k);
    }
  };

  // Compares active days per month rather than contribution counts, so one huge day cannot skew the result.
  // active: { 'YYYY-MM': days }; joined / now: 'YYYY-MM'. The unfinished current month is left out.
  function judgeTrend(active, joined, now) {
    const avg = (list) => list.reduce((s, m) => s + (active[m] || 0), 0) / list.length;
    const before = monthsBetween('2023-01', '2025-01').filter((m) => m > joined);
    const after = monthsBetween(TURN, now).filter((m) => m > TURN && m > joined && m < now).slice(-12);
    if (before.length < 12 || after.length < 3) return { verdict: 'unknown' };
    const a = avg(before), b = avg(after);
    return { verdict: b >= 8 && b >= a * 4 ? 'surge' : 'normal', before: a, after: b };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { spread, detectTools, splitDays, summarize, judgeTrend, roundShares };
    return;
  }

  // GitHub API
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const token = () => GM_getValue('token', '');
  class Cancelled extends Error {}

  // Resolves to null when the user asks to finish early while waiting.
  async function searchCommits(query, page, job) {
    const url = `https://api.github.com/search/commits?per_page=100&page=${page}&sort=author-date&q=${encodeURIComponent(query)}`;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (job.cancelled) throw new Cancelled();
      const headers = { Accept: 'application/vnd.github+json' };
      if (token()) headers.Authorization = `Bearer ${token()}`;
      const res = await fetch(url, { headers, credentials: 'omit' });
      if (res.ok) return res.json();
      if (res.status === 401) throw new Error('Your GitHub token is invalid or has expired. Please set a new one.');
      if (res.status === 422) return { total_count: 0, items: [] }; // no searchable public commits
      if (res.status >= 500) { await sleep(3000); continue; }
      if (res.status !== 403 && res.status !== 429) throw new Error(`GitHub returned error ${res.status}. Please try again later.`);
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000 - Date.now();
      const spent = res.headers.get('x-ratelimit-remaining') === '0';
      const wait = Number(res.headers.get('retry-after')) * 1000 || (spent && reset > 0 ? reset + 1000 : 60000);
      for (let left = Math.ceil(wait / 1000); left > 0; left--) {
        if (job.cancelled) throw new Cancelled();
        if (job.finish) return null;
        job.status(`GitHub is limiting requests. Resuming in ${left}s`);
        await sleep(1000);
      }
    }
    throw new Error('GitHub is not responding as expected. Please try again in a few minutes.');
  }

  async function hasAgentFile(repo) {
    const hits = await Promise.all(AGENT_FILES.map((f) =>
      fetch(`https://raw.githubusercontent.com/${repo}/HEAD/${f}`, { method: 'HEAD', credentials: 'omit' }).then((r) => r.ok, () => false)));
    return hits.some(Boolean);
  }

  // Past contribution graphs come from github.com itself and use no API quota.
  async function readTrend(user) {
    const now = new Date().toISOString().slice(0, 7);
    const years = [];
    for (let y = 2023; y <= Number(now.slice(0, 4)); y++) years.push(y);
    const [profile, ...pages] = await Promise.all([
      fetch(`https://api.github.com/users/${user}`, { credentials: 'omit' }).then((r) => (r.ok ? r.json() : null)),
      ...years.map((y) => fetch(`/users/${user}/contributions?from=${y}-01-01&to=${y}-12-31`, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.text(); })),
    ]);
    const active = {};
    for (const page of pages) {
      const doc = new DOMParser().parseFromString(page, 'text/html');
      for (const td of doc.querySelectorAll('td[data-date][data-level]')) {
        const m = td.dataset.date.slice(0, 7);
        if (td.dataset.level !== '0') active[m] = (active[m] || 0) + 1;
      }
    }
    // Fall back to the first active month when the sign-up date is unavailable.
    const joined = profile ? profile.created_at.slice(0, 7) : Object.keys(active).sort()[0] || now;
    return { active, now, ...judgeTrend(active, joined, now) };
  }

  async function analyze(user, days, job, mode) {
    const full = mode === 'full';
    const budget = full ? (token() ? 300 : 60) : (token() ? 8 : 5);
    const gap = full ? (token() ? 2200 : 6500) : 1200;
    const found = new Map();
    const add = (items) => {
      for (const it of items) {
        if (it.parents && it.parents.length > 1) continue; // merge commits are not authored code
        if (found.has(it.sha)) continue;
        const a = it.commit.author;
        found.set(it.sha, { date: a.date.slice(0, 10), repo: it.repository.full_name, tools: detectTools(it.commit.message, `${a.name} <${a.email}>`) });
      }
    };
    const search = (w) => searchCommits(`author:${user} author-date:${w.from}..${w.to}`, w.next, job);

    job.status('Reading commits');
    const whole = { from: days[0].date, to: days[days.length - 1].date, next: 1 };
    const first = await search(whole);
    if (!first) throw new Cancelled();
    add(first.items);
    Object.assign(whole, { next: 2, total: first.total_count });

    // GitHub returns at most 1000 results per query, so longer histories are read in separate periods.
    let parts = null;
    if (whole.total > Math.min(1000, budget * 100)) {
      const contributions = days.reduce((n, d) => n + d.count, 0);
      parts = splitDays(days, full ? Math.min(budget - 1, Math.max(20, Math.ceil(contributions / 80))) : budget - 1);
    }
    const windows = parts && parts.length ? parts.map((p) => ({ from: p.from, to: p.to, next: 1, total: Infinity })) : [whole];
    const more = (w) => w.next <= 10 && (w.next - 1) * 100 < w.total;
    const queue = spread(windows.filter(more));

    // One page per period in turn, in spread order, so stopping early still covers the whole range.
    for (let used = 1; queue.length && used < budget; used++) {
      const pages = queue.reduce((n, w) => n + (w.total === Infinity ? 1 : Math.ceil(Math.min(w.total, 1000) / 100) - w.next + 1), 0);
      const left = Math.min(budget - used, pages);
      const minutes = Math.ceil((left * (gap + 1000)) / 60000);
      job.status(full && minutes > 1 ? `Reading commits, about ${minutes} minutes left` : 'Reading commits', used / (used + left));
      for (let t = 0; t < gap && !job.finish && !job.cancelled; t += 200) await sleep(200);
      if (job.finish) break;
      const w = queue[0];
      let res;
      try { res = await search(w); } catch (e) {
        if (e instanceof Cancelled || !found.size) throw e;
        break; // keep what has been read so far
      }
      if (!res) break;
      queue.shift();
      add(res.items);
      w.total = res.total_count;
      w.next++;
      if (more(w)) queue.push(w);
    }
    const complete = !queue.length && windows.every((w) => w.total <= 1000);

    const commits = [...found.values()];
    if (!commits.length) return { count: 0 };

    // For unsigned commits, check whether their repository contains instructions for AI agents.
    const unsigned = {};
    for (const c of commits) if (!c.tools.length) unsigned[c.repo] = (unsigned[c.repo] || 0) + 1;
    const repos = Object.entries(unsigned).sort((a, b) => b[1] - a[1]).slice(0, full ? 100 : 30).map((e) => e[0]);
    job.status('Checking repositories for AI config files', 1);
    const agentRepos = new Set();
    for (let i = 0; i < repos.length; i += 6) {
      if (job.cancelled) throw new Cancelled();
      await Promise.all(repos.slice(i, i + 6).map(async (r) => { if (await hasAgentFile(r)) agentRepos.add(r); }));
    }
    for (const c of commits) c.kind = c.tools.length ? 'marked' : agentRepos.has(c.repo) ? 'likely' : 'none';

    // Period weighting is only needed for samples taken across periods.
    const plain = complete || !parts || !parts.length;
    return { ...summarize(commits, plain ? [{ from: '0000', to: '9999', weight: 1 }] : parts), complete, mode };
  }

  // Interface
  const CSS = `
    #vibe-detector { margin: 0 0 24px; padding: 16px; border: 1px solid var(--borderColor-default, #d1d9e0); border-radius: 6px; color: var(--fgColor-default, #1f2328); font-size: 14px;
      --vm-marked: var(--vibe-purple); --vm-likely: color-mix(in srgb, var(--vibe-purple) 38%, var(--bgColor-default, #fff)); --vm-none: var(--contribution-default-bgColor-2, #4ac26b); }
    :root { --vibe-purple: #8250df; }
    [data-color-mode=dark] { --vibe-purple: #a371f7; }
    @media (prefers-color-scheme: dark) { [data-color-mode=auto] { --vibe-purple: #a371f7; } }
    #vibe-detector .vm-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    #vibe-detector .vm-title { font-weight: 600; }
    #vibe-detector .vm-score { display: flex; align-items: baseline; gap: 8px; }
    #vibe-detector .vm-num { font-size: 32px; font-weight: 600; line-height: 1.1; font-variant-numeric: tabular-nums; color: var(--vibe-purple); }
    #vibe-detector .vm-bar { display: flex; gap: 2px; height: 10px; margin: 14px 0 12px; border-radius: 5px; overflow: hidden; }
    #vibe-detector .vm-bar i { min-width: 3px; }
    #vibe-detector ul { display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 0; padding: 0; list-style: none; }
    #vibe-detector li { display: flex; align-items: center; gap: 6px; }
    #vibe-detector li b { font-variant-numeric: tabular-nums; }
    #vibe-detector .vm-dot { width: 10px; height: 10px; border-radius: 2px; }
    #vibe-detector .vm-actions { display: flex; gap: 8px; }
    #vibe-detector .vm-link { padding: 0; border: 0; background: none; color: var(--fgColor-accent, #0969da); font: inherit; cursor: pointer; }
    #vibe-detector .vm-link:hover { text-decoration: underline; }
    #vibe-detector .vm-token { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; }
    #vibe-detector .vm-token input { flex: 1 1 220px; min-width: 0; -webkit-text-security: disc; }
    #vibe-detector .vm-error { margin-top: 12px; color: var(--fgColor-danger, #d1242f); }
    #vibe-detector .vm-foot { margin-top: 12px; color: var(--fgColor-muted, #59636e); font-size: 12px; }
    #vibe-detector .vm-trend-head { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--borderColor-muted, #d1d9e0b3); font-weight: 600; }
    #vibe-detector .vm-trend { display: flex; gap: 2px; height: 56px; margin-top: 34px; }
    #vibe-detector .vm-trend div { position: relative; flex: 1; display: flex; align-items: flex-end; }
    #vibe-detector .vm-trend i { width: 100%; border-radius: 2px 2px 0 0; background: var(--vm-none); }
    #vibe-detector .vm-mark { position: absolute; top: -22px; bottom: 0; padding-left: 5px; border-left: 1px dashed var(--fgColor-muted, #59636e); color: var(--fgColor-muted, #59636e); font-size: 12px; line-height: 16px; white-space: nowrap; pointer-events: none; }
    #vibe-detector .vm-mark.vm-turn { border-left: 2px solid var(--vibe-purple); color: var(--vibe-purple); font-weight: 600; }
    @media (max-width: 600px) { #vibe-detector .vm-mark:not(.vm-turn) { display: none; } }
    #vibe-detector .vm-axis { display: flex; gap: 2px; margin-top: 4px; color: var(--fgColor-muted, #59636e); font-size: 12px; }
    #vibe-detector .vm-axis span { flex: 1 1 0; width: 0; white-space: nowrap; overflow: visible; }
    #vibe-detector .vm-progress { height: 4px; margin-top: 12px; border-radius: 2px; background: var(--bgColor-muted, #f6f8fa); overflow: hidden; }
    #vibe-detector .vm-progress i { display: block; height: 100%; background: var(--vibe-purple); transition: width .4s; }
    td.ContributionCalendar-day.vm-day { background-image: linear-gradient(to top, var(--vm-color) var(--vm-share), transparent var(--vm-share)) !important; }
    td.ContributionCalendar-day.vm-unknown { opacity: .3; }
  `;
  const h = (tag, props = {}, ...kids) => {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...kids.filter((k) => k !== null));
    return el;
  };
  const percent = (whole, exact) => (whole === 0 && exact > 0 ? '<1%' : `${whole}%`);

  function readCalendar() {
    return [...document.querySelectorAll('td.ContributionCalendar-day[data-date]')].map((el) => {
      const tip = document.querySelector(`tool-tip[for="${el.id}"]`);
      const n = tip && tip.textContent.trim().match(/^([\d,]+) contribution/);
      return { el, date: el.dataset.date, count: n ? Number(n[1].replace(/,/g, '')) : Number(el.dataset.level) };
    }).sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  // Returns how many active days have no commit data.
  function paint(cells, days) {
    let unknown = 0;
    for (const { el, date, count } of cells) {
      el.classList.remove('vm-day', 'vm-unknown');
      if (!days || !count) continue;
      const d = days[date];
      if (!d) { el.classList.add('vm-unknown'); unknown++; continue; }
      if (!d[0]) continue;
      const depth = [0, 45, 65, 82, 100][Number(el.dataset.level)] || 45;
      el.style.setProperty('--vm-color', `color-mix(in srgb, var(--vibe-purple) ${depth}%, var(--bgColor-default, #fff))`);
      el.style.setProperty('--vm-share', `${Math.round((d[0] / d[1]) * 100)}%`);
      el.classList.add('vm-day');
    }
    return unknown;
  }

  function trendView(t) {
    if (!t) return [];
    const chart = h('div', { className: 'vm-trend' });
    const axis = h('div', { className: 'vm-axis' });
    for (const m of monthsBetween('2023-01', t.now)) {
      const n = t.active[m] || 0;
      const bar = h('i', { title: `${m}: ${n} active ${n === 1 ? 'day' : 'days'}` });
      bar.style.height = `${Math.max(n ? 6 : 2, (n / 31) * 100)}%`;
      const col = h('div', {}, bar);
      if (MILESTONES[m]) {
        const [label, day] = MILESTONES[m];
        const mark = h('span', { className: m === TURN ? 'vm-mark vm-turn' : 'vm-mark' }, label);
        mark.style.left = `${(day / 31) * 100}%`;
        col.append(mark);
      }
      chart.append(col);
      axis.append(h('span', {}, m.endsWith('-01') ? m.slice(0, 4) : ''));
    }
    return [h('div', { className: 'vm-trend-head' }, t.verdict === 'surge' ? 'Surge in activity' : 'Active days per month'), chart, axis];
  }

  function ago(at) {
    const m = Math.floor((Date.now() - at) / 60000);
    const say = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
    return m < 1 ? 'just now' : m < 60 ? say(m, 'minute') : m < 1440 ? say(Math.floor(m / 60), 'hour') : say(Math.floor(m / 1440), 'day');
  }

  function resultView(r, at, faded) {
    if (!r.count) return [h('div', { className: 'vm-foot' }, 'No public commits were found for this period.'), ...trendView(r.trend)];
    const tools = r.tools.slice(0, 5).map(([t, n]) => `${t} (${n})`).join(', ');
    const kinds = [
      ['marked', 'Signed by AI', tools],
      ['likely', 'AI files in repo', 'Unsigned commits in repositories that contain a file such as CLAUDE.md or AGENTS.md'],
      ['none', 'No sign of AI', ''],
    ];
    const whole = roundShares(r.share);
    const color = (k) => `background:var(--vm-${k})`;
    const bar = h('div', { className: 'vm-bar' });
    for (const [k] of kinds) if (r.share[k]) { const i = h('i'); i.style.cssText = `${color(k)};flex:${r.share[k]} 0 0`; bar.append(i); }
    const list = h('ul');
    for (const [k, label, title] of kinds) { const dot = h('span', { className: 'vm-dot' }); dot.style.cssText = color(k); list.append(h('li', { title }, dot, label, h('b', {}, percent(whole[k], r.share[k])))); }
    const commits = `${r.count} public commit${r.count === 1 ? '' : 's'}`;
    const foot = `${r.complete ? `Read all ${commits}` : `Sampled ${commits}`} ${ago(at)}.`;
    return [bar, list, h('div', { className: 'vm-foot', title: faded ? 'Faded squares have no commit data.' : '' }, foot), ...trendView(r.trend)];
  }

  const CACHE_MS = 7 * 24 * 3600 * 1000;
  const readCache = () => Object.fromEntries(Object.entries(GM_getValue('results', {})).filter(([, v]) => Date.now() - v.at < CACHE_MS));
  let current = null; // { key, job, cell, openToken }

  function mount() {
    const user = document.querySelector('meta[name="octolytics-dimension-user_login"]')?.content;
    const calendar = document.querySelector('.js-yearly-contributions');
    const onProfile = user && location.pathname.split('/')[1].toLowerCase() === user.toLowerCase() && calendar;
    const cells = onProfile ? readCalendar() : [];
    if (!cells.length) { if (current) { if (current.job) current.job.cancelled = true; current = null; } return; }

    // The default view moves forward every day, so it is keyed by name rather than by date.
    const start = cells[0].date;
    const key = `${user}:${start.endsWith('-01-01') ? start.slice(0, 4) : 'recent'}`;
    const old = document.getElementById('vibe-detector');
    if (current && old && current.key === key && current.cell === cells[0].el) return;
    if (current && current.job) current.job.cancelled = true;
    if (old) old.remove();

    const panel = h('section', { id: 'vibe-detector' });
    const state = (current = { key, job: null, cell: cells[0].el, openToken: null });
    calendar.before(panel);

    const button = (textContent, onclick, title = '') => h('button', { type: 'button', className: 'btn btn-sm', textContent, onclick, title });
    const quick = (label) => button(label, () => run('quick'), 'Samples commits. Takes a few seconds.');
    const full = (label) => button(label, () => run('full'), 'Reads as many commits as possible. Can take several minutes.');
    const actions = (...buttons) => h('div', { className: 'vm-actions' }, ...buttons);
    const heading = () => h('span', { className: 'vm-title' }, 'Vibe coded');

    function tokenArea() {
      const area = h('div');
      const hint = () => area.replaceChildren(...(token() ? [] : [h('div', { className: 'vm-foot' }, 'A GitHub token makes checks faster and more thorough. ',
        h('button', { type: 'button', className: 'vm-link', textContent: 'Add token', onclick: form }))]));
      function form() {
        const input = h('input', { type: 'text', className: 'form-control input-sm', placeholder: 'Paste your token', autocomplete: 'off', spellcheck: false });
        input.setAttribute('aria-label', 'GitHub token');
        const error = h('div', { className: 'vm-error', hidden: true });
        const save = h('button', { type: 'submit', className: 'btn btn-sm', textContent: 'Save' });
        const el = h('form', {}, h('div', { className: 'vm-token' }, input, save,
          token() ? button('Remove token', () => { GM_setValue('token', ''); hint(); }) : null, button('Cancel', hint)), error,
        h('div', { className: 'vm-foot' }, 'It only reads public data, so it needs no permissions. ',
          h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener', textContent: 'Create a token' })));
        el.onsubmit = async (event) => {
          event.preventDefault();
          const value = input.value.trim();
          if (!value) return input.focus();
          save.disabled = true;
          error.hidden = true;
          const status = await fetch('https://api.github.com/rate_limit', { headers: { Authorization: `Bearer ${value}` }, credentials: 'omit' }).then((r) => r.status, () => 0);
          save.disabled = false;
          if (status === 200) {
            GM_setValue('token', value);
            area.replaceChildren(h('div', { className: 'vm-foot' }, 'Token saved. It will be used from the next check.'));
          } else {
            error.textContent = status === 401 ? 'GitHub did not accept this token.' : 'Could not verify the token. Please try again.';
            error.hidden = false;
          }
        };
        area.replaceChildren(el);
        input.focus();
      }
      state.openToken = () => { form(); area.scrollIntoView({ block: 'center' }); };
      hint();
      return area;
    }

    function show({ at, r }) {
      const faded = paint(cells, r.count ? r.days : null);
      const whole = r.count ? roundShares(r.share) : null;
      const left = r.count
        ? h('div', { className: 'vm-score' }, h('span', { className: 'vm-num' }, percent(whole.marked + whole.likely, r.share.marked + r.share.likely)), heading())
        : heading();
      const sampled = r.count && !r.complete;
      const buttons = sampled && r.mode === 'quick' ? [quick('Check again'), full('Full check')] : [r.mode === 'full' ? full('Check again') : quick('Check again')];
      panel.replaceChildren(h('div', { className: 'vm-row' }, left, actions(...buttons)), ...resultView(r, at, faded), tokenArea());
    }

    function idle(error) {
      panel.replaceChildren(h('div', { className: 'vm-row' }, heading(), actions(quick('Quick check'), full('Full check'))),
        ...(error ? [h('div', { className: 'vm-error' }, error)] : []), tokenArea());
    }

    // A cancelled or failed check falls back to the previous result when there is one.
    function restore(error) {
      const saved = readCache()[key];
      if (!saved) return idle(error);
      show(saved);
      if (error) panel.querySelector('.vm-row').after(h('div', { className: 'vm-error' }, error));
    }

    async function run(mode) {
      paint(cells, null);
      state.openToken = null;
      const text = h('span', {}, 'Reading commits');
      const fill = h('i');
      fill.style.width = '4%';
      const job = (state.job = {
        cancelled: false,
        finish: false,
        status(msg, p) { text.textContent = msg; if (p !== undefined) fill.style.width = `${Math.max(4, p * 100)}%`; },
      });
      const stop = button('Cancel', () => { job.cancelled = true; restore(); });
      const finish = mode === 'full' ? button('Finish now', () => { job.finish = true; finish.disabled = true; }, 'Stop reading and show the result so far.') : null;
      panel.replaceChildren(h('div', { className: 'vm-row' }, text, actions(...[finish, stop].filter(Boolean))), h('div', { className: 'vm-progress' }, fill));
      try {
        const [r, trend] = await Promise.all([
          analyze(user, cells.map(({ date, count }) => ({ date, count })), job, mode),
          readTrend(user).catch(() => null), // supporting evidence only, so a failure must not break the main result
        ]);
        if (job.cancelled) return;
        const saved = { at: Date.now(), r: { ...r, mode, trend } };
        const recent = Object.entries(readCache()).sort((a, b) => a[1].at - b[1].at).slice(-99);
        GM_setValue('results', { ...Object.fromEntries(recent), [key]: saved });
        show(saved);
      } catch (e) {
        if (!job.cancelled) restore(e instanceof Cancelled ? undefined : e instanceof TypeError ? 'Could not reach GitHub. Check your connection and try again.' : e.message);
      }
    }

    restore();
  }

  GM_registerMenuCommand('GitHub token', () => {
    if (current && current.openToken) return current.openToken();
    const value = prompt('Paste a GitHub token. Leave this empty to remove the saved one.', token());
    if (value !== null) GM_setValue('token', value.trim());
  });

  document.head.append(h('style', { textContent: CSS }));
  let timer = 0;
  new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(mount, 200); }).observe(document.documentElement, { childList: true, subtree: true });
  mount();
})();
