import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function collectVk(dataDir, token, fetchPost = fetch, now = new Date()) {
  const read = async name => JSON.parse(await readFile(join(dataDir, name), 'utf8'));
  const [publications, calendar, analytics] = await Promise.all([
    read('publications.json'), read('calendar.json'), read('analytics.json')
  ]);
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Yekaterinburg', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(now);
  const cards = new Map(calendar.map(card => [card.id, card]));
  const targets = publications.filter(row => row.platform === 'ВК' && row.externalId != null);
  const seen = new Set();

  for (const target of targets) {
    if (!/^[1-9]\d*_[1-9]\d*$/.test(target.externalId) ||
        !cards.has(target.id) || !/^\d{4}-\d{2}-\d{2}$/.test(target.date) ||
        seen.has(target.id)) {
      throw new Error('Invalid or duplicate VK publication link in publications.json');
    }
    seen.add(target.id);
  }

  for (const target of targets) {
    const response = await fetchPost('https://api.vk.com/method/wall.getById', {
      method: 'POST',
      body: new URLSearchParams({ v: '5.199', posts: target.externalId, access_token: token }),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000)
    });
    const label = 'VK post ' + target.externalId;
    if (!response.ok) throw new Error(label + ': HTTP ' + response.status);
    const result = await response.json();
    if (result.error) {
      const code = result.error.error_code;
      throw new Error(label + ': VK API error ' + (Number.isInteger(code) ? code : 'unknown'));
    }
    const items = result.response?.items ?? result.response;
    const post = Array.isArray(items) && items.find(item =>
      [item.owner_id, item.id].join('_') === target.externalId);
    if (!post) throw new Error(label + ': requested post missing from response');

    const card = cards.get(target.id);
    const snapshot = {
      type: 'mediaSnapshot', date, published: target.date, month: target.date.slice(0, 7),
      contentId: target.id, project: card.project, platform: target.platform,
      title: card.title, format: card.format, source: 'VK API'
    };
    const counters = Object.entries({
      views: post.views, likes: post.likes, comments: post.comments, shares: post.reposts
    }).filter(([, counter]) => Number.isInteger(counter?.count) && counter.count >= 0);
    if (!counters.length) throw new Error(label + ': no counters returned');
    for (const [field, counter] of counters) snapshot[field] = counter.count;
    const index = analytics.findIndex(row => row.type === snapshot.type &&
      row.contentId === snapshot.contentId && row.platform === snapshot.platform && row.date === date);
    if (index === -1) analytics.push(snapshot);
    else analytics[index] = snapshot;
  }

  if (targets.length) {
    const destination = join(dataDir, 'analytics.json');
    const temporary = destination + '.' + process.pid + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(analytics, null, 2) + '\n', { flag: 'wx' });
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return targets.length;
}
