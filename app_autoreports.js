// ===== АВТОРАСПОЗНАВАНИЕ ОТЧЁТНОСТИ =====
// Принимает пачку файлов, по содержимому распознаёт вид отчёта и период,
// автоматически вызывает существующие handler'ы (handleDeclXML / handleNDFLXML / handleBuhXML / handleDTFile / handleOSVFile)

// КНД-коды деклараций ФНС (актуально на 2025–2026, Приказ ФНС от 09.01.2024 № ЕД-7-11/1@)
const KND_CODES = {
  '1151006': { kind: 'profit', label: 'Налог на прибыль', annual: true },
  '1151001': { kind: 'vat',    label: 'НДС',              annual: false },
  '1152017': { kind: 'usn',    label: 'УСН',              annual: true },
  '1151100': { kind: 'ndfl',   label: '6-НДФЛ',           annual: false }, // Приказ ФНС от 09.01.2024
  '1151099': { kind: 'ndfl',   label: '6-НДФЛ (старая)',  annual: false }, // старый код 6-НДФЛ
  '1151111': { kind: 'rsv',    label: 'РСВ',              annual: false }, // Расчёт по страховым взносам
  '0710099': { kind: 'buh',    label: 'Бух. отчётность',         annual: true },
  '0710097': { kind: 'buh',    label: 'Бух. отчётность',         annual: true }, // новая форма 5.04 за 2025+
  '0710095': { kind: 'buh',    label: 'Бух. отчётность',         annual: true },
  '0710094': { kind: 'buh',    label: 'Бух. отчётность (упрощ.)', annual: true },
  '0710096': { kind: 'buh',    label: 'Бух. отчётность (упрощ.)', annual: true }, // новая форма 5.04 за 2025+
};

// Коды периодов ФНС → q1..q4 (для квартальных деклараций)
const PERIOD_TO_QUARTER = {
  '21': 1, '22': 2, '23': 3, '24': 4,             // НДС
  '51': 1, '54': 2, '55': 3, '56': 4,             // НДС (для участников консолидированных групп)
  '31': 2, '33': 3, '34': 4,                       // 6-НДФЛ / РСВ нарастающим итогом
  '50': 4,                                          // последний налоговый период
};

// Префикс имени файла ФНС → КНД (fallback, если в XML не нашли атрибут КНД)
const FILENAME_PREFIX_TO_KND = {
  'NO_NDS_':     '1151001', // НДС
  'NO_NDFL6_':   '1151100', // 6-НДФЛ (актуальная форма, Приказ ФНС от 09.01.2024)
  'NO_NDFL_':    '1151100', // 6-НДФЛ
  'NO_RASCHSV_': '1151111', // РСВ
  'NO_RSV_':     '1151111', // РСВ
  'NO_PRIB_':    '1151006', // Налог на прибыль
  'NO_USN_':     '1152017', // УСН
  'NO_BOUPR_':   '0710096', // Бух. отчётность упрощённая (новая форма 5.04)
  'NO_BOFR_':    '0710097', // Бух. отчётность полная (новая форма 5.04)
  'NO_BUHGR_':   '0710099', // Бух. отчётность (старое имя)
  'NO_BUH_3_':   '0710094', // Бух. отчётность упрощённая (старое имя)
  'NO_BUHOTCH_': '0710099',
};

// Парсинг имени файла ФНС: NO_<TYPE>_<НО>_<НО>_<ИННКПП>_<YYYYMMDD>_<UUID>.xml
function _classifyXMLByName(name) {
  if (!name) return null;
  const upper = name.toUpperCase();
  let knd = null;
  for (const prefix of Object.keys(FILENAME_PREFIX_TO_KND)) {
    if (upper.startsWith(prefix)) { knd = FILENAME_PREFIX_TO_KND[prefix]; break; }
  }
  if (!knd) return null;

  const dateMatch = name.match(/_(\d{8})_/);
  let year = null, quarter = null;
  if (dateMatch) {
    const y = parseInt(dateMatch[1].slice(0, 4), 10);
    const m = parseInt(dateMatch[1].slice(4, 6), 10);
    // Дата сдачи отчёта → отчётный период (приходит в следующем за периодом квартале)
    if (m >= 1 && m <= 3)        { year = y - 1; quarter = 4; }
    else if (m >= 4 && m <= 6)   { year = y;     quarter = 1; }
    else if (m >= 7 && m <= 9)   { year = y;     quarter = 2; }
    else if (m >= 10 && m <= 12) { year = y;     quarter = 3; }
    // Годовые формы: всегда сдают в следующем году
    if (['1151006','1152017','0710099','0710094','0710095'].includes(knd)) {
      year = y - 1;
      quarter = null;
    }
  }
  return { knd, year, quarter };
}

