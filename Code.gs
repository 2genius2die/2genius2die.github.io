// ============================================================
// КОНСТАНТЫ
// ============================================================
const SHEET_TZ = 'База ТЗ';
const SHEET_PRICE = 'Справочник_Малярка';
const SHEET_WORKS = 'Журнал_Малярка';
const SHEET_USERS = 'Пользователи';
const SHEET_ARCHIVE = 'Архив_Малярка';

const ROLE_HAND = 'Маляр/ручная';
const ROLE_CAMERA = 'Маляр/камера';
const ROLE_PACKER = 'Упаковщик';
const BRIGADIER_LIKE_ROLES = ['Мастер цеха','Старший мастер цеха','Начальник производства','Коммерческий директор', 'Администратор'];

const MP_PROFILES = ['Рейка', 'Раскладка', 'Плинтус', 'Уголок', 'Наличник'];

const OP_SHLIF = 'ШЛИФ';
const OP_PV = 'ПВ';
const OP_PV_RAZNO = 'ПВ разноширокая';
const OP_MEZH = 'МЕЖСЛОЙКА';
const OP_GOS_MALYAR = 'ГОС МАЛЯР';
const OP_GOS_FREZ = 'ГОС (фрез.) МАЛЯР';
const OP_FREZ = 'ФРЕЗЕРОВАННАЯ';
const OP_GRUNT_CAMERA = 'ГРУНТ ЛС камера';
const OP_GOS_CAMERA = 'ГОС камера';
const OP_SLOY2_CAMERA = 'камера 2 слой';
const OP_HELPER = 'Помощник маляра';
const OP_PACK = 'упаковка';
const OP_PACK_MACHINE = 'упаковка станок';

// ============================================================
// ОБРАЗЦЫ (отдельная таблица)
// ============================================================
const SAMPLE_SPREADSHEET_ID = '1YTaQfgrbkSZF_g8mYL8MB-cGMJ2PyGBjrPKnBdsVCso';       // ← ID таблицы образцов
const SHEET_SAMPLES = 'ТЗ Отделка v2.0';         // имя листа
const SAMPLE_CACHE_PREFIX = 'samples_v1_';
const SAMPLE_CACHE_META = 'samples_v1_meta';
const SAMPLE_CHUNK_SIZE = 200;  // объектов на чанк (объекты крупные, 200 безопасно)
const SAMPLE_CACHE_TTL = 6 * 60 * 60;
const SAMPLE_MAX_ROWS = 250;   // сколько первых строк читать из таблицы образцов

const SESSION_DURATION_MS = 365 * 24 * 60 * 60 * 1000;
const LOCK_TIMEOUT_MS = 15000;

// ============================================================
// КЭШИРОВАНИЕ (CacheService)
// ============================================================
const CACHE_TTL_BEFORE_NOON = 600;    // 10 минут (до 12:00)
const CACHE_TTL_AFTER_NOON = 21600;   // 6 часов (после 12:00, максимум CacheService)
const CACHE_CHUNK_SIZE = 500;         // записей на один ключ (обход лимита 100 КБ)

/**
 * TTL кэша: до 12:00 — короткий (правки подхватываются быстро),
 * после 12:00 — длинный (данные стабильны).
 */
function getCacheTtlSeconds() {
  const h = new Date().getHours();
  if (h >= 9 && h < 12) return CACHE_TTL_BEFORE_NOON;
  return CACHE_TTL_AFTER_NOON;
}

/**
 * Полный сброс кэша (индекс ТЗ + справочник).
 * Запускать вручную из редактора Apps Script при необходимости.
 */
function clearCaches() {
  const cache = CacheService.getScriptCache();
  const meta = cache.get('tz_index_v1_meta');
  const keysToRemove = ['tz_index_v1_meta', 'price_cache_v1'];
  if (meta) {
    try {
      const m = JSON.parse(meta);
      for (let i = 0; i < (m.chunks || 0); i++) {
        keysToRemove.push('tz_index_v1_' + i);
      }
    } catch (e) { /* ignore */ }
  }
  // На всякий случай — до 50 возможных чанков
  for (let i = 0; i < 50; i++) keysToRemove.push('tz_index_v1_' + i);
  cache.removeAll([...new Set(keysToRemove)]);
  Logger.log('clearCaches: удалено ' + keysToRemove.length + ' ключей');
}

/**
 * Сброс + немедленная пересборка кэша.
 * Вызывается триггерами в 12:00 и 18:00, чтобы первый пользователь
 * после дедлайна получил уже тёплый кэш.
 */
function refreshCaches() {
  clearCaches();
  // Локальные переменные выполнения — сбросить
  __tzIndex = null;
  __priceCache = null;
  __tzRowsCache = null;
  // Пересобрать (запишет в CacheService)
  const idx = getTZIndex();
  const price = getPriceData();
  Logger.log('refreshCaches: ТЗ ' + idx.size + ' записей, тарифов ' + price.length + ' — ' + new Date());
}
// ============================================================
// ВЕБ-ПРИЛОЖЕНИЕ
// ============================================================
function doGet(e) {
  try {
    return HtmlService.createTemplateFromFile('Index')
      .evaluate()
      .setTitle('Зарплата')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setFaviconUrl('https://drive.google.com/uc?id=1GL7v-OOMqLcbzTOVBXn-Z3t9GR1PQ202&export=download&format=png')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  } catch (err) {
    return HtmlService.createHtmlOutput(
      '<div style="font-family:sans-serif;max-width:600px;margin:40px auto;padding:20px;' +
      'border:2px solid #c5221f;border-radius:8px;background:#fce8e6;color:#222">' +
      '<h2 style="color:#c5221f;margin-top:0">Ошибка запуска</h2>' +
      '<p><b>Сообщение:</b> ' + String(err.message || err).replace(/</g, '&lt;') + '</p>' +
      '</div>'
    );
  }
}

function isBrigadierRole(role) {
  const r = String(role || '').trim();
  return BRIGADIER_LIKE_ROLES.includes(r);
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ============================================================
// АВТОРИЗАЦИЯ
// ============================================================
function hashPassword(password, salt) {
  const pepper = PropertiesService.getScriptProperties().getProperty('PEPPER') || 'default-pepper';
  const raw = password + salt + pepper;
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw);
  return digest.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
}

function generateSalt() {
  return Utilities.getUuid().replace(/-/g, '');
}

function hasAccess(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  if (!s) return false;
  return ['true', '1', 'да', 'yes', 'y', 'истина'].includes(s);
}

function findUserByLogin(login) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_USERS);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 10).getValues();
  for (let i = 0; i < data.length; i++) {
    const [userLogin, name, salt, hash, created, lastLogin, role, , , access] = data[i];
    if (String(userLogin).trim().toLowerCase() === String(login).trim().toLowerCase()) {
      return { row: i + 2, login: userLogin, name, salt, hash, role: String(role || '').trim(), access: hasAccess(access) };
    }
  }
  return null;
}

function getUserByToken(token) {
  if (!token) return null;

  // Кэш на 5 минут — токен меняется редко
  const cache = CacheService.getScriptCache();
  const cached = cache.get('user_' + token);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_USERS);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 10).getValues();
  for (const row of data) {
    const [login, name, salt, hash, created, lastLogin, role, savedToken, expiry, access] = row;
    if (savedToken === token && Number(expiry) > Date.now()) {
      if (!hasAccess(access)) return null;
      const user = { login, name, role: String(role || '').trim() };
      try { cache.put('user_' + token, JSON.stringify(user), 300); } catch (e) {}
      return user;
    }
  }
  return null;
}

function attemptLogin(login, password) {
  if (!login || !password) return { success: false, error: 'Введите логин и пароль' };
  const user = findUserByLogin(login);
  if (!user) return { success: false, error: 'Пользователь не найден' };
  if (!user.salt || !user.hash) return { success: false, error: 'Пароль не установлен' };
  if (!user.access) return { success: false, error: 'Доступ к приложению запрещён. Обратитесь к администратору.' };

  const computed = hashPassword(password, user.salt);
  if (computed !== user.hash) return { success: false, error: 'Неверный пароль' };

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_USERS);
  sheet.getRange(user.row, 6).setValue(new Date());
  const token = Utilities.getUuid();
  const expiry = Date.now() + SESSION_DURATION_MS;
  sheet.getRange(user.row, 8, 1, 2).setValues([[token, String(expiry)]]);
  return { success: true, token: token, user: { name: user.name, login: user.login, role: user.role } };
}

function registerUser(login, name, password) {
  if (!login || !name || !password) return { success: false, error: 'Заполните все поля' };
  if (password.length < 6) return { success: false, error: 'Пароль минимум 6 символов' };

  const nameNorm = String(name).trim().toLowerCase();
  if (!nameNorm) return { success: false, error: 'Укажите Фамилия И.О.' };

  const priceSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PRICE);
  if (!priceSheet || priceSheet.getLastRow() < 2) {
    return { success: false, error: 'Справочник сотрудников пуст. Обратитесь к администратору.' };
  }
  const paintersRaw = priceSheet.getRange(2, 1, priceSheet.getLastRow() - 1, 1).getValues()
    .map(r => String(r[0] || '').trim())
    .filter(Boolean);
  const paintersNorm = paintersRaw.map(p => p.toLowerCase());

  const idx = paintersNorm.indexOf(nameNorm);
  if (idx === -1) {
    return { success: false, error: 'Такого сотрудника нет в списке. Проверьте написание «Фамилия И.О.» или обратитесь к администратору.' };
  }
  const canonicalName = paintersRaw[idx];

  const lock = LockService.getScriptLock();
  try { lock.tryLock(LOCK_TIMEOUT_MS); } catch (e) { return { success: false, error: 'Сервер занят' }; }
  try {
    if (findUserByLogin(login)) return { success: false, error: 'Логин занят' };
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_USERS);
    const salt = generateSalt();
    const hash = hashPassword(password, salt);
    const now = new Date();
    const token = Utilities.getUuid();
    const expiry = Date.now() + SESSION_DURATION_MS;
    sheet.appendRow([login, canonicalName, salt, hash, now, now, '', token, String(expiry), false]);
    return {
      success: false,
      error: 'Регистрация принята. Доступ будет открыт после подтверждения администратором.'
    };
  } finally {
    lock.releaseLock();
  }
}

function logout(token) {
  if (!token) return { success: true };
  CacheService.getScriptCache().remove('user_' + token);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_USERS);
  if (!sheet || sheet.getLastRow() < 2) return { success: true };
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 10).getValues();
  for (let i = 0; i < data.length; i++) {
    if (data[i][7] === token) {
      sheet.getRange(i + 2, 8, 1, 2).setValues([['', '']]);
      break;
    }
  }
  return { success: true };
}

// ============================================================
// ДАННЫЕ ДЛЯ ФОРМЫ
// ============================================================
function getFormData(token) {
  const user = getUserByToken(token);
  if (!user) return { error: 'Сессия истекла' };

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PRICE);
  let allPainters = [];
  if (sheet && sheet.getLastRow() >= 2) {
    const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 11).getValues();
    allPainters = [...new Set(
      data
        .filter(row => !hasAccess(row[10]))
        .map(row => String(row[0] || '').trim())
        .filter(Boolean)
    )].sort();
  }

  return {
    allPainters,
    isBrigadier: isBrigadierRole(user.role),
    currentUserName: user.name,
    currentUserRole: user.role
  };
}

