// Code owners gate: a file passes when its author owns it (and wrote every commit) or another owner approved the latest commit.
// Ownership always comes from the base branch, so a PR cannot grant itself ownership.

const CONTEXT = 'Code owners';
const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
const GUARDED = [/^\.github\//, /^(docs\/)?CODEOWNERS$/];
const WRITE = new Set(['admin', 'maintain', 'write']);
const FALLBACK_REVIEWERS = ['wilsoon7721'];
const TRUSTED_BOTS = ['coderabbitai[bot]'];
const MARKER = '<!-- code-owners -->';

const { GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, RUN_URL, DRY_RUN, GITHUB_STEP_SUMMARY } = process.env;
const dryRun = DRY_RUN === '1';

const api = async (path, { method = 'GET', body } = {}) => {
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
    method,
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body && JSON.stringify(body)
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${method} ${path} failed with ${response.status}: ${await response.text()}`);

  return response.status === 204 ? null : response.json();
};

const all = async (path) => {
  const items = [];
  for (let page = 1;; page++) {
    const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    items.push(...(batch ?? []));
    if (!batch || batch.length < 100) return items;
  }
};

/** CODEOWNERS patterns follow gitignore rules without negation; the last matching line wins */
const toMatcher = (pattern) => {
  const anchored = pattern.startsWith('/') || pattern.slice(0, -1).includes('/');
  const directory = pattern.endsWith('/');
  const body = pattern
    .replace(/^\/|\/$/g, '')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\/\*\*/g, '\u0001')
    .replace(/\*\*/g, '\u0002')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '(?:/.*)?')
    .replace(/\u0002/g, '.*');
  const direct = pattern.endsWith('/*');
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${body}${directory ? '/.*' : direct ? '' : '(?:/.*)?'}$`);
};

const parseCodeowners = (text) =>
  text
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
    .filter(Boolean)
    .map((line) => {
      const [pattern, ...owners] = line.split(/\s+/);
      return { match: toMatcher(pattern), owners: owners.filter((owner) => owner.startsWith('@') && !owner.includes('/')).map((owner) => owner.slice(1).toLowerCase()) };
    });

const readCodeowners = async (ref) => {
  for (const path of CODEOWNERS_PATHS) {
    const file = await api(`/contents/${path}?ref=${encodeURIComponent(ref)}`);
    if (file?.content) return parseCodeowners(Buffer.from(file.content, 'base64').toString('utf8'));
  }
  return [];
};

const findPullRequest = async () => {
  if (PR_NUMBER) return api(`/pulls/${PR_NUMBER}`);

  const open = await all('/pulls?state=open');
  const match = open.find((pull) => pull.head.sha === HEAD_SHA);
  return match ? api(`/pulls/${match.number}`) : null;
};

const pull = await findPullRequest();
if (!pull) {
  console.log('No open pull request matches this event; nothing to check.');
  process.exit(0);
}

const author = pull.user.login.toLowerCase();
const head = pull.head.sha;
const [rules, files, commits, reviews, requested] = await Promise.all([
  readCodeowners(pull.base.ref),
  all(`/pulls/${pull.number}/files`),
  all(`/pulls/${pull.number}/commits`),
  all(`/pulls/${pull.number}/reviews`),
  api(`/pulls/${pull.number}/requested_reviewers`)
]);

const authorWroteEverything = commits.every((commit) => commit.author?.login?.toLowerCase() === author);
const permissions = new Map();
const canWrite = async (login) => {
  if (!permissions.has(login)) permissions.set(login, (await api(`/collaborators/${login}/permission`))?.permission ?? 'none');

  return WRITE.has(permissions.get(login));
};

