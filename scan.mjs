// PerfoMetrix scan action: starts a scan through the PerfoMetrix API, waits for it, writes a job
// summary, optionally comments on the pull request and fails below a minimum score.
// No dependencies: Node's own fetch on every GitHub-hosted runner.
import { appendFileSync } from 'node:fs';

const input = (name, fallback = '') => {
  const v = process.env[`INPUT_${name.replace(/-/g, '_').toUpperCase()}`];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
};

const TARGET = input('url');
const TOKEN = input('token');
const MIN_SCORE = input('min-score') === '' ? null : Number(input('min-score'));
const API = input('api-base', 'https://perfometrix.com').replace(/\/$/, '');
const TIMEOUT_S = Number(input('timeout', '300'));
const COMMENT = input('comment', 'true') === 'true';
const GH_TOKEN = input('github-token');
const FAIL_ON_ERROR = input('fail-on-error', 'true') === 'true';

const MODULE_NAMES = {
  perf: 'Performance',
  security: 'Security',
  seo: 'SEO',
  ai: 'AI readiness',
  integrity: 'Malware signs',
};
const MARKER = '<!-- perfometrix-scan-action -->';

const log = (msg) => process.stdout.write(`${msg}\n`);
const setOutput = (k, v) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
};
const fail = (msg) => {
  process.stdout.write(`::error::${msg.replace(/\r?\n/g, ' ')}\n`);
  process.exitCode = 1;
};

/** @param {number | null | undefined} s */
const grade = (s) =>
  s == null ? '–' : s >= 90 ? 'A' : s >= 80 ? 'B' : s >= 70 ? 'C' : s >= 60 ? 'D' : 'F';

/** Text from the scanned site goes into Markdown: keep it plain. */
const md = (s, max = 160) =>
  String(s ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[<>`|[\]*_]/g, (c) => `\\${c}`)
    .slice(0, max);

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'perfometrix-scan-action/1',
      ...(init.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${body.code ?? res.status}: ${body.message ?? res.statusText}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

async function waitFor(id) {
  const deadline = Date.now() + TIMEOUT_S * 1000;
  for (;;) {
    const left = Math.floor((deadline - Date.now()) / 1000);
    if (left <= 0) throw new Error(`The scan did not finish within ${TIMEOUT_S} s.`);
    const scan = await api(`/api/v1/scans/${id}?wait=${Math.min(50, left)}`);
    if (scan.status === 'completed' || scan.status === 'failed') return scan;
  }
}

/** The account's previous completed scan of the same address, for the score change. */
async function previousScan(scan) {
  try {
    const host = new URL(scan.url).host;
    const { scans } = await api('/api/v1/scans?limit=50');
    const prev = scans.find(
      (s) => s.id !== scan.id && s.status === 'completed' && s.host === host && s.createdAt < scan.createdAt,
    );
    return prev ? await api(`/api/v1/scans/${prev.id}`) : null;
  } catch {
    return null;
  }
}

function delta(now, before) {
  if (now == null || before == null) return '';
  const d = now - before;
  return d === 0 ? ' (±0)' : d > 0 ? ` (▲ ${d})` : ` (▼ ${-d})`;
}

function report(scan, prev, cached) {
  const overall = scan.scores?.overall ?? null;
  const lines = [
    MARKER,
    `### PerfoMetrix: ${grade(overall)} · ${overall ?? '–'}/100${delta(overall, prev?.scores?.overall)}`,
    '',
    `Scanned \`${md(scan.url, 200)}\`${cached ? ' (a scan from the last few minutes was reused)' : ''}.`,
    '',
    '| Section | Score | Issues |',
    '| --- | --- | --- |',
  ];
  for (const s of scan.sections.filter((x) => x.module !== 'profile')) {
    const before = prev?.sections?.find((p) => p.module === s.module)?.score;
    const score = s.error ? "couldn't test" : `${s.score ?? '–'}${delta(s.score, before)}`;
    lines.push(`| ${MODULE_NAMES[s.module] ?? md(s.module)} | ${score} | ${s.issues} |`);
  }
  const prevIds = new Set((prev?.issues ?? []).map((i) => i.id));
  const fresh = prev ? scan.issues.filter((i) => !prevIds.has(i.id)) : [];
  if (prev) {
    lines.push('', fresh.length ? `**New since the last scan (${fresh.length})**` : 'No new issues since the last scan.');
    for (const i of fresh.slice(0, 10)) lines.push(`- ${md(i.severity)} · ${md(i.title)}`);
  }
  const top = scan.issues.slice(0, 5);
  if (top.length) {
    lines.push('', '**Top issues**');
    for (const i of top) {
      const learn = i.learnUrl ? ` ([how to fix](${i.learnUrl}))` : '';
      lines.push(`- ${md(i.severity)} · ${md(i.title)}${learn}`);
    }
  }
  if (MIN_SCORE != null) {
    lines.push('', overall != null && overall >= MIN_SCORE ? `Minimum score ${MIN_SCORE}: passed.` : `Minimum score ${MIN_SCORE}: **failed**.`);
  }
  lines.push('', `[Full report](${scan.reportUrl})`);
  return lines.join('\n');
}

