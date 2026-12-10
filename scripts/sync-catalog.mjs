import { rename, writeFile } from 'node:fs/promises';
import { getOfficialCatalog } from '../public/catalog.mjs';

const catalog = await getOfficialCatalog();
const snapshot = new URL('../data/catalog.json', import.meta.url);
const temporary = new URL(`../data/catalog-${process.pid}.tmp`, import.meta.url);
await writeFile(temporary, `${JSON.stringify(catalog, null, 2)}\n`);
await rename(temporary, snapshot);
console.log(`${catalog.season} ${catalog.name} ${catalog.patch} · ${catalog.heroes.length} 弈子 · ${catalog.traits.length} 羁绊 · ${catalog.items.length} 装备条目`);
