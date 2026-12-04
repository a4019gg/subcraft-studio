// === ГЛОБАЛЬНОЕ СОСТОЯНИЕ ===
const state = {
  // Карта всех файлов для быстрого регистронезависимого поиска: "lower/path/to/file" -> FileSystemFileHandle
  fileIndex: new Map(),
  // Список найденных пакетов: { name, type, rootPrefix, manifestHandle }
  packages: [],
  // Словарь всех предметов: identifier.toLowerCase() -> ItemData
  items: new Map(),
  // Словарь локализации: lang -> Map(key.toLowerCase() -> text)
  texts: {
    Russian: new Map(),
    English: new Map()
  },
  // Кэш декодированных атласов: fileHandle -> ImageBitmap
  bitmapCache: new Map(),
  selectedItemId: null,
  selectedRecipeIdx: 0
};

const dom = {
  btnPickSteamapps: document.getElementById('btnPickSteamapps'),
  btnPickCustom: document.getElementById('btnPickCustom'),
  langSelect: document.getElementById('langSelect'),
  btnExport: document.getElementById('btnExport'),
  pkgFilter: document.getElementById('pkgFilter'),
  searchInput: document.getElementById('searchInput'),
  statsLabel: document.getElementById('statsLabel'),
  itemList: document.getElementById('itemList'),
  recipeTabs: document.getElementById('recipeTabs'),
  cardWrapper: document.getElementById('cardWrapper'),
  craftCard: document.getElementById('craftCard'),
  emptyState: document.getElementById('emptyState'),
  resultIconBox: document.getElementById('resultIconBox'),
  resultAmount: document.getElementById('resultAmount'),
  cardPkgTag: document.getElementById('cardPkgTag'),
  cardItemName: document.getElementById('cardItemName'),
  cardItemId: document.getElementById('cardItemId'),
  cardMeta: document.getElementById('cardMeta'),
  fabricateSection: document.getElementById('fabricateSection'),
  ingredientsGrid: document.getElementById('ingredientsGrid'),
  deconstructSection: document.getElementById('deconstructSection'),
  deconstructGrid: document.getElementById('deconstructGrid')
};

// === УТИЛИТЫ ДЛЯ РАБОТЫ С ФАЙЛОВОЙ СИСТЕМОЙ ===
async function getSubDir(dirHandle, pathParts) {
  let curr = dirHandle;
  for (const part of pathParts) {
    try {
      curr = await curr.getDirectoryHandle(part);
    } catch {
      return null;
    }
  }
  return curr;
}

async function getFileIfExists(dirHandle, fileName) {
  try {
    return await dirHandle.getFileHandle(fileName);
  } catch {
    return null;
  }
}

// Индексируем только нужные расширения (.xml, .png, .jpg, .jpeg) внутри пакета
async function indexPackageFiles(dirHandle, prefix) {
  for await (const entry of dirHandle.values()) {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'directory') {
      // Пропускаем заведомо тяжёлые/ненужные папки
      const lower = entry.name.toLowerCase();
      if (lower === 'sounds' || lower === 'music' || lower === 'video' || lower === 'bonus content' || lower === '.autosaves') {
        continue;
      }
      await indexPackageFiles(entry, relPath);
    } else if (entry.kind === 'file') {
      const lowerName = entry.name.toLowerCase();
      if (lowerName.endsWith('.xml') || lowerName.endsWith('.png') || lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) {
        state.fileIndex.set(relPath.toLowerCase(), entry);
      }
    }
  }
}