async function comment(body) {
  const repo = process.env.GITHUB_REPOSITORY;
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse((await import('node:fs')).readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
    : {};
  const pr = event.pull_request?.number;
  if (!pr || !repo || !GH_TOKEN) return;
  const gh = (path, init = {}) =>
    fetch(`${process.env.GITHUB_API_URL ?? 'https://api.github.com'}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${GH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
    });
  try {
    const list = await (await gh(`/repos/${repo}/issues/${pr}/comments?per_page=100`)).json();
    const mine = Array.isArray(list) ? list.find((c) => c.body?.includes(MARKER)) : null;
    const res = mine
      ? await gh(`/repos/${repo}/issues/comments/${mine.id}`, { method: 'PATCH', body: JSON.stringify({ body }) })
      : await gh(`/repos/${repo}/issues/${pr}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
    if (!res.ok) log(`::warning::Could not comment on the pull request (${res.status}). Give the job "pull-requests: write".`);
  } catch (err) {
    log(`::warning::Could not comment on the pull request: ${err.message}`);
  }
}

async function main() {
  if (!TARGET) return fail('The "url" input is required.');
  if (!TOKEN) return fail('The "token" input is required: create a token on https://perfometrix.com/account and store it as a secret.');
  process.stdout.write(`::add-mask::${TOKEN}\n`);

  let started;
  try {
    started = await api('/api/v1/scans', { method: 'POST', body: JSON.stringify({ url: TARGET }) });
  } catch (err) {
    const msg = `PerfoMetrix could not start the scan: ${err.message}`;
    return FAIL_ON_ERROR ? fail(msg) : log(`::warning::${msg}`);
  }
  log(`Scan ${started.id} started: ${started.reportUrl}`);
  setOutput('scan-id', started.id);
  setOutput('report-url', started.reportUrl);

  let scan;
  try {
    scan = started.status === 'completed' || started.status === 'failed' ? started : await waitFor(started.id);
  } catch (err) {
    const msg = `PerfoMetrix: ${err.message}`;
    return FAIL_ON_ERROR ? fail(msg) : log(`::warning::${msg}`);
  }
  if (scan.status === 'failed') {
    const msg = `PerfoMetrix could not scan ${scan.url} (${scan.error}). Report: ${scan.reportUrl}`;
    return FAIL_ON_ERROR ? fail(msg) : log(`::warning::${msg}`);
  }

  const overall = scan.scores?.overall ?? null;
  setOutput('score', overall ?? '');
  setOutput('grade', grade(overall));
  const prev = await previousScan(scan);
  const body = report(scan, prev, started.cached);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${body}\n`);
  log(`Overall ${overall}/100 (${grade(overall)}). Report: ${scan.reportUrl}`);
  if (COMMENT) await comment(body);

  if (MIN_SCORE != null && (overall == null || overall < MIN_SCORE)) {
    fail(`PerfoMetrix overall score ${overall ?? 'unknown'} is under the minimum ${MIN_SCORE}. Report: ${scan.reportUrl}`);
  }
}

main().catch((err) => fail(`PerfoMetrix action error: ${err.message}`));