const latest = new Map();
for (const review of reviews) {
  if (!review.user || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;

  latest.set(review.user.login.toLowerCase(), review);
}
const approvers = new Set();
const blockers = new Set();
const botApprovers = new Set();
for (const [login, review] of latest) {
  if (review.user.type === 'Bot' && TRUSTED_BOTS.includes(login)) {
    if (review.state === 'APPROVED' && review.commit_id === head) botApprovers.add(login);

    continue;
  }
  if (login === author || !(await canWrite(login))) continue;
  if (review.state === 'APPROVED' && review.commit_id === head) approvers.add(login);
  if (review.state === 'CHANGES_REQUESTED') blockers.add(login);
}

const mention = (logins) => logins.map((login) => `\`@${login}\``).join(' or ');
const paths = [...new Set(files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean)))].sort();
const results = paths.map((path) => {
  const owners = rules.findLast((rule) => rule.match.test(path))?.owners ?? [];
  const guarded = GUARDED.some((pattern) => pattern.test(path));
  const others = owners.filter((owner) => owner !== author);
  const blockedBy = others.filter((owner) => blockers.has(owner));

  if (blockedBy.length) return { path, owners, pass: false, blocked: true, reason: `changes requested by ${mention(blockedBy)}`, reviewers: blockedBy };
  if (!guarded && owners.includes(author) && authorWroteEverything) return { path, owners, pass: true, reason: 'owned by the author' };

  const approvedBy = (others.length ? others : [...approvers]).filter((login) => approvers.has(login));
  if (approvedBy.length) return { path, owners, pass: true, reason: `approved by ${mention([approvedBy[0]])}` };
  if (others.length) return { path, owners, pass: false, reason: `needs approval from ${mention(others)}`, reviewers: others };

  const botEligible = !guarded && !owners.length;
  if (botEligible && botApprovers.size) return { path, owners, pass: true, reason: `approved by ${mention([...botApprovers])}` };

  const fallback = FALLBACK_REVIEWERS.filter((login) => login !== author);
  const why = guarded ? 'workflow and ownership files' : owners.length ? 'other people committed to this PR' : 'no owner in CODEOWNERS';
  const who = `${fallback.length ? mention(fallback) : 'another collaborator'}${botEligible ? ' or CodeRabbit' : ''}`;
  return { path, owners, pass: false, botEligible, reason: `${why}; needs approval from ${who}`, reviewers: fallback };
});

const failing = results.filter((result) => !result.pass);
const state = failing.some((result) => result.blocked) ? 'failure' : failing.length ? 'pending' : 'success';
const description = failing.length ? `Waiting on review for ${failing.length} of ${results.length} files` : `All ${results.length} files cleared`;

const alreadyAsked = new Set((requested?.users ?? []).map((user) => user.login.toLowerCase()));
const reviewedHead = new Set(reviews.filter((review) => review.commit_id === head && review.user).map((review) => review.user.login.toLowerCase()));
const toRequest = [...new Set(failing.flatMap((result) => result.reviewers))].filter((login) => !alreadyAsked.has(login) && !reviewedHead.has(login));

const byReviewer = new Map();
for (const result of failing) {
  const key = result.blocked ? `Changes requested by ${mention(result.reviewers)}` : `Needs approval from ${result.reviewers.length ? mention(result.reviewers) : 'another collaborator'}${result.botEligible ? ' or CodeRabbit' : ''}`;
  byReviewer.set(key, [...(byReviewer.get(key) ?? []), result.path]);
}

const table = ['| File | Owners | Result |', '| --- | --- | --- |', ...results.map((result) => `| \`${result.path}\` | ${result.owners.map((owner) => `\`@${owner}\``).join(' ') || '—'} | ${result.pass ? '✅' : '⏳'} ${result.reason} |`)];
const body = [
  MARKER,
  `### ${failing.length ? '⏳' : '✅'} Code owners: ${description.toLowerCase()}`,
  '',
  failing.length
    ? [...byReviewer].map(([heading, files]) => `**${heading}**\n${files.map((file) => `- \`${file}\``).join('\n')}`).join('\n\n')
    : 'Every changed file is owned by the author or approved by a reviewer. This PR can merge once the other checks pass.',
  '',
  authorWroteEverything ? '' : '> Some commits in this PR are by other people, so ownership alone does not clear files.\n',
  `<details><summary>All ${results.length} files</summary>\n\n${table.join('\n')}\n\n</details>`,
  '',
  `<sub>Updated for \`${head.slice(0, 7)}\`. This comment is edited in place on every push and review.</sub>`
].join('\n');

if (GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(GITHUB_STEP_SUMMARY, `${body}\n`);
}

if (dryRun) {
  console.log(body);
  console.log(`\n[dry run] would set "${CONTEXT}" to ${state} on ${head.slice(0, 7)} and request ${toRequest.map((login) => `@${login}`).join(', ') || 'nobody'}`);
  process.exit(0);
}

if (toRequest.length && !pull.draft) {
  for (const login of toRequest)
    await api(`/pulls/${pull.number}/requested_reviewers`, { method: 'POST', body: { reviewers: [login] } }).catch((error) => console.warn(`Could not request @${login}: ${error.message}`));
}

const comments = await all(`/issues/${pull.number}/comments`);
const existing = comments.find((comment) => comment.user?.login === 'github-actions[bot]' && comment.body?.startsWith(MARKER));
if (existing) await api(`/issues/comments/${existing.id}`, { method: 'PATCH', body: { body } });
else if (failing.length) await api(`/issues/${pull.number}/comments`, { method: 'POST', body: { body } });

await api(`/statuses/${head}`, { method: 'POST', body: { state, context: CONTEXT, description, target_url: RUN_URL } });