function resolveFileHandle(rawPath, modRootPrefix) {
  if (!rawPath) return null;
  let clean = rawPath.replace(/\\/g, '/').trim();

  if (clean.toLowerCase().startsWith('%moddir%/')) {
    const sub = clean.slice('%moddir%/'.length);
    clean = modRootPrefix ? `${modRootPrefix}/${sub}` : sub;
  } else if (clean.startsWith('%ModDir%')) {
    const sub = clean.slice('%ModDir%'.length).replace(/^\/+/, '');
    clean = modRootPrefix ? `${modRootPrefix}/${sub}` : sub;
  } else if (clean.toLowerCase().startsWith('content/')) {
    // Ванильные пути всегда от корня игры "game"
    clean = `game/${clean}`;
  } else if (modRootPrefix) {
    clean = `${modRootPrefix}/${clean}`;
  }

  return state.fileIndex.get(clean.toLowerCase()) || null;
}

async function readXmlDocument(fileHandle) {
  const file = await fileHandle.getFile();
  const text = await file.text();
  const parser = new DOMParser();
  return parser.parseFromString(text, 'text/xml');
}

// === ОБНАРУЖЕНИЕ ПАКЕТОВ В STEAMAPPS ===
async function scanSteamapps(steamappsHandle) {
  resetState();
  dom.statsLabel.textContent = 'Сканирование структуры steamapps...';

  const gameDir = await getSubDir(steamappsHandle, ['common', 'Barotrauma']);
  const workshopDir = await getSubDir(steamappsHandle, ['workshop', 'content', '602960']);

  if (!gameDir && !workshopDir) {
    dom.statsLabel.textContent = 'Ошибка: не найдены common/Barotrauma или workshop/content/602960';
    return;
  }

  // 1. Индексируем игру (Vanilla, DLC, LocalMods)
  if (gameDir) {
    dom.statsLabel.textContent = 'Индексация файлов Barotrauma (Vanilla + DLC + LocalMods)...';
    await indexPackageFiles(gameDir, 'game');

    // Ванила
    const vanillaXml = resolveFileHandle('Content/ContentPackages/Vanilla.xml', 'game');
    if (vanillaXml) {
      state.packages.push({
        id: 'vanilla',
        name: 'Vanilla',
        type: 'Vanilla',
        rootPrefix: 'game',
        manifestHandle: vanillaXml
      });
    }

    // DLC
    const dlcDir = await getSubDir(gameDir, ['DLC']);
    if (dlcDir) {
      for await (const entry of dlcDir.values()) {
        if (entry.kind === 'directory') {
          const fl = await getFileIfExists(entry, 'filelist.xml');
          if (fl) {
            state.packages.push({
              id: `dlc_${entry.name}`,
              name: entry.name,
              type: 'DLC',
              rootPrefix: `game/DLC/${entry.name}`,
              manifestHandle: fl
            });
          }
        }
      }
    }

    // LocalMods
    const localModsDir = await getSubDir(gameDir, ['LocalMods']);
    if (localModsDir) {
      for await (const entry of localModsDir.values()) {
        if (entry.kind === 'directory') {
          const fl = await getFileIfExists(entry, 'filelist.xml');
          if (fl) {
            state.packages.push({
              id: `local_${entry.name}`,
              name: entry.name,
              type: 'LocalMod',
              rootPrefix: `game/LocalMods/${entry.name}`,
              manifestHandle: fl
            });
          }
        }
      }
    }
  }

  // 2. Индексируем Workshop (602960)
  if (workshopDir) {
    dom.statsLabel.textContent = 'Индексация модов из Workshop (602960)...';
    for await (const entry of workshopDir.values()) {
      if (entry.kind === 'directory') {
        const fl = await getFileIfExists(entry, 'filelist.xml');
        if (fl) {
          const prefix = `ws/${entry.name}`;
          await indexPackageFiles(entry, prefix);
          state.packages.push({
            id: `ws_${entry.name}`,
            name: `Workshop #${entry.name}`,
            type: 'Workshop',
            rootPrefix: prefix,
            manifestHandle: fl
          });
        }
      }
    }
  }

  await parseAllPackages();
}

