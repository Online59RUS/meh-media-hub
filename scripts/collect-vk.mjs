import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const localDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Yekaterinburg', year: 'numeric', month: '2-digit', day: '2-digit'
});
const methods = {
  wall: { name: 'wall.getById', parameter: 'posts' },
  clip: { name: 'video.get', parameter: 'videos' },
  video: { name: 'video.get', parameter: 'videos' }
};

async function fetchItems(kind, targets, token, fetchPost) {
  const { name, parameter } = methods[kind];
  const items = new Map();
  for (let first = 0; first < targets.length; first += 20) {
    const ids = targets.slice(first, first + 20).map(target => target.externalId);
    const body = new URLSearchParams({ v: '5.199', [parameter]: ids.join(','), access_token: token });
    if (kind === 'clip') body.set('extended', '1');
    const response = await fetchPost('https://api.vk.com/method/' + name, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
    const result = await response.json();
    if (result.error) {
      const code = result.error.error_code;
      throw new Error(name + ': VK API error ' + (Number.isInteger(code) ? code : 'unknown'));
    }
    const batch = result.response?.items ?? result.response;
    if (!Array.isArray(batch)) throw new Error(name + ': invalid VK response');
    for (const item of batch) items.set([item.owner_id, item.id].join('_'), item);
  }
  return items;
}

export async function collectVk(dataDir, token, fetchPost = fetch, now = new Date()) {
  const read = async name => JSON.parse(await readFile(join(dataDir, name), 'utf8'));
  const [publications, calendar, analytics] = await Promise.all([
    read('publications.json'), read('calendar.json'), read('analytics.json')
  ]);
  const date = localDate.format(now);
  const archive = analytics.filter(row => row.type === 'mediaSnapshot' && row.platform === 'Instagram');
  const cards = new Map(archive.map(row => [row.contentId, row]));
  for (const card of calendar) cards.set(card.id, card);
  const targets = publications.filter(row => row.platform === 'ВК' && row.externalId != null)
    .map(row => ({ ...row, externalType: row.externalType ?? 'wall' }));
  const seenCards = new Set();
  const seenLinks = new Set();

  for (const target of targets) {
    const link = (target.externalType === 'video' ? 'clip' : target.externalType) + ':' + target.externalId;
    if (!Object.hasOwn(methods, target.externalType) ||
        !/^-?[1-9]\d*_[1-9]\d*$/.test(target.externalId) || !cards.has(target.id) ||
        (target.date != null && !/^\d{4}-\d{2}-\d{2}$/.test(target.date)) ||
        seenCards.has(target.id) || seenLinks.has(link)) {
      throw new Error('Invalid or duplicate VK publication link in publications.json');
    }
    seenCards.add(target.id);
    seenLinks.add(link);
  }

  const items = {
    wall: await fetchItems('wall', targets.filter(target => target.externalType === 'wall'), token, fetchPost),
    clip: await fetchItems('clip', targets.filter(target => target.externalType === 'clip' || target.externalType === 'video'), token, fetchPost)
  };
  items.video = items.clip;
  for (const target of targets) {
    const label = 'VK ' + target.externalType + ' ' + target.externalId;
    const post = items[target.externalType].get(target.externalId);
    if (!post) throw new Error(label + ': requested post missing from response');

    const published = target.date ?? (Number.isSafeInteger(post.date) && post.date > 0
      ? localDate.format(new Date(post.date * 1000)) : null);
    if (!published) throw new Error(label + ': no publication date returned');
    const card = cards.get(target.id);
    const snapshot = {
      type: 'mediaSnapshot', date, published, month: published.slice(0, 7),
      contentId: target.id, project: card.project, platform: target.platform,
      title: card.title, format: target.externalType === 'clip' ? 'Клип' : card.format, source: 'VK API'
    };
    const counters = Object.entries({
      views: post.views, likes: post.likes, comments: post.comments, shares: post.reposts
    }).map(([field, counter]) => [field, typeof counter === 'number' ? counter : counter?.count])
      .filter(([, count]) => Number.isInteger(count) && count >= 0);
    if (!counters.length) throw new Error(label + ': no counters returned');
    for (const [field, count] of counters) snapshot[field] = count;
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