// ============================================================
// ЧТЕНИЕ ТЗ И ПРАЙСА
// ============================================================
function getTZSheet() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_TZ);
}

function getPriceSheet() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PRICE);
}

function normalizeOrderNum(str) {
  let s = String(str).trim().replace(/\s+/g, '');
  if (!s) return s;
  if (s.includes(',')) return s;
  const firstDot = s.indexOf('.');
  if (firstDot === -1) return s;
  return s.slice(0, firstDot) + ',' + s.slice(firstDot + 1);
}

let __tzIndex = null;
let __priceCache = null;
let __tzRowsCache = null;

function preloadTZRows(keys) {
  __tzRowsCache = new Map();
  if (!keys || keys.length === 0) return __tzRowsCache;

  const sheet = getTZSheet();
  if (!sheet || sheet.getLastRow() < 2) return __tzRowsCache;

  const idx = getTZIndex();

  const found = [];
  const uniqueKeys = [...new Set(keys)];
  for (const k of uniqueKeys) {
    const r = idx.get(k);
    if (r) found.push({ key: k, row: r });
  }
  if (found.length === 0) return __tzRowsCache;

  found.sort((a, b) => a.row - b.row);
  const minRow = found[0].row;
  const maxRow = found[found.length - 1].row;
  const span = maxRow - minRow + 1;

  if (span <= 2000) {
    const block = sheet.getRange(minRow, 1, span, 24).getValues();
    for (const p of found) {
      __tzRowsCache.set(p.key, block[p.row - minRow]);
    }
  } else {
    for (const p of found) {
      const row = sheet.getRange(p.row, 1, 1, 24).getValues()[0];
      __tzRowsCache.set(p.key, row);
    }
  }
  return __tzRowsCache;
}

function getTZIndex() {
  if (__tzIndex) return __tzIndex;

  const cache = CacheService.getScriptCache();

  // --- Попытка прочитать из кэша ---
  const metaRaw = cache.get('tz_index_v1_meta');
  if (metaRaw) {
    try {
      const meta = JSON.parse(metaRaw);
      const allPairs = [];
      for (let i = 0; i < meta.chunks; i++) {
        const chunkRaw = cache.get('tz_index_v1_' + i);
        if (!chunkRaw) throw new Error('chunk ' + i + ' missing');
        const chunk = JSON.parse(chunkRaw);
        for (const pair of chunk) allPairs.push(pair);
      }
      if (allPairs.length === meta.total) {
        __tzIndex = new Map(allPairs);
        return __tzIndex;
      }
      Logger.log('getTZIndex: размер кэша не совпал (' + allPairs.length + ' vs ' + meta.total + '), пересобираем');
    } catch (e) {
      Logger.log('getTZIndex: ошибка чтения кэша — ' + e.message + ', пересобираем');
    }
  }

  // --- Построение индекса ---
  __tzIndex = new Map();
  const sheet = getTZSheet();
  if (!sheet) return __tzIndex;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return __tzIndex;

  const data = sheet.getRange(2, 1, lastRow - 1, 4).getValues();
  for (let i = 0; i < data.length; i++) {
    const [a, b, c, d] = data[i];
    let k = String(a || '').trim();
    if (k) {
      const us = k.lastIndexOf('_');
      if (us > 0) {
        k = normalizeOrderNum(k.slice(0, us)) + '_' + String(k.slice(us + 1)).trim();
      }
    } else {
      const order = normalizeOrderNum(c);
      const pos = String(d || '').trim();
      if (order && pos) k = order + '_' + pos;
    }
    if (k && !__tzIndex.has(k)) __tzIndex.set(k, i + 2);
  }

  // --- Запись в кэш чанками ---
  try {
    const pairs = [...__tzIndex];
    const chunks = Math.ceil(pairs.length / CACHE_CHUNK_SIZE) || 1;
    const ttl = getCacheTtlSeconds();
    const toPut = {};

    for (let i = 0; i < chunks; i++) {
      const slice = pairs.slice(i * CACHE_CHUNK_SIZE, (i + 1) * CACHE_CHUNK_SIZE);
      toPut['tz_index_v1_' + i] = JSON.stringify(slice);
    }
    toPut['tz_index_v1_meta'] = JSON.stringify({ chunks: chunks, total: pairs.length });

    // putAll — быстрее, чем put в цикле
    cache.putAll(toPut, ttl);
    Logger.log('getTZIndex: закэшировано ' + pairs.length + ' записей в ' + chunks + ' чанков, TTL ' + ttl + 'с');
  } catch (e) {
    Logger.log('getTZIndex: не удалось закэшировать — ' + e.message);
  }

  return __tzIndex;
}

function getPriceData() {
  if (__priceCache) return __priceCache;

  const cache = CacheService.getScriptCache();
  const cached = cache.get('price_cache_v1');
  if (cached) {
    try {
      __priceCache = JSON.parse(cached);
      return __priceCache;
    } catch (e) {
      Logger.log('getPriceData: ошибка чтения кэша — ' + e.message);
    }
  }

  const sheet = getPriceSheet();
  __priceCache = [];
  if (!sheet) return __priceCache;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return __priceCache;
  __priceCache = sheet.getRange(2, 4, lastRow - 1, 5).getValues();

  try {
    cache.put('price_cache_v1', JSON.stringify(__priceCache), getCacheTtlSeconds());
  } catch (e) {
    Logger.log('getPriceData: не удалось закэшировать — ' + e.message);
  }

  return __priceCache;
}

function buildTZResult(row) {
  let profileCode = normSpace(row[23]);
  if (!profileCode || profileCode === 'Другое' || profileCode === 'Рейка/Плинтус/Наличник/Угол') {
    profileCode = normSpace(row[22]);
  }
  if (!profileCode || profileCode === 'Другое' || profileCode === 'Рейка/Плинтус/Наличник/Угол') {
    profileCode = detectProfileFromDesc(row[4]);
  }
  const gosInTZ = normSpace(row[21]).toLowerCase();

  return {
    success: true,
    order: normalizeOrderNum(row[2]),
    position: normSpace(row[3]),
    profileCode: profileCode,
    profileDesc: normSpace(row[4]),
    lkmType: normSpace(row[14]),
    lkmMaterial: normSpace(row[15]),
    sideCount: normSpace(row[10]),
    surface: normSpace(row[17]),
    mp: parseFloat(row[11]) || 0,
    m2: parseFloat(row[13]) || 0,
    qty: parseFloat(row[9]) || 0,
    m2PerUnit: parseFloat(row[12]) || 0,
    gosAllowed: gosInTZ === 'да'
  };
}

/**
 * Возвращает все позиции заказа из «База ТЗ» (только активные строки).
 * Возвращает { positions: [{ order, position }] } или { error }.
 */
function getAllPositionsForOrder(orderNum) {
  const norm = normalizeOrderNum(orderNum);
  if (!norm) return { error: 'Не указан номер заказа' };

  const sheet = getTZSheet();
  if (!sheet) return { error: 'Лист "База ТЗ" не найден' };
  if (sheet.getLastRow() < 2) return { error: 'ТЗ пуст' };

  const idx = getTZIndex();
  const result = [];

  // Проходим по индексу (ключи вида "заказ_позиция")
  for (const [key, rowIndex] of idx) {
    const us = key.lastIndexOf('_');
    if (us <= 0) continue;
    const keyOrder = key.slice(0, us);
    const keyPos = key.slice(us + 1);
    if (keyOrder !== norm) continue;
    result.push({ order: norm, position: keyPos, rowIndex: rowIndex });
  }

  if (result.length === 0) {
    return { error: `Заказ "${orderNum}" не найден в ТЗ (или у него нет позиций)` };
  }

  // Сортируем по позиции (численно, если возможно)
  result.sort((a, b) => {
    const na = parseFloat(a.position), nb = parseFloat(b.position);
    if (isFinite(na) && isFinite(nb)) return na - nb;
    return String(a.position).localeCompare(String(b.position), 'ru');
  });

  return { positions: result };
} 

function getTZPosition(orderNum, position) {
  const key = normalizeOrderNum(orderNum) + '_' + String(position).trim();

  if (__tzRowsCache && __tzRowsCache.has(key)) {
    return buildTZResult(__tzRowsCache.get(key));
  } else {
    Logger.log('getTZPosition: ПРОМАХ кэша для ' + key);  // ← добавить
  }

  const sheet = getTZSheet();
  if (!sheet) return { error: 'Лист "База ТЗ" не найден' };
  if (sheet.getLastRow() < 2) return { error: 'ТЗ пуст' };

  const idx = getTZIndex();
  const rowIndex = idx.get(key);

  if (!rowIndex) {
    const sample = [...idx.keys()].slice(0, 5).join(', ');
    return { error: `Заказ "${orderNum}", позиция "${position}" не найдены в ТЗ. Примеры ключей: ${sample || '—'}` };
  }

  const row = sheet.getRange(rowIndex, 1, 1, 25).getValues()[0];
  __tzRowsCache = __tzRowsCache || new Map();
  __tzRowsCache.set(key, row);
  return buildTZResult(row);
}

function detectProfileFromDesc(desc) {
  const d = String(desc).toLowerCase();
  if (d.includes('вагонка')) return 'Вагонка';
  if (d.includes('имитация бруса') || d.includes('карельский профиль')) return 'Имитация КП';
  if (d.includes('террасная доска') || d.includes('вельвет') || d.includes('палуба')) return 'Террасная доска';
  if (d.includes('брусок')) return 'БРУСОК';
  if (d.includes('брус клееный')) return 'БРУС (клееный / LVL)';
  if (d.includes('рейка')) return 'Рейка';
  if (d.includes('плинтус')) return 'Плинтус';
  if (d.includes('наличник')) return 'Наличник';
  if (d.includes('уголок')) return 'Уголок';
  if (d.includes('раскладка')) return 'Раскладка';
  if (d.includes('utv') || d.includes('фасадная стеновая')) return 'UTV';
  if (d.includes('планкен')) return 'Планкен скошенный';
  if (d.includes('uys')) return 'UYS';
  if (d.includes('uyw')) return 'UYW';
  if (d.includes('uts')) return 'UTS';
  if (d.includes('скандинавская')) {
    if (d.includes('1/2')) return 'UYS 1/2';
    if (d.includes('1/3')) return 'UYS 1/3';
    if (d.includes('3/1')) return 'UYS 3/1';
    return 'UYS';
  }
  if (d.includes('км1r')) return 'Доска КМ1R';
  if (d.includes('км2r')) return 'Доска КМ2R';
  if (d.includes('км4r')) return 'Доска КМ4R';
  if (d.includes('доска км')) return 'Доска КМ';
  return '';
}

function normalizeLkmType(str) {
  const s = String(str).toLowerCase().trim();
  if (s.includes('укрыв')) return 'укрывная';
  if (s.includes('лессир')) return 'лессирующая';
  if (s.includes('масло')) return 'масло';
  return s;
}

function normalizeSurface(str) {
  const s = String(str).toLowerCase().trim();
  if (s.includes('шлиф')) return 'ШЛИФ';
  if (s.includes('ворс')) return 'ПВ';
  if (s === '-' || s === '') return '';
  return s.toUpperCase();
}

function isMPProfile(profile) {
  return MP_PROFILES.some(p => String(profile).toLowerCase().includes(p.toLowerCase()));
}

function isRaznoshirokaya(profileDesc) {
  const d = String(profileDesc).toLowerCase();
  return d.includes('1/2') || d.includes('1/3') || d.includes('3/1');
}

