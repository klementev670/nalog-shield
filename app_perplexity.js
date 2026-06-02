// Глубокий ИИ-агентный поиск цифрового следа компании через Claude + web_search (OSINT-промпт «Налоговый щит» v2.0).
// Функции сохранены под старыми именами (...Perplexity) для совместимости со старыми вызовами в HTML.
// Лучший в мире веб-агент с многошаговым ресёрчем и цитированием источников

async function generateDigitalFootprintPerplexity() {
  const data = (typeof currentCompanyData !== 'undefined') ? currentCompanyData : null;
  if (!data || !data.inn) {
    alert('Сначала загрузите данные о компании (введите ИНН)');
    return;
  }

  const btn = document.getElementById('btn-digfoot-perplexity');
  const status = document.getElementById('digfoot-status');
  const container = document.getElementById('twin-digfoot-result');

  if (btn) { btn.disabled = true; btn.textContent = 'CLAUDE АНАЛИЗИРУЕТ...'; }

  // === Информативный прогресс-бар: таймер + сообщения по этапам ===
  // Реального стрима от Claude нет (один POST-запрос), поэтому показываем
  // прошедшее время + меняющиеся сообщения по таймштампам.
  const startTime = Date.now();
  const stages = [
    { at:   0, msg: 'Определяю сектор по ОКВЭД компании...' },
    { at:  15, msg: 'Шаг 1/6: госреестры — ЕГРЮЛ, прозрачный бизнес, ГИРБО, ЕФРСБ...' },
    { at:  35, msg: 'Шаг 2/6: коммерческие агрегаторы — Rusprofile, Контур.Фокус, list-org...' },
    { at:  55, msg: 'Шаг 3/6: соцсети и мессенджеры — VK, Telegram, YouTube, Дзен...' },
    { at:  75, msg: 'Шаг 4/6: сайты и домены — WHOIS, web.archive, similarweb...' },
    { at:  95, msg: 'Шаг 5/6: HR-след и отзывы — hh.ru, DreamJob, 2gis, Yandex.Карты...' },
    { at: 115, msg: 'Шаг 6/6: секторные источники — лицензии, СРО, маркетплейсы, реестры...' },
    { at: 140, msg: 'Сопоставляю декларацию с цифровым следом...' },
    { at: 165, msg: 'Формирую риск-индикаторы и итоговый отчёт...' },
    { at: 195, msg: 'Финальная сборка отчёта по 22 блокам...' },
    { at: 240, msg: 'Долго... но Claude ещё работает. Не закрывай страницу.' },
    { at: 280, msg: 'Глубокий ресёрч может занять до 5 минут — потерпи.' }
  ];

  if (container) {
    container.innerHTML =
      '<div id="osint-progress" style="padding:24px;border-radius:14px;background:linear-gradient(135deg,rgba(46,64,120,0.06),rgba(124,58,237,0.06));border-left:4px solid #7c3aed">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">'
      +   '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:18px;letter-spacing:1.5px;color:var(--navy)">OSINT-РЕСЁРЧ В РАБОТЕ</div>'
      +   '<div id="osint-timer" style="font-family:monospace;font-size:16px;font-weight:700;color:#7c3aed">00:00</div>'
      + '</div>'
      + '<div style="height:8px;background:rgba(0,0,0,0.06);border-radius:4px;overflow:hidden;margin-bottom:14px">'
      +   '<div id="osint-bar" style="height:100%;width:0%;background:linear-gradient(90deg,#1e3a8a,#7c3aed);transition:width 1s linear"></div>'
      + '</div>'
      + '<div id="osint-stage" style="font-size:13px;color:var(--navy);font-weight:600;margin-bottom:8px">Определяю сектор по ОКВЭД компании...</div>'
      + '<div style="font-size:11px;color:var(--gray);line-height:1.6">'
      +   '<strong>Промпт «Налоговый щит» v2.0:</strong> 18 секторов, 22 блока отчёта, универсальные + секторные риск-индикаторы. '
      +   'Claude использует web_search до 25 раз, генерирует HTML-отчёт.<br>'
      +   '<strong>Ожидание:</strong> обычно 2-4 минуты, иногда до 5.'
      + '</div>'
      + '</div>';
  }

  // Запускаем интервал обновления прогресса
  const ESTIMATED_TOTAL = 210; // секунд (3.5 минуты) — точка где прогресс-бар достигает ~95%
  const progressInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const ss = String(elapsed % 60).padStart(2, '0');
    const timerEl = document.getElementById('osint-timer');
    const barEl = document.getElementById('osint-bar');
    const stageEl = document.getElementById('osint-stage');
    if (timerEl) timerEl.textContent = mm + ':' + ss;
    if (barEl) {
      // Прогресс асимптотически приближается к 100%, никогда не достигая (пока ответа нет)
      const pct = Math.min(98, (elapsed / ESTIMATED_TOTAL) * 100);
      barEl.style.width = pct.toFixed(1) + '%';
    }
    if (stageEl) {
      // Найти последнее по времени сообщение, время которого <= elapsed
      let currentStage = stages[0].msg;
      for (const s of stages) {
        if (elapsed >= s.at) currentStage = s.msg; else break;
      }
      if (stageEl.textContent !== currentStage) {
        stageEl.textContent = currentStage;
      }
    }
  }, 1000);

  // Формируем имена для запроса
  const companyName = data.fullName || data.shortName || data.name || '';
  const directorName = data.director || (data.masruk && data.masruk[0] && data.masruk[0].name) || '';
  let founderNames = [];
  if (Array.isArray(data.founders)) founderNames = data.founders.map(f => f.name).filter(Boolean);
  else if (Array.isArray(data.masuchr)) founderNames = data.masuchr.map(u => u.name).filter(Boolean);

  try {
    const localProxy = (location.protocol === 'file:' || !location.origin || location.origin === 'null')
      ? 'http://localhost:3000'
      : location.origin;

    if (status) status.textContent = 'Запрос отправлен Claude API...';
    const resp = await fetch(localProxy + '/api/digital-footprint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        inn: data.inn,
        companyName: companyName,
        directorName: directorName,
        founderNames: founderNames
      })
    });

    // Остановим прогресс-таймер и заполним до 100%
    clearInterval(progressInterval);
    const barEl = document.getElementById('osint-bar');
    if (barEl) barEl.style.width = '100%';

    const result = await resp.json();

    if (result.error) throw new Error(result.error);

    // Очищаем текст от внутреннего reasoning (Sonar Reasoning Pro иногда добавляет <think>)
    let cleanText = (result.text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    // Если ответ начинается с markdown — конвертируем заголовки в HTML
    if (/^#{1,4}\s/.test(cleanText)) {
      cleanText = cleanText
        .replace(/^####\s+(.+)$/gm, '<h4>$1</h4>')
        .replace(/^###\s+(.+)$/gm, '<h3>$1</h3>')
        .replace(/^##\s+(.+)$/gm, '<h3>$1</h3>')
        .replace(/^#\s+(.+)$/gm, '<h2>$1</h2>')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n\n/g, '</p><p>')
        .replace(/^/, '<p>')
        .replace(/$/, '</p>');
    }

    // Сохраним отчёт глобально чтобы PDF-кнопка его взяла
    window._lastOsintReport = {
      html: cleanText,
      companyName: companyName || data.inn,
      inn: data.inn,
      model: result.model || 'claude-sonnet-4-6',
      date: new Date().toLocaleDateString('ru-RU'),
      tokens: result.tokens,
      citations: result.citations || []
    };

    let html = '<div style="padding:20px;border-radius:14px;background:linear-gradient(135deg,#1e3a8a,#7c3aed);color:#fff;margin-bottom:20px;position:relative">';
    html += '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px">';
    html +=   '<div>';
    html +=     '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:24px;letter-spacing:2px">ЦИФРОВОЙ СЛЕД (ИИ-АГЕНТ CLAUDE)</div>';
    html +=     '<div style="font-size:13px;opacity:.85;margin-top:4px">' + (companyName || data.inn) + '</div>';
    html +=     '<div style="font-size:11px;opacity:.7;margin-top:6px">Модель: ' + (result.model || 'claude-sonnet-4-6');
    html +=     ' | Дата: ' + new Date().toLocaleDateString('ru-RU');
    if (result.tokens) {
      const inT = result.tokens.input_tokens || 0;
      const outT = result.tokens.output_tokens || 0;
      if (inT || outT) html += ' | Токены: ' + (inT + outT);
    }
    if (Array.isArray(result.citations)) html += ' | Источников: ' + result.citations.length;
    html +=     '</div>';
    html +=   '</div>';
    html +=   '<button onclick="downloadOsintAsPDF()" style="background:#fff;color:#1e3a8a;border:none;padding:10px 16px;border-radius:8px;font-weight:700;font-size:12px;cursor:pointer;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,.15)">📥 СКАЧАТЬ PDF</button>';
    html += '</div>';
    html += '</div>';

    html += '<div class="digfoot-ai-report" id="digfoot-ai-content" style="font-size:13px;line-height:1.8;color:var(--navy)">';
    html += cleanText;
    html += '</div>';

    // Список источников целиком убран — ссылки уже встроены в текст отчёта (inline).
    // Большая простыня в конце визуально перегружает и пользователю не нужна.

    if (container) container.innerHTML = html;
    if (status) status.textContent = 'Готово. Источников: ' + (result.citations ? result.citations.length : 0);
  } catch (e) {
    console.error('[Claude OSINT] Ошибка:', e);
    if (container) {
      container.innerHTML = '<div style="padding:18px;border-radius:12px;background:rgba(244,67,54,.06);border-left:4px solid var(--red)">'
        + '<div style="font-size:13px;font-weight:700;color:var(--red);margin-bottom:6px">&#9888; Ошибка ИИ-агента</div>'
        + '<div style="font-size:12px;color:var(--gray);line-height:1.6">' + (e.message || 'Неизвестная ошибка') + '</div>'
        + '<div style="margin-top:10px;font-size:11px;color:var(--gray)">'
        + 'Проверьте: <strong>ANTHROPIC_API_KEY</strong> в Render env vars (получить ключ на <a href="https://console.anthropic.com/settings/keys" target="_blank">console.anthropic.com</a>). Если ключ есть — возможно превышен месячный лимит или нет доступа к web_search.'
        + '</div></div>';
    }
    if (status) status.textContent = 'Ошибка: ' + e.message;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🤖 ГЛУБОКИЙ OSINT-РЕСЁРЧ (CLAUDE)'; }
  }
}

// Обёртка для кнопки в разделе «Проверка контрагентов» — берёт ИНН из input
async function checkContractorPerplexityFromInput() {
  const input = document.getElementById('check-inn-input');
  const inn = input ? input.value.trim() : '';
  if (!inn || (inn.length !== 10 && inn.length !== 12)) {
    alert('Введите корректный ИНН контрагента (10 или 12 цифр)');
    if (input) input.focus();
    return;
  }
  // Пытаемся подтянуть имя/директора если уже есть результаты обычной проверки
  let companyName = '';
  let directorName = '';
  if (typeof window.lastCheckedContractor === 'object' && window.lastCheckedContractor) {
    companyName = window.lastCheckedContractor.name || '';
    directorName = window.lastCheckedContractor.director || '';
  }
  await checkContractorPerplexity(inn, companyName, directorName);
}

// То же самое но для проверки контрагента — переиспользует currentContractor если есть
async function checkContractorPerplexity(inn, companyName, directorName) {
  const containerId = 'contractor-digfoot-result';
  const container = document.getElementById(containerId);
  if (container) {
    container.innerHTML = '<div style="text-align:center;padding:30px"><div class="spinner"></div>'
      + '<div style="margin-top:12px;font-size:12px;color:var(--gray)">ИИ-агент Claude исследует контрагента (90–180 сек)...</div></div>';
  }

  try {
    const localProxy = (location.protocol === 'file:' || !location.origin || location.origin === 'null')
      ? 'http://localhost:3000'
      : location.origin;
    const resp = await fetch(localProxy + '/api/digital-footprint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inn: inn, companyName: companyName || '', directorName: directorName || '' })
    });
    const result = await resp.json();
    if (result.error) throw new Error(result.error);

    let cleanText = (result.text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    let html = '<div class="digfoot-ai-report" style="font-size:12px;line-height:1.7;color:var(--navy);padding:14px;background:#fff;border-radius:10px;border:1px solid #e5e7eb">';
    html += cleanText;
    // Список источников убран — ссылки уже inline в тексте.
    html += '</div>';
    if (container) container.innerHTML = html;
  } catch (e) {
    if (container) {
      container.innerHTML = '<div style="padding:14px;border-radius:10px;background:rgba(244,67,54,.06);border-left:4px solid var(--red);font-size:12px;color:var(--red)">Ошибка: ' + e.message + '</div>';
    }
  }
}

// === Экспорт OSINT-отчёта в PDF (через window.print в новой вкладке) ===
function downloadOsintAsPDF() {
  const r = window._lastOsintReport;
  if (!r || !r.html) { alert('Отчёт ещё не сгенерирован'); return; }

  const w = window.open('', '_blank');
  if (!w) { alert('Браузер заблокировал всплывающее окно — разрешите popups для этого сайта'); return; }

  // Список источников в PDF не выводится — ссылки уже встроены inline в текст отчёта.
  const citationsBlock = '';

  const filename = 'Налоговый_щит_' + (r.inn || 'отчёт') + '_' + r.date.replace(/\./g, '-') + '.pdf';

  w.document.write('<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>' +
    'Налоговый щит — ' + (r.companyName || r.inn) + '</title>' +
    '<style>' +
    '@page { size: A4; margin: 18mm 15mm; }' +
    'body { font-family: "Segoe UI", "Helvetica", Arial, sans-serif; color: #1a1a1a; line-height: 1.6; font-size: 11pt; max-width: 800px; margin: 0 auto; padding: 16px; }' +
    'h1 { font-size: 20pt; color: #1e3a8a; border-bottom: 2px solid #7c3aed; padding-bottom: 8px; margin-bottom: 4px; }' +
    'h2 { font-size: 15pt; color: #1e3a8a; margin-top: 22px; margin-bottom: 8px; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; }' +
    'h3 { font-size: 12pt; color: #2E4078; margin-top: 14px; margin-bottom: 6px; }' +
    'p { margin: 6px 0; }' +
    'ul, ol { margin: 6px 0 6px 20px; padding: 0; }' +
    'li { margin: 3px 0; }' +
    'table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 10pt; }' +
    'th, td { border: 1px solid #d0d0d0; padding: 6px 10px; text-align: left; vertical-align: top; }' +
    'th { background: #f3f4f6; font-weight: 600; color: #1e3a8a; }' +
    'strong { color: #1e3a8a; }' +
    'a { color: #2563eb; text-decoration: none; word-break: break-word; }' +
    'a:hover { text-decoration: underline; }' +
    '.meta { font-size: 9pt; color: #666; margin-bottom: 20px; }' +
    '.sources { margin-top: 28px; padding-top: 14px; border-top: 2px solid #7c3aed; }' +
    '.sources ol { font-size: 9pt; line-height: 1.5; }' +
    '.print-btn { position: fixed; top: 16px; right: 16px; background: #FF751F; color: #fff; border: none; padding: 12px 22px; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer; box-shadow: 0 4px 14px rgba(255,117,31,.4); z-index: 9999; }' +
    '@media print { .print-btn { display: none; } body { padding: 0; max-width: 100%; } }' +
    '</style></head><body>' +
    '<button class="print-btn" onclick="window.print()">Сохранить как PDF</button>' +
    '<h1>Налоговый щит — Цифровой след</h1>' +
    '<div class="meta">' +
      '<strong>' + (r.companyName || '') + '</strong><br>' +
      'ИНН: ' + (r.inn || '—') + ' | Модель: ' + (r.model || 'claude') + ' | Дата сбора: ' + (r.date || '') +
    '</div>' +
    r.html +
    citationsBlock +
    '<script>setTimeout(function(){ window.print(); }, 500);<\/script>' +
    '</body></html>');
  w.document.close();
}
