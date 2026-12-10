export const cells = 28;
export const emptyBoard = () => Array(cells).fill(null);
export const blankLineup = () => ({ name: '', level: 9, board: emptyBoard() });
export const phases = { early: { label: '前期', level: 5 }, mid: { label: '中期', level: 7 }, late: { label: '后期', level: 9 } };

export function stageOf(lineup, phase) {
  if (phase === 'late') return lineup;
  const stage = lineup.stages?.[phase];
  return Array.isArray(stage?.board) && stage.board.length === cells ? stage : { board: emptyBoard(), level: phases[phase].level };
}

export function withStage(lineup, phase, changes) {
  if (phase === 'late') return { ...lineup, ...changes };
  return { ...lineup, stages: { ...lineup.stages, [phase]: { ...stageOf(lineup, phase), ...changes } } };
}

export function primaryPhase(lineup) {
  return ['late', 'mid', 'early'].find(phase => stageOf(lineup, phase).board.some(Boolean)) || 'late';
}

export function hasUnits(lineup) { return stageOf(lineup, primaryPhase(lineup)).board.some(Boolean); }

export function parseGameLineupCode(input) {
  const header = /^(?:【阵容码】|〖阵容码〗)/;
  const text = input.trim();
  if (!header.test(text)) return null;
  const invalid = { type: 'unrecognized-game-code' };
  const fields = text.replace(header, '').match(/^\s*#([^#\r\n]+)#\s*([A-Za-z0-9+/]+={0,2})$/);
  const name = fields?.[1].trim();
  if (!name) return invalid;
  const encoded = fields[2];
  try {
    const reference = atob(encoded);
    if (/^\d+$/.test(reference) && btoa(reference).replace(/=+$/, '') === encoded.replace(/=+$/, '')) {
      return { type: 'game-reference', name };
    }
  } catch {
    return invalid;
  }
  return invalid;
}

export function exampleLineup(catalog) {
  if (catalog.seasonKey !== '19_S20') return blankLineup();
  const byName = new Map(catalog.heroes.map(hero => [hero.name, hero.id]));
  const items = new Set(catalog.items.filter(item => item.equippable).map(item => item.id));
  const lineup = { ...blankLineup(), name: '爵士金克丝' };
  const placements = [
    [1, '安妮'], [2, '加里奥'], [3, '布隆', '2028', '2034'], [4, '希瓦娜'], [5, '蕾欧娜'],
    [22, '卢锡安'], [24, '金克丝', '2010', '2001', '2037'], [26, '梅尔', '2022'],
  ];
  for (const [position, name, ...equipment] of placements) {
    if (byName.has(name)) lineup.board[position] = { hero: byName.get(name), stars: 2, items: equipment.filter(id => items.has(id)) };
  }
  return lineup;
}

export function cleanLineup(value, catalog) {
  const heroes = new Set(catalog.heroes.map(hero => hero.id));
  const items = new Map(catalog.items.filter(item => item.equippable).map(item => [item.id, item]));
  function cleanBoard(stage, defaultLevel) {
    if (!Array.isArray(stage?.board) || stage.board.length !== cells) return null;
    const board = stage.board.map(unit => {
      if (!heroes.has(unit?.hero)) return null;
      const gear = [];
      for (const id of Array.isArray(unit.items) ? unit.items : []) {
        const item = items.get(id);
        if (item && (!item.unique || !gear.includes(id))) gear.push(id);
        if (gear.length === 3) break;
      }
      return { hero: unit.hero, stars: Number.isInteger(unit.stars) && unit.stars >= 1 && unit.stars <= 4 ? unit.stars : 1, items: gear };
    });
    const count = board.filter(Boolean).length;
    if (count > 12) return null;
    return { board, level: Math.max(count, Number.isInteger(stage.level) && stage.level >= 1 && stage.level <= 12 ? stage.level : defaultLevel) };
  }
  const late = cleanBoard(value, phases.late.level);
  if (!late) return null;
  const stages = Object.fromEntries(['early', 'mid'].map(phase => [phase, cleanBoard(value.stages?.[phase], phases[phase].level)]).filter(([, stage]) => stage));
  const priority = Array.isArray(value.priority) ? value.priority.slice(0, 3).map(id => items.has(id) ? id : null) : [];
  const notes = typeof value.notes === 'string' ? value.notes.slice(0, 600) : '';
  return { name: typeof value.name === 'string' ? value.name.slice(0, 36) : '', ...late, stages, priority, notes };
}

export function countTraits(board, heroes, equipment, traits) {
  const counted = new Set();
  const counts = new Map();
  const increment = id => counts.set(id, (counts.get(id) || 0) + 1);
  for (const unit of board.filter(Boolean)) {
    const hero = heroes.get(unit.hero);
    if (!counted.has(hero.id)) {
      counted.add(hero.id);
      for (const id of hero.traits) increment(id);
    }
    const emblems = new Set();
    for (const id of unit.items) {
      const traitId = equipment.get(id)?.traitId;
      if (traitId && !hero.traits.includes(traitId)) emblems.add(traitId);
    }
    for (const id of emblems) increment(id);
  }
  return [...counts].map(([id, count]) => {
    const trait = traits.get(id);
    const level = trait.levels.findLastIndex(tier => tier.count <= count);
    return { ...trait, count, level };
  }).sort((a, b) => Number(b.level >= 0) - Number(a.level >= 0) || b.count - a.count || b.level - a.level || a.name.localeCompare(b.name, 'zh-CN'));
}