function getRate(profile, lkmType, sideCount, operation) {
  const data = getPriceData();
  if (!data || data.length === 0) return 0;

  let profileNorm = normSpace(profile);
  if (['UYS','UYW','UTS','UYS 1/2','UYS 1/3','UYS 3/1'].includes(profileNorm)) profileNorm = 'UYS/UYW/UTS';
  else if (profileNorm.startsWith('Доска КМ')) profileNorm = 'Доска КМ';
  else if (['Рейка','Плинтус','Наличник','Уголок','Раскладка'].includes(profileNorm)) profileNorm = 'Рейка/Плинтус/Наличник/Угол';

  const lkmNorm = normSpace(normalizeLkmType(lkmType));
  const sideNorm = normSpace(sideCount);
  const opNorm = normSpace(operation).toUpperCase();

  

  for (const row of data) {
    const [p, l, s, op, rate] = row;
    if (normSpace(p) !== profileNorm) continue;
    if (normSpace(normalizeLkmType(l)) !== lkmNorm) continue;
    if (normSpace(s) !== sideNorm) continue;
    if (normSpace(op).toUpperCase() !== opNorm) continue;
    Logger.log('getRate НАЙДЕНО: ' + JSON.stringify(row));
    return parseFloat(rate) || 0;
  }

  
  for (const row of data) {
    if (normSpace(row[0]) === profileNorm) {
      Logger.log('  p=[' + normSpace(row[0]) + '] l=[' + normSpace(normalizeLkmType(row[1])) + '] s=[' + normSpace(row[2]) + '] op=[' + normSpace(row[3]).toUpperCase() + '] rate=' + row[4]);
    }
  }
  return 0;
}
function findLayerRate(profile, lkmType, side, surface, profileDesc) {
  const s = normalizeSurface(surface);
  let primaryOp = '';
  if (s === 'ШЛИФ') primaryOp = OP_SHLIF;
  else if (s === 'ПВ') primaryOp = isRaznoshirokaya(profileDesc) ? OP_PV_RAZNO : OP_PV;
  else primaryOp = OP_FREZ;

  let rate = getRate(profile, lkmType, side, primaryOp);
  if (rate > 0) return { rate, op: primaryOp };

  for (const alt of [OP_SHLIF, OP_PV, OP_FREZ]) {
    if (alt === primaryOp) continue;
    rate = getRate(profile, lkmType, side, alt);
    if (rate > 0) return { rate, op: alt };
  }
  return { rate: 0, op: primaryOp };
}

// ============================================================
// РАСЧЁТ (предпросмотр)
// ============================================================
function calculate(token, data) {
  try {
    const user = getUserByToken(token);
    if (!user) return { error: 'Сессия истекла' };

    // Разворачиваем «весь заказ» в конкретные позиции
    const expanded = expandFullOrders(data.positions || []);
    if (expanded.error) return { error: expanded.error };
    const positions = expanded.positions;

    const keys = positions.map(p => normalizeOrderNum(p.order) + '_' + String(p.position).trim());
    preloadTZRows(keys);

    const dataForCalc = Object.assign({}, data, { positions: positions });

    if (data.role === ROLE_HAND) return calculateHand(dataForCalc);
    if (data.role === ROLE_CAMERA) return calculateCamera(dataForCalc);
    if (data.role === ROLE_PACKER) return calculatePack(dataForCalc);
    return { error: 'Неизвестная роль: ' + data.role };
  } catch (err) {
    Logger.log('calculate ERROR: ' + err.message + ' | ' + err.stack);
    return { error: 'Ошибка расчёта: ' + err.message };
  }
}

function normSpace(s) {
  return String(s == null ? '' : s)
    .replace(/[\u00A0\u2007\u202F]/g, ' ')  // неразрывные → обычный
    .replace(/\s+/g, ' ')                     // схлопнуть
    .trim();
}

function calcLineData(tz, operation, qtyOverride) {
  const qty = qtyOverride !== undefined ? qtyOverride : (parseFloat(tz.qty) || 0);
  const isMP = isMPProfile(tz.profileCode);
  const rate = getRate(tz.profileCode, tz.lkmType, tz.sideCount, operation);

  let m2 = 0;
  if (isMP) {
    const mpPerUnit = (parseFloat(tz.qty) || 0) > 0 ? (parseFloat(tz.mp) || 0) / (parseFloat(tz.qty) || 1) : 0;
    m2 = mpPerUnit * qty;
  } else {
    m2 = (parseFloat(tz.m2PerUnit) || 0) * qty;
  }

  const sum = m2 > 0 ? m2 * rate : qty * rate;
  return { rate, m2, sum, qty };
}

function expandFullOrders(positions) {
  const result = [];
  for (const pos of positions || []) {
    if (pos.fullOrder) {
      const all = getAllPositionsForOrder(pos.order);
      if (all.error) return { error: all.error };
      for (const p of all.positions) {
        result.push(Object.assign({}, pos, {
          position: p.position,
          fullOrder: false,
          _fromFullOrder: true
        }));
      }
    } else {
      result.push(pos);
    }
  }
  return { positions: result };
}

function calculateHand(data) {
  try {
    const results = [];
    let grandTotal = 0;
    let partnerGrandTotal = 0;

    for (const pos of data.positions || []) {
      const tz = getTZPosition(pos.order, pos.position);
      if (tz.error) return { error: tz.error + ' (заказ ' + pos.order + ', поз. ' + pos.position + ')' };

      // ГОС: для fullOrder тихо пропускаем, если запрещён; для обычной позиции — ошибка
      const gosAllowedHere = tz.gosAllowed;
      if (pos.gos && !gosAllowedHere && !pos._fromFullOrder) {
        return { error: `ГОС запрещён (заказ ${pos.order}, поз. ${pos.position})` };
      }
      const useGos = pos.gos && gosAllowedHere;

      let side = tz.sideCount;
      if (String(side) === '1' && String(tz.profileCode).includes('Рейка')) side = '3';

      const layer = findLayerRate(tz.profileCode, tz.lkmType, side, tz.surface, tz.profileDesc);
      if (layer.rate === 0) return { error: `Тариф не найден: ${tz.profileCode}/${tz.lkmType}/${side} (заказ ${pos.order}, поз. ${pos.position})` };

      if (useGos) {
        const gosOp = layer.op === OP_FREZ ? OP_GOS_FREZ : OP_GOS_MALYAR;
        if (getRate(tz.profileCode, tz.lkmType, side, gosOp) === 0) {
          return { error: `ГОС включён, но тариф "${gosOp}" не найден (заказ ${pos.order}, поз. ${pos.position})` };
        }
      }
      if (pos.mezhsloyka1 || pos.mezhsloyka2) {
        if (getRate(tz.profileCode, tz.lkmType, side, OP_MEZH) === 0) {
          return { error: `МЕЖСЛОЙКА включена, но тариф не найден (заказ ${pos.order}, поз. ${pos.position})` };
        }
      }

      const qty = parseFloat(tz.qty) || 0;
      const isMP = isMPProfile(tz.profileCode);

      let baseQty = qty;
      if (pos.useCustomQty) {
        const custom = parseFloat(pos.customPieces) || 0;
        if (custom > 0) baseQty = custom;
      }

      let myQty = baseQty;
      let partnerQty = 0;

      if (data.hasPartner && data.partner) {
        if (pos.share === 'half') {
          myQty = baseQty / 2;
          partnerQty = baseQty / 2;
        } else if (pos.share === 'custom') {
          const myPieces = parseFloat(pos.sharePieces) || 0;
          if (myPieces <= 0 || myPieces > baseQty) {
            return { error: `Заказ ${pos.order}, поз. ${pos.position}: ваша доля должна быть от 1 до ${baseQty}` };
          }
          myQty = myPieces;
          partnerQty = baseQty - myPieces;
        }
      }

      const rows = [];
      let posTotal = 0;
      let posPartnerTotal = 0;

      const pushCalc = (operation, q, isPartner) => {
        const calc = calcLineData(tz, operation, q);
        rows.push({
          sloy: '', sposob: operation, rate: calc.rate, qty: q, m2: calc.m2,
          total: calc.sum, isPartner: isPartner || false
        });
        if (isPartner) posPartnerTotal += calc.sum;
        else posTotal += calc.sum;
      };

      if (pos.sloy1) {
        pushCalc(layer.op, myQty, false);
        if (partnerQty > 0) pushCalc(layer.op, partnerQty, true);
        if (useGos) {
          const gosOp = layer.op === OP_FREZ ? OP_GOS_FREZ : OP_GOS_MALYAR;
          pushCalc(gosOp, myQty, false);
          if (partnerQty > 0) pushCalc(gosOp, partnerQty, true);
        }
      }
      if (pos.sloy2) {
        pushCalc(layer.op, myQty, false);
        if (partnerQty > 0) pushCalc(layer.op, partnerQty, true);
        if (pos.mezhsloyka1) {
          pushCalc(OP_MEZH, myQty, false);
          if (partnerQty > 0) pushCalc(OP_MEZH, partnerQty, true);
        }
      }
      if (pos.sloy3) {
        pushCalc(layer.op, myQty, false);
        if (partnerQty > 0) pushCalc(layer.op, partnerQty, true);
        if (pos.mezhsloyka2) {
          pushCalc(OP_MEZH, myQty, false);
          if (partnerQty > 0) pushCalc(OP_MEZH, partnerQty, true);
        }
      }

      const mpPerUnit = qty > 0 ? (parseFloat(tz.mp) || 0) / qty : 0;
      const myArea = isMP
        ? mpPerUnit * myQty
        : myQty * (parseFloat(tz.m2PerUnit) || 0);

      results.push({
        order: pos.order,
        position: pos.position,
        tz: {
          profile: tz.profileCode,
          lkm: tz.lkmMaterial,
          surface: tz.surface,
          qty: myQty,
          totalArea: myArea,
          tzQty: qty,
          baseQty: baseQty,
          unit: isMP ? 'м.п.' : 'м²'
        },
        myQty, partnerQty,
        partnerTotal: posPartnerTotal,
        rows, total: posTotal
      });
      grandTotal += posTotal;
      partnerGrandTotal += posPartnerTotal;
    }

    return { positions: results, total: grandTotal, partnerTotal: partnerGrandTotal, partnerName: data.partner || '' };
  } catch (err) {
    return { error: 'Ошибка расчёта (ручная): ' + err.message };
  }
}