async function scanCustomFolder(dirHandle) {
  dom.statsLabel.textContent = `Сканирование папки ${dirHandle.name}...`;
  const prefix = `custom_${Date.now()}`;
  await indexPackageFiles(dirHandle, prefix);

  const fl = await getFileIfExists(dirHandle, 'filelist.xml');
  if (fl) {
    state.packages.push({
      id: prefix,
      name: dirHandle.name,
      type: 'Custom',
      rootPrefix: prefix,
      manifestHandle: fl
    });
  }
  await parseAllPackages();
}

// === ПАРСИНГ МАНИФЕСТОВ, ЛОКАЛИЗАЦИИ И ПРЕДМЕТОВ ===
async function parseAllPackages() {
  dom.statsLabel.textContent = `Парсинг манифестов (${state.packages.length} пакетов)...`;

  for (const pkg of state.packages) {
    const doc = await readXmlDocument(pkg.manifestHandle);
    const root = doc.documentElement;
    if (!root) continue;

    const pkgNameAttr = root.getAttribute('name');
    if (pkgNameAttr) pkg.name = pkgNameAttr;

    // 1. Загружаем локализацию (<Text file="..."/>)
    const textNodes = root.querySelectorAll('Text, text');
    for (const node of textNodes) {
      const fileAttr = node.getAttribute('file');
      if (!fileAttr) continue;
      const lowerAttr = fileAttr.toLowerCase();
      let targetLang = null;
      if (lowerAttr.includes('russian')) targetLang = 'Russian';
      else if (lowerAttr.includes('english')) targetLang = 'English';

      if (targetLang) {
        const handle = resolveFileHandle(fileAttr, pkg.rootPrefix);
        if (handle) await parseLocalizationXml(handle, targetLang);
      }
    }

    // 2. Загружаем предметы (<Item file="..."/>)
    const itemNodes = root.querySelectorAll('Item, item');
    for (const node of itemNodes) {
      const fileAttr = node.getAttribute('file');
      if (!fileAttr) continue;
      const handle = resolveFileHandle(fileAttr, pkg.rootPrefix);
      if (handle) await parseItemsXml(handle, pkg);
    }

    // 3. Дополнения предметов из DLC/модов (<ItemExtensions file="..."/>)
    const extNodes = root.querySelectorAll('ItemExtensions, itemextensions');
    for (const node of extNodes) {
      const fileAttr = node.getAttribute('file');
      if (!fileAttr) continue;
      const handle = resolveFileHandle(fileAttr, pkg.rootPrefix);
      if (handle) await parseItemsXml(handle, pkg, true);
    }
  }

  updatePackageDropdown();
  renderItemList();

  const craftableCount = Array.from(state.items.values()).filter(i => i.fabricate.length > 0 || i.deconstruct.length > 0).length;
  dom.statsLabel.textContent = `Готово: ${craftableCount} предметов с крафтом/разбором (всего ${state.items.size})`;
  dom.searchInput.disabled = false;
}

async function parseLocalizationXml(fileHandle, lang) {
  const doc = await readXmlDocument(fileHandle);
  const root = doc.documentElement;
  if (!root) return;

  for (const child of root.children) {
    const tag = child.tagName.toLowerCase();
    // Поддержка формата <entityname.id>Название</entityname.id>
    if (tag.startsWith('entityname.')) {
      const id = tag.slice('entityname.'.length);
      const val = child.textContent.trim();
      if (val) state.texts[lang].set(id, val);
    }
  }
}