// Чтение шапки XML с поддержкой windows-1251 (типично для деклараций ФНС)
async function _readXmlHead(file) {
  const buf = await file.arrayBuffer();
  const slice = buf.slice(0, Math.min(65536, buf.byteLength));
  // Определяем кодировку по preamble <?xml encoding="..."?>
  const asciiPreview = new TextDecoder('ascii', { fatal: false }).decode(slice).slice(0, 200).toLowerCase();
  const encMatch = asciiPreview.match(/encoding\s*=\s*["']([^"']+)["']/);
  const enc = encMatch ? encMatch[1].toLowerCase() : 'utf-8';
  const decoderName = (enc === 'windows-1251' || enc === 'cp1251') ? 'windows-1251' : 'utf-8';
  try {
    return new TextDecoder(decoderName).decode(slice);
  } catch (e) {
    // Если кодировка не поддержана — пробуем оба варианта
    try { return new TextDecoder('windows-1251').decode(slice); }
    catch(e2) { return new TextDecoder('utf-8').decode(slice); }
  }
}

// === Парсинг XML декларации: вытаскиваем КНД, год, период ===
async function _classifyXML(file) {
  const head = await _readXmlHead(file);
  // Атрибут КНД: поддерживаем кириллицу/латиницу и пробелы вокруг знака равно
  const kndMatch = head.match(/(?:КНД|KND)\s*=\s*['"](\d{7})['"]/i);
  const yearMatch = head.match(/(?:ОтчетГод|ОтчётГод|OtchetGod)\s*=\s*['"](\d{4})['"]/i);
  const periodMatch = head.match(/(?:Период|Period)\s*=\s*['"](\d{2})['"]/i);
  const innMatch = head.match(/(?:ИНН(?:НП|ЮЛ|ФЛ)?|INN(?:NP|UL|FL)?)\s*=\s*['"](\d{10,12})['"]/i);

  let knd = kndMatch && kndMatch[1];
  let meta = KND_CODES[knd];

  // Fallback по имени файла ФНС
  let nameInfo = null;
  if (!meta) {
    nameInfo = _classifyXMLByName(file.name);
    if (nameInfo) {
      knd = nameInfo.knd;
      meta = KND_CODES[knd];
    }
  }

  if (!meta) return { ok: false, reason: knd ? 'Неизвестный КНД ' + knd : 'Не найден код КНД', file };

  const year = yearMatch ? parseInt(yearMatch[1], 10) : (nameInfo ? nameInfo.year : null);
  const periodCode = periodMatch ? periodMatch[1] : null;
  const quarter = periodCode && PERIOD_TO_QUARTER[periodCode]
    ? PERIOD_TO_QUARTER[periodCode]
    : (nameInfo ? nameInfo.quarter : null);
  const inn = innMatch ? innMatch[1] : null;
  return { ok: true, knd, kind: meta.kind, label: meta.label, year, quarter, periodCode, inn, file };
}

// === Excel/CSV: пытаемся понять — ОСВ или 1С-выгрузка ===
async function _classifySpreadsheet(file) {
  // Читаем первые строки для эвристики. SheetJS уже подключён в проекте (XLSX global).
  try {
    const buf = await file.arrayBuffer();
    if (typeof XLSX === 'undefined') {
      // Fallback: только по имени файла
      return _classifyByName(file);
    }
    const wb = XLSX.read(buf, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const csv = XLSX.utils.sheet_to_csv(ws).slice(0, 4000).toLowerCase();
    if (/оборотно[-\s]сальдов|осв\b|сч[её]т.+оборот/i.test(csv) ||
        /\b60\b|\b62\b|\b76\b|\b66\b/.test(csv) && /сальдо|оборот/.test(csv)) {
      return { ok: true, kind: 'osv', label: 'ОСВ', file };
    }
    if (/контрагент|инн|выручк|расход/.test(csv)) {
      return { ok: true, kind: 'dt', label: 'Выгрузка 1С (Excel)', file };
    }
    return _classifyByName(file);
  } catch(e) {
    return _classifyByName(file);
  }
}

function _classifyByName(file) {
  const n = (file.name || '').toLowerCase();
  if (/осв|оборотн[оы][-_]?сальд/i.test(n)) return { ok: true, kind: 'osv', label: 'ОСВ (по имени файла)', file };
  if (/1с|1c|database|backup/i.test(n)) return { ok: true, kind: 'dt', label: 'База 1С (по имени файла)', file };
  return { ok: false, reason: 'Не удалось определить тип файла', file };
}

// === Главная точка входа: пачка файлов из <input multiple> или drag&drop ===
async function autoDispatchFiles(fileList) {
  if (!fileList || !fileList.length) return;
  const files = Array.from(fileList);
  const results = document.getElementById('autoload-results');
  if (results) {
    results.style.display = 'block';
    results.innerHTML = '<div style="font-size:13px;font-weight:600;color:var(--navy);margin-bottom:8px">Распознавание ' + files.length + ' файлов…</div>';
  }

  const items = [];
  for (const file of files) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    let info;
    if (ext === 'xml') {
      info = await _classifyXML(file);
    } else if (ext === 'dt') {
      info = { ok: true, kind: 'dt', label: 'База 1С (.dt)', file };
    } else if (['xls', 'xlsx', 'csv'].includes(ext)) {
      info = await _classifySpreadsheet(file);
    } else {
      info = { ok: false, reason: 'Неподдерживаемый формат: .' + ext, file };
    }
    items.push(info);
  }

  // Диспетчеризация: для каждого файла зовём существующий handler
  let dispatched = 0, failed = 0;
  for (const it of items) {
    if (!it.ok) { failed++; continue; }
    try {
      _dispatch(it);
      dispatched++;
    } catch(e) {
      console.error('autodispatch error:', e);
      it.ok = false; it.reason = 'Ошибка обработки: ' + e.message;
      failed++;
    }
  }

  // Рендер таблицы результатов
  if (results) _renderResults(results, items, dispatched, failed);
}

function _dispatch(info) {
  const f = info.file;
  switch (info.kind) {
    case 'profit':
      if (info.year) {
        if (typeof handleDeclXML === 'function') handleDeclXML(f, 'profit', info.year);
      }
      break;
    case 'vat':
      if (info.year && info.quarter) {
        if (typeof handleDeclXML === 'function') handleDeclXML(f, 'vat', info.year + 'q' + info.quarter);
      }
      break;
    case 'usn':
      if (info.year) {
        if (typeof handleDeclXML === 'function') handleDeclXML(f, 'usn', info.year);
      }
      break;
    case 'ndfl':
      if (info.year) {
        if (typeof handleNDFLXML === 'function') handleNDFLXML(f, info.year);
      }
      break;
    case 'buh':
      if (info.year) {
        if (typeof handleBuhXML === 'function') handleBuhXML(f, info.year);
      }
      break;
    case 'rsv':
      if (info.year) {
        if (typeof handleRSVXML === 'function') handleRSVXML(f, info.year);
      }
      break;
    case 'osv':
      if (typeof handleOSVFile === 'function') handleOSVFile(f);
      break;
    case 'dt':
      if (typeof handleDTFile === 'function') handleDTFile(f);
      break;
  }

  // Подсветка соответствующего окошка зелёным
  const id = _slotId(info);
  if (id) {
    const slot = document.getElementById(id);
    if (slot) {
      slot.style.borderColor = 'var(--green)';
      slot.style.background = 'rgba(34,197,94,.05)';
      const status = document.getElementById(id + '-status');
      if (status) status.textContent = '✓ ' + (f.name.length > 24 ? f.name.slice(0, 22) + '…' : f.name);
    }
  }
}

function _slotId(info) {
  switch (info.kind) {
    case 'profit': return 'decl-profit-' + info.year;
    case 'vat':    return 'decl-vat-' + info.year + 'q' + info.quarter;
    case 'usn':    return 'decl-usn-' + info.year;
    case 'ndfl':   return 'ndfl-' + info.year;
    case 'rsv':    return 'rsv-' + info.year;
    case 'buh':    return 'buh-' + info.year;
    default:       return null;
  }
}

function _renderResults(container, items, ok, fail) {
  const ICONS = {profit:'📊', vat:'💰', usn:'📋', ndfl:'👥', rsv:'🛡', buh:'📈', osv:'📒', dt:'🗄'};
  let h = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><strong style="font-size:14px;color:var(--navy)">Результат распознавания</strong>';
  h += '<span style="font-size:12px"><span style="color:var(--green);font-weight:600">' + ok + ' распознано</span> · <span style="color:var(--red);font-weight:600">' + fail + ' не распознано</span></span></div>';

  h += '<table style="width:100%;font-size:12px;border-collapse:collapse">';
  h += '<thead><tr style="background:rgba(46,64,120,.05);text-align:left"><th style="padding:6px 10px">Файл</th><th style="padding:6px 10px">Вид отчёта</th><th style="padding:6px 10px">Период</th><th style="padding:6px 10px">Статус</th></tr></thead><tbody>';

  items.forEach(it => {
    const icon = ICONS[it.kind] || '📄';
    const file = it.file.name;
    const period = it.ok ? (it.year ? (it.quarter ? it.year + ' Q' + it.quarter : it.year + ' (год)') : '—') : '—';
    let status, sclass;
    if (!it.ok) { status = '⚠ ' + it.reason; sclass = 'color:var(--red)'; }
    else if (it.note) { status = '⚠ ' + it.note; sclass = 'color:var(--orange)'; }
    else if (!it.year && (it.kind !== 'osv' && it.kind !== 'dt')) { status = '⚠ Год не определён'; sclass = 'color:var(--orange)'; }
    else { status = '✓ Загружено'; sclass = 'color:var(--green);font-weight:600'; }
    h += '<tr style="border-top:1px solid rgba(46,64,120,.06)">';
    h += '<td style="padding:6px 10px">' + icon + ' <span style="font-size:11px">' + file + '</span></td>';
    h += '<td style="padding:6px 10px">' + (it.label || '—') + '</td>';
    h += '<td style="padding:6px 10px">' + period + '</td>';
    h += '<td style="padding:6px 10px;' + sclass + '">' + status + '</td>';
    h += '</tr>';
  });
  h += '</tbody></table>';
  container.innerHTML = h;
}

// === Drag & Drop на зону загрузки ===
(function _wireDnD(){
  const zone = document.getElementById('autoload-zone');
  if (!zone) return; // если ещё не отрендерилось — попробуем позже
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.style.background = 'rgba(255,117,31,.12)'; });
  zone.addEventListener('dragleave', e => { zone.style.background = 'rgba(255,117,31,.04)'; });
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.style.background = 'rgba(255,117,31,.04)';
    if (e.dataTransfer && e.dataTransfer.files) autoDispatchFiles(e.dataTransfer.files);
  });
})();
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    const zone = document.getElementById('autoload-zone');
    if (zone && !zone._wired) {
      zone._wired = true;
      zone.addEventListener('dragover', e => { e.preventDefault(); zone.style.background = 'rgba(255,117,31,.12)'; });
      zone.addEventListener('dragleave', () => { zone.style.background = 'rgba(255,117,31,.04)'; });
      zone.addEventListener('drop', e => {
        e.preventDefault();
        zone.style.background = 'rgba(255,117,31,.04)';
        if (e.dataTransfer && e.dataTransfer.files) autoDispatchFiles(e.dataTransfer.files);
      });
    }
  });
}