function calculateCamera(data) {
  try {
    const results = [];
    let grandTotal = 0;

    for (const pos of data.positions || []) {
      const tz = getTZPosition(pos.order, pos.position);
      if (tz.error) return { error: tz.error + ' (заказ ' + pos.order + ', поз. ' + pos.position + ')' };

      const gosAllowedHere = tz.gosAllowed;
      if (pos.gos && !gosAllowedHere && !pos._fromFullOrder) {
        return { error: `ГОС запрещён (заказ ${pos.order}, поз. ${pos.position})` };
      }
      const useGos = pos.gos && gosAllowedHere;

      let qty = parseFloat(tz.qty) || 0;
      if (pos.useCustomQty) {
        const custom = parseFloat(pos.customPieces) || 0;
        if (custom > 0) qty = custom;
      }
      const isMP = isMPProfile(tz.profileCode);
      const totalArea = isMP ? (parseFloat(tz.mp) || 0) : (qty * (parseFloat(tz.m2PerUnit) || 0));

      const rows = [];
      let posTotal = 0;

      if (pos.sloy1) {
        const op = useGos ? OP_GOS_CAMERA : OP_GRUNT_CAMERA;
        const calc = calcLineData(tz, op, qty);
        if (calc.rate === 0) return { error: `Тариф "${op}" не найден (заказ ${pos.order}, поз. ${pos.position})` };
        rows.push({ sloy: '1', sposob: op, rate: calc.rate, qty, m2: calc.m2, total: calc.sum });
        posTotal += calc.sum;
      }
      if (pos.sloy2) {
        const calc = calcLineData(tz, OP_SLOY2_CAMERA, qty);
        if (calc.rate === 0) return { error: `Тариф "${OP_SLOY2_CAMERA}" не найден (заказ ${pos.order}, поз. ${pos.position})` };
        rows.push({ sloy: '2', sposob: OP_SLOY2_CAMERA, rate: calc.rate, qty, m2: calc.m2, total: calc.sum });
        posTotal += calc.sum;
      }
      if (pos.sloy3) {
        const calc = calcLineData(tz, OP_SLOY2_CAMERA, qty);
        if (calc.rate === 0) return { error: `Тариф "${OP_SLOY2_CAMERA}" не найден (заказ ${pos.order}, поз. ${pos.position})` };
        rows.push({ sloy: '3', sposob: OP_SLOY2_CAMERA, rate: calc.rate, qty, m2: calc.m2, total: calc.sum });
        posTotal += calc.sum;
      }
      if (pos.mezhsloyka1) {
        const calc = calcLineData(tz, OP_MEZH, qty);
        if (calc.rate === 0) return { error: `Тариф "${OP_MEZH}" не найден (заказ ${pos.order}, поз. ${pos.position})` };
        rows.push({ sloy: 'после-1', sposob: OP_MEZH, rate: calc.rate, qty, m2: calc.m2, total: calc.sum });
        posTotal += calc.sum;
      }
      if (pos.mezhsloyka2) {
        const calc = calcLineData(tz, OP_MEZH, qty);
        if (calc.rate === 0) return { error: `Тариф "${OP_MEZH}" не найден (заказ ${pos.order}, поз. ${pos.position})` };
        rows.push({ sloy: 'после-2', sposob: OP_MEZH, rate: calc.rate, qty, m2: calc.m2, total: calc.sum });
        posTotal += calc.sum;
      }

      results.push({
        order: pos.order,
        position: pos.position,
        tz: {
          profile: tz.profileCode,
          lkm: tz.lkmMaterial,
          surface: tz.surface,
          qty: qty,
          totalArea: totalArea,
          unit: 'м²'
        },
        rows, total: posTotal
      });
      grandTotal += posTotal;
    }

    // Помощники — без изменений
    const helpers = [];
    const helperNames = [data.helper1, data.helper2].filter(Boolean);
    if (helperNames.length > 0) {
      helperNames.forEach(h => {
        let hTotal = 0;
        for (const pos of data.positions || []) {
          const tz = getTZPosition(pos.order, pos.position);
          if (tz.error) continue;
          let qty = parseFloat(tz.qty) || 0;
          if (pos.useCustomQty) {
            const custom = parseFloat(pos.customPieces) || 0;
            if (custom > 0) qty = custom;
          }
          let opCount = 0;
          if (pos.sloy1) opCount++;
          if (pos.sloy2) opCount++;
          if (pos.sloy3) opCount++;
          const calc = calcLineData(tz, OP_HELPER, qty);
          hTotal += calc.sum * opCount;
        }
        helpers.push({ name: h, total: hTotal });
      });
    }

    return { positions: results, total: grandTotal, helpers };
  } catch (err) {
    return { error: 'Ошибка расчёта камеры: ' + err.message };
  }
}

function calculatePack(data) {
  try {
    const results = [];
    let grandTotal = 0;
    const packType = data.packType || 'normal';
    const op = packType === 'machine' ? OP_PACK_MACHINE : OP_PACK;

    for (const pos of data.positions || []) {
      const tz = getTZPosition(pos.order, pos.position);
      if (tz.error) return { error: tz.error + ' (заказ ' + pos.order + ', поз. ' + pos.position + ')' };

      let qty = parseFloat(tz.qty) || 0;
      if (pos.useCustomQty) {
        const custom = parseFloat(pos.customPieces) || 0;
        if (custom > 0) qty = custom;
      }

      const isMP = isMPProfile(tz.profileCode);
      const totalArea = isMP ? (parseFloat(tz.mp) || 0) : (qty * (parseFloat(tz.m2PerUnit) || 0));

      const calc = calcLineData(tz, op, qty);
      if (calc.rate === 0) return { error: `Тариф "${op}" не найден (заказ ${pos.order}, поз. ${pos.position})` };

      results.push({
        order: pos.order,
        position: pos.position,
        tz: {
          profile: tz.profileCode,
          lkm: tz.lkmMaterial,
          surface: tz.surface,
          qty: qty,
          totalArea: totalArea,
          unit: isMP ? 'м.п.' : 'м²'
        },
        rows: [{ sloy: '', sposob: op, rate: calc.rate, qty, m2: calc.m2, total: calc.sum }],
        total: calc.sum
      });
      grandTotal += calc.sum;
    }

    return { positions: results, total: grandTotal };
  } catch (err) {
    return { error: 'Ошибка расчёта упаковки: ' + err.message };
  }
}

// ============================================================
// СБОРКА СТРОК (A–G + P)
// ============================================================
function buildHandRows(pos, tz, date, week, painterName, hasPartner, partnerName) {
  const rows = [];
  const qty = tz.qty;

  let side = tz.sideCount;
  if (String(side) === '1' && String(tz.profileCode).includes('Рейка')) side = '3';

  const layer = findLayerRate(tz.profileCode, tz.lkmType, side, tz.surface, tz.profileDesc);
  if (layer.rate === 0) return { error: `Тариф не найден для слоя` };

  // ГОС: тихо пропускаем, если запрещён и это fullOrder
  const useGos = pos.gos && tz.gosAllowed;

  let baseQty = qty;
  if (pos.useCustomQty) {
    const custom = parseFloat(pos.customPieces) || 0;
    if (custom > 0) baseQty = custom;
  }

  let myQty = baseQty;
  let partnerQty = 0;

  if (hasPartner && partnerName) {
    if (pos.share === 'half') {
      myQty = baseQty / 2;
      partnerQty = baseQty / 2;
    } else if (pos.share === 'custom') {
      const myPieces = parseFloat(pos.sharePieces) || 0;
      if (myPieces <= 0 || myPieces > baseQty) {
        return { error: `Ваша доля должна быть от 1 до ${baseQty}` };
      }
      myQty = myPieces;
      partnerQty = baseQty - myPieces;
    }
  }

  const normalizedOrder = normalizeOrderNum(pos.order);
  const pushRow = (operation, gQty, executor, layerLabel) => {
    rows.push({ week, date, order: normalizedOrder, position: pos.position, executor, operation, gValue: gQty, layer: layerLabel });
  };

  if (pos.sloy1) {
    pushRow(layer.op, myQty, painterName, '1');
    if (partnerQty > 0) pushRow(layer.op, partnerQty, partnerName, '1');
    if (useGos) {
      const gosOp = layer.op === OP_FREZ ? OP_GOS_FREZ : OP_GOS_MALYAR;
      pushRow(gosOp, myQty, painterName, '1-ГОС');
      if (partnerQty > 0) pushRow(gosOp, partnerQty, partnerName, '1-ГОС');
    }
  }
  if (pos.sloy2) {
    pushRow(layer.op, myQty, painterName, '2');
    if (partnerQty > 0) pushRow(layer.op, partnerQty, partnerName, '2');
    if (pos.mezhsloyka1) {
      pushRow(OP_MEZH, myQty, painterName, 'после-1');
      if (partnerQty > 0) pushRow(OP_MEZH, partnerQty, partnerName, 'после-1');
    }
  }
  if (pos.sloy3) {
    pushRow(layer.op, myQty, painterName, '3');
    if (partnerQty > 0) pushRow(layer.op, partnerQty, partnerName, '3');
    if (pos.mezhsloyka2) {
      pushRow(OP_MEZH, myQty, painterName, 'после-2');
      if (partnerQty > 0) pushRow(OP_MEZH, partnerQty, partnerName, 'после-2');
    }
  }

  return { rows };
}

function buildCameraRows(pos, tz, date, week, painterName, helper1, helper2) {
  const rows = [];
  let qty = tz.qty;
  if (pos.useCustomQty) {
    const custom = parseFloat(pos.customPieces) || 0;
    if (custom > 0) qty = custom;
  }
  const operationRows = [];
  const normalizedOrder = normalizeOrderNum(pos.order);

  // ГОС: тихо пропускаем, если запрещён и это fullOrder
  const useGos = pos.gos && tz.gosAllowed;

  const pushRow = (operation, executor, layerLabel) => {
    rows.push({ week, date, order: normalizedOrder, position: pos.position, executor, operation, gValue: qty, layer: layerLabel });
  };

  if (pos.sloy1) {
    const op = useGos ? OP_GOS_CAMERA : OP_GRUNT_CAMERA;
    pushRow(op, painterName, '1');
    operationRows.push({ op, qty, layer: '1' });
  }
  if (pos.sloy2) {
    pushRow(OP_SLOY2_CAMERA, painterName, '2');
    operationRows.push({ op: OP_SLOY2_CAMERA, qty, layer: '2' });
  }
  if (pos.sloy3) {
    pushRow(OP_SLOY2_CAMERA, painterName, '3');
    operationRows.push({ op: OP_SLOY2_CAMERA, qty, layer: '3' });
  }
  if (pos.mezhsloyka1) {
    pushRow(OP_MEZH, painterName, 'после-1');
  }
  if (pos.mezhsloyka2) {
    pushRow(OP_MEZH, painterName, 'после-2');
  }

  [helper1, helper2].forEach(h => {
    if (!h) return;
    operationRows.forEach(orc => {
      rows.push({ week, date, order: normalizedOrder, position: pos.position, executor: h, operation: OP_HELPER, gValue: orc.qty, layer: orc.layer });
    });
  });

  return { rows };
}

function buildPackRows(pos, tz, date, week, packersList, packType) {
  const rows = [];
  let qty = tz.qty;
  if (pos.useCustomQty) {
    const custom = parseFloat(pos.customPieces) || 0;
    if (custom > 0) qty = custom;
  }
  const op = packType === 'machine' ? OP_PACK_MACHINE : OP_PACK;
  const normalizedOrder = normalizeOrderNum(pos.order);
  packersList.forEach(packer => {
    rows.push({ week, date, order: normalizedOrder, position: pos.position, executor: packer, operation: op, gValue: qty, layer: '' });
  });
  return { rows };
}