async function parseItemsXml(fileHandle, pkg, isExtension = false) {
  const doc = await readXmlDocument(fileHandle);
  const itemElements = doc.querySelectorAll('Item, item');

  for (const el of itemElements) {
    const identifier = el.getAttribute('identifier');
    if (!identifier) continue;
    const key = identifier.toLowerCase();

    let item = state.items.get(key);
    if (!item) {
      item = {
        identifier,
        key,
        nameFallback: el.getAttribute('name') || identifier,
        pkgId: pkg.id,
        pkgName: pkg.name,
        modRootPrefix: pkg.rootPrefix,
        icon: null,
        fabricate: [],
        deconstruct: []
      };
      state.items.set(key, item);
    } else if (!isExtension) {
      // Переопределение предмета модом
      item.pkgId = pkg.id;
      item.pkgName = pkg.name;
      item.modRootPrefix = pkg.rootPrefix;
      const nameAttr = el.getAttribute('name');
      if (nameAttr) item.nameFallback = nameAttr;
    }

    // Иконка: приоритет у InventoryIcon, запасной вариант — Sprite
    const invIconEl = el.querySelector('InventoryIcon, inventoryicon');
    const spriteEl = el.querySelector('Sprite, sprite');
    const chosenSprite = invIconEl || spriteEl;

    if (chosenSprite) {
      const tex = chosenSprite.getAttribute('texture');
      const rectStr = chosenSprite.getAttribute('sourcerect');
      if (tex && rectStr) {
        const parts = rectStr.split(',').map(n => parseInt(n.trim(), 10));
        if (parts.length === 4 && parts.every(n => !isNaN(n))) {
          item.icon = {
            texturePath: tex,
            modRootPrefix: pkg.rootPrefix,
            rect: { x: parts[0], y: parts[1], w: parts[2], h: parts[3] }
          };
        }
      }
    }

    // Рецепты крафта (<Fabricate>)
    const fabNodes = el.querySelectorAll(':scope > Fabricate, :scope > fabricate');
    for (const fab of fabNodes) {
      const recipe = {
        suitableFabricators: (fab.getAttribute('suitablefabricators') || 'fabricator')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean),
        requiredTime: parseFloat(fab.getAttribute('requiredtime') || '0'),
        amount: parseInt(fab.getAttribute('amount') || '1', 10),
        requiresRecipe: fab.getAttribute('requiresrecipe') === 'true',
        skills: [],
        ingredients: []
      };

      for (const sk of fab.querySelectorAll('RequiredSkill, requiredskill')) {
        recipe.skills.push({
          identifier: sk.getAttribute('identifier') || '',
          level: parseInt(sk.getAttribute('level') || '0', 10)
        });
      }

      for (const req of fab.querySelectorAll('RequiredItem, requireditem')) {
        const reqId = req.getAttribute('identifier') || req.getAttribute('tag') || '';
        const amount = parseInt(req.getAttribute('amount') || '1', 10);
        if (reqId) {
          recipe.ingredients.push({ identifier: reqId, amount });
        }
      }

      item.fabricate.push(recipe);
    }

    // Разбор (<Deconstruct>)
    const decNodes = el.querySelectorAll(':scope > Deconstruct, :scope > deconstruct');
    for (const dec of decNodes) {
      const outputs = [];
      for (const outEl of dec.querySelectorAll('Item, item')) {
        const outId = outEl.getAttribute('identifier');
        const amount = parseInt(outEl.getAttribute('amount') || '1', 10);
        if (outId) outputs.push({ identifier: outId, amount });
      }
      if (outputs.length > 0) {
        item.deconstruct = outputs;
      }
    }
  }
}

// === ЛОКАЛИЗАЦИЯ И ОТРИСОВКА ===
function getLocalizedName(itemKey, fallback) {
  const lang = dom.langSelect.value;
  return (
    state.texts[lang]?.get(itemKey) ||
    state.texts.English?.get(itemKey) ||
    fallback ||
    itemKey
  );
}

function getStationName(stationId) {
  const key = stationId.toLowerCase();
  return getLocalizedName(key, stationId);
}

function getSkillName(skillId) {
  const lang = dom.langSelect.value;
  const mapRu = {
    mechanical: 'Механика',
    electrical: 'Электрика',
    medical: 'Медицина',
    weapons: 'Оружие',
    helm: 'Управление'
  };
  const key = skillId.toLowerCase();
  if (lang === 'Russian' && mapRu[key]) return mapRu[key];
  return skillId.charAt(0).toUpperCase() + skillId.slice(1);
}

