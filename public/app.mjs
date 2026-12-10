import { getOfficialCatalog, manifestUrl, officialUrl } from './catalog.mjs';
import { blankLineup, cleanLineup, countTraits, exampleLineup, hasUnits, parseGameLineupCode, phases, primaryPhase, stageOf, withStage } from './lineup.mjs';
import { icon } from './icons.mjs';
import { emptyArchive, mergeArchives, parseArchive, projectDirectoryPreference, projectFiles, readProjectJson, withProjectLock, writeProjectJson } from './project-data.mjs';

const $ = selector => document.querySelector(selector);
const html = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const image = (url, classes = '', lazy = false, alt = '') => url ? `<img class="${classes}" src="${html(url)}" alt="${html(alt)}" draggable="false" referrerpolicy="no-referrer"${lazy ? ' loading="lazy"' : ''}>` : '';
const costClass = cost => `cost-${Math.min(7, cost)}`;
const mapById = list => new Map(list.map(entry => [entry.id, entry]));
function groupEntries(entries, keyFor) {
  const groups = new Map();
  for (const entry of entries) {
    const key = keyFor(entry);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return groups;
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const storage = { catalog: 'jcc.catalog.v1', draft: 'jcc.draft.v1.', saved: 'jcc.saved.v1' };
const sourceLabels = { heroes: '弈子', traits: '羁绊', items: '装备' };
const itemOrder = ['成型装备', '基础装备', '转职纹章', '光明武器', '神器装备', '辅助装备'];
const traitTierNames = { 1: '铜', 2: '银', 3: '金', 4: '棱彩', 5: '专属' };
const infoTrigger = 'aria-controls="info-popover" aria-expanded="false"';
const officialSimulatorUrl = 'https://jcc.qq.com/act/a20250327jccsimulatorpc/';
const state = {
  catalog: null, nextCatalog: null, heroes: new Map(), traits: new Map(), items: new Map(),
  lineup: blankLineup(), savedId: null, selection: null, inspectorOpen: false, moveFrom: null, undo: [],
  screen: 'home', preview: null, phase: 'late', descending: false, prioritySlot: null,
  library: 'heroes', filters: { heroes: '', items: '成型装备', trait: '' }, queries: { heroes: '', items: '' },
  dialog: '', sync: 'local', attemptedAt: null,
};
const dialog = $('#dialog');
const dialogContent = $('#dialog-content');
const nameInput = $('#lineup-name');
const search = $('#search');
const levelSelect = $('#level');
const unitPopover = $('#unit-popover');
const infoPopover = $('#info-popover');
const filterDropdown = $('#filter-dropdown');
const filterButton = $('[data-action="filters"]');
const standalone = location.protocol === 'file:';
const codePrefix = 'JCC1-';
let dragged;
let toastTimer;
let activeSync;
let overlayFrame;
let infoAnchor;
let projectDirectory;
let rememberedDirectory;
let choosingProject = false;
let projectIssue = '';
let memoryArchive = emptyArchive();

for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = icon(element.dataset.icon);

function readLocal(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

function toast(message) {
  const element = dialog.open ? $('.dialog-feedback') : $('#toast');
  if (!element) return;
  element.textContent = message;
  element.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('visible'), 3200);
}

function persistDraft() {
  writeLocal(storage.draft + state.catalog.seasonKey, { lineup: state.lineup, savedId: state.savedId, phase: state.phase });
}

function activateCatalog(catalog, start = false) {
  const hasChangedSeason = state.catalog?.seasonKey !== catalog.seasonKey;
  state.catalog = catalog;
  state.heroes = mapById(catalog.heroes);
  state.traits = mapById(catalog.traits);
  state.items = mapById(catalog.items);
  if (start || hasChangedSeason) {
    const draft = readLocal(storage.draft + catalog.seasonKey);
    state.lineup = cleanLineup(draft?.lineup, catalog) || exampleLineup(catalog);
    state.savedId = draft?.savedId || null;
    state.phase = Object.hasOwn(phases, draft?.phase) ? draft.phase : primaryPhase(state.lineup);
    state.selection = null;
    closeInspector();
    state.moveFrom = null;
    state.undo = [];
    nameInput.value = state.lineup.name;
  } else {
    const cleaned = cleanLineup(state.lineup, catalog);
    if (cleaned && cleaned.board.filter(Boolean).length < state.lineup.board.filter(Boolean).length) {
      toast('新版资料移除了部分弈子');
    }
    if (cleaned) state.lineup = cleaned;
    state.undo = state.undo.map(previous => ({ ...previous, lineup: cleanLineup(previous.lineup, catalog) })).filter(previous => previous.lineup);
  }
  if (!state.traits.has(state.filters.trait)) state.filters.trait = '';
  renderRoute();
  paintVersion();
}

function paintVersion() {
  const catalog = state.catalog;
  const syncing = state.sync === 'loading';
  const status = { local: '使用本地资料', loading: '检查中', live: '官网资料已同步', offline: '使用缓存资料', pending: '发现新赛季' }[state.sync];
  $('#status-dot').className = `status-dot ${state.sync}`;
  $('#patch-label').textContent = catalog ? `${catalog.season} · ${catalog.patch} 版本` : status;
  $('.patch-status').title = status;
  if (catalog) {
    $('#season-label').textContent = `${catalog.season} · ${catalog.name}`;
    $('#banner-patch').textContent = `V${catalog.patch}`;
    $('#banner-release').textContent = catalog.releaseDate ? `${catalog.releaseDate.replace(/-/g, '.')} 版本` : '';
  }
  if (state.dialog === 'version') renderVersionDialog(syncing, status);
}

async function syncCatalog() {
  if (activeSync) return activeSync;
  state.sync = 'loading';
  paintVersion();
  activeSync = (async () => {
    try {
      const catalog = await getOfficialCatalog();
      applyNewCatalog(catalog, 'live');
      const directory = projectDirectory;
      const written = !directory || await projectOperation(() => updateProjectCatalog(directory, catalog));
      if (!written) toast('官网资料已更新，data 文件写入失败');
      else if (state.nextCatalog) toast(`已发现 ${catalog.season} ${catalog.name}`);
      else if (directory) toast(`已同步国服 ${catalog.patch} 到 data/catalog.json`);
      else toast(`已同步国服 ${catalog.patch} 资料`);
    } catch {
      state.sync = 'offline';
      toast(state.catalog ? '暂时无法连接官网，仍可使用已缓存资料' : '无法加载国服资料，请稍后重试');
    } finally {
      state.attemptedAt = new Date();
      activeSync = null;
      paintVersion();
    }
  })();
  return activeSync;
}

function applyNewCatalog(catalog, status) {
  if (state.catalog && catalog.seasonKey !== state.catalog.seasonKey && hasPlan(state.lineup)) {
    state.nextCatalog = catalog;
    state.sync = 'pending';
    return;
  }
  state.nextCatalog = null;
  state.sync = status;
  writeLocal(storage.catalog, catalog);
  const firstLoad = !state.catalog;
  activateCatalog(catalog, firstLoad);
}

function validCatalog(value) {
  return value?.schema === 1 && typeof value.seasonKey === 'string' && typeof value.checkedAt === 'string' &&
    !Number.isNaN(Date.parse(value.checkedAt)) && value.sources && value.updatedAt &&
    [value.heroes, value.traits, value.items].every(list => Array.isArray(list) && list.length && list.every(entry => typeof entry?.id === 'string')) &&
    value.heroes.every(hero => Array.isArray(hero.traits) && hero.skill) && value.traits.every(trait => Array.isArray(trait.levels));
}

async function updateProjectCatalog(directory, candidate) {
  const existing = await readProjectJson(directory, projectFiles.catalog);
  if (existing !== undefined && !validCatalog(existing)) throw new Error('catalog.json 格式无法识别');
  if (!candidate || existing?.checkedAt >= candidate.checkedAt) return existing;
  await writeProjectJson(directory, projectFiles.catalog, candidate);
  return candidate;
}

function projectControls() {
  const supported = typeof window.showDirectoryPicker === 'function';
  const status = projectIssue || (projectDirectory ? `已连接 ${projectDirectory.name}，保存阵容与手动同步会写入该目录。` : '连接项目根目录下的 data 文件夹，浏览器存档会合并到 lineups.json。');
  if (!supported) return '<p>此浏览器使用浏览器存档。连接 data 文件夹可使用 Chrome 或 Edge。</p>';
  const pick = !projectDirectory || projectIssue ? `<button class="button" data-action="choose-project" ${choosingProject ? 'disabled' : ''}>${icon('folder')}${choosingProject ? '连接中…' : '选择 data 文件夹'}</button>` : '';
  const reconnect = !projectDirectory && rememberedDirectory && !choosingProject ? '<button class="button" data-action="reconnect-project">重新授权</button>' : '';
  return `<p>${html(status)}</p>${pick || reconnect ? `<div class="project-actions">${pick}${reconnect}</div>` : ''}`;
}

function refreshProjectControls() {
  for (const element of document.querySelectorAll('[data-project-controls]')) element.innerHTML = projectControls();
}

async function projectOperation(operation) {
  try {
    await withProjectLock(operation);
    projectIssue = '';
    return true;
  } catch (error) {
    if (error.name === 'NotAllowedError' || error.name === 'NotFoundError') projectDirectory = null;
    projectIssue = error.message?.includes('格式无法识别') ? error.message : 'data 目录暂不可写，请重新连接。';
    return false;
  } finally {
    refreshProjectControls();
  }
}

async function connectProject(directory) {
  projectDirectory = directory;
  const connected = await projectOperation(async () => {
    const [rawArchive, catalog] = await Promise.all([
      readProjectJson(directory, projectFiles.lineups), readProjectJson(directory, projectFiles.catalog),
    ]);
    const archive = rawArchive === undefined ? emptyArchive() : parseArchive(rawArchive);
    if (catalog !== undefined && !validCatalog(catalog)) throw new Error('catalog.json 格式无法识别');
    const merged = mergeArchives(archive, browserArchive());
    if (!rawArchive || JSON.stringify(rawArchive) !== JSON.stringify(merged)) await writeProjectJson(directory, projectFiles.lineups, merged);
    setBrowserArchive(mergeArchives(merged, browserArchive()));
    const active = state.nextCatalog || state.catalog;
    if (catalog && (!active || catalog.checkedAt > active.checkedAt)) applyNewCatalog(catalog, 'local');
    else if (active && (!catalog || catalog.checkedAt < active.checkedAt)) await writeProjectJson(directory, projectFiles.catalog, active);
  });
  if (!connected && projectDirectory === directory) projectDirectory = null;
  renderRoute();
  refreshProjectControls();
  return connected;
}

async function chooseProject(reconnect = false) {
  if (choosingProject) return;
  choosingProject = true;
  refreshProjectControls();
  try {
    const options = { mode: 'readwrite' };
    let directory;
    if (reconnect && rememberedDirectory) {
      const permission = await rememberedDirectory.requestPermission(options);
      if (permission !== 'granted') { toast('尚未获得目录写入权限'); return; }
      directory = rememberedDirectory;
    } else {
      directory = await window.showDirectoryPicker({ ...options, id: 'jcchelper-data' });
    }
    rememberedDirectory = directory;
    if (await connectProject(directory)) {
      projectDirectoryPreference(directory).catch(() => {});
      toast('已连接 data 文件夹');
    }
  } catch (error) {
    if (error.name !== 'AbortError') toast('无法打开文件夹选择器');
  } finally {
    choosingProject = false;
    refreshProjectControls();
  }
}

async function restoreProject() {
  if (typeof window.showDirectoryPicker !== 'function') return;
  try {
    rememberedDirectory = await projectDirectoryPreference();
    if (rememberedDirectory && await rememberedDirectory.queryPermission({ mode: 'readwrite' }) === 'granted' && !choosingProject && !projectDirectory) {
      await connectProject(rememberedDirectory);
    }
  } catch { /* The directory can still be connected manually. */ }
  refreshProjectControls();
}

function viewingDetails() { return state.screen === 'detail'; }
function visiblePlan() { return viewingDetails() ? state.preview.lineup : state.lineup; }
function visiblePhase() { return viewingDetails() ? state.preview.phase : state.phase; }
function visibleLineup() { return stageOf(visiblePlan(), visiblePhase()); }
function hasPlan(plan) { return hasUnits(plan) || Boolean(plan.notes?.trim() || plan.priority?.some(Boolean)); }
function visibleSelection() { return viewingDetails() ? state.preview.selection : state.selection; }
function selectedUnit() { return visibleLineup().board[visibleSelection()]; }

function paintLineup() {
  const lineup = visibleLineup();
  const used = lineup.board.filter(Boolean).length;
  $('#unit-count').textContent = `${used} / ${lineup.level}`;
  if (!viewingDetails()) {
    levelSelect.innerHTML = Array.from({ length: 12 }, (_, index) => `<option value="${index + 1}" ${index + 1 < used ? 'disabled' : ''}>${index + 1}</option>`).join('');
    levelSelect.value = String(lineup.level);
  }
  $('[data-action="undo"]').disabled = !state.undo.length;
  $('[data-action="clear"]').disabled = !used;
  $('[data-action="flip"]').disabled = !used;
  $('[data-action="share"]').disabled = !hasPlan(visiblePlan());
  $('[data-action="save"]').disabled = !hasPlan(state.lineup);
  $('#phase-tabs').innerHTML = Object.entries(phases).map(([key, phase]) => `<button type="button" data-phase="${key}" aria-pressed="${visiblePhase() === key}">${phase.label}</button>`).join('');
  paintPriority();
  paintBoard();
  paintTraits();
  paintInspector();
}

function paintBoard() {
  const readOnly = viewingDetails();
  const selection = visibleSelection();
  $('#board').innerHTML = `<div class="board-grid">${Array.from({ length: 4 }, (_, row) => `<div class="board-row">
    ${visibleLineup().board.slice(row * 7, row * 7 + 7).map((unit, column) => {
      const position = row * 7 + column;
      const hero = state.heroes.get(unit?.hero);
      const selected = selection === position;
      const moving = !readOnly && state.moveFrom === position;
      const label = `第${row + 1}排第${column + 1}格${hero ? `，${hero.name}，${unit.stars}星` : '，空位'}`;
      const inspector = hero ? `aria-controls="unit-popover" aria-expanded="${selected && state.inspectorOpen}"` : `aria-pressed="${selected}"`;
      return `<button class="cell ${hero ? `filled ${costClass(hero.cost)}` : ''} ${selected ? 'selected' : ''} ${moving ? 'moving' : ''}" data-cell="${position}" aria-label="${html(label)}" ${inspector} ${hero && !readOnly ? 'draggable="true"' : ''} ${!hero && readOnly ? 'disabled' : ''}>
        <span class="hex-outline"></span><span class="hex-content">${hero ? image(hero.icon, 'cell-portrait') : readOnly ? '' : '<span class="hex-center">+</span>'}</span>
        ${hero ? `<span class="cell-stars">${'★'.repeat(unit.stars)}</span><span class="cell-items">${unit.items.map(id => image(state.items.get(id)?.icon, 'cell-item')).join('')}</span>` : ''}
      </button>`;
    }).join('')}</div>`).join('')}</div><span class="board-edge front">前排</span><span class="board-edge back">后排</span>`;
  const tip = readOnly ? '点击弈子查看星级、装备和技能' : state.moveFrom === null ? '点击弈子查看详情，拖动调整站位' : '选择目标格移动，再点原格取消';
  $('.board-footer > span').innerHTML = `${icon('cursor')}${tip}`;
}

function shortHero(name) {
  return name === '努努和威朗普' ? '努努' : name === '烈娜塔·戈拉斯克' ? '烈娜塔' : name;
}

function traitStatus(tier) {
  return tier ? traitTierNames[tier.color] || '已激活' : '未激活';
}

function traitTierClass(tier) {
  return traitTierNames[tier?.color] ? `tier-${tier.color}` : '';
}

function paintTraits() {
  if (infoAnchor?.closest('#trait-list')) closeInfo();
  const all = countTraits(visibleLineup().board, state.heroes, state.items, state.traits);
  const active = all.filter(trait => trait.level >= 0);
  const inactive = all.filter(trait => trait.level < 0);
  $('#trait-count').textContent = `${active.length} 项激活`;
  const row = trait => {
    const tier = trait.levels[trait.level];
    const goal = trait.levels[trait.level + 1] || tier;
    const progress = `${trait.count}/${goal.count}`;
    const label = html(`${trait.name} ${progress}，${traitStatus(tier)}`);
    return `<button class="trait-row ${tier ? traitTierClass(tier) : 'inactive'}" data-trait="${html(trait.id)}" ${infoTrigger} aria-label="${label}" title="${label}">
      <span class="trait-symbol">${image(trait.icon)}</span>
      <span class="trait-info"><strong>${html(trait.name)}</strong><span class="trait-levels">${trait.levels.map((level, index) => `<span class="${index <= trait.level ? 'reached' : ''}">${level.count}</span>`).join('<i></i>')}</span></span>
      <span class="trait-progress">${progress}</span>
    </button>`;
  };
  $('#trait-list').innerHTML = [active, inactive].filter(group => group.length).map(group => `<div class="trait-group">${group.map(row).join('')}</div>`).join('') || `<div class="panel-empty">${icon('chain')}<p>上阵弈子后显示羁绊</p></div>`;
}

function inspectorAnchor() { return $(`#board [data-cell="${visibleSelection()}"]`); }

function closeInspector(restoreFocus = false) {
  if (infoAnchor && unitPopover.contains(infoAnchor)) closeInfo();
  state.inspectorOpen = false;
  unitPopover.hidden = true;
  const anchor = inspectorAnchor();
  if (anchor?.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'false');
  if (restoreFocus) anchor?.focus({ preventScroll: true });
}

function positionFloating(panel, anchor, dropdown = false) {
  if (!anchor?.isConnected || !anchor.getClientRects().length) return false;
  const viewport = window.visualViewport;
  const leftEdge = viewport?.offsetLeft ?? 0;
  const topEdge = viewport?.offsetTop ?? 0;
  const rightEdge = leftEdge + (viewport?.width ?? document.documentElement.clientWidth);
  const bottomEdge = topEdge + (viewport?.height ?? document.documentElement.clientHeight);
  const tile = anchor.getBoundingClientRect();
  const scroller = anchor.closest('#trait-list, #unit-popover, #library-grid')?.getBoundingClientRect();
  if (tile.bottom <= Math.max(topEdge, scroller?.top ?? topEdge) || tile.top >= Math.min(bottomEdge, scroller?.bottom ?? bottomEdge) || tile.right <= leftEdge || tile.left >= rightEdge) return false;
  const margin = 8;
  const gap = 7;
  panel.style.maxWidth = `${Math.max(0, rightEdge - leftEdge - 2 * margin)}px`;
  const spaceBelow = bottomEdge - tile.bottom - margin - gap;
  const spaceAbove = tile.top - topEdge - margin - gap;
  const below = dropdown ? spaceBelow >= 160 || spaceBelow >= spaceAbove : spaceBelow >= spaceAbove;
  const heightLimit = dropdown ? Math.min(460, below ? spaceBelow : spaceAbove) : bottomEdge - topEdge - 2 * margin;
  panel.style.maxHeight = `${Math.max(0, heightLimit)}px`;
  const { width, height } = panel.getBoundingClientRect();
  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  let left = dropdown ? tile.left : tile.left + (tile.width - width) / 2;
  let top = below ? tile.bottom + gap : tile.top - height - gap;
  if (!dropdown && (tile.right + gap + width <= rightEdge - margin || tile.left - gap - width >= leftEdge + margin)) {
    left = tile.right + gap + width <= rightEdge - margin ? tile.right + gap : tile.left - gap - width;
    top = tile.top + (tile.height - height) / 2;
  }
  panel.style.left = `${Math.round(clamp(left, leftEdge + margin, rightEdge - width - margin))}px`;
  panel.style.top = `${Math.round(clamp(top, topEdge + margin, bottomEdge - height - margin))}px`;
  return true;
}

function positionInspector() {
  if (!unitPopover.hidden && !positionFloating(unitPopover, inspectorAnchor())) closeInspector();
}

function scheduleOverlayPositions() {
  if (overlayFrame || (unitPopover.hidden && infoPopover.hidden && filterDropdown.hidden)) return;
  overlayFrame = requestAnimationFrame(() => {
    overlayFrame = null;
    positionInspector();
    if (!infoPopover.hidden && !positionFloating(infoPopover, infoAnchor)) closeInfo();
    if (!filterDropdown.hidden && !positionFloating(filterDropdown, filterButton, true)) closeLibraryFilters();
  });
}

function paintInspector() {
  const unit = selectedUnit();
  const hero = state.heroes.get(unit?.hero);
  const readOnly = viewingDetails();
  if (!state.inspectorOpen || !hero) { closeInspector(); return; }
  if (infoAnchor && unitPopover.contains(infoAnchor)) closeInfo();
  unitPopover.innerHTML = `<div class="hero-summary ${costClass(hero.cost)}">
    <span class="detail-portrait">${image(hero.icon)}</span><div class="hero-summary-name"><h3 id="unit-popover-name">${html(hero.name)}</h3><span class="hero-cost">${icon('coin')}${hero.cost} 费</span></div><button class="icon-button inspector-close" data-action="dismiss-unit" title="关闭弈子信息" aria-label="关闭弈子信息">${icon('close')}</button></div>
    <div class="detail-traits">${hero.traits.map(id => { const trait = state.traits.get(id); return `<button data-trait="${html(id)}" ${infoTrigger}>${image(trait.icon)}${html(trait.name)}</button>`; }).join('')}</div>
    <div class="detail-field star-field"><span>星级</span>${readOnly ? `<span class="detail-stars" aria-label="${unit.stars}星">${'★'.repeat(unit.stars)}</span>` : `<div class="star-buttons">${[1, 2, 3, 4].map(stars => `<button type="button" data-stars="${stars}" class="${stars <= unit.stars ? 'lit' : ''}" aria-label="设为${stars}星" aria-pressed="${stars === unit.stars}">★</button>`).join('')}</div>`}</div>
    <div class="detail-field"><span>携带装备</span><small>${unit.items.length} / 3</small></div>
    <div class="gear-slots">${Array.from({ length: 3 }, (_, index) => {
      const item = state.items.get(unit.items[index]);
      const remove = readOnly || !item ? '' : `<button class="gear-remove" data-remove-item="${index}" aria-label="移除${html(item.name)}">${icon('close')}</button>`;
      return item ? `<div class="gear-slot filled"><button data-item-info="${html(item.id)}" ${infoTrigger} title="${html(item.name)}" aria-label="查看${html(item.name)}">${image(item.icon)}</button>${remove}</div>` : readOnly ? '<span class="gear-slot" aria-hidden="true"></span>' : `<button class="gear-slot" data-action="pick-item" aria-label="添加装备">${icon('plus')}</button>`;
    }).join('')}</div>
    <button class="skill" data-action="skill" ${infoTrigger} title="查看技能说明">${image(hero.skill.icon)}<span><small>技能</small><strong>${html(hero.skill.name)}</strong></span>${icon('arrow')}</button>
    ${readOnly ? '' : `<div class="detail-actions"><button class="text-button" data-action="move">${icon('swap')}移动</button><button class="text-button remove-button" data-action="remove">${icon('trash')}移除</button></div>`}`;
  unitPopover.hidden = false;
  positionInspector();
}

function heroMatches(hero, query) {
  return !query || `${hero.name} ${hero.searchName} ${hero.traits.map(id => state.traits.get(id).name).join(' ')}`.toLowerCase().includes(query);
}

function libraryOptions() {
  return state.library === 'heroes' ? [...new Set(state.catalog.heroes.map(hero => String(hero.cost)))] :
    itemOrder.filter(group => state.catalog.items.some(item => item.equippable && item.group === group));
}

function toggleLibraryFilters(keyboard) {
  if (!filterDropdown.hidden) { closeLibraryFilters(true); return; }
  closeInfo();
  closeInspector();
  filterDropdown.dataset.library = state.library;
  paintFilterOptions();
  filterDropdown.hidden = false;
  filterButton.setAttribute('aria-expanded', 'true');
  positionFloating(filterDropdown, filterButton, true);
  if (keyboard) filterDropdown.querySelector('#filter-options [aria-pressed="true"]')?.focus({ preventScroll: true });
}

function closeLibraryFilters(restoreFocus = false) {
  if (filterDropdown.hidden) return;
  filterDropdown.hidden = true;
  filterButton.setAttribute('aria-expanded', 'false');
  if (restoreFocus) filterButton.focus({ preventScroll: true });
}

function paintFilterOptions() {
  const heroesTab = state.library === 'heroes';
  const options = [['', '全部'], ...libraryOptions().map(value => [value, heroesTab ? `${value} 费` : value])];
  const cost = `<section class="filter-group"><h3>${heroesTab ? '费用' : '装备类型'}</h3><div>${options.map(([value, label]) => `<button data-filter="${html(value)}" aria-pressed="${value === state.filters[state.library]}">${html(label)}</button>`).join('')}</div></section>`;
  const groups = groupEntries([...state.traits.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')), trait => trait.group || '特质');
  const traits = heroesTab ? [...groups].map(([group, entries]) => `<section class="filter-group"><h3>${html(group)}</h3><div>${entries.map(entry => `<button data-filter-trait="${html(entry.id)}" aria-pressed="${entry.id === state.filters.trait}">${image(entry.icon)}${html(entry.name)}</button>`).join('')}</div></section>`).join('') : '';
  $('#filter-options').innerHTML = `<div class="filter-options ${heroesTab ? 'hero-filters' : ''}">${cost}${traits}</div>`;
}

function updateFilterSelections() {
  if (filterDropdown.hidden) return;
  for (const button of filterDropdown.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === state.filters[state.library]));
  for (const button of filterDropdown.querySelectorAll('[data-filter-trait]')) button.setAttribute('aria-pressed', String(button.dataset.filterTrait === state.filters.trait));
}

function paintLibrary() {
  if (infoAnchor?.closest('#library-grid')) closeInfo();
  const heroesTab = state.library === 'heroes';
  const filter = state.filters[state.library];
  const query = state.queries[state.library].trim().toLowerCase();
  $('#library-name').textContent = heroesTab ? '弈子图鉴' : '装备图鉴';
  search.placeholder = heroesTab ? '搜索弈子' : '搜索装备';
  const sort = $('[data-action="sort-heroes"]');
  sort.hidden = !heroesTab;
  sort.setAttribute('aria-pressed', String(state.descending));
  for (const button of document.querySelectorAll('[data-library]')) {
    const active = button.dataset.library === state.library;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  if (!state.catalog) return;
  const trait = heroesTab ? state.filters.trait : '';
  const enabled = Number(Boolean(filter)) + Number(Boolean(trait));
  $('#filter-label').textContent = enabled ? `筛选 · ${enabled}` : '筛选';
  filterButton.classList.toggle('filter-active', Boolean(enabled));
  updateFilterSelections();
  const entries = heroesTab ? state.catalog.heroes.filter(hero => (
    (!filter || String(hero.cost) === filter) && (!trait || hero.traits.includes(trait)) && heroMatches(hero, query)
  )) : state.catalog.items.filter(item => item.equippable && (!filter || item.group === filter) && item.name.toLowerCase().includes(query));
  const grouped = groupEntries(entries, entry => String(heroesTab ? entry.cost : entry.group));
  const options = libraryOptions();
  if (heroesTab && state.descending) options.reverse();
  $('#library-count').textContent = `${entries.length} ${heroesTab ? '位' : '件'}`;
  $('#library-grid').innerHTML = options.filter(value => grouped.has(value)).map(value => {
    const cards = grouped.get(value).map(entry => {
      if (!heroesTab) return `<button class="item-card" data-item-info="${html(entry.id)}" ${infoTrigger} title="${html(entry.name)}" aria-label="${html(entry.name)}">${image(entry.icon, '', true)}<span>${html(entry.name)}</span></button>`;
      const names = entry.traits.map(id => state.traits.get(id).name).join(' · ');
      const display = entry.name === '阿卡丽' ? `${entry.name} · ${state.traits.get(entry.traits[0])?.name}` : shortHero(entry.name);
      return `<button class="hero-card ${costClass(entry.cost)}" data-hero="${html(entry.id)}" draggable="true" title="${html(`${entry.name} · ${entry.cost} 费 · ${names}`)}" aria-label="上阵${html(`${entry.name}，${entry.cost}费，${names}`)}">${image(entry.icon, '', true)}<span class="card-name">${html(display)}</span></button>`;
    }).join('');
    return `<section class="catalog-group"><h3>${heroesTab ? icon('coin') + html(value) + ' 费' : html(value)}</h3><div class="catalog-cards">${cards}</div></section>`;
  }).join('') || '<p class="no-results">没有符合条件的结果</p>';
  $('.editor-arena').dataset.library = state.library;
  paintPriority();
}

function switchPhase(phase) {
  if (!Object.hasOwn(phases, phase) || phase === visiblePhase()) return;
  closeInspector();
  if (viewingDetails()) {
    state.preview.phase = phase;
    state.preview.selection = null;
  } else {
    state.phase = phase;
    state.selection = null;
    state.moveFrom = null;
    persistDraft();
  }
  paintLineup();
}

function paintPriority() {
  if (infoAnchor?.closest('#priority-items')) closeInfo();
  const priority = visiblePlan().priority || [];
  $('.priority-panel').hidden = !priority.some(Boolean) && (viewingDetails() || state.library !== 'items');
  $('#priority-items').innerHTML = [0, 1, 2].map(index => {
    const item = state.items.get(priority[index]);
    const label = `优先装备 ${index + 1}${item ? ' · ' + item.name : ''}`;
    const action = item ? `data-item-info="${html(item.id)}" ${infoTrigger}` : viewingDetails() ? 'disabled' : `data-priority="${index}"`;
    return `<button type="button" class="priority-slot" ${action} data-slot="${index}" aria-label="${html(label)}" title="${html(label)}">${item ? image(item.icon) : icon('plus')}</button>`;
  }).join('');
}

function showPriority(index) {
  state.prioritySlot = index;
  const filled = visiblePlan().priority?.[index];
  openDialog('priority', `优先装备 · ${index + 1}`, `<label class="search-box picker-search">${icon('search')}<input id="item-search" type="search" placeholder="搜索装备" aria-label="搜索装备"></label><div id="picker-grid" class="picker-grid"></div>${filled ? '<div class="dialog-actions"><button class="button danger" data-action="clear-priority">清除当前槽</button></div>' : ''}`);
  paintItemPicker('');
}

function setPriority(id) {
  if (state.dialog !== 'priority' || state.prioritySlot === null) return;
  const priority = Array.from({ length: 3 }, (_, index) => index === state.prioritySlot ? id : state.lineup.priority?.[index] || null);
  commit({ ...state.lineup, priority });
  closeDialog();
}

function showNotes() {
  if (viewingDetails()) {
    openDialog('notes', '运营思路', `<p class="notes-text">${html(visiblePlan().notes || '尚未添加运营思路')}</p>`);
    return;
  }
  openDialog('notes', '运营思路', `<form id="lineup-notes"><label class="share-label" for="notes-value">记录过渡、升人口或换阵时机</label><textarea class="share-input" id="notes-value" rows="6" maxlength="600">${html(state.lineup.notes || '')}</textarea><div class="dialog-actions"><button class="button primary" type="submit">保存思路</button></div></form>`);
}

function commit(lineup, selection = state.selection, phase = state.phase) {
  state.undo.push({ lineup: state.lineup, selection: state.selection, savedId: state.savedId, phase: state.phase });
  if (state.undo.length > 50) state.undo.shift();
  if (phase !== state.phase || selection !== state.selection || stageOf(lineup, phase).board[selection]?.hero !== stageOf(state.lineup, state.phase).board[state.selection]?.hero) closeInspector();
  state.phase = phase;
  state.lineup = lineup;
  state.selection = selection;
  state.moveFrom = null;
  persistDraft();
  paintLineup();
}

function updateBoard(edit, selection) {
  const board = [...stageOf(state.lineup, state.phase).board];
  edit(board);
  commit(withStage(state.lineup, state.phase, { board }), selection);
}

function chooseCell(position) {
  if (!state.catalog) return;
  const wasOpen = state.inspectorOpen && visibleSelection() === position;
  if (viewingDetails()) {
    if (!visibleLineup().board[position]) return;
    state.preview.selection = position;
  } else if (state.moveFrom !== null) {
    if (state.moveFrom !== position) moveUnit(state.moveFrom, position);
    else { state.moveFrom = null; paintBoard(); }
    return;
  } else {
    state.selection = position;
  }
  state.inspectorOpen = !wasOpen && Boolean(selectedUnit());
  paintBoard();
  paintInspector();
}

function addUnit(id, position) {
  const { board, level } = stageOf(state.lineup, state.phase);
  const hero = state.heroes.get(id);
  if (!hero) return;
  if (board.filter(Boolean).length >= level) { toast('上阵人口已满，请先提高人口上限'); return; }
  if (position != null && board[position]) { toast('格子已占用，请选择空位'); return; }
  if (position == null && state.selection !== null && !board[state.selection]) position = state.selection;
  if (position == null) {
    const rows = hero.range < 3 ? [0, 1, 2, 3] : [3, 2, 1, 0];
    position = rows.flatMap(row => [3, 2, 4, 1, 5, 0, 6].map(column => row * 7 + column)).find(index => !board[index]);
  }
  if (position != null) updateBoard(copy => { copy[position] = { hero: id, stars: 1, items: [] }; }, position);
}

function moveUnit(from, to) {
  if (!stageOf(state.lineup, state.phase).board[from] || from === to) return;
  updateBoard(board => { [board[from], board[to]] = [board[to], board[from]]; }, to);
}

function editSelected(update) {
  const unit = selectedUnit();
  if (unit) updateBoard(board => { board[state.selection] = update(unit); });
}

function addItem(id) {
  const unit = selectedUnit();
  const item = state.items.get(id);
  if (!unit || !item?.equippable) return;
  if (unit.items.length >= 3) { toast('该弈子的装备栏已满'); return; }
  if (item.unique && unit.items.includes(id)) { toast('该装备每位弈子只能携带一件'); return; }
  closeInfo(true);
  editSelected(previous => ({ ...previous, items: [...previous.items, id] }));
  closeDialog();
  toast(`已装备${item.name}`);
}

function openDialog(kind, title, content) {
  closeLibraryFilters();
  closeInfo();
  state.dialog = kind;
  dialog.dataset.kind = kind;
  $('.dialog-feedback').classList.remove('visible');
  $('.dialog-feedback').textContent = '';
  $('#dialog-title').textContent = title;
  dialogContent.innerHTML = content;
  if (!dialog.open) dialog.showModal();
}

function closeDialog() {
  if (dialog.open) dialog.close();
  state.dialog = '';
}

dialog.addEventListener('close', () => { state.dialog = ''; });
dialog.addEventListener('click', event => { if (event.target === dialog) closeDialog(); });

function versionDialog() {
  openDialog('version', '版本资料', '');
  paintVersion();
}

function renderVersionDialog(syncing, status) {
  const catalog = state.catalog;
  const latestSource = catalog ? Object.values(catalog.updatedAt).filter(Boolean).sort().at(-1) : null;
  dialogContent.innerHTML = `<div class="version-dialog-status"><span class="status-dot ${state.sync}"></span>${status}</div>
    ${catalog ? `<h3>${html(`${catalog.season} ${catalog.name} · ${catalog.patch}`)}</h3>
    <p>${catalog.heroes.length} 位弈子 · ${catalog.traits.length} 个羁绊 · ${catalog.items.length} 项装备资料</p>
    <dl class="metadata"><div><dt>版本上线</dt><dd>${html(catalog.releaseDate || '官网未提供')}</dd></div><div><dt>官网资料最后更新</dt><dd>${html(latestSource || '官网未提供')}</dd></div><div><dt>资料核对时间</dt><dd>${html(dateFormat.format(new Date(catalog.checkedAt)))}（北京时间）</dd></div></dl>` : '<p>资料尚未加载。</p>'}
    ${state.sync === 'offline' && state.attemptedAt ? `<p>最近检查于 ${html(dateFormat.format(state.attemptedAt))} 失败，当前版本以缓存为准。</p>` : ''}
    ${state.nextCatalog ? `<p>官网当前赛季已更新为 ${html(`${state.nextCatalog.season} ${state.nextCatalog.name}`)}。切换前会保留当前草稿。</p><button class="button primary" data-action="switch-season">切换赛季</button>` : ''}
    <div class="source-links"><a href="${officialUrl}" target="_blank" rel="noopener noreferrer">金铲铲之战官网 ↗</a><a href="${manifestUrl}" target="_blank" rel="noopener noreferrer">版本索引 ↗</a>${catalog ? Object.entries(catalog.sources).map(([key, url]) => `<a href="${html(url)}" target="_blank" rel="noopener noreferrer">${sourceLabels[key]} ↗</a>`).join('') : ''}</div>
    <div class="project-storage" data-project-controls>${projectControls()}</div>
    <div class="dialog-actions"><button class="button primary" data-action="sync" ${syncing ? 'disabled' : ''}>${icon('refresh')}${syncing ? '同步中…' : '同步官网数据'}</button></div>`;
}

function closeInfo(restoreFocus = false) {
  if (!infoAnchor) return;
  infoPopover.hidden = true;
  infoAnchor.setAttribute('aria-expanded', 'false');
  if (restoreFocus) infoAnchor.focus({ preventScroll: true });
  infoAnchor = null;
}

function showInfo(anchor, keyboard, { name, picture, subtitle, tier, description, details = '', trait = false }) {
  if (infoAnchor === anchor) { closeInfo(true); return; }
  closeInfo();
  closeLibraryFilters();
  if (!unitPopover.contains(anchor)) closeInspector();
  infoPopover.innerHTML = `<div class="hero-summary ${traitTierClass(tier)}">
    <span class="detail-portrait ${trait ? 'trait-portrait' : ''}">${image(picture)}</span>
    <div class="hero-summary-name"><h3 id="info-popover-name">${html(name)}</h3><span class="info-subtitle">${html(subtitle)}</span></div>
    <button class="icon-button inspector-close" data-action="dismiss-info" aria-label="关闭详情" title="关闭详情">${icon('close')}</button></div>
    ${description ? `<p class="info-description">${html(description)}</p>` : ''}
    ${details}`;
  infoAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  infoPopover.hidden = false;
  infoPopover.scrollTop = 0;
  if (!positionFloating(infoPopover, anchor)) closeInfo();
  else if (keyboard) infoPopover.querySelector('[data-action="dismiss-info"]').focus({ preventScroll: true });
}

function showTrait(id, anchor, keyboard) {
  const trait = state.traits.get(id);
  if (!trait) return;
  const progress = countTraits(visibleLineup().board, state.heroes, state.items, state.traits).find(entry => entry.id === id);
  const count = progress?.count ?? 0;
  const level = progress?.level ?? -1;
  const tier = trait.levels[level];
  const goal = trait.levels[level + 1] || tier;
  const details = `<div class="trait-popover-levels">${trait.levels.map((step, index) => `<div class="${traitTierClass(step)}" ${index === level ? 'aria-current="step"' : ''}><strong>${step.count} ${traitTierNames[step.color] || ''}</strong><span>${html(step.description) || '激活该羁绊'}</span></div>`).join('')}</div>`;
  showInfo(anchor, keyboard, { name: trait.name, picture: trait.icon, subtitle: `${traitStatus(tier)} · ${count}/${goal.count}`, tier, description: trait.description, details, trait: true });
}

function showItem(id, anchor, keyboard) {
  const item = state.items.get(id);
  if (!item) return;
  const unit = selectedUnit();
  const canEquip = !viewingDetails() && anchor.closest('#library-grid') && unit && item.equippable && unit.items.length < 3 && (!item.unique || !unit.items.includes(id));
  const slot = anchor.dataset.slot;
  let action = '';
  if (!viewingDetails() && slot !== undefined) action = `<button class="button" data-priority="${html(slot)}">更换优先装备</button>`;
  else if (canEquip) action = `<button class="button primary" data-equip="${html(id)}">${icon('plus')}装备给${html(state.heroes.get(unit.hero).name)}</button>`;
  showInfo(anchor, keyboard, {
    name: item.name, picture: item.icon, subtitle: item.group, description: item.description,
    details: action ? `<div class="info-actions">${action}</div>` : '',
  });
}

function showSkill(anchor, keyboard) {
  const hero = state.heroes.get(selectedUnit()?.hero);
  if (hero) showInfo(anchor, keyboard, { name: hero.skill.name, picture: hero.skill.icon, subtitle: `${hero.name} · 技能`, description: hero.skill.description });
}

function showItemPicker() {
  const hero = state.heroes.get(selectedUnit()?.hero);
  if (!hero) return;
  openDialog('pick-item', `为${hero.name}配置装备`, '<label class="search-box picker-search"><span>' + icon('search') + '</span><input id="item-search" type="search" placeholder="搜索装备或纹章" aria-label="搜索可用装备"></label><div id="picker-grid" class="picker-grid"></div>');
  paintItemPicker('');
  $('#item-search').focus();
}

function paintItemPicker(query) {
  const entries = state.catalog.items.filter(item => item.equippable && item.name.includes(query.trim())).sort((first, second) => itemOrder.indexOf(first.group) - itemOrder.indexOf(second.group));
  $('#picker-grid').innerHTML = entries.map(item => `<button class="item-card" ${state.dialog === 'priority' ? 'data-priority-item' : 'data-equip'}="${html(item.id)}" title="${html(item.name)}">${image(item.icon)}<span>${html(item.name)}</span></button>`).join('') || '<p class="no-results">没有找到装备</p>';
}

function browserArchive() {
  try {
    const saved = readLocal(storage.saved);
    return saved ? mergeArchives(parseArchive(saved), memoryArchive) : memoryArchive;
  } catch { return memoryArchive; }
}

function setBrowserArchive(archive) {
  memoryArchive = archive;
  return writeLocal(storage.saved, archive);
}

function savedLineups() { return browserArchive().lineups; }

function navigate(fragment = '', replace = false) {
  const url = new URL(location.href);
  url.hash = fragment;
  if (url.href !== location.href) history[replace ? 'replaceState' : 'pushState'](null, '', url.href);
  closeDialog();
  closeLibraryFilters();
  closeInfo();
  closeInspector();
  renderRoute();
  window.scrollTo(0, 0);
}

function renderRoute() {
  const fragment = location.hash.slice(1);
  if (state.catalog && fragment.startsWith('lineup=') && importLineup(fragment.slice('lineup='.length), true)) return;
  const entry = state.catalog && fragment.startsWith('detail=') && savedLineups().find(saved => (
    saved.season === state.catalog.seasonKey && `detail=${encodeURIComponent(saved.id)}` === fragment
  ));
  const lineup = entry ? cleanLineup(entry.lineup, state.catalog) : null;
  if (lineup) {
    const previous = state.preview?.id === entry.id ? state.preview.selection : null;
    const phase = state.preview?.id === entry.id ? state.preview.phase : primaryPhase(lineup);
    const selection = stageOf(lineup, phase).board[previous] ? previous : null;
    state.preview = { id: entry.id, lineup, selection, phase };
    state.screen = 'detail';
  } else {
    state.preview = null;
    state.screen = state.catalog && fragment === 'edit' ? 'edit' : 'home';
  }
  const home = state.screen === 'home';
  const editor = $('#editor-screen');
  $('#home-screen').hidden = !home;
  editor.hidden = home;
  editor.dataset.mode = state.screen;
  document.body.classList.toggle('editing', state.screen === 'edit');
  for (const [id, active] of [['nav-home', state.screen !== 'edit'], ['nav-board', state.screen === 'edit']]) {
    const tab = $(`#${id}`);
    tab.classList.toggle('current', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (home) {
    closeInspector();
    paintHome();
    return;
  }
  $('#detail-lineup-name').textContent = lineup?.name || '未命名阵容';
  paintLineup();
  if (!viewingDetails()) paintLibrary();
}

async function persistArchive(change) {
  const merged = mergeArchives(browserArchive(), change);
  const local = setBrowserArchive(merged);
  const directory = projectDirectory;
  if (!directory) return local ? 'browser' : 'temporary';
  const written = await projectOperation(async () => {
    const raw = await readProjectJson(directory, projectFiles.lineups);
    const archive = mergeArchives(raw === undefined ? emptyArchive() : parseArchive(raw), merged, browserArchive());
    await writeProjectJson(directory, projectFiles.lineups, archive);
    setBrowserArchive(mergeArchives(archive, browserArchive()));
  });
  return written ? 'file' : local ? 'fallback' : 'temporary';
}

async function saveLineup() {
  if (!hasPlan(state.lineup)) return;
  const name = state.lineup.name.trim() || '未命名阵容';
  const id = state.savedId || Array.from(crypto.getRandomValues(new Uint8Array(12)), number => number.toString(16).padStart(2, '0')).join('');
  const lineup = { ...state.lineup, name };
  const entry = { id, lineup, season: state.catalog.seasonKey, label: `${state.catalog.season} ${state.catalog.patch}`, updatedAt: new Date().toISOString() };
  state.savedId = id;
  state.lineup = lineup;
  nameInput.value = name;
  persistDraft();
  const result = await persistArchive({ ...emptyArchive(), lineups: [entry] });
  if (state.screen === 'home') paintHome();
  toast({ file: '阵容已写入 data/lineups.json', browser: '阵容已保存到此浏览器', fallback: '已保存到浏览器，data 文件写入失败', temporary: '阵容仅保留在当前页面，请连接 data 文件夹保存' }[result]);
}

function paintHome() {
  const saved = savedLineups();
  $('#saved-count').textContent = `${saved.length} 套`;
  $('#saved-list').innerHTML = saved.length ? saved.map(entry => {
    const sameSeason = entry.season === state.catalog?.seasonKey;
    const units = stageOf(entry.lineup, primaryPhase(entry.lineup)).board.filter(Boolean);
    const time = Date.parse(entry.updatedAt);
    const portraits = sameSeason ? units.map(unit => state.heroes.get(unit.hero)).filter(Boolean) : [];
    const characters = portraits.slice(0, 8).map(hero => `<span class="collection-portrait ${costClass(hero.cost)}" title="${html(hero.name)}">${image(hero.icon, '', true, hero.name)}</span>`).join('');
    const standout = portraits.length > 8 ? `<span class="collection-more">+${portraits.length - 8}</span>` : '';
    return `<article class="lineup-card">
      <div class="lineup-card-heading"><div><h3>${html(entry.lineup.name || '未命名阵容')}</h3><p>${html(entry.label)} · ${units.length} 位弈子${sameSeason ? '' : ' · 其他赛季'}</p></div><button class="icon-button" data-delete="${html(entry.id)}" aria-label="删除${html(entry.lineup.name)}" title="删除">${icon('trash')}</button></div>
      <div class="collection-portraits">${characters}${standout}</div>
      <div class="lineup-card-footer">${Number.isFinite(time) ? `<time datetime="${html(entry.updatedAt)}">${html(dateFormat.format(time))} 更新</time>` : ''}<div class="actions"><button class="text-button" data-load="${html(entry.id)}" ${sameSeason ? '' : 'disabled'}>编辑</button><button class="button" data-view="${html(entry.id)}" ${sameSeason ? '' : 'disabled'}>查看详情${icon('arrow')}</button></div></div>
    </article>`;
  }).join('') : `<div class="panel collection-empty"><span class="section-emblem">${icon('folder')}</span><div><h3>还没有保存的阵容</h3><p>创建或导入阵容后，保存到这里。</p></div>${hasUnits(state.lineup) ? '<button class="button" data-action="editor">继续编辑</button>' : ''}</div>`;
}

function loadSaved(id) {
  const saved = savedLineups().find(entry => entry.id === id && entry.season === state.catalog.seasonKey);
  if (saved && state.savedId === id) { navigate('edit'); return; }
  const lineup = cleanLineup(saved?.lineup, state.catalog);
  if (!lineup) return;
  commit(lineup, null, primaryPhase(lineup));
  state.savedId = id;
  nameInput.value = lineup.name;
  persistDraft();
  navigate('edit');
}

function confirmDelete(id) {
  const entry = savedLineups().find(saved => saved.id === id);
  if (!entry) return;
  openDialog('delete', '删除阵容', `<p>删除「${html(entry.lineup.name)}」的本地存档？</p><div class="dialog-actions"><button class="button" data-action="close">取消</button><button class="button danger" data-confirm-delete="${html(id)}">删除</button></div>`);
}

async function deleteSaved(id) {
  const pending = persistArchive({ ...emptyArchive(), deleted: [{ id, updatedAt: new Date().toISOString() }] });
  if (state.savedId === id) { state.savedId = null; persistDraft(); }
  closeDialog();
  paintHome();
  const result = await pending;
  toast({ file: '已从 data/lineups.json 删除阵容', browser: '已删除浏览器存档', fallback: '已从浏览器删除，data 文件写入失败', temporary: '已从当前页面移除，变更未保存' }[result]);
}

function lineupCode() {
  const bytes = new TextEncoder().encode(JSON.stringify({ season: state.catalog.seasonKey, lineup: visiblePlan() }));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function shareLineup() {
  const code = lineupCode();
  const url = new URL(location.href);
  url.hash = `lineup=${code}`;
  const label = standalone ? '战术台阵容码' : '战术台阵容链接';
  const directions = standalone ? '在另一份铲铲战术台中打开「我的阵容」，选择「导入阵容」并粘贴阵容码。' : '打开此链接可在铲铲战术台查看和编辑这套阵容。';
  const value = standalone ? codePrefix + code : url.href;
  openDialog('share', '分享阵容', `<p>${directions}</p><label class="share-label" for="share-value">${label}</label><input class="share-input" id="share-value" readonly value="${html(value)}"><div class="dialog-actions"><button class="button primary" data-action="copy">${icon('share')}复制${label}</button></div>
    <section class="game-share"><h3>游戏内阵容码</h3><p>游戏内阵容码由腾讯生成。通过官网模拟器发布阵容需要官方作者权限。</p><a href="${officialSimulatorUrl}" target="_blank" rel="noopener noreferrer">打开官方阵容模拟器 ↗</a></section>`);
}

async function copyShareField(field, label) {
  if (!field) return;
  field.select();
  try { await navigator.clipboard.writeText(field.value); toast(`${label}已复制`); }
  catch { if (document.execCommand('copy')) toast(`${label}已复制`); else toast(`已选中${label}，可手动复制`); }
}

function showImport() {
  openDialog('import', '导入阵容', `<form id="lineup-import">
    <label class="share-label" for="import-value">粘贴游戏阵容码、战术台阵容码或分享链接</label>
    <textarea class="share-input" id="import-value" rows="3" required maxlength="22000"></textarea>
    <div class="dialog-actions"><button class="button primary" type="submit">${icon('check')}识别并导入</button></div>
    <section id="game-import-result" class="game-share" hidden>
      <div role="status"><h3>已识别游戏阵容码</h3><p id="game-import-name"></p><p>游戏码里的编号需要游戏读取。请复制原码，在游戏内打开「阵容 → 新建阵容 → 导入」并粘贴。</p></div>
      <button class="button" type="button" data-action="copy-game-code">${icon('share')}复制原码</button>
    </section>
  </form>`);
  $('#import-value').focus();
}

function importLineup(code, replace = false) {
  try {
    if (!/^[\w-]{1,20000}$/.test(code)) throw new Error('invalid');
    const decoded = Uint8Array.from(atob(code.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(decoded));
    if (payload.season !== state.catalog.seasonKey) { toast('阵容对应其他赛季'); return false; }
    const lineup = cleanLineup(payload.lineup, state.catalog);
    if (!lineup) throw new Error('invalid');
    commit(lineup, null, primaryPhase(lineup));
    state.savedId = null;
    persistDraft();
    nameInput.value = lineup.name;
    navigate('edit', replace);
    toast('已载入分享阵容');
    return true;
  } catch { toast('无法读取此阵容，请检查阵容码或链接'); return false; }
}

function resetLineup() {
  const lineup = blankLineup();
  commit(lineup, null, 'late');
  state.savedId = null;
  nameInput.value = '';
  persistDraft();
  navigate('edit');
  nameInput.focus();
}

const actions = {
  new: resetLineup,
  home: () => navigate(),
  editor: () => navigate('edit'),
  'edit-preview': () => { if (state.preview) loadSaved(state.preview.id); },
  project: () => openDialog('project', '数据文件夹', `<div class="project-storage" data-project-controls>${projectControls()}</div>`),
  'choose-project': () => chooseProject(),
  'reconnect-project': () => chooseProject(true),
  version: versionDialog,
  save: saveLineup,
  share: shareLineup,
  import: showImport,
  copy: () => copyShareField($('#share-value'), standalone ? '阵容码' : '链接'),
  'copy-game-code': () => copyShareField($('#import-value'), '游戏阵容码'),
  close: closeDialog,
  sync: syncCatalog,
  'switch-season': () => {
    if (!state.nextCatalog) return;
    persistDraft();
    const next = state.nextCatalog;
    state.nextCatalog = null;
    state.sync = 'live';
    writeLocal(storage.catalog, next);
    activateCatalog(next);
    toast(`已切换到 ${next.season}`);
  },
  undo: () => {
    const snapshot = state.undo.pop();
    if (!snapshot) return;
    closeInspector();
    Object.assign(state, snapshot, { moveFrom: null });
    nameInput.value = state.lineup.name;
    persistDraft();
    paintLineup();
  },
  clear: () => commit(withStage(state.lineup, state.phase, { board: blankLineup().board }), null),
  flip: () => {
    const mirror = index => Math.floor(index / 7) * 7 + 6 - index % 7;
    const original = stageOf(state.lineup, state.phase).board;
    const board = original.map((_, index) => original[mirror(index)]);
    commit(withStage(state.lineup, state.phase, { board }), state.selection === null ? null : mirror(state.selection));
  },
  'dismiss-unit': () => closeInspector(true),
  'dismiss-info': () => closeInfo(true),
  'pick-item': showItemPicker,
  'sort-heroes': () => { state.descending = !state.descending; paintLibrary(); },
  'reset-filters': () => { state.filters[state.library] = ''; if (state.library === 'heroes') state.filters.trait = ''; paintLibrary(); },
  notes: showNotes,
  'clear-priority': () => setPriority(null),
  move: () => {
    if (!selectedUnit()) return;
    closeInspector();
    state.moveFrom = state.selection;
    paintBoard();
  },
  remove: () => { if (selectedUnit()) updateBoard(board => { board[state.selection] = null; }, null); },
};

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  if (data.action && ['version', 'sync', 'close', 'home', 'project', 'choose-project', 'reconnect-project'].includes(data.action)) { actions[data.action](); return; }
  if (!state.catalog) return;
  if (viewingDetails() && button.closest('[data-edit-only]')) return;
  if (data.action === 'filters') toggleLibraryFilters(event.detail === 0);
  else if (data.action === 'skill') showSkill(button, event.detail === 0);
  else if (data.action) actions[data.action]?.();
  else if (data.phase) switchPhase(data.phase);
  else if (data.priority !== undefined) showPriority(Number(data.priority));
  else if (data.priorityItem) setPriority(data.priorityItem);
  else if (data.cell !== undefined) {
    const position = Number(data.cell);
    chooseCell(position);
    if (event.detail === 0) {
      const target = state.inspectorOpen ? unitPopover.querySelector('[data-action="dismiss-unit"]') : $(`[data-cell="${position}"]`);
      target?.focus({ preventScroll: true });
    }
  } else if (data.hero) addUnit(data.hero);
  else if (data.trait) showTrait(data.trait, button, event.detail === 0);
  else if (data.stars) {
    const stars = Number(data.stars);
    if (selectedUnit()?.stars !== stars) editSelected(unit => ({ ...unit, stars }));
  } else if (data.itemInfo) showItem(data.itemInfo, button, event.detail === 0);
  else if (data.equip) addItem(data.equip);
  else if (data.removeItem !== undefined) editSelected(unit => ({ ...unit, items: unit.items.filter((_, index) => index !== Number(data.removeItem)) }));
  else if (data.view) navigate(`detail=${encodeURIComponent(data.view)}`);
  else if (data.load) loadSaved(data.load);
  else if (data.delete) confirmDelete(data.delete);
  else if (data.confirmDelete) deleteSaved(data.confirmDelete);
  else if (data.library) {
    closeLibraryFilters();
    state.library = data.library;
    search.value = state.queries[state.library];
    paintLibrary();
  } else if (data.filter !== undefined) {
    state.filters[state.library] = data.filter;
    paintLibrary();
  } else if (data.filterTrait) {
    state.filters.trait = state.filters.trait === data.filterTrait ? '' : data.filterTrait;
    paintLibrary();
  }
});

nameInput.addEventListener('input', () => {
  if (state.screen !== 'edit') return;
  state.lineup = { ...state.lineup, name: nameInput.value };
  persistDraft();
});
levelSelect.addEventListener('change', () => { if (state.screen === 'edit') commit(withStage(state.lineup, state.phase, { level: Number(levelSelect.value) })); });
search.addEventListener('input', () => { state.queries[state.library] = search.value; paintLibrary(); });
dialogContent.addEventListener('input', event => {
  if (event.target.id === 'item-search') paintItemPicker(event.target.value);
  if (event.target.id === 'import-value') $('#game-import-result').hidden = true;
});
dialogContent.addEventListener('submit', event => {
  if (event.target.id === 'lineup-notes') {
    event.preventDefault();
    commit({ ...state.lineup, notes: $('#notes-value').value.slice(0, 600) });
    closeDialog();
    return;
  }
  if (event.target.id !== 'lineup-import') return;
  event.preventDefault();
  const field = $('#import-value');
  const input = field.value.trim();
  const gameCode = parseGameLineupCode(input);
  if (gameCode?.type === 'game-reference') {
    field.value = input;
    $('.dialog-feedback').classList.remove('visible');
    $('#game-import-name').textContent = gameCode.name;
    $('#game-import-result').hidden = false;
    return;
  }
  if (gameCode) {
    toast('暂无法识别这段游戏阵容码，请确认复制了完整原码');
    return;
  }
  const code = input.startsWith(codePrefix) ? input.slice(codePrefix.length) : input.match(/#lineup=(.+)$/)?.[1] || '';
  importLineup(code);
});
$('.brand').addEventListener('click', event => { event.preventDefault(); navigate(); });

document.addEventListener('pointerdown', event => {
  const target = event.target;
  if (!filterDropdown.hidden && !filterDropdown.contains(target) && !filterButton.contains(target)) closeLibraryFilters();
  if (infoAnchor && !infoPopover.contains(target) && !infoAnchor.contains(target)) closeInfo();
  if (!unitPopover.hidden && !target.closest('#board, #unit-popover, #info-popover, #dialog')) closeInspector();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || dialog.open) return;
  if (!filterDropdown.hidden) closeLibraryFilters(true);
  else if (!infoPopover.hidden) closeInfo(true);
  else if (!unitPopover.hidden) closeInspector(true);
  else return;
  event.preventDefault();
});
window.addEventListener('resize', scheduleOverlayPositions);
window.addEventListener('scroll', scheduleOverlayPositions, { capture: true, passive: true });
window.visualViewport?.addEventListener('resize', scheduleOverlayPositions);
window.visualViewport?.addEventListener('scroll', scheduleOverlayPositions, { passive: true });

if (window.matchMedia('(pointer: fine)').matches) {
  document.addEventListener('contextmenu', event => {
    const cell = event.target.closest('[data-cell].filled');
    if (state.screen !== 'edit' || !cell) return;
    event.preventDefault();
    const position = Number(cell.dataset.cell);
    updateBoard(board => { board[position] = null; }, state.selection === position ? null : state.selection);
  });
}

document.addEventListener('dragstart', event => {
  const element = event.target.closest('[data-cell].filled, [data-hero]');
  if (state.screen !== 'edit' || !element) return;
  closeInspector();
  const { cell, hero } = element.dataset;
  dragged = hero ? { hero } : { cell: Number(cell) };
  event.dataTransfer.setData('text/plain', hero || cell);
  event.dataTransfer.effectAllowed = hero ? 'copy' : 'move';
  element.classList.add('dragging');
});

$('#board').addEventListener('dragover', event => {
  const element = event.target.closest('[data-cell]');
  if (state.screen !== 'edit' || !dragged || !element) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = dragged.hero ? 'copy' : 'move';
  $('#board .drop-target')?.classList.remove('drop-target');
  element.classList.add('drop-target');
});
$('#board').addEventListener('dragleave', event => {
  if (!event.target.closest('[data-cell]')?.contains(event.relatedTarget)) event.target.closest('[data-cell]')?.classList.remove('drop-target');
});
$('#board').addEventListener('drop', event => {
  if (state.screen !== 'edit' || !dragged) return;
  const element = event.target.closest('[data-cell]');
  if (!element) return;
  event.preventDefault();
  const position = Number(element.dataset.cell);
  if (dragged.hero) addUnit(dragged.hero, position);
  else moveUnit(dragged.cell, position);
  $('#board .drop-target')?.classList.remove('drop-target');
});
document.addEventListener('dragend', () => {
  dragged = null;
  $('.dragging')?.classList.remove('dragging');
  $('#board .drop-target')?.classList.remove('drop-target');
});

async function start() {
  const cached = readLocal(storage.catalog);
  let snapshot;
  try {
    const embedded = $('#embedded-catalog');
    if (embedded) snapshot = JSON.parse(embedded.textContent);
    else {
      const response = await fetch('/data/catalog.json');
      if (response.ok) snapshot = await response.json();
    }
  } catch { /* Manual synchronization is still available. */ }
  const candidates = [cached, snapshot].filter(validCatalog);
  const initial = candidates.sort((first, second) => second.checkedAt.localeCompare(first.checkedAt))[0];
  if (initial) {
    activateCatalog(initial, true);
  } else {
    renderRoute();
    paintVersion();
  }
  restoreProject();
}

window.addEventListener('hashchange', () => { closeDialog(); closeLibraryFilters(); closeInfo(); closeInspector(); renderRoute(); });
window.addEventListener('storage', event => { if (event.key === storage.saved && state.screen === 'home') paintHome(); });
start();