// ============================================================
// ФОРМУЛЫ H–O
// ============================================================
function getFormulasRow(rowNum) {
  const r = rowNum;
  return [
    `=IFERROR(VLOOKUP(C${r}&"_"&D${r};'База ТЗ'!A:X;24;0);"")`,
    `=IFERROR(VLOOKUP(C${r}&"_"&D${r};'База ТЗ'!A:O;15;0);"")`,
    `=IFERROR(VLOOKUP(C${r}&"_"&D${r};'База ТЗ'!A:K;11;0);"")`,
    `=IFERROR(VLOOKUP(C${r}&"_"&D${r};'База ТЗ'!A:M;13;0);0)`,
    `=IFERROR(VLOOKUP(C${r}&"_"&D${r};'База ТЗ'!A:L;12;0)/VLOOKUP(C${r}&"_"&D${r};'База ТЗ'!A:J;10;0);0)`,
    `=IF(H${r}="Рейка/Плинтус/Наличник/Угол";L${r}*G${r};K${r}*G${r})`,
    `=IF(OR(F${r}="упаковка";F${r}="упаковка станок");IFERROR(INDEX(FILTER('Справочник_Малярка'!H:H;'Справочник_Малярка'!G:G=F${r};'Справочник_Малярка'!D:D=H${r});1);0);IFERROR(INDEX(FILTER('Справочник_Малярка'!H:H;'Справочник_Малярка'!G:G=F${r};'Справочник_Малярка'!D:D=H${r};'Справочник_Малярка'!E:E=I${r};'Справочник_Малярка'!F:F=J${r});1);0))`,
    `=IF(M${r}>0;M${r}*N${r};G${r}*N${r})`
  ];
}

// ============================================================
// ДУБЛИ (по ключу без исполнителя)
// ============================================================
function makeDupKey(order, position, operation, executor, layer) {
  return [
    normalizeOrderNum(order),
    String(position).trim(),
    String(operation).trim().toUpperCase(),
    String(executor).trim(),
    String(layer || '').trim().toUpperCase()
  ].join('|');
}

function makeDupKeyNoExec(order, position, operation, layer) {
  return [
    normalizeOrderNum(order),
    String(position).trim(),
    String(operation).trim().toUpperCase(),
    String(layer || '').trim().toUpperCase()
  ].join('|');
}

function getWorksDupIndex(sheet) {
  const map = new Map();
  if (!sheet || sheet.getLastRow() < 2) return map;
  const lastRow = sheet.getLastRow();

  // Читаем только нужные колонки: A(неделя), B(дата), C(заказ), D(позиция),
  // E(исполнитель), F(операция), G(кол-во) — 7 колонок вместо 16.
  // P(слой) читаем отдельно — 1 колонка.
  const dataAG = sheet.getRange(2, 1, lastRow - 1, 7).getValues();  // A–G
  const dataP  = sheet.getRange(2, 16, lastRow - 1, 1).getValues(); // P

  for (let i = 0; i < dataAG.length; i++) {
    const row = dataAG[i];
    const layer = String(dataP[i][0] || '').trim();
    const key = makeDupKeyNoExec(row[2], row[3], row[5], layer);
    const qty = parseFloat(row[6]) || 0;
    const entry = {
      executor: String(row[4] || '').trim(),
      date: row[1],
      week: row[0],
      qty: qty,
      operation: String(row[5] || '').trim(),
      order: row[2],
      position: row[3],
      layer: layer
    };
    if (!map.has(key)) {
      map.set(key, { totalQty: qty, entries: [entry] });
    } else {
      const e = map.get(key);
      e.totalQty += qty;
      e.entries.push(entry);
    }
  }
  return map;
}

function checkDuplicate(order, position, operation, executor, layer) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_WORKS);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 16).getValues();
  const key = makeDupKey(order, position, operation, executor, layer);
  for (const row of data) {
    if (makeDupKey(row[2], row[3], row[5], row[4], row[15]) === key) {
      return { week: row[0], date: row[1], layer: String(row[15] || '').trim() };
    }
  }
  return null;
}

// ============================================================
// СОХРАНЕНИЕ
// ============================================================
function saveWork(token, data) {
  const __t0 = Date.now();
  const __lap = (name, t) => {
    Logger.log('saveWork | ' + name + ': ' + (Date.now() - t) + ' ms');
  };

  const user = getUserByToken(token);
  __lap('getUserByToken', __t0);
  if (!user) return { success: false, error: 'Сессия истекла' };

  let painterName;
  if (isBrigadierRole(user.role)) {
    painterName = data.painter || user.name;
  } else {
    painterName = user.name;
  }

  const err = validateFormServer(data);
  if (err) return { success: false, error: err };
  __lap('validateFormServer', __t0);

  // РАЗВЁРТКА «весь заказ» → конкретные позиции
  const expanded = expandFullOrders(data.positions || []);
  if (expanded.error) return { success: false, error: expanded.error };
  const positionsToSave = expanded.positions;
  __lap('expandFullOrders', __t0);

  const lock = LockService.getScriptLock();
  try { lock.tryLock(LOCK_TIMEOUT_MS); } catch (e) { return { success: false, error: 'Сервер занят' }; }

  try {
    const __tLock = Date.now();
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_WORKS);
    __lap('getSheetByName(SHEET_WORKS)', __tLock);

    const date = formatDate(data.date);
    const week = getWeekNumber(new Date(data.date));
    const userNote = String(data.note || '').trim();
    let allRows = [];

    // Предзагрузка ТЗ (используем развёрнутые позиции)
    const keys = positionsToSave.map(p => normalizeOrderNum(p.order) + '_' + String(p.position).trim());
    const __tPre = Date.now();
    preloadTZRows(keys);
    __lap('preloadTZRows', __tPre);

    // Сборка строк по роли (positionsToSave вместо data.positions)
    const __tBuild = Date.now();
    if (data.role === ROLE_HAND) {
      for (const pos of positionsToSave) {
        const tz = getTZPosition(pos.order, pos.position);
        if (tz.error) return { success: false, error: `Заказ ${pos.order}, позиция ${pos.position}: ${tz.error}` };
        // ГОС: для fullOrder тихо пропускаем, если запрещён
        if (pos.gos && !tz.gosAllowed && !pos._fromFullOrder) {
          return { success: false, error: `Заказ ${pos.order}, позиция ${pos.position}: ГОС запрещён по ТЗ` };
        }
        const r = buildHandRows(pos, tz, date, week, painterName, data.hasPartner, data.partner);
        if (r.error) return { success: false, error: `Заказ ${pos.order}, позиция ${pos.position}: ${r.error}` };
        allRows = allRows.concat(r.rows);
      }
    } else if (data.role === ROLE_CAMERA) {
      for (const pos of positionsToSave) {
        const tz = getTZPosition(pos.order, pos.position);
        if (tz.error) return { success: false, error: `Заказ ${pos.order}, позиция ${pos.position}: ${tz.error}` };
        const r = buildCameraRows(pos, tz, date, week, painterName, data.helper1, data.helper2);
        if (r.error) return { success: false, error: `Заказ ${pos.order}, позиция ${pos.position}: ${r.error}` };
        allRows = allRows.concat(r.rows);
      }
    } else if (data.role === ROLE_PACKER) {
      for (const pos of positionsToSave) {
        const tz = getTZPosition(pos.order, pos.position);
        if (tz.error) return { success: false, error: `Заказ ${pos.order}, позиция ${pos.position}: ${tz.error}` };
        const r = buildPackRows(pos, tz, date, week, data.packers || [], data.packType);
        if (r.error) return { success: false, error: `Заказ ${pos.order}, позиция ${pos.position}: ${r.error}` };
        allRows = allRows.concat(r.rows);
      }
    }
    __lap('build allRows (' + allRows.length + ' rows)', __tBuild);
    if (allRows.length === 0) return { success: false, error: 'Нет данных для сохранения' };

    // Индекс существующих записей (по ключу без исполнителя)
    const __tDup = Date.now();
    const dupIndex = getWorksDupIndex(sheet);
    __lap('getWorksDupIndex', __tDup);

    const flaggedRows = new Set();
    const flagMessages = {};

    const isPackerRole = data.role === ROLE_PACKER;
    const checkedKeysThisSave = new Set();
    const repeatWarnings = [];
    const repeatChecked = new Set();

    // Для упаковки: alreadyQty = сумма количеств по уникальным партиям (date + qty)
    function calcPackedQty(entries) {
      if (!entries || entries.length === 0) return 0;
      const groups = new Map();
      for (const e of entries) {
        const dateKey = formatCellDate(e.date);
        const qtyKey = Number(e.qty) || 0;
        groups.set(dateKey + '|' + qtyKey, qtyKey);
      }
      let total = 0;
      for (const qty of groups.values()) total += qty;
      return total;
    }

    const __tLoop = Date.now();
    for (let i = 0; i < allRows.length; i++) {
      const row = allRows[i];
      const key = makeDupKeyNoExec(row.order, row.position, row.operation, row.layer);

      // === УПАКОВКА ===
      if (isPackerRole) {
        if (checkedKeysThisSave.has(key)) continue; // одна проверка на партию
        checkedKeysThisSave.add(key);

        const tzCheck = getTZPosition(row.order, row.position);
        if (tzCheck.error) {
          return { success: false, error: `Заказ ${row.order}, поз. ${row.position}: ${tzCheck.error}` };
        }
        const tzQty = parseFloat(tzCheck.qty) || 0;

        const existing = dupIndex.get(key);
        const alreadyQty = existing ? calcPackedQty(existing.entries) : 0;
        const newQty = Number(row.gValue) || 0;
        const totalAfter = alreadyQty + newQty;

        if (tzQty > 0 && alreadyQty >= tzQty) {
          return {
            success: false,
            error: `Дубль: заказ ${row.order}, позиция ${row.position}, операция «${row.operation}» ` +
                   `уже внесена полностью (упаковано ${alreadyQty} из ${tzQty} шт). Ввод заблокирован.`
          };
        }

        if (tzQty > 0 && alreadyQty > 0 && totalAfter > tzQty) {
          // Помечаем ВСЕ строки этой партии (одинаковый ключ + qty)
          for (let j = 0; j < allRows.length; j++) {
            const rj = allRows[j];
            if (makeDupKeyNoExec(rj.order, rj.position, rj.operation, rj.layer) === key &&
                Number(rj.gValue) === newQty) {
              flaggedRows.add(j);
              flagMessages[j] = `ПРЕВЫШЕНИЕ: упаковано ${alreadyQty} + новое ${newQty} = ${totalAfter}, из ТЗ ${tzQty}. Разница: ${totalAfter - tzQty}.`;
            }
          }
        }

        // Повтор: этот исполнитель уже вносил этот ключ
        const execKey = key + '|' + String(row.executor).trim();
        if (!repeatChecked.has(execKey)) {
          repeatChecked.add(execKey);
          const existingForExec = (existing ? existing.entries : []).filter(e =>
            String(e.executor || '').trim() === String(row.executor).trim()
          );
          if (existingForExec.length > 0) {
            const sumExec = existingForExec.reduce((s, e) => s + (Number(e.qty) || 0), 0);
            const lastExec = existingForExec[existingForExec.length - 1];
            repeatWarnings.push({
              executor: row.executor,
              order: row.order,
              position: row.position,
              operation: row.operation,
              layer: row.layer,
              alreadyQty: sumExec,
              newQty: Number(row.gValue) || 0,
              lastDate: formatCellDate(lastExec.date)
            });
          }
        }
        continue;
      }

      // === МАЛЯРЫ ===
      const tzCheck = getTZPosition(row.order, row.position);
      if (tzCheck.error) {
        return { success: false, error: `Заказ ${row.order}, поз. ${row.position}: ${tzCheck.error}` };
      }
      const tzQty = parseFloat(tzCheck.qty) || 0;

      const existing = dupIndex.get(key);
      const alreadyQty = existing ? existing.totalQty : 0;
      const newQty = Number(row.gValue) || 0;
      const totalAfter = alreadyQty + newQty;

      if (tzQty > 0 && alreadyQty >= tzQty) {
        const last = existing.entries[existing.entries.length - 1] || {};
        return {
          success: false,
          error: `Дубль: заказ ${row.order}, позиция ${row.position}, ` +
                 `операция «${row.operation}»${row.layer ? ' (слой ' + row.layer + ')' : ''} ` +
                 `уже покрашена полностью (внесено ${alreadyQty} из ${tzQty} шт` +
                 (last.executor ? `, исполнитель: ${last.executor}` : '') +
                 (last.date ? `, дата: ${formatCellDate(last.date)}` : '') +
                 `). Ввод заблокирован.`
        };
      }

      if (tzQty > 0 && alreadyQty > 0 && totalAfter > tzQty) {
        flaggedRows.add(i);
        flagMessages[i] = `ПРЕВЫШЕНИЕ: внесено ${alreadyQty} + новое ${newQty} = ${totalAfter}, из ТЗ ${tzQty}. Разница: ${totalAfter - tzQty}.`;
      }

      // Повтор: этот исполнитель уже вносил этот ключ
      const execKey = key + '|' + String(row.executor).trim();
      if (!repeatChecked.has(execKey)) {
        repeatChecked.add(execKey);
        const existingForExec = (existing ? existing.entries : []).filter(e =>
          String(e.executor || '').trim() === String(row.executor).trim()
        );
        if (existingForExec.length > 0) {
          const sumExec = existingForExec.reduce((s, e) => s + (Number(e.qty) || 0), 0);
          const lastExec = existingForExec[existingForExec.length - 1];
          repeatWarnings.push({
            executor: row.executor,
            order: row.order,
            position: row.position,
            operation: row.operation,
            layer: row.layer,
            alreadyQty: sumExec,
            newQty: Number(row.gValue) || 0,
            lastDate: formatCellDate(lastExec.date)
          });
        }
      }
    }
    __lap('dup check loop', __tLoop);

    // Если есть повторы и пользователь не подтвердил — вернуть на фронт
    if (repeatWarnings.length > 0 && !data.confirmRepeat) {
      return {
        success: false,
        needConfirm: true,
        warnings: repeatWarnings,
        error: 'Есть повторный ввод по вашим позициям. Подтвердите или отмените.'
      };
    }

        // === Поиск последней заполненной строки (кэш в PropertiesService) ===
    const __tLast = Date.now();
    const props = PropertiesService.getScriptProperties();
    let lastDataRow = Number(props.getProperty('WORKS_LAST_ROW') || 0);

    if (!lastDataRow) {
      // Первый запуск после сброса кэша — читаем столбец A один раз
      const colA = sheet.getRange(1, 1, sheet.getMaxRows(), 1).getValues();
      for (let i = colA.length - 1; i >= 0; i--) {
        if (String(colA[i][0]).trim() !== '') {
          lastDataRow = i + 1;
          break;
        }
      }
      if (!lastDataRow) lastDataRow = 1;
      props.setProperty('WORKS_LAST_ROW', String(lastDataRow));
    }

    const startRow = lastDataRow + 1;
    __lap('find lastDataRow', __tLast);

    // === Запись A–F ===
    const __tA = Date.now();
    const values = allRows.map(r => [r.week, r.date, r.order, r.position, r.executor, r.operation]);
    sheet.getRange(startRow, 1, values.length, 6).setValues(values);
    __lap('setValues A-F', __tA);

    // === G — количество ===
    const __tG = Date.now();
    const gValues = allRows.map(r => [r.gValue]);
    sheet.getRange(startRow, 7, gValues.length, 1).setValues(gValues);
    __lap('setValues G', __tG);

    // === P — слой ===
    const __tP = Date.now();
    const layerValues = allRows.map(r => [r.layer || '']);
    sheet.getRange(startRow, 16, layerValues.length, 1).setValues(layerValues);
    __lap('setValues P', __tP);

    // === Q — комментарий пользователя + (если есть) пометка превышения ===
    const __tQ = Date.now();
    const qValues = allRows.map((r, i) => {
      const parts = [];
      if (userNote) parts.push(userNote);
      if (flagMessages[i]) parts.push(flagMessages[i]);
      return [parts.join(' | ')];
    });
    sheet.getRange(startRow, 17, qValues.length, 1).setValues(qValues);
    __lap('setValues Q', __tQ);

    // === H–O — формулы ===
    const __tF = Date.now();
    const formulas = [];
    for (let i = 0; i < allRows.length; i++) {
      formulas.push(getFormulasRow(startRow + i));
    }
    __lap('build formulas array', __tF);
    const __tSetF = Date.now();
    sheet.getRange(startRow, 8, formulas.length, 8).setFormulas(formulas);
    __lap('setFormulas H-O', __tSetF);

    // Обновляем кэш lastDataRow после успешной записи
    props.setProperty('WORKS_LAST_ROW', String(startRow + allRows.length - 1));

    __lap('TOTAL saveWork', __t0);
    return { success: true, rowsCreated: allRows.length, week: week };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    lock.releaseLock();
  }
}