async function createSpriteCanvas(iconData, maxBoxSize) {
  if (!iconData) return null;
  const handle = resolveFileHandle(iconData.texturePath, iconData.modRootPrefix);
  if (!handle) return null;

  let bitmap = state.bitmapCache.get(handle);
  if (!bitmap) {
    try {
      const file = await handle.getFile();
      bitmap = await createImageBitmap(file);
      state.bitmapCache.set(handle, bitmap);
    } catch {
      return null;
    }
  }

  const { x, y, w, h } = iconData.rect;
  if (w <= 0 || h <= 0) return null;

  const scale = Math.min(maxBoxSize / w, maxBoxSize / h);
  const drawW = Math.max(1, Math.round(w * scale));
  const drawH = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = drawW;
  canvas.height = drawH;
  canvas.className = 'sprite-canvas';

  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, x, y, w, h, 0, 0, drawW, drawH);
  return canvas;
}

function updatePackageDropdown() {
  dom.pkgFilter.innerHTML = '<option value="ALL">Все источники (Ванила + DLC + Моды)</option>';
  for (const pkg of state.packages) {
    const opt = document.createElement('option');
    opt.value = pkg.id;
    opt.textContent = `[${pkg.type}] ${pkg.name}`;
    dom.pkgFilter.appendChild(opt);
  }
}

function renderItemList() {
  const query = dom.searchInput.value.trim().toLowerCase();
  const pkgFilter = dom.pkgFilter.value;

  const filtered = [];
  for (const item of state.items.values()) {
    if (item.fabricate.length === 0 && item.deconstruct.length === 0) continue;
    if (pkgFilter !== 'ALL' && item.pkgId !== pkgFilter) continue;

    const locName = getLocalizedName(item.key, item.nameFallback);
    if (query && !locName.toLowerCase().includes(query) && !item.key.includes(query)) {
      continue;
    }
    filtered.push({ item, locName });
  }

  filtered.sort((a, b) => a.locName.localeCompare(b.locName));

  dom.itemList.innerHTML = '';
  const fragment = document.createDocumentFragment();

  // Ограничиваем рендер списка до 300 элементов за раз для мгновенного отклика UI
  for (const { item, locName } of filtered.slice(0, 300)) {
    const row = document.createElement('div');
    row.className = `item-row ${state.selectedItemId === item.key ? 'active' : ''}`;
    row.innerHTML = `
      <div class="item-row-left">
        <div class="item-row-title">${escapeHtml(locName)}</div>
        <div class="item-row-sub">${escapeHtml(item.identifier)}</div>
      </div>
      <span class="item-row-pkg">${escapeHtml(item.pkgName)}</span>
    `;
    row.addEventListener('click', () => {
      state.selectedItemId = item.key;
      state.selectedRecipeIdx = 0;
      renderItemList();
      renderCraftCard();
    });
    fragment.appendChild(row);
  }

  dom.itemList.appendChild(fragment);
}

