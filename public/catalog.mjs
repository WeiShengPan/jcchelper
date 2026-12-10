const officialBase = 'https://game.gtimg.cn/images/lol/act/jkzlk/js/';
export const manifestUrl = `${officialBase}config/versiondataconfig.js`;
export const officialUrl = 'https://jcc.qq.com/';
const configurationUrl = `${officialUrl}data-js/basicConfig.js`;
const formats = { herourl: 'heroes', traiturl: 'traits', equipurl: 'items' };
const itemGroups = new Set(['基础装备', '成型装备', '光明武器', '神器装备', '转职纹章', '辅助装备']);

async function fetchOfficial(url, asText = false) {
  const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`官网返回 HTTP ${response.status}`);
  return asText ? response.text() : response.json();
}

function resourceUrl(path) {
  if (typeof path !== 'string' || !/^\/?[a-zA-Z\d._/-]+\.js$/.test(path) || path.includes('..')) {
    throw new Error('官网资料地址格式已变化');
  }
  return officialBase + path.replace(/^\//, '');
}

function imageUrl(value = '') {
  return /^(?:https:)?\/\/game\.gtimg\.cn\//.test(value) ? value.replace(/^\/\//, 'https://') : '';
}

function currentMode(config) {
  const mode = config.match(/^\s*var\s+mode\s*=\s*['"]([\w.-]+)['"]/m)?.[1];
  const season = config.match(/^\s*var\s+season\s*=\s*['"](S\d+)['"]/m)?.[1];
  if (!mode || !season) throw new Error('无法读取官网当前赛季');
  return { mode, season };
}

function pickVersion(manifest, mode, season) {
  const row = manifest.find(entry => entry.mode === mode && entry.season === season && entry.lang === 'CN' && Number(entry.is_newest_version) === 1);
  if (!row?.version || !row.name) throw new Error('官网尚未发布当前赛季的资料');
  return row;
}

function displayPatch(version) {
  const [major, repeated, ...rest] = version.split('.');
  return major === repeated && rest.length ? [major, ...rest].join('.') : version;
}

function normalizeCatalog(entry, resources) {
  const traitsById = new Map();
  const traitRows = Object.values(resources.traits.data).sort((first, second) => first.level - second.level);
  for (const row of traitRows) {
    if (!traitsById.has(row.checkId)) {
      traitsById.set(row.checkId, { id: row.checkId, name: row.name, group: Number(row.type) === 1 ? '职业' : '特质', icon: imageUrl(row.picture), description: row.prefix?.trim() || '', levels: [] });
    }
    const count = Number(row.num);
    if (Number.isInteger(count) && count > 0) {
      traitsById.get(row.checkId).levels.push({ count, color: Number(row.color), description: row.realDesc?.replace(/^\(\d+\)\s*/, '').trim() || '' });
    }
  }
  const traits = [...traitsById.values()];
  const traitIds = new Set(traits.map(trait => trait.id));
  const heroes = Object.values(resources.heroes.data).filter(hero => (
    Number(hero.price) > 0 && String(hero.id) === String(hero.tftHeroId) &&
    String(hero.id).startsWith('1') && Number(hero.heroType) === 0 && Number(hero.showHeroTag) === 1
  )).map(hero => {
    const ids = `${hero.species}|${hero.class}`.split('|').filter(id => !['', '0', '-1', 'undefined'].includes(id));
    if (ids.some(id => !traitIds.has(id))) throw new Error(`弈子羁绊缺失：${hero.name}`);
    return {
      id: hero.id,
      name: hero.name,
      cost: Number(hero.sellPrice) || Number(hero.price),
      traits: [...new Set(ids)],
      icon: imageUrl(hero.picture),
      searchName: hero.heroPaint?.replace(/^s\d+_/, '').replaceAll('_', ' ') || '',
      range: Number(hero.attackRange),
      skill: { name: hero.skillName, icon: imageUrl(hero.skillIcon), description: hero.skillDesc?.trim() || '' },
    };
  }).sort((first, second) => first.cost - second.cost || Number(first.id) - Number(second.id));
  const items = Object.values(resources.items.data).map(item => ({
    id: item.id,
    name: item.name,
    icon: imageUrl(item.picture),
    group: item.type,
    description: [item.basicDesc, item.desc].map(part => part?.trim()).filter(Boolean).join(' · '),
    equippable: itemGroups.has(item.type) && !/\[消耗品/.test(item.desc || ''),
    unique: item.type === '转职纹章' || /唯一/.test(item.desc || ''),
    traitId: traitIds.has(item.fetterID) ? item.fetterID : '',
  }));
  if (heroes.length < 40 || traits.length < 15 || items.length < 50 ||
    [heroes, traits, items].some(list => new Set(list.map(row => row.id)).size !== list.length) ||
    heroes.some(hero => !hero.icon || !hero.name) || traits.some(trait => !trait.levels.length)) {
    throw new Error('官网资料不完整');
  }
  return {
    schema: 1,
    seasonKey: `${entry.mode}_${entry.season}`,
    season: `S${displayPatch(entry.version).split('.')[0]}`,
    name: entry.name,
    version: entry.version,
    patch: displayPatch(entry.version),
    releaseDate: entry.version_start_time,
    checkedAt: new Date().toISOString(),
    sources: Object.fromEntries(Object.entries(formats).map(([key, name]) => [name, resourceUrl(entry[key])])),
    updatedAt: Object.fromEntries(Object.entries(resources).map(([name, value]) => [name, value.time])),
    heroes, traits, items,
  };
}

export async function getOfficialCatalog() {
  const [config, manifest] = await Promise.all([fetchOfficial(configurationUrl, true), fetchOfficial(manifestUrl)]);
  const { mode, season } = currentMode(config);
  const entry = pickVersion(manifest, mode, season);
  const files = await Promise.all(Object.entries(formats).map(async ([key, name]) => {
    const payload = await fetchOfficial(resourceUrl(entry[key]));
    if (payload?.version !== entry.version || payload.season !== season || !payload.data) {
      throw new Error('官网资料正在切换版本，请稍后重试');
    }
    return [name, payload];
  }));
  return normalizeCatalog(entry, Object.fromEntries(files));
}