function refreshWorksView() {
  PropertiesService.getScriptProperties().deleteProperty('WORKS_LAST_ROW');
  sortWorksSheet();          // неделя → сотрудник → дата
  colorFirstRowOfWeek();     // первая строка за неделю у каждого маляра
  applyFlaggedRowColors();   // ПРЕВЫШЕНИЕ → #f8d7da
  applyNoteColors();         // есть комментарий в Q → отдельный цвет
}

function sortWorksSheet() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_WORKS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const range = sheet.getRange(2, 1, lastRow - 1, 17);
  range.sort([
    { column: 1, ascending: true },
    { column: 5, ascending: true },
    { column: 2, ascending: true }
  ]);
}

function colorFirstRowOfWeek() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_WORKS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  const usersSheet = ss.getSheetByName(SHEET_USERS);
  const roleByName = {};
  if (usersSheet && usersSheet.getLastRow() >= 2) {
    const usersData = usersSheet.getRange(2, 1, usersSheet.getLastRow() - 1, 10).getValues();
    for (const u of usersData) {
      const name = String(u[1] || '').trim();
      const role = String(u[6] || '').trim();
      if (name) roleByName[name] = role;
    }
  }

  const COLORS = {
    'Маляр/ручная': '#2f0',
    'Маляр/камера': '#0ef',
    'Помощник маляра': '#b0f',
    'Упаковщик': '#ffe500'
  };

  const HAND_OPS = [OP_SHLIF, OP_PV, OP_PV_RAZNO, OP_MEZH, OP_GOS_MALYAR, OP_GOS_FREZ, OP_FREZ];
  const CAMERA_OPS = [OP_GRUNT_CAMERA, OP_GOS_CAMERA, OP_SLOY2_CAMERA];
  const PACK_OPS = [OP_PACK, OP_PACK_MACHINE];

  const data = sheet.getRange(2, 1, lastRow - 1, 17).getValues(); // +Q
  const seen = new Set();
  const backgrounds = [];

  for (let i = 0; i < data.length; i++) {
    // Строка помечена ошибкой — красим красным, не трогаем остальную логику
    const qText = String(data[i][16] || '').trim();
    if (qText && qText.indexOf('ПРЕВЫШЕНИЕ') !== -1) {
      backgrounds.push(Array(16).fill('#f00'));
      continue;
    }

    const week = String(data[i][0] || '').trim();
    const executor = String(data[i][4] || '').trim();
    const operation = String(data[i][5] || '').trim();

    if (!week || !executor) {
      backgrounds.push(Array(16).fill('#ffffff'));
      continue;
    }

    const key = executor + '|' + week;

    if (!seen.has(key)) {
      seen.add(key);
      let role = roleByName[executor] || '';
      let color;

      if (!role) {
        if (operation === OP_HELPER) role = 'Помощник маляра';
        else if (HAND_OPS.includes(operation)) role = 'Маляр/ручная';
        else if (CAMERA_OPS.includes(operation)) role = 'Маляр/камера';
        else if (PACK_OPS.includes(operation)) role = 'Упаковщик';
        color = COLORS[role] || '#ffffff';
      } else if (COLORS[role]) {
        color = COLORS[role];
      } else {
        color = '#e0e0e0';
      }

      if (operation === OP_HELPER) color = COLORS['Помощник маляра'];
      backgrounds.push(Array(16).fill(color));
    } else {
      backgrounds.push(Array(16).fill('#ffffff'));
    }
  }

  sheet.getRange(2, 1, backgrounds.length, 16).setBackgrounds(backgrounds);
}

function applyFlaggedRowColors() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_WORKS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const data = sheet.getRange(2, 1, lastRow - 1, 17).getValues();
  for (let i = 0; i < data.length; i++) {
    const qText = String(data[i][16] || '').trim();
    if (qText && qText.indexOf('ПРЕВЫШЕНИЕ') !== -1) {
      sheet.getRange(i + 2, 1, 1, 16).setBackground('#f8d7da');
    }
  }
}

/**
 * Красит строки, где в Q есть комментарий (не пусто и не ПРЕВЫШЕНИЕ),
 * в отдельный цвет. Флаговые строки (ПРЕВЫШЕНИЕ) не трогает.
 * Вызывать после applyFlaggedRowColors().
 */
function applyNoteColors() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_WORKS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  const NOTE_COLOR = '#f80'; // мягкий жёлтый — подбери под стиль
  const data = sheet.getRange(2, 1, lastRow - 1, 17).getValues();

  // Собираем индексы строк с комментарием (не ПРЕВЫШЕНИЕ)
  const rowsToColor = [];
  for (let i = 0; i < data.length; i++) {
    const q = String(data[i][16] || '').trim();
    if (!q) continue;
    if (q.indexOf('ПРЕВЫШЕНИЕ') !== -1) continue; // флаговые — не трогаем
    rowsToColor.push(i + 2); // номер строки в листе
  }
  if (rowsToColor.length === 0) return;

  // Красим блоками подряд идущих строк — быстрее, чем по одной
  let blockStart = rowsToColor[0];
  let prev = rowsToColor[0];
  for (let k = 1; k < rowsToColor.length; k++) {
    const r = rowsToColor[k];
    if (r === prev + 1) {
      prev = r;
      continue;
    }
    sheet.getRange(blockStart, 1, prev - blockStart + 1, 16).setBackground(NOTE_COLOR);
    blockStart = r;
    prev = r;
  }
  sheet.getRange(blockStart, 1, prev - blockStart + 1, 16).setBackground(NOTE_COLOR);
}