async function renderCraftCard() {
  if (!state.selectedItemId) return;
  const item = state.items.get(state.selectedItemId);
  if (!item) return;

  dom.emptyState.classList.add('hidden');
  dom.cardWrapper.classList.remove('hidden');
  dom.btnExport.disabled = false;

  // Вкладки рецептов, если у предмета несколько вариантов крафта
  dom.recipeTabs.innerHTML = '';
  if (item.fabricate.length > 1) {
    item.fabricate.forEach((rec, idx) => {
      const btn = document.createElement('button');
      btn.className = `recipe-tab ${state.selectedRecipeIdx === idx ? 'active' : ''}`;
      const stName = getStationName(rec.suitableFabricators[0] || 'fabricator');
      btn.textContent = `Рецепт #${idx + 1} (${stName})`;
      btn.addEventListener('click', () => {
        state.selectedRecipeIdx = idx;
        renderCraftCard();
      });
      dom.recipeTabs.appendChild(btn);
    });
  }

  const recipe = item.fabricate[state.selectedRecipeIdx] || null;
  const locName = getLocalizedName(item.key, item.nameFallback);

  dom.cardPkgTag.textContent = item.pkgName;
  dom.cardItemName.textContent = locName;
  dom.cardItemId.textContent = item.identifier;

  // Иконка результата
  dom.resultIconBox.querySelectorAll('canvas').forEach(c => c.remove());
  const resultCanvas = await createSpriteCanvas(item.icon, 64);
  if (resultCanvas) {
    dom.resultIconBox.prepend(resultCanvas);
  }

  if (recipe && recipe.amount > 1) {
    dom.resultAmount.textContent = `x${recipe.amount}`;
    dom.resultAmount.classList.remove('hidden');
  } else {
    dom.resultAmount.classList.add('hidden');
  }

  // Мета-данные (станция, навык, время)
  dom.cardMeta.innerHTML = '';
  if (recipe) {
    const stations = recipe.suitableFabricators.map(getStationName).join(' / ');
    dom.cardMeta.appendChild(createMetaPill('Станция:', stations, 'station'));

    if (recipe.requiredTime > 0) {
      dom.cardMeta.appendChild(createMetaPill('Время:', `${recipe.requiredTime} сек`, ''));
    }

    for (const sk of recipe.skills) {
      dom.cardMeta.appendChild(createMetaPill(`${getSkillName(sk.identifier)}:`, `${sk.level}`, 'skill'));
    }

    if (recipe.requiresRecipe) {
      dom.cardMeta.appendChild(createMetaPill('Требуется:', 'Чертёж', 'skill'));
    }
  }

  // Ингредиенты
  if (recipe && recipe.ingredients.length > 0) {
    dom.fabricateSection.classList.remove('hidden');
    dom.ingredientsGrid.innerHTML = '';
    for (const ing of recipe.ingredients) {
      const slot = await createIngredientSlot(ing.identifier, ing.amount);
      dom.ingredientsGrid.appendChild(slot);
    }
  } else {
    dom.fabricateSection.classList.add('hidden');
  }

  // Разбор (Deconstruct)
  if (item.deconstruct && item.deconstruct.length > 0) {
    dom.deconstructSection.classList.remove('hidden');
    dom.deconstructGrid.innerHTML = '';
    for (const out of item.deconstruct) {
      const slot = await createIngredientSlot(out.identifier, out.amount);
      dom.deconstructGrid.appendChild(slot);
    }
  } else {
    dom.deconstructSection.classList.add('hidden');
  }
}

async function createIngredientSlot(rawId, amount) {
  const key = rawId.toLowerCase();
  const targetItem = state.items.get(key);
  const name = targetItem ? getLocalizedName(key, targetItem.nameFallback) : rawId;

  const slot = document.createElement('div');
  slot.className = 'ing-slot';

  const iconWrap = document.createElement('div');
  iconWrap.className = 'ing-icon-wrap';
  if (targetItem && targetItem.icon) {
    const canvas = await createSpriteCanvas(targetItem.icon, 36);
    if (canvas) iconWrap.appendChild(canvas);
  }

  const info = document.createElement('div');
  info.className = 'ing-info';
  info.innerHTML = `
    <div class="ing-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
    <div class="ing-count">× ${amount}</div>
  `;

  slot.appendChild(iconWrap);
  slot.appendChild(info);
  return slot;
}

function createMetaPill(label, value, valueClass) {
  const pill = document.createElement('div');
  pill.className = 'meta-pill';
  pill.innerHTML = `
    <span class="meta-label">${escapeHtml(label)}</span>
    <span class="meta-val ${valueClass}">${escapeHtml(value)}</span>
  `;
  return pill;
}