function validateFormServer(data) {
  if (!data.date) return 'Укажите дату';
  if (!data.positions || data.positions.length === 0) return 'Добавьте позицию';

  for (let i = 0; i < data.positions.length; i++) {
    const p = data.positions[i];
    if (!p.order || !String(p.order).trim()) return `Позиция ${i+1}: укажите заказ`;

    if (p.fullOrder) {
      // «Весь заказ» — позиция не нужна
      if (data.role !== ROLE_PACKER) {
        if (!p.sloy1 && !p.sloy2 && !p.sloy3) return `Заказ ${i+1}: отметьте слой`;
        if (p.gos && !p.sloy1) return `Заказ ${i+1}: ГОС только с 1 слоем`;
        if (p.mezhsloyka1 && !p.sloy2) return `Заказ ${i+1}: шлифовка после 1 требует 2 слоя`;
        if (p.mezhsloyka2 && !p.sloy3) return `Заказ ${i+1}: шлифовка после 2 требует 3 слоя`;
      }
      continue;
    }

    // Обычная позиция
    if (!p.position || !String(p.position).trim()) return `Позиция ${i+1}: укажите номер`;

    if (data.role !== ROLE_PACKER) {
      if (!p.sloy1 && !p.sloy2 && !p.sloy3) return `Позиция ${i+1}: отметьте слой`;
      if (p.gos && !p.sloy1) return `Позиция ${i+1}: ГОС только с 1 слоем`;
      if (p.mezhsloyka1 && !p.sloy2) return `Позиция ${i+1}: шлифовка после 1 требует 2 слоя`;
      if (p.mezhsloyka2 && !p.sloy3) return `Позиция ${i+1}: шлифовка после 2 требует 3 слоя`;
    }
    if (p.useCustomQty) {
      const c = parseFloat(p.customPieces);
      if (!isFinite(c) || c <= 0) return `Позиция ${i+1}: укажите своё количество (> 0)`;
    }
    if (data.hasPartner && p.share === 'custom') {
      const my = parseFloat(p.sharePieces);
      if (!isFinite(my) || my <= 0) return `Позиция ${i+1}: укажите свою долю (штук)`;
      if (p.useCustomQty) {
        const base = parseFloat(p.customPieces);
        if (isFinite(base) && my > base) return `Позиция ${i+1}: доля (${my}) больше общего (${base})`;
      }
    }
  }
  if (data.role === ROLE_CAMERA) {
    if (!data.helper1 && !data.helper2) return 'Укажите хотя бы одного помощника';
    if (data.helper1 && data.helper2 && data.helper1 === data.helper2) return 'Помощник 1 и 2 не могут совпадать';
  }
  if (data.role === ROLE_PACKER) {
    if (!data.packers || data.packers.length === 0) return 'Укажите хотя бы одного упаковщика';
    const uniq = new Set(data.packers);
    if (uniq.size !== data.packers.length) return 'Упаковщики не должны повторяться';
    const isMachine = data.packType === 'machine';
    if (!isMachine && data.packers.length > 2) return 'Для обычной упаковки максимум 2';
    if (isMachine && data.packers.length > 6) return 'Для станка максимум 6';
  }
  return null;
}

// ============================================================
// ЧТЕНИЕ (Работы + Архив)
// ============================================================
function getAllWorksRows() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const result = [];

  const works = ss.getSheetByName(SHEET_WORKS);
  if (works && works.getLastRow() >= 2) {
    const values = works.getRange(2, 1, works.getLastRow() - 1, 16).getValues();
    for (const row of values) result.push(row);
  }

  const archive = ss.getSheetByName(SHEET_ARCHIVE);
  if (archive && archive.getLastRow() >= 2) {
    const values = archive.getRange(2, 1, archive.getLastRow() - 1, 16).getValues();
    for (const row of values) result.push(row);
  }

  return result;
}

/**
 * Проверяет наличие образца по номеру заказа.
 * Читает отдельную таблицу (лист «ТЗ Отделка v2.0»), колонки:
 *   A — номер заказа, M — «Да»/«Без образца», N — номер/комментарий.
 * Кэширует весь словарь на 6 часов (обновляется триггером 11–12).
 * Возвращает: { found, hasSample, info } или { error }.
 */
function getOrderSample(token, orderNum) {
  const user = getUserByToken(token);
  if (!user) return { error: 'Сессия истекла' };
  if (!orderNum || !String(orderNum).trim()) return { error: 'Укажите номер заказа' };

  const samples = getSamplesIndex();
  if (samples.error) return { error: samples.error };

  const key = normalizeOrderNum(orderNum);
  const found = samples[key];

  if (!found) {
    return { found: false, hasSample: false, info: '', message: 'Заказ не найден в таблице образцов' };
  }
  if (!found.hasSample) {
    return { found: true, hasSample: false, info: '', message: 'Без образца' };
  }
  return { found: true, hasSample: true, info: found.info || '(номер не указан)', message: '' };
}

/**
 * Строит/читает кэш словаря образцов чанками (обходит лимит 100 КБ на ключ).
 * Возвращает { orderNum: { hasSample, info } } или { error }.
 */
function getSamplesIndex() {
  const cache = CacheService.getScriptCache();

  // --- Попытка прочитать из кэша ---
  const metaRaw = cache.get(SAMPLE_CACHE_META);
  if (metaRaw) {
    try {
      const meta = JSON.parse(metaRaw);
      const merged = {};
      for (let i = 0; i < meta.chunks; i++) {
        const chunkRaw = cache.get(SAMPLE_CACHE_PREFIX + i);
        if (!chunkRaw) throw new Error('chunk ' + i + ' missing');
        const chunk = JSON.parse(chunkRaw);
        Object.assign(merged, chunk);
      }
      if (Object.keys(merged).length === meta.total) {
        return merged;
      }
      Logger.log('getSamplesIndex: размер кэша не совпал (' + Object.keys(merged).length + ' vs ' + meta.total + '), пересобираем');
    } catch (e) {
      Logger.log('getSamplesIndex: ошибка чтения кэша — ' + e.message + ', пересобираем');
    }
  }

  // --- Сборка ---
  if (!SAMPLE_SPREADSHEET_ID || SAMPLE_SPREADSHEET_ID === 'ВСТАВЬ_ID') {
    return { error: 'Не задан ID таблицы образцов (SAMPLE_SPREADSHEET_ID)' };
  }

  let sheet;
  try {
    const ss = SpreadsheetApp.openById(SAMPLE_SPREADSHEET_ID);
    sheet = ss.getSheetByName(SHEET_SAMPLES);
  } catch (e) {
    return { error: 'Не удалось открыть таблицу образцов: ' + e.message };
  }
  if (!sheet) return { error: 'Лист «' + SHEET_SAMPLES + '» не найден' };

    const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    try { cache.put(SAMPLE_CACHE_META, JSON.stringify({ chunks: 0, total: 0 }), SAMPLE_CACHE_TTL); } catch (e) {}
    return {};
  }

  // Активные заказы — только первые SAMPLE_MAX_ROWS строк (по умолчанию 250).
  // История/архив ниже не читается — иначе кэш раздувается до тысяч записей.
  const SAMPLE_MAX_ROWS = 250;
  const rowsToRead = Math.min(lastRow - 1, SAMPLE_MAX_ROWS);
  const data = sheet.getRange(2, 1, rowsToRead, 14).getValues();
  const map = {};
  for (const row of data) {
    const order = normalizeOrderNum(row[0]);
    if (!order) continue;
    const m = String(row[12] || '').trim().toLowerCase();
    const n = String(row[13] || '').trim();
    const hasSample = (m === 'да' || m === 'yes' || m === 'true' || m === '1' || m === 'есть');
    map[order] = { hasSample, info: n };
  }

  // --- Запись чанками ---
  try {
    const keys = Object.keys(map);
    const chunks = Math.ceil(keys.length / SAMPLE_CHUNK_SIZE) || 1;
    const toPut = {};

    for (let i = 0; i < chunks; i++) {
      const slice = keys.slice(i * SAMPLE_CHUNK_SIZE, (i + 1) * SAMPLE_CHUNK_SIZE);
      const chunkObj = {};
      for (const k of slice) chunkObj[k] = map[k];
      toPut[SAMPLE_CACHE_PREFIX + i] = JSON.stringify(chunkObj);
    }
    toPut[SAMPLE_CACHE_META] = JSON.stringify({ chunks: chunks, total: keys.length });

    // putAll — быстрее, чем put в цикле
    cache.putAll(toPut, SAMPLE_CACHE_TTL);
    Logger.log('getSamplesIndex: закэшировано ' + keys.length + ' заказов в ' + chunks + ' чанков');
  } catch (e) {
    Logger.log('getSamplesIndex: не удалось закэшировать — ' + e.message);
  }

  return map;
}

/**
 * Сброс кэша образцов — вызывать триггером в 11–12.
 */
function refreshSamplesCache() {
  const cache = CacheService.getScriptCache();
  const metaRaw = cache.get(SAMPLE_CACHE_META);
  const keysToRemove = [SAMPLE_CACHE_META];
  if (metaRaw) {
    try {
      const meta = JSON.parse(metaRaw);
      for (let i = 0; i < (meta.chunks || 0); i++) {
        keysToRemove.push(SAMPLE_CACHE_PREFIX + i);
      }
    } catch (e) {}
  }
  // На всякий случай — до 50 возможных чанков
  for (let i = 0; i < 50; i++) keysToRemove.push(SAMPLE_CACHE_PREFIX + i);
  cache.removeAll([...new Set(keysToRemove)]);

  const idx = getSamplesIndex();
  if (idx.error) {
    Logger.log('refreshSamplesCache: ' + idx.error);
  } else {
    Logger.log('refreshSamplesCache: закэшировано ' + Object.keys(idx).length + ' заказов — ' + new Date());
  }
}

// ============================================================
// ОТЧЁТЫ
// ============================================================
function getMySalaryByPeriod(token, painterName, mode, week, dateFrom, dateTo) {
  try {
    const user = getUserByToken(token);
    if (!user) return { error: 'Сессия истекла' };
    const data = getAllWorksRows();
    if (data.length === 0) return { items: [], total: 0, name: user.name };

    const items = [];
    let total = 0;
    const fromTime = dateFrom ? toStartOfDay(dateFrom) : 0;
    const toTime = dateTo ? toStartOfDay(dateTo) : 0;

    for (const row of data) {
      const [weekNum, date, order, position, executor, operation, g, profile, paint, sides, m2Per, mpPer, m2Total, rate, sum] = row;

      if (isBrigadierRole(user.role)) {
        if (painterName && String(executor || '').trim() !== String(painterName).trim()) continue;
      } else {
        if (String(executor || '').trim() !== String(user.name).trim()) continue;
      }

      let match = false;
      if (mode === 'week') match = String(weekNum) === String(week);
      else if (mode === 'day' || mode === 'range') {
        const d = parseDate(date);
        if (d) {
          const t = toStartOfDay(d);
          match = (fromTime === 0 || t >= fromTime) && (toTime === 0 || t <= toTime);
        }
      }
      if (!match) continue;

      const itemTotal = parseFloat(sum) || 0;
      items.push({
        date: formatCellDate(date), week: String(weekNum), painter: executor || '',
        order: order || '', position: position || '', profile: profile || '',
        sloy: row[15] || '', sposob: operation || '',
        rate: parseFloat(rate) || 0,
        m2: m2Total || '', mp: '',
        surface: '', paint: paint || '',
        total: itemTotal, note: ''
      });
      total += itemTotal;
    }

    items.sort((a, b) => {
      const da = parseDate(a.date), db = parseDate(b.date);
      if (da && db) return da - db;
      return 0;
    });
    return { items, total, name: painterName || user.name };
  } catch (err) {
    return { error: 'Ошибка: ' + err.message };
  }
}

function getMySalaryOptions(token, painterName) {
  const user = getUserByToken(token);
  if (!user) return { error: 'Сессия истекла' };
  const data = getAllWorksRows();
  if (data.length === 0) return { weeks: [], name: user.name };
  const weeks = new Set();
  for (const row of data) {
    const weekNum = row[0], executor = row[4];
    if (!weekNum) continue;
    if (isBrigadierRole(user.role)) weeks.add(String(weekNum));
    else if (String(executor || '').trim() === String(user.name).trim()) weeks.add(String(weekNum));
  }
  return { weeks: [...weeks].sort((a, b) => Number(b) - Number(a)), name: user.name };
}