function resetState() {
  state.fileIndex.clear();
  state.packages = [];
  state.items.clear();
  state.texts.Russian.clear();
  state.texts.English.clear();
  state.bitmapCache.clear();
  state.selectedItemId = null;
  state.selectedRecipeIdx = 0;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// === СОБЫТИЯ (с поддержкой Program Files через webkitdirectory) ===
function pickDirectoryFallback() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    input.multiple = true;
    input.onchange = () => resolve(Array.from(input.files || []));
    input.click();
  });
}

async function indexFromFileList(files) {
  resetState();
  dom.statsLabel.textContent = 'Индексация выбранных файлов...';

  const manifestEntries = [];

  for (const file of files) {
    const rel = file.webkitRelativePath.replace(/\\/g, '/');
    const lowerRel = rel.toLowerCase();
    const parts = rel.split('/');

    // Фильтруем только нужные расширения
    const isWantedExt =
      lowerRel.endsWith('.xml') ||
      lowerRel.endsWith('.png') ||
      lowerRel.endsWith('.jpg') ||
      lowerRel.endsWith('.jpeg');

    if (!isWantedExt) continue;

    // Определяем виртуальный префикс (game/... или ws/<id>/...)
    const commonIdx = parts.findIndex(p => p.toLowerCase() === 'barotrauma');
    const wsIdx = parts.findIndex(p => p === '602960');

    let virtualPath = null;
    if (commonIdx !== -1) {
      virtualPath = 'game/' + parts.slice(commonIdx + 1).join('/');
    } else if (wsIdx !== -1 && parts.length > wsIdx + 2) {
      const modId = parts[wsIdx + 1];
      virtualPath = `ws/${modId}/` + parts.slice(wsIdx + 2).join('/');
    } else {
      virtualPath = 'custom/' + parts.slice(1).join('/');
    }

    // Оборачиваем File в совместимый с FileSystemFileHandle интерфейс
    const pseudoHandle = { getFile: async () => file };
    state.fileIndex.set(virtualPath.toLowerCase(), pseudoHandle);

    const fileNameLower = parts[parts.length - 1].toLowerCase();
    if (fileNameLower === 'vanilla.xml' && lowerRel.includes('contentpackages/vanilla.xml')) {
      manifestEntries.push({ id: 'vanilla', name: 'Vanilla', type: 'Vanilla', rootPrefix: 'game', manifestHandle: pseudoHandle });
    } else if (fileNameLower === 'filelist.xml') {
      const vParts = virtualPath.split('/');
      // Берем только корневые filelist.xml пакетов (DLC/*, LocalMods/*, ws/<id>, custom)
      if (vParts[0] === 'game' && (vParts[1]?.toLowerCase() === 'dlc' || vParts[1]?.toLowerCase() === 'localmods') && vParts.length === 4) {
        manifestEntries.push({ id: `${vParts[1]}_${vParts[2]}`, name: vParts[2], type: vParts[1], rootPrefix: vParts.slice(0, 3).join('/'), manifestHandle: pseudoHandle });
      } else if (vParts[0] === 'ws' && vParts.length === 3) {
        manifestEntries.push({ id: `ws_${vParts[1]}`, name: `Workshop #${vParts[1]}`, type: 'Workshop', rootPrefix: vParts.slice(0, 2).join('/'), manifestHandle: pseudoHandle });
      } else if (vParts[0] === 'custom' && vParts.length === 2) {
        manifestEntries.push({ id: 'custom', name: parts[0], type: 'Custom', rootPrefix: 'custom', manifestHandle: pseudoHandle });
      }
    }
  }

  state.packages = manifestEntries;
  await parseAllPackages();
}

dom.btnPickSteamapps.addEventListener('click', async () => {
  const files = await pickDirectoryFallback();
  if (files.length > 0) await indexFromFileList(files);
});

dom.btnPickCustom.addEventListener('click', async () => {
  const files = await pickDirectoryFallback();
  if (files.length > 0) await indexFromFileList(files);
});