function getPainterWeekSummary(token, painterName, week) {
  const user = getUserByToken(token);
  if (!user) return { error: 'Сессия истекла' };
  const data = getAllWorksRows();
  if (data.length === 0) return { items: [], total: 0, name: painterName, week: week };
  const items = [];
  let total = 0;
  for (const row of data) {
    const [weekNum, date, order, position, executor, operation, g, profile, paint, sides, m2Per, mpPer, m2Total, rate, sum] = row;
    if (String(weekNum) !== String(week)) continue;
    if (String(executor || '').trim() !== String(painterName).trim()) continue;
    const itemTotal = parseFloat(sum) || 0;
    items.push({
      date: formatCellDate(date), order: order || '', position: position || '',
      profile: profile || '', sloy: row[15] || '', sposob: operation || '',
      m2: m2Total || '', mp: '', surface: '', paint: paint || '',
      rate: parseFloat(rate) || 0, total: itemTotal, note: ''
    });
    total += itemTotal;
  }
  items.sort((a, b) => {
    const da = parseDate(a.date), db = parseDate(b.date);
    if (da && db) return da - db;
    return 0;
  });
  return { items, total, name: painterName, week: week };
}

function getPaintersList(token) {
  const user = getUserByToken(token);
  if (!user) return { error: 'Сессия истекла' };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PRICE);
  if (!sheet || sheet.getLastRow() < 2) return { painters: [] };
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 11).getValues();
  const painters = [...new Set(
    data
      .filter(row => !hasAccess(row[10]))
      .map(row => String(row[0] || '').trim())
      .filter(Boolean)
  )].sort();
  return { painters };
}

function getWeeksList(token) {
  const user = getUserByToken(token);
  if (!user) return { error: 'Сессия истекла' };
  const rows = getAllWorksRows();
  if (rows.length === 0) return { weeks: [] };
  const weeks = [...new Set(rows.map(r => String(r[0] || '').trim()).filter(Boolean))];
  weeks.sort((a, b) => Number(b) - Number(a));
  return { weeks };
}

// ============================================================
// АРХИВ
// ============================================================
function archiveWeek(targetWeek) {
  const weekNum = Number(targetWeek);
  if (!weekNum || weekNum <= 0) return { success: false, error: 'Неверная неделя' };

  const lock = LockService.getScriptLock();
  try { lock.tryLock(LOCK_TIMEOUT_MS); } catch (e) { return { success: false, error: 'Сервер занят' }; }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_WORKS);
    let archive = ss.getSheetByName(SHEET_ARCHIVE);
    if (!archive) archive = ss.insertSheet(SHEET_ARCHIVE);

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { success: false, error: 'Нет данных в журнале' };

    const data = sheet.getRange(2, 1, lastRow - 1, 17).getValues(); // +Q
    const toArchive = [], rowsToDelete = [];
    for (let i = 0; i < data.length; i++) {
      if (Number(data[i][0]) === weekNum) {
        toArchive.push(data[i]);
        rowsToDelete.push(i + 2);
      }
    }
    if (toArchive.length === 0) return { success: false, error: 'Нет данных за неделю ' + weekNum };

    if (archive.getLastRow() < 1) {
      archive.getRange(1, 1, 1, 17).setValues([sheet.getRange(1, 1, 1, 17).getValues()[0]]);
    }

    const archStart = archive.getLastRow() + 1;
    archive.getRange(archStart, 1, toArchive.length, 17).setValues(toArchive);

    const archFormulas = [];
    for (let i = 0; i < toArchive.length; i++) {
      const aRow = archStart + i;
      const srcRow = rowsToDelete[i];
      const formulasRow = [];
      for (let col = 8; col <= 15; col++) {
        const f = sheet.getRange(srcRow, col).getFormula();
        if (f) {
          formulasRow.push(f.replace(new RegExp(`([A-Z]+)${srcRow}(?![0-9])`, 'g'), `$1${aRow}`));
        } else {
          formulasRow.push(sheet.getRange(srcRow, col).getValue());
        }
      }
      archFormulas.push(formulasRow);
    }
    archive.getRange(archStart, 8, archFormulas.length, 8).setFormulas(archFormulas);

    rowsToDelete.sort((a, b) => b - a);
    rowsToDelete.forEach(r => sheet.deleteRow(r));
        // Строки удалены — кэш lastDataRow устарел
    PropertiesService.getScriptProperties().deleteProperty('WORKS_LAST_ROW');

    return { success: true, week: weekNum, archived: toArchive.length };
  } finally {
    lock.releaseLock();
  }
}

function promptArchive() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const works = ss.getSheetByName(SHEET_WORKS);
  if (!works || works.getLastRow() < 2) {
    ui.alert('В журнале нет данных для архивации.');
    return;
  }

  const data = works.getRange(2, 1, works.getLastRow() - 1, 16).getValues();
  const weeks = [...new Set(
    data.map(r => Number(r[0])).filter(w => w > 0)
  )].sort((a, b) => b - a);

  if (weeks.length === 0) {
    ui.alert('В журнале нет данных о неделях.');
    return;
  }

  const options = weeks.map(w => `<option value="${w}">Неделя ${w}</option>`).join('');
  const html = HtmlService.createHtmlOutput(`
    <div style="font-family:sans-serif;padding:12px">
      <p style="margin:0 0 8px"><b>Выберите неделю для архивации:</b></p>
      <select id="weekSelect" style="width:100%;padding:8px;font-size:14px;margin-bottom:12px">
        ${options}
      </select>
      <div style="display:flex;gap:8px">
        <button onclick="archiveSelected()" style="flex:1;padding:10px;background:#1a73e8;color:white;border:none;border-radius:6px;cursor:pointer">Архивировать</button>
        <button onclick="google.script.host.close()" style="flex:1;padding:10px;background:#eee;border:none;border-radius:6px;cursor:pointer">Отмена</button>
      </div>
      <p id="msg" style="margin-top:12px;color:#c5221f;font-size:13px"></p>
    </div>
    <script>
      function archiveSelected() {
        const w = document.getElementById('weekSelect').value;
        document.getElementById('msg').textContent = 'Архивация...';
        google.script.run
          .withSuccessHandler(function(r) {
            if (r.success) {
              document.getElementById('msg').style.color = '#137333';
              document.getElementById('msg').textContent = 'Готово: неделя ' + r.week + ', строк ' + r.archived;
              setTimeout(function() { google.script.host.close(); }, 1500);
            } else {
              document.getElementById('msg').style.color = '#c5221f';
              document.getElementById('msg').textContent = 'Ошибка: ' + r.error;
            }
          })
          .withFailureHandler(function(err) {
            document.getElementById('msg').style.color = '#c5221f';
            document.getElementById('msg').textContent = 'Ошибка: ' + err.message;
          })
          .archiveWeek(w);
      }
    </script>
  `).setWidth(360).setHeight(220);

  ui.showModalDialog(html, '📦 Архивировать неделю');
}

function getM2Stats(token, painterName, mode, week, dateFrom, dateTo) {
  try {
    const user = getUserByToken(token);
    if (!user) return { error: 'Сессия истекла' };

    const targetPainter = isBrigadierRole(user.role)
      ? String(painterName || '').trim()
      : String(user.name || '').trim();

    const data = getAllWorksRows();
    if (!data || data.length === 0) return { stats: [], total: 0, name: targetPainter || user.name };

    const LAYER_OPS = [
      OP_SHLIF, OP_PV, OP_PV_RAZNO, OP_FREZ,
      OP_GRUNT_CAMERA, OP_GOS_CAMERA, OP_SLOY2_CAMERA,
      OP_PACK
    ];

    const fromTime = dateFrom ? toStartOfDay(dateFrom) : 0;
    const toTime = dateTo ? toStartOfDay(dateTo) : 0;

    const byExecutor = new Map();

    for (const row of data) {
      const [weekNum, date, order, position, executor, operation, g, profile, paint, sides, m2Per, mpPer, m2Total, rate, sum] = row;
      const op = String(operation || '').trim();
      if (!LAYER_OPS.includes(op)) continue;

      const exec = String(executor || '').trim();
      if (!exec) continue;
      if (targetPainter && exec !== targetPainter) continue;

      // Фильтр по периоду
      let match = false;
      if (mode === 'week') match = String(weekNum) === String(week);
      else if (mode === 'day' || mode === 'range') {
        const d = parseDate(date);
        if (d) {
          const t = toStartOfDay(d);
          match = (fromTime === 0 || t >= fromTime) && (toTime === 0 || t <= toTime);
        }
      } else if (mode === 'all') {
        match = true;
      }
      if (!match) continue;

      const m2 = parseFloat(m2Total) || 0;
      const dateKey = formatCellDate(date); // «дд.мм.гггг» — уникальный ключ дня

      if (!byExecutor.has(exec)) {
        byExecutor.set(exec, { m2: 0, count: 0, days: new Set() });
      }
      const entry = byExecutor.get(exec);
      entry.m2 += m2;
      entry.count += 1;
      if (dateKey) entry.days.add(dateKey);
    }

    const stats = [...byExecutor.entries()]
      .map(([executor, v]) => {
        const days = v.days.size;
        const m2 = Math.round(v.m2 * 100) / 100;
        const avg = days > 0 ? Math.round((m2 / days) * 100) / 100 : 0;
        return { executor, m2, count: v.count, days, avgPerDay: avg };
      })
      .sort((a, b) => b.m2 - a.m2);

    const total = stats.reduce((s, x) => s + x.m2, 0);

    return { stats, total: Math.round(total * 100) / 100, name: targetPainter || user.name };
  } catch (err) {
    return { error: 'Ошибка статистики: ' + err.message };
  }
}

// ============================================================
// УТИЛИТЫ
// ============================================================
function parseDate(str) {
  if (!str) return null;
  if (str instanceof Date) return str;
  const s = String(str).trim();
  let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d;
  return null;
}

function toStartOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
}

function formatCellDate(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const s = val.trim();
    if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(s)) return s;
    const d = parseDate(s);
    if (d) return formatDateObj(d);
    return s;
  }
  if (val instanceof Date) return formatDateObj(val);
  return String(val);
}

function formatDateObj(d) {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()}`;
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()}`;
}

function getWeekNumber(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}

// ============================================================
// МЕНЮ
// ============================================================
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('⚙️ Зарплата')
    .addItem('📝 Форма ввода', 'showFormUrl')
    .addItem('📦 Архивировать неделю', 'promptArchive')
    .addSeparator()
    .addItem('🔄 Обновить вид журнала', 'refreshWorksView')
    .addToUi();
}

function generatePepper() {
  const pepper = Utilities.getUuid();
  PropertiesService.getScriptProperties().setProperty('PEPPER', pepper);
  SpreadsheetApp.getUi().alert('PEPPER: ' + pepper);
}

function showPepperForSync() {
  const p = PropertiesService.getScriptProperties().getProperty('PEPPER');
  Logger.log(p ? ('PEPPER = ' + p) : 'PEPPER НЕ ЗАДАН — используется default-pepper');
}


function showFormUrl() {
  const base = 'https://script.google.com/macros/s/AKfycbxdhoKBXdgQDcF7OBFfgJmi8qk1BNjrohbzmsYyd18Z34UKlav8ltL4yuuWKUt7SUL0/exec';
  const html = HtmlService.createHtmlOutput(
    `<p><b>Вход:</b> <a href="${base}" target="_blank">${base}</a></p>`
  ).setWidth(600).setHeight(100);
  SpreadsheetApp.getUi().showModalDialog(html, 'Ссылка');
}
