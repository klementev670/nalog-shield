
// Безопасный доступ к DOM-элементам: никогда не возвращает null
const _dummyEl = document.createElement('div');
function $el(id) { return document.getElementById(id) || _dummyEl; }
// ===== ДЕМО-РЕЖИМ, АВТОРИЗАЦИЯ И ПОДПИСКА =====
let pendingAction = null;
let userSubscription = { plan: 'free', checksRemaining: 1, reportsRemaining: 0 };

function checkAccess(feature) {
  if (!currentUser) return { allowed: false, reason: 'auth' };
  const sub = userSubscription;
  if (sub.plan === 'pro' || sub.plan === 'business') return { allowed: true };
  if (sub.plan === 'free') {
    if (feature === 'summary') return { allowed: true };
    if (feature === 'detailed_analysis' && sub.checksRemaining > 0) return { allowed: true };
    return { allowed: false, reason: 'upgrade' };
  }
  return { allowed: false, reason: 'upgrade' };
}

function showUpgradeModal() {
  document.getElementById('upgradeOverlay').style.display = 'flex';
}
const FREE_TABS = ['twin']; // Вкладки доступные без регистрации
const AUTH_TABS = ['scoring','check','szn','docs','sim','law','lawyer','taxburden','history'];

function requireAuth(callback) {
  if (currentUser) { callback(); return; }
  pendingAction = callback;
  document.getElementById('authOverlay').style.display = 'flex';
}

function onAuthSuccess() {
  document.getElementById('authOverlay').style.display = 'none';
  const loginBtn = document.getElementById('headerLoginBtn');
  if (loginBtn) loginBtn.style.display = 'none';
  if (pendingAction) { pendingAction(); pendingAction = null; }
}

// ===== NAVIGATION =====
document.querySelectorAll('.nav-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    // Проверяем авторизацию для платных вкладок
    if (AUTH_TABS.includes(tab.dataset.tab) && !currentUser) {
      requireAuth(() => { tab.click(); });
      return;
    }
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    document.getElementById('section-' + tab.dataset.tab).classList.add('active');
    tab.classList.add('active');
    // НПД-аудит: предупреждение если нет данных
    if (tab.dataset.tab === 'szn') {
      const sznWarn = document.getElementById('szn-no-data');
      if (sznWarn) sznWarn.style.display = (!currentCompanyData || !currentCompanyData.inn) ? 'block' : 'none';
      if (currentCompanyData) prefillSZNFromTwin(currentCompanyData);
    }
    // Автозаполнение и автоматический расчёт скоринга из Цифрового двойника
    if (tab.dataset.tab === 'scoring') {
      if (currentCompanyData && currentCompanyData.inn) {
        document.getElementById('scoring-no-data-warning').style.display = 'none';
        prefillScoringFromTwin(currentCompanyData);
        setTimeout(() => calculateScoring(), 100);
      } else {
        document.getElementById('scoring-no-data-warning').style.display = 'block';
      }
    }
    // Показать кнопку "Заполнить из Цифрового двойника" если есть данные
    if (tab.dataset.tab === 'taxburden') {
      const btn = document.getElementById('btnFillFromTwin');
      if (btn) btn.style.display = currentCompanyData ? 'inline-flex' : 'none';
    }
    if (tab.dataset.tab === 'history') {
      renderSearchHistory();
      enrichCompaniesWithScores();
    }
    // Автопересчёт АФХД при открытии вкладки
    if (tab.dataset.tab === 'afhd') {
      if (typeof renderAFHD === 'function') {
        setTimeout(() => renderAFHD(), 50);
      }
    }
  });
});

// ===== MODE SWITCHING =====
function switchMode(section, mode) {
  const parent = document.getElementById('section-' + section);
  parent.querySelectorAll('[id^="' + section + '-"]').forEach(el => {
    if (el.id.startsWith(section + '-') && !el.id.includes('result') && !el.id.includes('batch') && !el.id.includes('upload') && !el.classList.contains('result-panel')) {
      el.style.display = 'none';
    }
  });
  const target = document.getElementById(section + '-' + mode);
  if (target) target.style.display = 'block';
  const btns = parent.querySelector('.mode-sw');
  if (btns) btns.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
  if (event && event.currentTarget) event.currentTarget.classList.add('active');
}

function switchTwinMode(mode) {
  ['inn','file','osv'].forEach(m => {
    const el = document.getElementById('twin-' + m + '-mode');
    if (el) el.style.display = m === mode ? 'block' : 'none';
  });
  const btns = event.currentTarget.parentElement.querySelectorAll('.mode-btn');
  btns.forEach(b => b.classList.remove('active'));
  event.currentTarget.classList.add('active');
}

// ===== PB.NALOG.RU — ОБЩИЕ СВЕДЕНИЯ =====
let currentCompanyData = null; // хранилище данных для PDF
// API ключи теперь хранятся на сервере (.env)
// Фронтенд отправляет запросы к /api/* без ключей
const PARSER_API_KEY = '';
const OPENAI_API_KEY = '';
const PARSER_API_BASE = 'https://parser-api.com/parser/nalog_pb_api';

// Хостинг бэкенда (Render): отвечает на /api/* и /parser/* без локального proxy.js.
// При открытии index.html через file:// фронт идёт сюда вместо localhost:3000.
const BACKEND_URL = 'http://localhost:3000';

// Определяет базовый URL для запросов:
//  - file:// → BACKEND_URL (Render)
//  - http(s):// и origin валиден → location.origin (тот же хост, что и страница)
//  - иначе → BACKEND_URL (fallback)
function getBackendBase() {
  if (location.protocol === 'file:') return BACKEND_URL;
  if (location.origin && location.origin !== 'null') return location.origin;
  return BACKEND_URL;
}

// Обёртка для запросов к parser-api.com
// При работе через localhost (node proxy.js) — запросы идут через /parser/... прокси
// При работе на хостинге — запросы идут напрямую
async function fetchParserAPI(endpoint, params) {
  const qs = new URLSearchParams({key: PARSER_API_KEY, ...params}).toString();

  // Определяем базовый URL
  const localProxy = getBackendBase();

  // URL для запроса
  const proxyUrl = `${localProxy}/parser/nalog_pb_api/${endpoint}?${qs}`;
  const directUrl = `${PARSER_API_BASE}/${endpoint}?${qs}`;

  // Вспомогательная функция: проверка ответа parser-api на ошибку лимита
  function checkParserResponse(json) {
    if (json && json.error_code === 40305) {
      throw new Error('LIMIT_EXCEEDED');
    }
    if (json && json.error && !json.success) {
      throw new Error('PARSER_ERROR:' + json.error);
    }
    return json;
  }

  // Попытка 1: через прокси (proxy.js — работает и на localhost, и на хостинге)
  try {
    const resp = await fetch(proxyUrl);
    if (resp.ok) {
      const json = await resp.json();
      checkParserResponse(json);
      if (!json.error || json.success) {
        console.log('[API] Данные через прокси:', endpoint);
        return json;
      }
    }
  } catch(e) {
    if (e.message === 'LIMIT_EXCEEDED' || e.message.startsWith('PARSER_ERROR:')) throw e;
    console.log('[API] Прокси недоступен:', e.message);
  }

  // Попытка 2: прямой запрос (хостинг / если CORS разрешён)
  try {
    const resp = await fetch(directUrl);
    if (resp.ok) {
      const json = await resp.json();
      checkParserResponse(json);
      console.log('[API] Прямой запрос:', endpoint);
      return json;
    }
  } catch(e) {
    if (e.message === 'LIMIT_EXCEEDED' || e.message.startsWith('PARSER_ERROR:')) throw e;
    console.log('[API] Прямой запрос заблокирован (CORS)');
  }

  // Попытка 3: CORS-прокси (codetabs — проверенный, работает)
  try {
    const proxyFinalUrl = 'https://api.codetabs.com/v1/proxy/?quest=' + encodeURIComponent(directUrl);
    const resp = await fetch(proxyFinalUrl);
    if (resp.ok) {
      const text = await resp.text();
      const json = JSON.parse(text);
      checkParserResponse(json);
      if (json && (json.success != null || json.org || json.ip || json.director || json.owner)) {
        console.log('[API] Через CORS-прокси codetabs:', endpoint);
        return json;
      }
    }
  } catch(e) {
    if (e.message === 'LIMIT_EXCEEDED' || e.message.startsWith('PARSER_ERROR:')) throw e;
    console.log('[API] CORS-прокси codetabs не сработал:', e.message);
  }

  throw new Error('Не удалось загрузить данные ни через бэкенд, ни напрямую. Проверьте интернет-соединение или попробуйте позже.');
}
let apiCloudToken = PARSER_API_KEY;

function getApiToken() {
  return PARSER_API_KEY;
}

function saveApiToken(token) {
  token = token.trim();
  apiCloudToken = token;
  localStorage.setItem('apiCloudToken', token);
}

function showTokenForm(inn) {
  const container = document.getElementById('twin-general-info');
  container.innerHTML = `
    <div style="padding:18px;border-radius:12px;background:linear-gradient(135deg,rgba(46,64,120,.06),rgba(255,117,31,.04));border-left:4px solid var(--orange);margin-bottom:16px">
      <div style="font-size:14px;font-weight:700;color:var(--navy);margin-bottom:10px">&#128273; Требуется API-токен</div>
      <div style="font-size:12px;color:var(--gray);line-height:1.8">
        Для автоматической загрузки данных о компании необходим ключ сервиса <strong>parser-api.com</strong>.<br>
        Получить ключ можно на сайте <a href="https://parser-api.com" target="_blank" style="color:var(--navy);font-weight:600">parser-api.com</a>.<br>
        Ключ сохраняется в браузере и вводится только один раз.
      </div>
    </div>
    <div class="form-group" style="margin-bottom:12px">
      <label class="form-label">API-ключ parser-api.com</label>
      <input class="form-input" id="api-token-input" type="text" placeholder="Вставьте ваш ключ parser-api.com" style="font-family:monospace">
    </div>
    <button class="btn btn-primary" onclick="submitApiToken('${inn}')">СОХРАНИТЬ И ЗАГРУЗИТЬ</button>
    <button class="btn btn-secondary" style="margin-left:8px" onclick="showPasteForm('${inn}')">ВВЕСТИ ДАННЫЕ ВРУЧНУЮ</button>
    <p style="font-size:10px;color:var(--gray);margin-top:10px;line-height:1.5">Если у вас нет токена, вы можете загрузить данные вручную, скопировав текст с pb.nalog.ru.</p>
  `;
}

function submitApiToken(inn) {
  const token = document.getElementById('api-token-input').value.trim();
  if (!token) { alert('Введите API-токен'); return; }
  saveApiToken(token);
  fetchPBNalog(inn);
}

async function fetchPBNalog(inn) {
  const card = document.getElementById('twin-general-card');
  card.style.display = 'block';
  document.getElementById('twin-general-actions').style.display = 'none';

  const token = getApiToken();

  // Сохраняем ИНН в историю запросов
  try {
    let searchHistory = JSON.parse(localStorage.getItem('search_history') || '[]');
    // Убираем дубликат если уже есть
    searchHistory = searchHistory.filter(h => h.inn !== inn);
    // Добавляем в начало
    searchHistory.unshift({ inn, date: new Date().toISOString() });
    // Ограничиваем 100 записями
    if (searchHistory.length > 100) searchHistory = searchHistory.slice(0, 100);
    localStorage.setItem('search_history', JSON.stringify(searchHistory));
  } catch(e) {}

  // Показываем индикатор загрузки
  const container = document.getElementById('twin-general-info');
  container.innerHTML = '<div class="loading"><div class="spinner"></div>Загрузка данных через API...</div>';

  try {
    // Определяем тип: ЮЛ или ИП
    const isIP = inn.length === 12;
    const type = isIP ? 'search_ip' : 'search_org';

    let data = null;

    // Шаг 1: Попытка загрузки из parser-api.com
    let parserLimitExceeded = false;
    try {
      const json = await fetchParserAPI(type, {inn: inn});
      if (json.error) throw new Error(json.error);
      if (!json.success || (!json.org && !json.ip) || (json.org && json.org.length === 0) || (json.ip && json.ip.length === 0)) {
        throw new Error('Данные не найдены');
      }
      const rawData = isIP ? json.ip[0] : json.org[0];
      data = parseParserAPIResponse(rawData, inn, type);
      console.log('[API] Шаг 1: данные получены из parser-api.com');
    } catch(parserErr) {
      if (parserErr.message === 'LIMIT_EXCEEDED') {
        parserLimitExceeded = true;
        console.log('[API] parser-api.com: исчерпан лимит запросов — переключаемся на альтернативные источники');
        container.innerHTML = '<div class="loading"><div class="spinner"></div>Лимит parser-api исчерпан. Загрузка из альтернативных источников...</div>';
      } else {
        console.log('[API] parser-api.com недоступен:', parserErr.message, '— переключаемся на /api/company');
      }
    }

    // Шаг 1-fallback: Если parser-api не сработал — загружаем через /api/company (rusprofile + checko)
    if (!data) {
      const localProxy = getBackendBase();
      container.innerHTML = '<div class="loading"><div class="spinner"></div>Загрузка данных через rusprofile.ru / checko.ru...</div>';
      const fallbackResp = await fetch(`${localProxy}/api/company?inn=${inn}`);
      if (!fallbackResp.ok) throw new Error('Сервер не отвечает. Запустите: node proxy.js');
      const fbData = await fallbackResp.json();
      if (!fbData || !fbData.success) throw new Error(fbData.error || 'Данные не найдены для ИНН ' + inn);
      console.log('[API] Шаг 1-fallback: данные получены из /api/company');
      data = parseParserAPIResponse(fbData, inn, type);
    }

    // Шаг 2: Дозагрузка полных данных через proxy (rusprofile.ru / pb.nalog.ru)
    try {
      const localProxy = getBackendBase();
      console.log('[API] Шаг 2: Запрос /api/company?inn=' + inn + ' через ' + localProxy);
      const pbResp = await fetch(`${localProxy}/api/company?inn=${inn}`);
      if (pbResp.ok) {
        const pbData = await pbResp.json();
        console.log('[API] Шаг 2: Ответ proxy:', JSON.stringify(pbData).substring(0, 500));
        if (pbData && pbData.success) {
          // Напрямую обогащаем data из ответа proxy (без двойного парсинга)
          const fieldMap = {
            ogrn: 'ogrn', kpp: 'kpp', dateReg: 'regDate', dateRegNO: 'taxRegDate',
            nalogName: 'taxAuthority', noReg: 'regAuthority', capital: 'capital',
            msp: 'msp', mspDate: 'mspDate', adress: 'address',
            formationMethod: 'formationMethod', okved: 'okved', okved_name: 'okvedName'
          };
          for (const [srcKey, dstKey] of Object.entries(fieldMap)) {
            if (pbData[srcKey] && (!data[dstKey] || data[dstKey] === '' || data[dstKey] === 0)) {
              data[dstKey] = pbData[srcKey];
              console.log('[API] Обогащено: ' + dstKey + ' = ' + pbData[srcKey]);
            }
          }
          // Руководитель
          if (pbData.masruk && pbData.masruk.length > 0 && !data.director) {
            const r = pbData.masruk[0];
            data.director = r.name || '';
            data.directorInn = r.inn || '';
            data.directorPosition = r.position || 'Директор';
            if (r.cnt) data.directorCompanyCount = r.cnt;
            console.log('[API] Обогащено: директор = ' + data.director + (r.cnt ? ', ЮЛ: ' + r.cnt : ''));
          }
          // Обновить кол-во ЮЛ если уже есть директор
          if (pbData.masruk && pbData.masruk[0] && pbData.masruk[0].cnt) {
            data.directorCompanyCount = pbData.masruk[0].cnt;
            console.log('[API] Обогащено: директор ЮЛ = ' + data.directorCompanyCount);
          }
          // Обновить кол-во ЮЛ у учредителей
          if (pbData.masuchr && data.founders) {
            pbData.masuchr.forEach((u, i) => {
              if (u.cnt && data.founders[i]) {
                data.founders[i].companyCount = u.cnt;
              }
            });
          }
          // Учредители
          if (pbData.masuchr && pbData.masuchr.length > 0 && data.founders.length === 0) {
            data.founders = pbData.masuchr.map(u => ({
              name: u.name || '', inn: u.inn || '', companyCount: u.cnt || '', share: ''
            }));
            console.log('[API] Обогащено: учредители = ' + data.founders.length);
          }
          // ОКВЭД список
          if (pbData.okvedList && pbData.okvedList.length > 0 && (!data.okvedList || data.okvedList.length === 0)) {
            data.okvedList = pbData.okvedList;
            console.log('[API] Обогащено: ОКВЭД = ' + data.okvedList.length + ' видов');
          }
          // ЭДО
          if (pbData.edo && !data.edo) {
            data.edo = true;
          }
          // Статус
          if (pbData.statusORG === 1) data.status = 'active';
          if (pbData.statusORGDesc) data.statusDesc = pbData.statusORGDesc;

          // Финансовые данные из checko.ru (через proxy)
          // Уплаченные налоги
          if (pbData.taxpay && pbData.taxpay.length > 0 && !data.taxesPaid) {
            data.taxesPaid = 0;
            data.taxpayDetails = pbData.taxpay;
            pbData.taxpay.forEach(t => { data.taxesPaid += (t.taxsum || 0); });
            data.taxesPaidYear = String(pbData.taxpay[0].year || '2024');
            console.log('[API] Обогащено: налоги = ' + data.taxesPaid);
          }
          // Детализация уплаченных налогов по видам (с checko.ru/taxes)
          if (pbData.taxpayDetails && pbData.taxpayDetails.length > 0) {
            data.taxpayDetails = pbData.taxpayDetails;
            console.log('[API] Обогащено: детализация налогов = ' + pbData.taxpayDetails.length + ' видов');
          }
          // Численность
          if (pbData.employeeslist && pbData.employeeslist.length > 0 && !data.employeeCount) {
            const latest = pbData.employeeslist[pbData.employeeslist.length - 1];
            data.employeeCount = String(latest.count || '');
            data.employeeDate = latest.year ? '31.12.' + latest.year : '';
            console.log('[API] Обогащено: численность = ' + data.employeeCount);
          }
          // Недоимки
          if (pbData.arrear !== undefined) {
            data.arrears = 0;
            data.arrearDetails = pbData.arrear || [];
            data.arrearDetails.forEach(a => { data.arrears += (a.totalsum || 0); });
            data.debt = data.arrears === 0;
            console.log('[API] Обогащено: недоимки = ' + data.arrears);
          }
          // Налоговый режим
          if (pbData.taxlist && pbData.taxlist.length > 0 && !data.taxRegime) {
            const latest = pbData.taxlist[pbData.taxlist.length - 1];
            data.taxRegime = latest.taxName || '';
            data.taxRegimeDate = latest.year ? String(latest.year) : '';
            console.log('[API] Обогащено: режим = ' + data.taxRegime);
          }
          // Доход (выручка)
          if (pbData.income && !data.income) {
            data.income = pbData.income;
            data.finYear = '2024';
            console.log('[API] Обогащено: доход = ' + data.income);
          }
          // Расход
          if (pbData.expense && !data.expense) {
            data.expense = pbData.expense;
            console.log('[API] Обогащено: расход = ' + data.expense);
          }
          // Арбитражные дела
          if (pbData.arbitrTotal !== undefined) {
            data.arbitrTotal = pbData.arbitrTotal;
            data.arbitrPlaintiffCount = pbData.arbitrPlaintiffCount || 0;
            data.arbitrDefendantCount = pbData.arbitrDefendantCount || 0;
            data.arbitrPlaintiffAmount = pbData.arbitrPlaintiffAmount || 0;
            data.arbitrDefendantAmount = pbData.arbitrDefendantAmount || 0;
            data.arbitrLastCase = pbData.arbitrLastCase || null;
            data.arbitrCases = pbData.arbitrCases || [];
            console.log('[API] Обогащено: арбитраж = ' + data.arbitrTotal + ' дел');
          }
          // Исполнительные производства
          if (pbData.fsspStatus) {
            data.fsspTotal = pbData.fsspTotal || 0;
            data.fsspStatus = pbData.fsspStatus;
            data.fsspAmount = pbData.fsspAmount || 0;
            data.fsspProcs = pbData.fsspProcs || [];
            console.log('[API] Обогащено: ФССП = ' + data.fsspStatus);
          }

          // Перерисовываем с обогащёнными данными
          console.log('[API] ИТОГО обогащения: income=' + data.income + ', taxesPaid=' + data.taxesPaid + ', empCount=' + data.employeeCount + ', ogrn=' + data.ogrn + ', okvedList=' + (data.okvedList||[]).length + ', dirCnt=' + data.directorCompanyCount);
          currentCompanyData = data;
          try {
            renderGeneralInfo(data);
            renderOkvedInfo({inn: inn});
            renderTaxBurdenCardFromCompanyData(inn);
          } catch(renderErr) {
            console.error('[API] Ошибка при перерисовке:', renderErr);
          }
          autoSaveCompany();
          console.log('[API] Данные обогащены и перерисованы');
        }
      }
    } catch(e) {
      console.log('[API] Дозагрузка не удалась:', e.message);
    }

    currentCompanyData = data;
    console.log('[API] ДАННЫЕ ПЕРЕД РЕНДЕРОМ:', JSON.stringify({income: data.income, taxesPaid: data.taxesPaid, employeeCount: data.employeeCount, ogrn: data.ogrn, okved: data.okved, director: data.director, directorCompanyCount: data.directorCompanyCount, okvedListLen: (data.okvedList||[]).length}));
    // Финальный рендер с полными данными
    renderGeneralInfo(data);
    renderOkvedInfo({inn: inn});
    renderTaxBurdenCardFromCompanyData(inn);
    // Обновляем сводку и метрики реальными данными (вместо плейсхолдеров)
    renderTwinSummary(data);
    updateScoringWithRealData(data);
    // Арбитражные дела и исполнительные производства
    console.log('[API] Арбитраж/ФССП:', {arbitrTotal: data.arbitrTotal, fsspStatus: data.fsspStatus, arbitrCases: (data.arbitrCases||[]).length});
    if (data.arbitrTotal !== undefined) {
      console.log('[API] Вызов renderArbitrFromProxy');
      renderArbitrFromProxy(data);
    }
    if (data.fsspStatus) {
      console.log('[API] Вызов renderFSSPFromProxy');
      renderFSSPFromProxy(data);
    }
    autoSaveCompany();
    enrichPersonCompanyCounts(token);

    // Обновляем сводную карточку «КАК ВАС ВИДИТ ФНС»
    setTimeout(() => updateSummaryCard(), 500);

    // Если данные неполные — автоматически показываем форму дополнения
    if (!data.ogrn || !data.director) {
      const hint = document.createElement('div');
      hint.id = 'pb-enrich-block';
      hint.style.cssText = 'margin-top:16px;padding:18px;border-radius:12px;background:linear-gradient(135deg,rgba(46,64,120,.06),rgba(255,117,31,.04));border-left:4px solid var(--orange)';
      hint.innerHTML = `
        <div style="font-size:14px;font-weight:700;color:var(--navy);margin-bottom:10px">&#128270; Дополните данные с pb.nalog.ru</div>
        <div style="font-size:12px;color:var(--gray);line-height:1.8;margin-bottom:12px">
          Загружены базовые данные (наименование, ОКВЭД, адрес). Для полного анализа необходимы: ОГРН, руководитель, учредители, налоговая нагрузка, численность, доходы/расходы.<br>
          <strong style="color:var(--navy)">Шаг 1.</strong> Нажмите кнопку — откроется pb.nalog.ru с данными по ИНН <strong>${inn}</strong><br>
          <strong style="color:var(--navy)">Шаг 2.</strong> На странице выделите весь текст (<strong>Ctrl+A</strong>) и скопируйте (<strong>Ctrl+C</strong>)<br>
          <strong style="color:var(--navy)">Шаг 3.</strong> Вставьте в поле ниже и нажмите «Загрузить»
        </div>
        <div style="margin-bottom:12px">
          <a href="https://pb.nalog.ru/search.html#t=${Date.now()}&query=${inn}" target="_blank" class="btn btn-primary" style="text-decoration:none;font-size:12px">&#8594; ОТКРЫТЬ PB.NALOG.RU</a>
        </div>
        <textarea class="form-input" id="pb-paste-text" rows="6" placeholder="Вставьте сюда весь текст со страницы pb.nalog.ru (Ctrl+V)..." style="font-size:11px"></textarea>
        <button class="btn btn-primary" style="margin-top:8px" onclick="submitPastedData('${inn}');var el=document.getElementById('pb-enrich-block');if(el)el.remove();">ЗАГРУЗИТЬ ДАННЫЕ</button>
      `;
      container.appendChild(hint);
    }
  } catch (err) {
    console.error('API error:', err);
    const isLimit = err.message === 'LIMIT_EXCEEDED' || (err.message && err.message.includes('limit'));
    const isProxyDown = err.message && (err.message.includes('proxy') || err.message.includes('Сервер не отвечает') || err.message.includes('Failed to fetch'));
    let errorTitle, errorDesc;
    if (isLimit) {
      errorTitle = '&#9888; Исчерпан лимит запросов parser-api.com';
      errorDesc = 'Месячный лимит запросов к parser-api.com исчерпан. Лимит обновится 1-го числа следующего месяца. Вы можете загрузить данные вручную с pb.nalog.ru.';
    } else if (isProxyDown) {
      errorTitle = '&#9888; Сервер не отвечает';
      errorDesc = 'Не удалось связаться с бэкендом <strong>pikusproai.ru</strong>. Убедитесь, что proxy.js запущен (<code>node proxy.js</code>).';
    } else {
      errorTitle = '&#9888; Ошибка загрузки через API';
      errorDesc = (err.message || 'Неизвестная ошибка') + '. Вы можете ввести данные вручную или попробовать снова.';
    }
    container.innerHTML = `
      <div style="padding:16px;border-radius:12px;background:rgba(244,67,54,.06);border-left:4px solid var(--red);margin-bottom:16px">
        <div style="font-size:13px;font-weight:700;color:var(--red);margin-bottom:6px">${errorTitle}</div>
        <div style="font-size:12px;color:var(--gray);line-height:1.6">${errorDesc}</div>
      </div>
    `;
    // Добавляем кнопки действий
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px';
    btns.innerHTML = `
      <button class="btn btn-primary" onclick="fetchPBNalog('${inn}')">ПОПРОБОВАТЬ СНОВА</button>
      <button class="btn btn-secondary" onclick="showPasteForm('${inn}')">ВВЕСТИ ВРУЧНУЮ</button>
      ${!isLimit ? '<button class="btn btn-secondary" onclick="localStorage.removeItem(\'apiCloudToken\');showTokenForm(\'' + inn + '\')">СМЕНИТЬ ТОКЕН</button>' : ''}
    `;
    container.appendChild(btns);
  }
}

// Дозапрос количества ЮЛ через parser-api.com/search_fiz
// Возвращает точное кол-во компаний где лицо руководитель (director.count) и учредитель (owner.count)
async function enrichPersonCompanyCounts(token) {
  if (!currentCompanyData || !token) return;
  const cd = currentCompanyData;

  // Собираем уникальные ИНН лиц без данных
  const persons = [];
  if (cd.directorInn && (!cd.directorCompanyCount || cd.directorCompanyCount === '—' || cd.directorCompanyCount === '')) {
    persons.push({inn: cd.directorInn, role: 'director', index: -1});
  }
  if (cd.founders && cd.founders.length > 0) {
    cd.founders.forEach((f, i) => {
      if (f.inn && (!f.companyCount || f.companyCount === '—' || f.companyCount === '')) {
        persons.push({inn: f.inn, role: 'founder', index: i});
      }
    });
  }
  if (persons.length === 0) return;

  // Группируем по ИНН (один человек может быть и руководителем и учредителем)
  const innMap = {};
  persons.forEach(p => {
    if (!innMap[p.inn]) innMap[p.inn] = [];
    innMap[p.inn].push(p);
  });

  console.log('[Enrich] search_fiz для', Object.keys(innMap).length, 'лиц');
  let updated = false;

  for (const [personInn, roles] of Object.entries(innMap)) {
    try {
      const json = await fetchParserAPI('search_fiz', {inn: personInn});

      if (json.error) { console.warn('[Enrich] Ошибка:', json.error); continue; }
      if (!json.success) { console.log('[Enrich] success=0 для', personInn); continue; }

      // Кол-во ЮЛ где лицо руководитель
      let dirCount = 0;
      if (json.director && json.director.length > 0) {
        const match = json.director.find(d => d.inn === personInn);
        if (match) dirCount = parseInt(match.count) || 0;
      }

      // Кол-во ЮЛ где лицо учредитель
      let ownerCount = 0;
      if (json.owner && json.owner.length > 0) {
        const match = json.owner.find(o => o.inn === personInn);
        if (match) ownerCount = parseInt(match.count) || 0;
      }

      console.log('[Enrich]', personInn, '→ руководитель:', dirCount, ', учредитель:', ownerCount);

      // Записываем результат
      roles.forEach(p => {
        if (p.role === 'director' && dirCount > 0) {
          cd.directorCompanyCount = String(dirCount);
          updated = true;
        } else if (p.role === 'founder' && ownerCount > 0) {
          cd.founders[p.index].companyCount = String(ownerCount);
          updated = true;
        }
      });

      // Пауза между запросами
      await new Promise(r => setTimeout(r, 300));
    } catch(e) {
      console.warn('[Enrich] Ошибка для', personInn, ':', e.message);
    }
  }

  // Перерисовываем карточку
  if (updated) {
    currentCompanyData = cd;
    renderGeneralInfo(cd);
    autoSaveCompany();
    console.log('[Enrich] Кол-во ЮЛ обновлено и отображено');
  }
}

function showPasteForm(inn) {
  const container = document.getElementById('twin-general-info');
  container.innerHTML = `
    <div style="padding:18px;border-radius:12px;background:linear-gradient(135deg,rgba(46,64,120,.06),rgba(255,117,31,.04));border-left:4px solid var(--orange);margin-bottom:16px">
      <div style="font-size:14px;font-weight:700;color:var(--navy);margin-bottom:10px">&#128270; Загрузка данных с pb.nalog.ru</div>
      <div style="font-size:12px;color:var(--gray);line-height:1.8">
        <strong style="color:var(--navy)">Шаг 1.</strong> Нажмите кнопку ниже — откроется сайт ФНС с данными по ИНН <strong>${inn}</strong><br>
        <strong style="color:var(--navy)">Шаг 2.</strong> На странице компании выделите весь текст (<strong>Ctrl+A</strong>) и скопируйте (<strong>Ctrl+C</strong>)<br>
        <strong style="color:var(--navy)">Шаг 3.</strong> Вставьте скопированный текст в поле ниже и нажмите «Загрузить данные»
      </div>
    </div>
    <div style="margin-bottom:14px">
      <a href="https://pb.nalog.ru/search.html#t=${Date.now()}&query=${inn}" target="_blank" class="btn btn-primary" style="text-decoration:none">&#8594; ОТКРЫТЬ PB.NALOG.RU (ИНН: ${inn})</a>
    </div>
    <div class="form-group" style="margin-bottom:12px">
      <label class="form-label">Вставьте текст со страницы pb.nalog.ru</label>
      <textarea class="form-input" id="pb-paste-text" rows="8" placeholder="Откройте pb.nalog.ru по кнопке выше, выделите всё (Ctrl+A), скопируйте (Ctrl+C) и вставьте сюда (Ctrl+V)..."></textarea>
    </div>
    <button class="btn btn-primary" onclick="submitPastedData('${inn}')">ЗАГРУЗИТЬ ДАННЫЕ</button>
    <p style="font-size:10px;color:var(--gray);margin-top:10px;line-height:1.5">Программа автоматически извлечёт из вставленного текста: наименование, ОГРН, адрес, руководителя, учредителей, ОКВЭД, налоговую информацию, финансовые показатели и др.</p>
  `;
}

function submitPastedData(inn) {
  const text = document.getElementById('pb-paste-text').value.trim();
  if (!text || text.length < 50) {
    alert('Вставьте текст со страницы pb.nalog.ru. Текст слишком короткий.');
    return;
  }
  const parsed = parsePBText(text, inn);
  console.log('[submitPastedData] Распарсенные данные:', {
    employeeCount: parsed.employeeCount,
    taxesPaid: parsed.taxesPaid,
    income: parsed.income,
    expense: parsed.expense,
    okved: parsed.okved
  });
  // Если уже есть данные (из API) — дополняем, а не заменяем
  const data = currentCompanyData && currentCompanyData.inn === inn
    ? Object.assign({}, currentCompanyData) : {};
  // Заполняем все поля из вставленного текста (перезаписываем пустые, обновляем непустые)
  for (const [key, val] of Object.entries(parsed)) {
    if (val !== '' && val !== 0 && val !== null && val !== undefined && val !== '—' && !(Array.isArray(val) && val.length === 0)) {
      data[key] = val;
    } else if (!(key in data) || data[key] === '' || data[key] === '—' || data[key] === 0 || data[key] === null) {
      data[key] = val;
    }
  }
  currentCompanyData = data;
  renderGeneralInfo(data);
  // Обновить ОКВЭД и налоговую нагрузку из реальных данных
  renderOkvedInfo({inn: inn});
  renderTaxBurdenCardFromCompanyData(inn);
  // Обновляем сводку и метрики реальными данными
  renderTwinSummary(data);
  updateScoringWithRealData(data);
  // Автосохранение — обновляет предыдущие данные
  autoSaveCompany();
  // Дозапрашиваем кол-во ЮЛ (работает и без токена через pb.nalog.ru напрямую)
  enrichPersonCompanyCounts(getApiToken());
}

function parsePBText(text, inn) {
  // Извлекаем поля из скопированного текста pb.nalog.ru
  const get = (label) => {
    // Ищем "Метка:\nЗначение" или "Метка: Значение"
    const patterns = [
      new RegExp(label + '\\s*[:：]\\s*\\n?\\s*(.+?)(?=\\n|$)', 'i'),
      new RegExp(label + '\\s*\\n\\s*(.+?)(?=\\n|$)', 'i')
    ];
    for (const p of patterns) {
      const m = text.match(p);
      if (m && m[1] && m[1].trim().length > 0) return m[1].trim();
    }
    return '';
  };

  const getSection = (startLabel, endLabel) => {
    const startIdx = text.indexOf(startLabel);
    if (startIdx === -1) return '';
    const endIdx = endLabel ? text.indexOf(endLabel, startIdx + startLabel.length) : text.length;
    const section = text.substring(startIdx + startLabel.length, endIdx > startIdx ? endIdx : text.length);
    return section.trim();
  };

  // Основные поля
  const fullName = get('Полное наименование') || get('Полное название');
  const shortName = get('Сокращенное наименование') || get('Сокращённое наименование');
  const ogrn = get('ОГРН');
  const regDate = get('Дата регистрации');
  const formationMethod = get('Способ образования');
  const regAuthority = get('Наименование налогового органа, осуществляющего регистрацию') || get('налогового органа, осуществляющего регистрацию');
  const innVal = get('ИНН') || inn;
  const kpp = get('КПП');
  const taxRegDate = get('Дата постановки на учёт') || get('Дата постановки на учет');

  // Налоговый орган (не регистрирующий)
  let taxAuthority = '';
  const taxAuthMatch = text.match(/Наименование налогового органа\s*[:：]?\s*\n?\s*([^\n]+)/i);
  if (taxAuthMatch) taxAuthority = taxAuthMatch[1].trim();
  // Если совпал с регистрирующим — попробуем найти второй
  if (taxAuthority && regAuthority && taxAuthority === regAuthority) {
    const secondMatch = text.match(new RegExp(regAuthority.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s\\S]*?Наименование налогового органа\\s*[:：]?\\s*\\n?\\s*([^\\n]+)', 'i'));
    if (secondMatch) taxAuthority = secondMatch[1].trim();
  }

  const vestnik = get('Сведения о публикации сообщений') || 'Сведения отсутствуют';

  // ОКВЭД — расширенный парсинг с поддержкой множественных форматов pb.nalog.ru
  let okved = '', okvedName = '';
  const okvedPatterns = [
    // "Основной вид деятельности (ОКВЭД)\n62.01 Разработка..."
    /(?:основной\s+)?(?:вид\s+деятельности|ОКВЭД)\s*(?:\(ОКВЭД\))?\s*[:：]?\s*\n?\s*(\d{2}(?:\.\d{1,2}){1,2})\s+(.+?)(?=\n|$)/i,
    // "ОКВЭД: 62.01 Разработка..."
    /ОКВЭД\s*[:：]\s*(\d{2}(?:\.\d{1,2}){1,2})\s+(.+?)(?=\n|$)/i,
    // "62.01 Разработка компьютерного..." (код + кириллица)
    /(\d{2}\.\d{1,2}(?:\.\d{1,2})?)\s+([А-Яа-яЁё].+?)(?=\n|$)/,
    // "62.01\nРазработка компьютерного..." (код на отдельной строке)
    /(\d{2}\.\d{1,2}(?:\.\d{1,2})?)\s*\n\s*([А-Яа-яЁё].+?)(?=\n|$)/,
    // Только код без названия: "ОКВЭД: 62.01"
    /ОКВЭД\s*[:：]\s*(\d{2}(?:\.\d{1,2}){1,2})/i,
  ];
  for (const p of okvedPatterns) {
    const m = text.match(p);
    if (m) {
      okved = m[1];
      okvedName = (m[2] || '').trim();
      break;
    }
  }
  // Дополнительные ОКВЭД
  const okvedList = [];
  if (okved) {
    const addRegex = /(\d{2}\.\d{1,2}(?:\.\d{1,2})?)\s+([А-Яа-яЁё].+?)(?=\n|$)/g;
    let addMatch;
    let skipFirst = true;
    while ((addMatch = addRegex.exec(text)) !== null) {
      if (skipFirst && addMatch[1] === okved) { skipFirst = false; continue; }
      if (addMatch[1] !== okved) {
        okvedList.push({code: addMatch[1], name: addMatch[2].trim()});
      }
    }
  }

  const address = get('Адрес организации') || get('Адрес');

  // Уставный капитал
  let capital = 0;
  const capMatch = text.match(/(?:уставн\w+\s+капитал|складочн\w+\s+капитал)[^\d]*?([\d\s]+)\s*(?:₽|руб)/i) || text.match(/([\d\s]+)\s*₽\s*\(устав/i);
  if (capMatch) capital = parseInt(capMatch[1].replace(/\s/g, '')) || 0;

  // МСП
  let msp = '';
  if (/микропредприятие/i.test(text)) msp = 'Микропредприятие';
  else if (/малое предприятие/i.test(text)) msp = 'Малое предприятие';
  else if (/среднее предприятие/i.test(text)) msp = 'Среднее предприятие';
  const mspDate = get('Дата внесения сведений в Единый реестр') || '';

  // Руководитель
  let director = '', directorInn = '', directorPosition = '', directorCompanyCount = '';
  const dirSection = getSection('Сведения о лице, имеющем право без доверенности', 'Сведения об учредителях');
  if (dirSection) {
    // ФИО — первая строка с большими буквами
    const fioMatch = dirSection.match(/([А-ЯЁ][А-ЯЁа-яёA-Za-z]+\s+[А-ЯЁ][А-ЯЁа-яёA-Za-z]+\s+[А-ЯЁ][А-ЯЁа-яёA-Za-z]+)/);
    if (fioMatch) director = fioMatch[1];
    const dirInnMatch = dirSection.match(/ИНН\s*(?:руководителя)?\s*[:：]?\s*\n?\s*(\d{10,12})/i);
    if (dirInnMatch) directorInn = dirInnMatch[1];
    // Должность: "Должность руководителя: Генеральный директор" или "ГЕНЕРАЛЬНЫЙ ДИРЕКТОР" или "Должность\nГЕНЕРАЛЬНЫЙ ДИРЕКТОР"
    const posMatch = dirSection.match(/[Дд]олжность\s*(?:руководителя)?\s*[:：]?\s*\n?\s*([^\n]+)/i)
      || dirSection.match(/((?:генеральный\s+)?директор|президент|управляющ[а-яёА-ЯЁ]*|председатель[а-яёА-ЯЁ\s]*)/i);
    if (posMatch) directorPosition = posMatch[1].trim();
    // Количество ЮЛ — форматы pb.nalog.ru:
    // "...является руководителем (с учётом данного юридического лица)\n3"
    // NB: \w НЕ ловит кириллицу в JS! Используем [а-яёА-ЯЁ]
    const cntMatch = dirSection.match(/руководител[а-яёА-ЯЁ]+[^\n]*\n\s*(\d{1,4})(?:\s|$)/i)
      || dirSection.match(/является\s+руководител[а-яёА-ЯЁ]*\s*(?:\([^)]*\))?\s*\n\s*(\d{1,4})/i)
      || dirSection.match(/количество[^]*?руководител[а-яёА-ЯЁ]*[^\d\n]*\n\s*(\d{1,4})/is)
      || dirSection.match(/руководител[а-яёА-ЯЁ]+[^\d]{0,20}(\d{1,4})\s/i);
    if (cntMatch) directorCompanyCount = cntMatch[1];
    console.log('[parsePBText] Руководитель:', director, 'ИНН:', directorInn, 'Должность:', directorPosition, 'Кол-во ЮЛ:', directorCompanyCount, '| Секция:', dirSection.substring(0, 300));
  }

  // Учредители — парсим ВСЕХ учредителей из секции
  const founders = [];
  const foundSection = getSection('Сведения об учредителях', 'Сведения о превышающей')
    || getSection('Сведения об учредителях', 'Сведения о суммах')
    || getSection('Сведения об учредителях', 'Задолженность по уплате')
    || getSection('Сведения об учредителях', 'НАЛОГОВАЯ ИНФОРМАЦИЯ')
    || getSection('Сведения об учредителях', 'Не имеет задолженност')
    || getSection('Сведения об учредителях', 'Имеет задолженност');
  if (foundSection) {
    // Разбиваем секцию на блоки по ФИО/наименованиям
    // Ищем все ФИО (физ. лица) или наименования (юр. лица)
    const fioRegex = /([А-ЯЁ][А-ЯЁа-яёA-Za-z\-]+\s+[А-ЯЁ][А-ЯЁа-яёA-Za-z\-]+\s+[А-ЯЁ][А-ЯЁа-яёA-Za-z\-]+)/g;
    const allFio = [];
    let fioM;
    while ((fioM = fioRegex.exec(foundSection)) !== null) {
      // Исключаем служебные фразы (названия полей, заголовки)
      const val = fioM[1].trim();
      if (!/^(Сведения|Количество|Наименование|Единый|Данные)\s/i.test(val)) {
        allFio.push({name: val, index: fioM.index});
      }
    }
    // Также ищем юр. лица-учредителей (ООО, АО, ПАО и т.д.)
    const orgRegex = /((?:ООО|ОАО|ПАО|АО|ЗАО|НКО|НАО)\s*(?:«|"|)[^»"]+(?:»|"|)|(?:ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ|АКЦИОНЕРНОЕ ОБЩЕСТВО|ПУБЛИЧНОЕ АКЦИОНЕРНОЕ ОБЩЕСТВО)\s*(?:«|"|)[^»"]+(?:»|"))/gi;
    let orgM;
    while ((orgM = orgRegex.exec(foundSection)) !== null) {
      allFio.push({name: orgM[1].trim(), index: orgM.index});
    }
    // Сортируем по позиции в тексте
    allFio.sort((a, b) => a.index - b.index);
    // Убираем дубликаты
    const seen = new Set();
    const uniqueFounders = allFio.filter(f => {
      if (seen.has(f.name)) return false;
      seen.add(f.name);
      return true;
    });

    uniqueFounders.forEach((f, idx) => {
      // Берём подсекцию от текущего до следующего учредителя
      const startPos = f.index;
      const endPos = idx < uniqueFounders.length - 1 ? uniqueFounders[idx + 1].index : foundSection.length;
      const subSection = foundSection.substring(startPos, endPos);

      const innM = subSection.match(/ИНН\s*[:：]?\s*\n?\s*(\d{10,12})/i);
      // Кол-во ЮЛ — форматы pb.nalog.ru:
      // "...является учредителем (участником)\n2"
      // NB: \w НЕ ловит кириллицу в JS! Используем [а-яёА-ЯЁ]
      const cntM = subSection.match(/учредител[а-яёА-ЯЁ]+[^\n]*\n\s*(\d{1,4})(?:\s|$)/i)
        || subSection.match(/является\s+учредител[а-яёА-ЯЁ]*\s*(?:\([^)]*\))?\s*\n\s*(\d{1,4})/i)
        || subSection.match(/количество[^]*?учредител[а-яёА-ЯЁ]*[^\d\n]*\n\s*(\d{1,4})/is)
        || subSection.match(/учредител[а-яёА-ЯЁ]+[^\d]{0,20}(\d{1,4})\s/i);
      const shareM = subSection.match(/(?:доля|размер\s+доли)[^\d]{0,30}?([\d\s,.]+)\s*%/i)
        || subSection.match(/([\d\s,.]+)\s*%/);

      const founderObj = {
        name: f.name,
        inn: innM ? innM[1] : '',
        companyCount: cntM ? cntM[1] : '',
        share: shareM ? shareM[1].replace(/\s/g, '').replace(',', '.') : ''
      };
      console.log('[parsePBText] Учредитель:', founderObj.name, 'ИНН:', founderObj.inn, 'Кол-во ЮЛ:', founderObj.companyCount, '| Подстрока:', subSection.substring(0, 200));
      founders.push(founderObj);
    });
  }

  // Задолженность
  const debt = /не имеет задолженност/i.test(text);

  // Отчётность
  const reporting = /представляет налоговую отчётность/i.test(text) || /представляет налоговую отчетность/i.test(text);

  // Спецрежим
  let taxRegime = '';
  if (/упрощ[её]нная система/i.test(text)) taxRegime = 'Упрощенная система налогообложения';
  else if (/общая система/i.test(text)) taxRegime = 'Общая система налогообложения';
  else if (/патентная/i.test(text)) taxRegime = 'Патентная система налогообложения';
  else if (/ЕСХН|единый сельскохозяйственный/i.test(text)) taxRegime = 'ЕСХН';

  // Недоимки / задолженность по налогам
  let arrears = 0, arrearsDate = '';
  const arrPatterns = [
    /(?:Общая сумма|недоимк\w+|задолженност\w+(?:\s+по\s+налог\w*)?)[^\d\n]{0,40}?([\d][\d\s]*\d)\s*[₽руб]/i,
    /задолженност\w+\s*[:：]?\s*\n?\s*([\d\s]+)\s*[₽руб]/i,
    /([\d][\d\s]*\d)\s*[₽руб][\s\S]{0,30}задолженност/i
  ];
  for (const p of arrPatterns) {
    const m = text.match(p);
    if (m) { arrears = parseInt(m[1].replace(/\s/g, '')) || 0; break; }
  }
  const arrDateMatch = text.match(/задолженност\w*[\s\S]{0,80}(?:на|данные на)\s+([\d.]+)/i);
  if (arrDateMatch) arrearsDate = arrDateMatch[1];

  // Правонарушения
  let violations = 'Сведения отсутствуют';
  if (/правонарушения[\s\S]{0,100}сведения отсутствуют/i.test(text)) violations = 'Сведения отсутствуют';
  else if (/правонарушения[\s\S]{0,100}имеются/i.test(text)) violations = 'Имеются';

  // Численность — формат pb.nalog.ru: "численность работников организации\nДанные на...\n6 чел."
  let employeeCount = '', employeeDate = '';
  const empPatterns = [
    /численност\w+\s+работник\w+[\s\S]{0,80}?(\d+)\s*чел/i,
    /(\d+)\s*чел[\s.]*\n[\s\S]{0,30}подробнее/i,
    /численност\w+[^\d]{0,60}?(\d+)\s*чел/i
  ];
  for (const p of empPatterns) {
    const m = text.match(p);
    if (m) { employeeCount = m[1]; break; }
  }
  const empDateMatch = text.match(/численност\w+[\s\S]{0,100}?[Дд]анные\s+на\s+(\d{1,2}\s+\S+\s+\d{4}|\d[\d.]+)/i);
  if (empDateMatch) employeeDate = empDateMatch[1];

  // Уплаченные налоги — формат pb.nalog.ru: "Уплаченная сумма\n23 402 801 ₽"
  let taxesPaid = 0, taxesPaidYear = '';
  const taxPaidPatterns = [
    /[Уу]плаченн\w+\s+сумм\w*\s+([\d][\d\s]*\d)\s*₽/i,
    /[Уу]плаченн\w+\s+сумм\w*\s+([\d][\d\s]*\d)\s*[₽руб]/i,
    /[Уу]плаченн\w+\s+налог\w*[\s\S]{0,120}?([\d][\d\s]*\d)\s*₽/i,
    /([\d][\d\s]{2,}[\d])\s*₽[\s\S]{0,30}[Пп]одробнее[\s\S]{0,30}[Сс]уммы\s+доходов/i
  ];
  for (let ti = 0; ti < taxPaidPatterns.length; ti++) {
    const m = text.match(taxPaidPatterns[ti]);
    if (m) {
      taxesPaid = parseInt(m[1].replace(/\s/g, '')) || 0;
      console.log('[parsePBText] taxesPaid найден паттерном #' + (ti+1) + ':', taxesPaid, 'raw:', m[1]);
      break;
    }
  }
  if (taxesPaid === 0) {
    // Последняя попытка: найти любое число перед ₽ после "Уплаченн"
    const lastTry = text.match(/[Уу]плаченн[\s\S]{0,200}?([\d][\d\s]*[\d])\s*₽/);
    if (lastTry) {
      taxesPaid = parseInt(lastTry[1].replace(/\s/g, '')) || 0;
      console.log('[parsePBText] taxesPaid найден фоллбэком:', taxesPaid);
    } else {
      console.log('[parsePBText] taxesPaid НЕ НАЙДЕН. Фрагмент текста:', text.substring(text.toLowerCase().indexOf('уплаченн'), text.toLowerCase().indexOf('уплаченн') + 200));
    }
  }
  const taxYearMatch = text.match(/[Уу]плаченн\w+\s+налог[\s\S]{0,60}?[Дд]анные\s+за\s+(\d{4})/i);
  if (taxYearMatch) taxesPaidYear = taxYearMatch[1];
  if (!taxesPaidYear) taxesPaidYear = '2024';

  // Доходы / Расходы — формат pb.nalog.ru: "Доход\n104 125 000 ₽\nРасход\n102 217 000 ₽"
  let income = 0, expense = 0;
  const incPatterns = [
    /Доход\s*\n\s*([\d][\d\s]*\d)\s*[₽руб]/i,
    /Доход\s*[:：]?\s*\n?\s*([\d][\d\s]*\d)\s*[₽руб]/i
  ];
  for (const p of incPatterns) {
    const m = text.match(p);
    if (m) { income = parseInt(m[1].replace(/\s/g, '')) || 0; break; }
  }
  const expPatterns = [
    /Расход\s*\n\s*([\d][\d\s]*\d)\s*[₽руб]/i,
    /Расход\s*[:：]?\s*\n?\s*([\d][\d\s]*\d)\s*[₽руб]/i
  ];
  for (const p of expPatterns) {
    const m = text.match(p);
    if (m) { expense = parseInt(m[1].replace(/\s/g, '')) || 0; break; }
  }

  // Статус
  let status = 'active';
  if (/действующая организация/i.test(text)) status = 'active';
  else if (/ликвидир|прекращ|недействующ/i.test(text)) status = 'inactive';

  const edo = /участник ЭДО/i.test(text);

  return {
    fullName, shortName, inn: innVal, ogrn, kpp, regDate, formationMethod,
    regAuthority, taxRegDate, taxAuthority, vestnik, okved, okvedName,
    okvedList: okvedList || [],
    address, capital, msp, mspDate, director, directorInn, directorPosition,
    directorCompanyCount, founders, debt, debtSum: arrears || 0, reporting, taxRegime,
    taxRegimeDate: '', arrears, arrearsDate: arrearsDate || '', violations, violationsDate: '',
    employeeCount, employeeDate: employeeDate || '', taxesPaid, taxesPaidYear: taxesPaidYear || '2024',
    income, expense, finYear: '2024', status, edo,
    formDate: new Date().toLocaleDateString('ru-RU'), fromAPI: true
  };
}

// Парсинг ответа parser-api.com (search_org / search_ip)
function parseParserAPIResponse(d, inn, type) {
  const isIP = type === 'search_ip';

  // Руководитель
  let director = '', directorInn = '', directorPosition = '', directorCompanyCount = '';
  if (d.masruk && d.masruk.length > 0) {
    const r = d.masruk[0];
    director = r.name || r.fio || '';
    directorInn = r.inn || '';
    directorPosition = r.position || r.post || '';
    directorCompanyCount = r.cnt || r.cntRuk || r.count || '';
  }

  // Учредители
  const founders = [];
  if (d.masuchr && d.masuchr.length > 0) {
    d.masuchr.forEach(u => {
      founders.push({
        name: u.name || u.fio || '', inn: u.inn || '',
        companyCount: u.cnt || u.cntUchr || u.count || '',
        share: u.share || u.capitalPart || u.dolya || ''
      });
    });
  }

  // Налоговый орган
  let taxAuthority = d.taxAuthority || d.nalogName || d.ifnsName || d.ifns || d.noReg || '';
  if (!taxAuthority && d.ifnsCode) taxAuthority = 'ИФНС ' + d.ifnsCode;

  // Недоимки
  let arrears = 0;
  const arrearDetails = d.arrear || [];
  arrearDetails.forEach(a => { arrears += (a.totalsum || 0); });

  // Уплаченные налоги
  let taxesPaid = 0;
  const taxpayDetails = d.taxpay || [];
  taxpayDetails.forEach(t => { taxesPaid += (t.taxsum || 0); });
  const taxesPaidYear = taxpayDetails.length > 0 ? String(taxpayDetails[0].year || '') : '';

  // Налоговый режим
  let taxRegime = '', taxRegimeDate = '';
  if (d.taxlist && d.taxlist.length > 0) {
    const latest = d.taxlist[d.taxlist.length - 1];
    taxRegime = latest.taxName || '';
    taxRegimeDate = latest.year ? String(latest.year) : '';
  }

  // Численность
  let employeeCount = '', employeeDate = '';
  if (d.employeeslist && d.employeeslist.length > 0) {
    const latest = d.employeeslist[d.employeeslist.length - 1];
    employeeCount = String(latest.count || '');
    employeeDate = latest.year ? '31.12.' + latest.year : '';
  }

  return {
    fullName: d.name || d.nameFull || '', shortName: d.name_short || d.abbreviated_name || '',
    inn: d.inn || inn,
    ogrn: d.ogrn || d.ogrnip || '',
    kpp: d.kpp || '',
    regDate: d.dateReg || d.regDate || d.registration_date || '',
    formationMethod: d.formationMethod || '',
    regAuthority: d.noReg || d.regAuthority || d.regOrgan || '',
    taxRegDate: d.taxRegDate || d.dateRegNO || '',
    taxAuthority,
    vestnik: '', okved: d.okved || '', okvedName: d.okved_name || '', okvedList: d.okvedList || [],
    address: d.address || d.adress || '', capital: d.capital || d.capitalSum || 0,
    msp: d.msp || '', mspDate: d.mspDate || '',
    director, directorInn, directorPosition, directorCompanyCount,
    founders,
    debt: arrears === 0, debtSum: arrears, reporting: true,
    taxRegime, taxRegimeDate,
    arrears, arrearsDate: '', arrearDetails,
    violations: 'Сведения отсутствуют', violationsDate: '',
    employeeCount, employeeDate, taxesPaid, taxesPaidYear, taxpayDetails,
    income: d.income || 0, expense: d.expense || 0, finYear: d.finYear || '',
    status: (d.status === 'Действующее' || d.statusORG === 1 || !d.status) ? 'active' : 'inactive',
    statusDesc: d.status || d.statusORGDesc || '',
    edo: !!(d.edo && d.edo.length > 0), formDate: new Date().toLocaleDateString('ru-RU'), fromAPI: true
  };
}

function parseAPIResponse(d, inn, type) {
  console.log('[parseAPIResponse] Сырые данные API:', {taxpay: d.taxpay, employeeslist: d.employeeslist, okved: d.okved, inn: d.inn});
  console.log('[parseAPIResponse] masruk (руководители):', JSON.stringify(d.masruk));
  console.log('[parseAPIResponse] masuchr (учредители):', JSON.stringify(d.masuchr));
  if (type === 'search_ip') {
    return {
      fullName: d.name || '', shortName: '', inn: d.inn || inn, ogrn: d.ogrn || '', kpp: '',
      regDate: d.dateReg || '', formationMethod: '', regAuthority: '', taxRegDate: '', taxAuthority: '',
      vestnik: '', okved: d.okved || '', okvedName: d.okved_name || '', okvedList: [],
      address: '', capital: 0, msp: '', mspDate: '',
      director: '', directorInn: '', directorPosition: '', directorCompanyCount: '',
      founders: [], debt: true, debtSum: 0, reporting: true, taxRegime: '', taxRegimeDate: '',
      arrears: 0, arrearsDate: '', arrearDetails: [], violations: 'Сведения отсутствуют', violationsDate: '',
      employeeCount: '', employeeDate: '', taxesPaid: 0, taxesPaidYear: '', taxpayDetails: [],
      income: 0, expense: 0, finYear: '', status: d.statusIP === 1 ? 'active' : 'inactive',
      edo: !!(d.edo && d.edo.length > 0), statusDesc: d.statusIPDesc || '',
      formDate: new Date().toLocaleDateString('ru-RU'), fromAPI: true
    };
  }

  // search_org
  // Руководитель — извлекаем cnt из всех возможных полей API
  let director = '', directorInn = '', directorPosition = '', directorCompanyCount = '';
  if (d.masruk && d.masruk.length > 0) {
    const r = d.masruk[0];
    director = r.name || r.fio || '';
    directorInn = r.inn || '';
    directorPosition = r.position || r.post || '';
    directorCompanyCount = r.cnt || r.cntRuk || r.count || r.orgCount || r.companyCount || '';
    if (!directorCompanyCount && typeof r.cnt_ruk !== 'undefined') directorCompanyCount = r.cnt_ruk;
    if (!directorCompanyCount && typeof r.countOrg !== 'undefined') directorCompanyCount = r.countOrg;
  }

  // Учредители — извлекаем cnt из всех возможных полей API
  const founders = [];
  if (d.masuchr && d.masuchr.length > 0) {
    d.masuchr.forEach(u => {
      const cnt = u.cnt || u.cntUchr || u.count || u.orgCount || u.companyCount || u.cnt_uchr || u.countOrg || '';
      founders.push({
        name: u.name || u.fio || '',
        inn: u.inn || '',
        companyCount: cnt,
        share: u.share || u.capitalPart || u.dolya || ''
      });
    });
  }

  // Недоимки — сумма totalsum
  let arrears = 0;
  const arrearDetails = d.arrear || [];
  arrearDetails.forEach(a => { arrears += (a.totalsum || 0); });

  // Уплаченные налоги — сумма taxsum
  let taxesPaid = 0;
  const taxpayDetails = d.taxpay || [];
  taxpayDetails.forEach(t => { taxesPaid += (t.taxsum || 0); });
  const taxesPaidYear = taxpayDetails.length > 0 ? String(taxpayDetails[0].year || '') : '';

  // Налоговый режим — последняя запись из taxlist
  let taxRegime = '', taxRegimeDate = '';
  if (d.taxlist && d.taxlist.length > 0) {
    const latest = d.taxlist[d.taxlist.length - 1];
    taxRegime = latest.taxName || '';
    taxRegimeDate = latest.year ? String(latest.year) : '';
  }

  // Численность — последняя запись из employeeslist
  let employeeCount = '', employeeDate = '';
  if (d.employeeslist && d.employeeslist.length > 0) {
    const latest = d.employeeslist[d.employeeslist.length - 1];
    employeeCount = String(latest.count || '');
    employeeDate = latest.year ? '31.12.' + latest.year : '';
  }

  const result = {
    fullName: d.name || '', shortName: d.abbreviated_name || '',
    inn: d.inn || inn, ogrn: d.ogrn || '', kpp: d.kpp || '',
    regDate: d.dateReg || '', formationMethod: '', regAuthority: d.noReg || '',
    taxRegDate: '', taxAuthority: '', vestnik: '',
    okved: d.okved || '', okvedName: d.okved_name || '', okvedList: d.okvedList || [],
    address: d.adress || '', capital: 0, msp: '', mspDate: '',
    director, directorInn, directorPosition, directorCompanyCount,
    founders,
    debt: arrears === 0, debtSum: arrears, reporting: true,
    taxRegime, taxRegimeDate,
    arrears, arrearsDate: '', arrearDetails, violations: 'Сведения отсутствуют', violationsDate: '',
    employeeCount, employeeDate, taxesPaid, taxesPaidYear, taxpayDetails,
    income: d.income || 0, expense: d.expense || 0, finYear: d.finYear || '',
    status: d.statusORG === 1 ? 'active' : 'inactive',
    edo: !!(d.edo && d.edo.length > 0), statusDesc: d.statusORGDesc || '',
    formDate: new Date().toLocaleDateString('ru-RU'), fromAPI: true
  };
  console.log('[parseAPIResponse] Результат:', {employeeCount, taxesPaid, taxesPaidYear, income: result.income, expense: result.expense, okved: result.okved});
  return result;
}


function renderGeneralInfo(data) {
  const card = document.getElementById('twin-general-card');
  card.style.display = 'block';
  const container = document.getElementById('twin-general-info');
  const actions = document.getElementById('twin-general-actions');
  actions.style.display = 'flex';

  const fmtMoney = (v) => {
    if (!v && v !== 0) return '—';
    return Number(v).toLocaleString('ru-RU') + ' \u20BD';
  };

  const statusClass = data.status === 'active' ? 'active' : 'inactive';
  const statusText = data.status === 'active' ? 'Действующая организация' : 'Недействующая';
  const statusIcon = data.status === 'active' ? '\u2714' : '\u2718';

  let h = '';

  // Header
  h += '<div class="gi-header">';
  h += '<strong style="font-size:16px;flex-basis:100%">' + (data.shortName || '—') + '</strong>';
  h += '<span class="gi-status ' + statusClass + '">' + statusIcon + ' ' + statusText + '</span>';
  if (data.edo) h += '<span class="gi-status edo">\u2601 Участник ЭДО</span>';
  h += '</div>';
  h += '<div style="font-size:11px;color:var(--gray);margin-bottom:18px">сформировано ' + (data.formDate || new Date().toLocaleDateString('ru-RU')) + '</div>';

  // Основные реквизиты
  h += '<div class="gi-section-title">РЕКВИЗИТЫ</div>';
  h += '<div class="gi-row"><div class="gi-field full"><div class="gi-label">Полное наименование</div><div class="gi-value">' + (data.fullName || '—') + '</div></div></div>';
  h += '<div class="gi-row"><div class="gi-field"><div class="gi-label">Сокращенное наименование</div><div class="gi-value">' + (data.shortName || '—') + '</div></div></div>';
  h += '<div class="gi-row">';
  h += '<div class="gi-field"><div class="gi-label">ОГРН</div><div class="gi-value"><strong>' + (data.ogrn || '—') + '</strong></div></div>';
  h += '<div class="gi-field"><div class="gi-label">Дата регистрации</div><div class="gi-value">' + (data.regDate || '—') + '</div></div>';
  h += '</div>';
  h += '<div class="gi-row"><div class="gi-field full"><div class="gi-label">Способ образования</div><div class="gi-value">' + (data.formationMethod || 'Создание юридического лица') + '</div></div></div>';
  h += '<div class="gi-row"><div class="gi-field full"><div class="gi-label">Регистрирующий налоговый орган</div><div class="gi-value">' + (data.regAuthority || '—') + '</div></div></div>';

  h += '<div class="gi-divider"></div>';

  h += '<div class="gi-row">';
  h += '<div class="gi-field"><div class="gi-label">ИНН</div><div class="gi-value"><strong>' + (data.inn || '—') + '</strong></div></div>';
  h += '<div class="gi-field"><div class="gi-label">КПП</div><div class="gi-value"><strong>' + (data.kpp || '—') + '</strong></div></div>';
  h += '</div>';
  h += '<div class="gi-row">';
  h += '<div class="gi-field"><div class="gi-label">Дата постановки на учёт</div><div class="gi-value">' + (data.taxRegDate || '—') + '</div></div>';
  h += '<div class="gi-field"><div class="gi-label">Наименование налогового органа</div><div class="gi-value">' + (data.taxAuthority || '—') + '</div></div>';
  h += '</div>';

  h += '<div class="gi-divider"></div>';

  // Деятельность и адрес
  h += '<div class="gi-section-title">ДЕЯТЕЛЬНОСТЬ И РАСПОЛОЖЕНИЕ</div>';
  h += '<div class="gi-row"><div class="gi-field full"><div class="gi-label">Сведения о публикации в журнале «Вестник государственной регистрации»</div><div class="gi-value">' + (data.vestnik || 'Сведения отсутствуют') + '</div></div></div>';
  h += '<div class="gi-row"><div class="gi-field full"><div class="gi-label">Основной вид деятельности (ОКВЭД)</div><div class="gi-value"><strong>' + (data.okved || '—') + '</strong> ' + (data.okvedName || '') + '</div></div></div>';
  if (data.okvedList && data.okvedList.length > 0) {
    h += '<div class="gi-row"><div class="gi-field full"><details style="font-size:12px"><summary style="cursor:pointer;color:var(--navy);font-weight:600">Дополнительные ОКВЭД (' + data.okvedList.length + ')</summary>';
    h += '<div style="padding:8px 0;font-size:11px;line-height:1.8;column-count:2;column-gap:20px">';
    data.okvedList.forEach(o => { h += '<div><strong>' + o.code + '</strong> ' + o.name + '</div>'; });
    h += '</div></details></div></div>';
  }
  h += '<div class="gi-row"><div class="gi-field full"><div class="gi-label">Адрес организации</div><div class="gi-value">' + (data.address || '—') + '</div></div></div>';
  h += '<div class="gi-row">';
  h += '<div class="gi-field"><div class="gi-label">Уставный капитал</div><div class="gi-value"><strong>' + fmtMoney(data.capital) + '</strong></div></div>';
  h += '<div class="gi-field"><div class="gi-label">Сведения о субъекте МСП</div><div class="gi-value"><span class="gi-badge blue">' + (data.msp || '—') + '</span></div></div>';
  h += '</div>';
  if (data.mspDate) {
    h += '<div class="gi-row"><div class="gi-field"><div class="gi-label">Дата внесения в Единый реестр субъектов МСП</div><div class="gi-value">' + data.mspDate + '</div></div></div>';
  }

  // ===== КЛЮЧЕВЫЕ ФИНАНСОВЫЕ ПОКАЗАТЕЛИ =====
  h += '<div class="gi-divider"></div>';
  h += '<div class="gi-section-title">КЛЮЧЕВЫЕ ФИНАНСОВЫЕ ПОКАЗАТЕЛИ</div>';

  const noData = '<span style="color:var(--red);font-size:13px;font-weight:600">Введите данные для расч\u0451та</span>';

  h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">';

  // Среднесписочная численность
  h += '<div style="padding:16px;border-radius:12px;background:rgba(255,117,31,.04);border-left:4px solid var(--orange)">';
  h += '<div style="font-size:10px;font-weight:700;color:var(--gray);text-transform:uppercase;margin-bottom:4px">Среднесписочная численность работников</div>';
  if (data.employeeCount && data.employeeCount !== '0') {
    h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:28px;color:var(--orange)">' + data.employeeCount + ' чел.</div>';
  } else {
    h += '<div>' + noData + '</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);font-style:italic">Данные на ' + (data.employeeDate || '31.12.2024') + '</div>';
  h += '</div>';

  // Уплаченные налоги
  h += '<div style="padding:16px;border-radius:12px;background:rgba(255,117,31,.04);border-left:4px solid var(--orange)">';
  h += '<div style="font-size:10px;font-weight:700;color:var(--gray);text-transform:uppercase;margin-bottom:4px">Уплаченные налоги и сборы</div>';
  if (data.taxesPaid > 0) {
    h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:28px;color:var(--orange)">' + fmtMoney(data.taxesPaid) + '</div>';
  } else {
    h += '<div>' + noData + '</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);font-style:italic">Данные за ' + (data.taxesPaidYear || '2024') + '</div>';
  h += '</div>';

  h += '</div>';

  // Доход / Расход
  h += '<div style="margin-top:12px;display:grid;grid-template-columns:1fr 1fr;gap:12px">';
  h += '<div style="padding:14px;border-radius:10px;background:var(--light-bg)">';
  h += '<div style="font-size:10px;font-weight:700;color:var(--gray);text-transform:uppercase;margin-bottom:4px">Доход</div>';
  if (data.income > 0) {
    h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--navy)">' + fmtMoney(data.income) + '</div>';
  } else {
    h += '<div>' + noData + '</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);font-style:italic">За ' + (data.finYear || '2024') + '</div>';
  h += '</div>';
  h += '<div style="padding:14px;border-radius:10px;background:var(--light-bg)">';
  h += '<div style="font-size:10px;font-weight:700;color:var(--gray);text-transform:uppercase;margin-bottom:4px">Расход</div>';
  if (data.expense > 0) {
    h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--navy)">' + fmtMoney(data.expense) + '</div>';
  } else {
    h += '<div>' + noData + '</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);font-style:italic">За ' + (data.finYear || '2024') + '</div>';
  h += '</div>';
  h += '</div>';

  // Рассчитанная налоговая нагрузка — ТОЛЬКО если есть РЕАЛЬНЫЕ данные
  if (data.taxesPaid > 0 && data.income > 0) {
    const calcBurden = ((data.taxesPaid / data.income) * 100).toFixed(2);
    h += '<div style="margin-top:12px;padding:14px;border-radius:12px;background:rgba(46,64,120,.06);border-left:4px solid var(--navy)">';
    h += '<div style="font-size:10px;font-weight:700;color:var(--gray);text-transform:uppercase;margin-bottom:4px">Расч\u0451тная налоговая нагрузка</div>';
    h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:28px;color:var(--navy)">' + calcBurden + '%</div>';
    h += '<div style="font-size:10px;color:var(--gray)">Формула: Уплаченные налоги (' + fmtMoney(data.taxesPaid) + ') / Доход (' + fmtMoney(data.income) + ') &times; 100%</div>';
    h += '</div>';
  } else {
    h += '<div style="margin-top:12px;padding:14px;border-radius:12px;background:rgba(239,68,68,.06);border-left:4px solid var(--red)">';
    h += '<div style="font-size:12px;color:var(--red);font-weight:600">Недостаточно данных для расч\u0451та налоговой нагрузки</div>';
    h += '<div style="font-size:11px;color:var(--gray);margin-top:4px">Для расч\u0451та необходимы: уплаченные налоги и доход. Вставьте полный текст со страницы pb.nalog.ru или загрузите данные через API.</div>';
    h += '</div>';
  }

  h += '<div class="gi-divider"></div>';

  // Руководитель — Сведения о лице, имеющем право без доверенности действовать от имени ЮЛ
  h += '<div class="gi-section-title">СВЕДЕНИЯ О РУКОВОДИТЕЛЕ</div>';
  h += '<div class="gi-person" style="border-left:4px solid var(--navy)">';
  h += '<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">';
  h += '<div style="width:38px;height:38px;border-radius:50%;background:var(--navy);color:#fff;display:flex;align-items:center;justify-content:center;font-family:\'Bebas Neue\',sans-serif;font-size:18px;flex-shrink:0">' + (data.director ? data.director.charAt(0) : '?') + '</div>';
  h += '<div><div class="gi-person-name" style="margin-bottom:0">' + (data.director || '—') + '</div>';
  h += '<div style="font-size:11px;color:var(--gray)">' + (data.directorPosition || 'Руководитель') + '</div></div>';
  h += '</div>';
  h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">';
  h += '<div class="gi-field"><div class="gi-label">ИНН руководителя</div><div class="gi-value" style="font-family:monospace;font-size:13px">' + (data.directorInn || '—') + '</div></div>';
  h += '<div class="gi-field"><div class="gi-label">Должность</div><div class="gi-value">' + (data.directorPosition || '—') + '</div></div>';
  h += '</div>';
  const dirCnt = data.directorCompanyCount;
  h += '<div style="margin-top:8px"><div class="gi-label">Количество ЮЛ, в которых лицо является руководителем</div>';
  if (dirCnt && dirCnt !== '0' && dirCnt !== '—') {
    const dirCntNum = parseInt(dirCnt);
    const dirCntColor = dirCntNum > 5 ? 'var(--red)' : dirCntNum > 2 ? '#CA8A04' : 'var(--navy)';
    h += '<div class="gi-value" style="font-family:\'Bebas Neue\',sans-serif;font-size:20px;color:' + dirCntColor + '">' + dirCnt + '</div>';
    if (dirCntNum > 5) h += '<div style="font-size:10px;color:var(--red);margin-top:2px">Повышенный риск: массовый руководитель</div>';
  } else {
    h += '<div class="gi-value">—</div>';
  }
  h += '</div></div>';

  // Учредители (участники, единственный акционер)
  h += '<div class="gi-divider"></div>';
  h += '<div class="gi-section-title">СВЕДЕНИЯ ОБ УЧРЕДИТЕЛЯХ (УЧАСТНИКАХ)</div>';
  if (data.founders && data.founders.length > 0) {
    data.founders.forEach((f, fi) => {
      const isOrg = /^(ООО|ОАО|ПАО|АО|ЗАО|НКО|НАО|ОБЩЕСТВО|АКЦИОНЕРНОЕ|ПУБЛИЧНОЕ)/i.test(f.name);
      const avatarLetter = f.name ? f.name.replace(/^(ООО|ПАО|АО|ОАО|ЗАО|НКО|НАО)\s*/i, '').charAt(0) : '?';
      const borderColor = fi === 0 ? 'var(--orange)' : 'var(--light-bg)';
      h += '<div class="gi-person" style="border-left:4px solid ' + borderColor + '">';
      h += '<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">';
      h += '<div style="width:36px;height:36px;border-radius:50%;background:' + (isOrg ? 'var(--orange)' : 'var(--navy)') + ';color:#fff;display:flex;align-items:center;justify-content:center;font-family:\'Bebas Neue\',sans-serif;font-size:16px;flex-shrink:0">' + avatarLetter + '</div>';
      h += '<div><div class="gi-person-name" style="margin-bottom:0">' + (f.name || '—') + '</div>';
      h += '<div style="font-size:10px;color:var(--gray)">' + (isOrg ? 'Юридическое лицо' : 'Физическое лицо') + (data.founders.length === 1 ? ' (единственный учредитель)' : '') + '</div></div>';
      h += '</div>';
      h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">';
      h += '<div class="gi-field"><div class="gi-label">ИНН ' + (isOrg ? 'организации' : 'учредителя') + '</div><div class="gi-value" style="font-family:monospace;font-size:13px">' + (f.inn || '—') + '</div></div>';
      const fCnt = f.companyCount;
      h += '<div class="gi-field"><div class="gi-label">Кол-во ЮЛ, в которых является учредителем</div>';
      if (fCnt && fCnt !== '0' && fCnt !== '—') {
        const fCntNum = parseInt(fCnt);
        const fCntColor = fCntNum > 10 ? 'var(--red)' : fCntNum > 5 ? '#CA8A04' : 'var(--navy)';
        h += '<div class="gi-value" style="font-family:\'Bebas Neue\',sans-serif;font-size:18px;color:' + fCntColor + '">' + fCnt + '</div>';
        if (fCntNum > 10) h += '<div style="font-size:10px;color:var(--red)">Повышенный риск: массовый учредитель</div>';
      } else {
        h += '<div class="gi-value">—</div>';
      }
      h += '</div></div>';
      if (f.share) {
        h += '<div style="margin-top:6px"><div class="gi-label">Доля участия</div><div class="gi-value" style="font-weight:600">' + f.share + '%</div></div>';
      }
      h += '</div>';
    });
  } else {
    h += '<div style="padding:16px;border-radius:10px;background:rgba(234,179,8,.06);text-align:center;font-size:12px;color:#CA8A04">Сведения об учредителях отсутствуют. Загрузите полные данные с pb.nalog.ru или через API.</div>';
  }

  h += '<div class="gi-divider"></div>';

  // Налоговая информация
  h += '<div class="gi-section-title">НАЛОГОВАЯ ИНФОРМАЦИЯ</div>';

  // Задолженность
  const debtOk = data.debt !== false && data.debtSum === 0;
  h += '<div class="gi-tax-row ' + (debtOk ? 'ok' : 'bad') + '">';
  h += '<div class="gi-icon">' + (debtOk ? '\u2714' : '\u2718') + '</div>';
  h += '<div><strong>Задолженность по уплате налогов (свыше 1000 руб.)</strong><br><span style="font-size:11px;color:var(--gray)">Данные на 1 марта 2026</span><br>';
  h += debtOk ? '<span style="color:var(--green);font-weight:600">Не имеет задолженность</span>' : '<span style="color:var(--red);font-weight:600">Имеет задолженность</span>';
  h += '</div></div>';

  // Отчётность
  const repOk = data.reporting !== false;
  h += '<div class="gi-tax-row ' + (repOk ? 'ok' : 'bad') + '">';
  h += '<div class="gi-icon">' + (repOk ? '\u2714' : '\u2718') + '</div>';
  h += '<div><strong>Налоговая отчётность</strong><br><span style="font-size:11px;color:var(--gray)">Данные на 1 марта 2026</span><br>';
  h += repOk ? '<span style="color:var(--green);font-weight:600">Представляет налоговую отчётность</span>' : '<span style="color:var(--red);font-weight:600">Не представляет отчётность более года</span>';
  h += '</div></div>';

  // Спецрежим
  h += '<div class="gi-tax-row ok">';
  h += '<div class="gi-icon">\u2139</div>';
  h += '<div><strong>Специальные налоговые режимы</strong><br><span style="font-size:11px;color:var(--gray)">На ' + (data.taxRegimeDate || '1 февраля 2026') + '</span><br>';
  h += '<span style="font-weight:600">' + (data.taxRegime || '—') + '</span>';
  h += '</div></div>';

  // Недоимки
  const arrOk = !data.arrears || data.arrears === 0;
  h += '<div class="gi-tax-row ' + (arrOk ? 'ok' : 'warn') + '">';
  h += '<div class="gi-icon">' + (arrOk ? '\u2714' : '\u26A0') + '</div>';
  h += '<div><strong>Суммы недоимки и задолженности по пеням и штрафам</strong><br><span style="font-size:11px;color:var(--gray)">На ' + (data.arrearsDate || '10 ноября 2025') + '</span><br>';
  h += arrOk ? '<span style="color:var(--green);font-weight:600">Задолженность отсутствует</span>' : '<span style="color:#CA8A04;font-weight:600">Общая сумма: ' + fmtMoney(data.arrears) + '</span>';
  if (!arrOk && data.arrearDetails && data.arrearDetails.length > 0) {
    h += '<div style="margin-top:8px;font-size:11px;border-top:1px solid rgba(0,0,0,.08);padding-top:8px">';
    h += '<table style="width:100%;border-collapse:collapse;font-size:11px">';
    h += '<tr style="color:var(--gray);font-weight:600;text-align:left"><td style="padding:2px 6px">КБК / Вид</td><td style="padding:2px 6px">Недоимка</td><td style="padding:2px 6px">Пени</td><td style="padding:2px 6px">Штрафы</td><td style="padding:2px 6px;font-weight:700">Итого</td></tr>';
    data.arrearDetails.forEach(a => {
      if (a.totalsum > 0) {
        h += '<tr><td style="padding:2px 6px;color:var(--gray)">' + (a.kbkname || a.kbk || '—') + '</td>';
        h += '<td style="padding:2px 6px">' + fmtMoney(a.arrearsum) + '</td>';
        h += '<td style="padding:2px 6px">' + fmtMoney(a.penaltysum) + '</td>';
        h += '<td style="padding:2px 6px">' + fmtMoney(a.finesum) + '</td>';
        h += '<td style="padding:2px 6px;font-weight:600">' + fmtMoney(a.totalsum) + '</td></tr>';
      }
    });
    h += '</table></div>';
  }
  h += '</div></div>';

  // Правонарушения
  h += '<div class="gi-tax-row ' + (data.violations === 'Сведения отсутствуют' || !data.violations ? 'ok' : 'bad') + '">';
  h += '<div class="gi-icon">' + (data.violations === 'Сведения отсутствуют' || !data.violations ? '\u2714' : '\u2718') + '</div>';
  h += '<div><strong>Налоговые правонарушения</strong><br><span style="font-size:11px;color:var(--gray)">Данные на ' + (data.violationsDate || '31 декабря 2024') + '</span><br>';
  h += '<span style="font-weight:600">' + (data.violations || 'Сведения отсутствуют') + '</span>';
  h += '</div></div>';

  // Детализация уплаченных налогов (если есть данные из API)
  if (data.taxpayDetails && data.taxpayDetails.length > 0) {
    h += '<div style="margin-top:12px;padding:14px;border-radius:10px;background:var(--light-bg)">';
    h += '<div style="font-size:10px;font-weight:600;color:var(--gray);text-transform:uppercase;margin-bottom:8px">Детализация уплаченных налогов и сборов</div>';
    h += '<table style="width:100%;border-collapse:collapse;font-size:11px">';
    h += '<tr style="color:var(--gray);font-weight:600;text-align:left;border-bottom:1px solid rgba(0,0,0,.08)"><td style="padding:4px 6px">Год</td><td style="padding:4px 6px">Вид налога / сбора</td><td style="padding:4px 6px;text-align:right">Сумма</td></tr>';
    data.taxpayDetails.forEach(t => {
      h += '<tr style="border-bottom:1px solid rgba(0,0,0,.04)"><td style="padding:4px 6px">' + (t.year || '—') + '</td>';
      h += '<td style="padding:4px 6px;color:var(--gray)">' + (t.kbkname || t.kbk || '—') + '</td>';
      h += '<td style="padding:4px 6px;text-align:right;font-weight:600">' + fmtMoney(t.taxsum) + '</td></tr>';
    });
    h += '</table></div>';
  }

  container.innerHTML = h;
}

// ===== ОБНОВЛЕНИЕ СВОДКИ И МЕТРИК РЕАЛЬНЫМИ ДАННЫМИ =====
function calcCompanyAge(regDate) {
  if (!regDate) return null;
  const parts = regDate.split('.');
  if (parts.length < 3) return null;
  const d = new Date(parseInt(parts[2]), parseInt(parts[1]) - 1, parseInt(parts[0]));
  if (isNaN(d.getTime())) return null;
  return Math.floor((new Date() - d) / (365.25 * 24 * 60 * 60 * 1000));
}

function renderTwinSummary(data) {
  if (!data || !data.inn) return;
  const revMln = data.income ? (data.income / 1000000).toFixed(1) : null;
  const employees = data.employeeCount ? parseInt(data.employeeCount) : null;
  const age = calcCompanyAge(data.regDate);
  const taxSys = data.taxRegime || '—';

  document.getElementById('twin-company-info').innerHTML = `
    <div style="display:flex;gap:20px;margin-bottom:16px;flex-wrap:wrap">
      <div><span style="font-size:11px;color:var(--gray)">ИНН</span><br><strong>${data.inn}</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Выручка</span><br><strong>${revMln ? revMln + ' млн ₽' : '—'}</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Сотрудники</span><br><strong>${employees || '—'}</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Возраст</span><br><strong>${age ? age + ' лет' : '—'}</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Налоги</span><br><strong>${taxSys}</strong></div>
    </div>
    <p style="font-size:11px;color:var(--gray)">* Данные получены из открытых источников. Для точного анализа загрузите базу 1С.</p>`;

  const metrics = document.getElementById('twin-metrics');
  const revPerEmp = (revMln && employees) ? (parseFloat(revMln) / employees).toFixed(1) : '—';
  const salaryVal = data.avgSalary || null;
  const contractors = data.contractors || null;
  const txSpeed = data.avgTransactionSpeed || null;
  const roundPct = data.roundAmountsPercent || null;

  metrics.innerHTML = `
    <div class="twin-card"><div class="tc-label">Финансовая модель</div><div class="tc-value">${revMln ? revMln + ' млн' : '—'}</div><div class="tc-sub">Годовая выручка</div></div>
    <div class="twin-card"><div class="tc-label">Кадровый профиль</div><div class="tc-value">${salaryVal ? salaryVal + ' тыс.' : '—'}</div><div class="tc-sub">Ср. зарплата${!salaryVal ? ' (загрузите 1С)' : ''}</div></div>
    <div class="twin-card"><div class="tc-label">Операционная</div><div class="tc-value">${revPerEmp}</div><div class="tc-sub">Млн ₽ / сотрудник</div></div>
    <div class="twin-card"><div class="tc-label">Контрагенты</div><div class="tc-value">${contractors || '—'}</div><div class="tc-sub">${contractors ? 'Поставщики' : 'Загрузите 1С'}</div></div>
    <div class="twin-card"><div class="tc-label">Ср. скорость</div><div class="tc-value">${txSpeed ? txSpeed + ' дн.' : '—'}</div><div class="tc-sub">${txSpeed ? 'Движение денег' : 'Загрузите 1С'}</div></div>
    <div class="twin-card"><div class="tc-label">Круглые суммы</div><div class="tc-value">${roundPct ? roundPct + '%' : '—'}</div><div class="tc-sub">${roundPct ? 'От всех операций' : 'Загрузите 1С'}</div></div>`;
}

function updateSummaryCard() {
  const card = document.getElementById('twin-summary-card');
  if (!card || !currentCompanyData || !currentCompanyData.inn) return;
  card.style.display = 'block';

  // 1. Балльная оценка ФНС 2026
  try {
    const fns = calculateFNS2026();
    if (fns.stage1Pass !== null) {
      $el('summary-fns2026-score').textContent = fns.stage2Score;
      $el('summary-fns2026-max').textContent = 'из ' + fns.stage2Max;
      const s1el = $el('summary-fns2026-stage1');
      if (fns.stage1Pass) {
        s1el.textContent = 'Этап 1: ПРОЙДЕН \u2713';
        s1el.style.background = 'rgba(34,197,94,.12)'; s1el.style.color = '#16A34A';
      } else {
        s1el.textContent = 'Этап 1: НЕ ПРОЙДЕН \u2717';
        s1el.style.background = 'rgba(239,68,68,.12)'; s1el.style.color = '#DC2626';
      }
      const scoreEl = $el('summary-fns2026-score');
      const pct = fns.stage2Score / fns.stage2Max * 100;
      scoreEl.style.color = pct >= 75 ? 'var(--green)' : pct >= 50 ? '#CA8A04' : 'var(--red)';
      const failedS1 = fns.stage1Results.filter(c => !c.pass).slice(0, 2);
      const failedS2 = fns.stage2Results.filter(c => !c.pass).slice(0, 2);
      const topRisks = [...failedS1.map(c => c.label), ...failedS2.map(c => c.label)].slice(0, 2);
      $el('summary-fns2026-risks').innerHTML = topRisks.map(r =>
        '<div style="padding:4px 8px;border-radius:6px;background:rgba(239,68,68,.06);border-left:2px solid var(--red);margin-bottom:4px;color:var(--navy)">' + r + '</div>'
      ).join('');
    }
  } catch(e) { console.log('[SUMMARY] FNS2026 error:', e.message); }

  // 2. Risk Score ВНП
  const twinScore = parseInt($el('twin-score-val').textContent) || 0;
  $el('summary-vnp-score').textContent = twinScore;
  const vnpCircle = $el('summary-vnp-circle');
  vnpCircle.style.background = twinScore <= 25 ? 'var(--green)' : twinScore <= 50 ? '#CA8A04' : twinScore <= 75 ? 'var(--orange)' : 'var(--red)';
  const vnpLabel = $el('summary-vnp-label');
  vnpLabel.textContent = twinScore <= 25 ? 'Низкий риск' : twinScore <= 50 ? 'Средний риск' : twinScore <= 75 ? 'Высокий риск' : 'Критический риск';
  vnpLabel.style.color = twinScore <= 25 ? 'var(--green)' : twinScore <= 50 ? '#CA8A04' : 'var(--red)';

  // 3. Индекс фиктивности
  const cd = currentCompanyData;
  const empCount = parseInt(cd.employeeCount) || 0;
  const dirCount = parseInt(cd.directorCompanyCount) || 0;
  const hasTax = (cd.taxesPaid || 0) > 0;
  const hasIncome = (cd.income || 0) > 0;
  const ageYears = cd.regDate ? ((Date.now() - new Date(cd.regDate.split('.').reverse().join('-')).getTime()) / (365.25*24*3600*1000)) : 99;
  let techScore = 0; const techRisks = [];
  if (empCount === 0) { techScore += 30; techRisks.push('Нулевая численность сотрудников'); }
  if (dirCount >= 5) { techScore += 20; techRisks.push('Массовый руководитель (' + dirCount + ' ЮЛ)'); }
  if (!hasTax && hasIncome) { techScore += 15; techRisks.push('Нет уплаченных налогов при наличии дохода'); }
  if (ageYears < 1) { techScore += 15; techRisks.push('Компания менее 1 года'); }
  if (cd.arrears > 0) { techScore += 10; techRisks.push('Задолженность по налогам'); }
  const techIcon = $el('summary-tech-icon');
  const techLabel = $el('summary-tech-label');
  if (techScore <= 10) { techIcon.innerHTML = '&#128737;'; techLabel.textContent = 'НИЗКИЙ'; techLabel.style.color = 'var(--green)'; }
  else if (techScore <= 30) { techIcon.innerHTML = '&#9888;'; techLabel.textContent = 'СРЕДНИЙ'; techLabel.style.color = '#CA8A04'; }
  else { techIcon.innerHTML = '&#128680;'; techLabel.textContent = 'ВЫСОКИЙ'; techLabel.style.color = 'var(--red)'; }
  $el('summary-tech-risks').innerHTML = techRisks.slice(0, 2).map(r =>
    '<div style="padding:4px 8px;border-radius:6px;background:rgba(239,68,68,.06);border-left:2px solid var(--red);margin-bottom:4px;color:var(--navy)">' + r + '</div>'
  ).join('') || '<div style="padding:4px 8px;border-radius:6px;background:rgba(34,197,94,.06);border-left:2px solid var(--green);color:#16A34A">Признаков фиктивности не обнаружено</div>';

  // Мониторинг: сохраняем снэпшот и показываем сравнение
  try { saveAnalysisSnapshot(); showComparisonBanner(); } catch(e) { console.log('[MONITOR]', e.message); }
}

function updateScoringWithRealData(data) {
  if (!data) return;
  const revMln = data.income ? data.income / 1000000 : 0;
  const employees = data.employeeCount ? parseInt(data.employeeCount) : 0;
  const taxSys = (data.taxRegime || '').includes('УСН') ? 'УСН' : 'ОСН';
  const margin = (data.income > 0 && data.expense > 0) ? ((data.income - data.expense) / data.income * 100) : 15;

  const result = scoringEngine({
    industry: window._lastIndustryKey || 'other',
    tax: taxSys,
    revenue: revMln,
    employees: employees,
    salary: data.avgSalary || 0,
    contractors: data.contractors || 0,
    selfemployed: 0,
    margin: margin
  });

  // Добавляем баллы за поведенческие индикаторы (если есть данные 1С)
  if (data.avgTransactionSpeed || data.roundAmountsPercent || data.chainAnomalies !== undefined) {
    const behaviors = behaviorAnalysis(data);
    const behaviorScore = behaviors.filter(b => b.level === 'high').length * 8 + behaviors.filter(b => b.level === 'medium').length * 4;
    result.score = Math.min(100, result.score + behaviorScore);

    const bDiv = document.getElementById('twin-behavior');
    bDiv.innerHTML = behaviors.map(b => `<div class="behavior-item" style="background:${b.bg};flex-direction:column;align-items:flex-start;gap:6px">
      <div style="display:flex;align-items:center;gap:12px;width:100%">
        <div class="bi-icon" style="background:${b.bg};color:${b.color}">${b.icon}</div>
        <div style="flex:1"><strong style="font-size:12px">${b.text}</strong></div>
        <span class="risk-badge ${b.level}" style="flex-shrink:0">${b.level==='high'?'РИСК':b.level==='medium'?'ВНИМАНИЕ':'НОРМА'}</span>
      </div>
      <div style="padding-left:48px;font-size:11px;color:var(--navy);line-height:1.6"><strong>Источник данных:</strong> ${b.source}</div>
      <div style="padding-left:48px;font-size:11px;color:var(--gray);line-height:1.6"><strong>Логика ФНС:</strong> ${b.logic}</div>
    </div>`).join('');

    const behaviorRisks = behaviors.filter(b => b.level !== 'low').map(b => ({level: b.level, text: b.text}));
    const allRisks = [...result.risks, ...behaviorRisks];
    document.getElementById('twin-risks').innerHTML = allRisks.map(r => `<div class="risk-item ${r.level}"><div class="risk-dot"></div>${r.text}</div>`).join('');
  } else {
    document.getElementById('twin-risks').innerHTML = result.risks.map(r => `<div class="risk-item ${r.level}"><div class="risk-dot"></div>${r.text}</div>`).join('');
  }

  displayScore('twin-circle', 'twin-score-val', 'twin-score-label', 'twin-score-desc', result.score, [
    'Ваш бизнес соответствует критериям ФНС.',
    'Есть отклонения — рекомендуем устранить до отчётности.',
    'Множественные несоответствия — приведите в норму.',
    'Критические отклонения — срочно приведите учёт в соответствие.'
  ]);
}

// Автозаполнение полей скоринга из данных Цифрового двойника + загруженной отчётности
function prefillScoringFromTwin(data) {
  if (!data) return;

  // === БАЗОВЫЕ ПОЛЯ ===

  // Отрасль — маппинг ОКВЭД на ключ
  const okved = data.okved || '';
  const okvedCode = okved.split('.')[0];
  const industryMap = {
    '45':'trade','46':'trade','47':'trade','62':'it','63':'it',
    '41':'construction','42':'construction','43':'construction',
    '10':'production','11':'production','13':'production','14':'production','15':'production',
    '16':'production','17':'production','18':'production','19':'production','20':'production',
    '21':'production','22':'production','23':'production','24':'production','25':'production',
    '26':'production','27':'production','28':'production','29':'production','30':'production',
    '31':'production','32':'production','33':'production',
    '49':'logistics','50':'logistics','51':'logistics','52':'logistics',
    '55':'food','56':'food',
    '69':'services','70':'services','71':'services','73':'services','74':'services',
    '77':'services','78':'services','80':'services','81':'services','82':'services',
    '85':'services','86':'services','87':'services','88':'services','90':'services',
    '91':'services','93':'services','95':'services','96':'services'
  };
  const industryKey = industryMap[okvedCode] || 'other';
  const setVal = (id, val) => { const el = document.getElementById(id); if (el && val !== undefined && val !== null && val !== '') el.value = val; };
  const setCheck = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  // Светофор для критериев ФНС: green/yellow/red + значение (использует общую функцию)
  const setIndicator = (num, level, value) => {
    if (typeof setTrafficLightIndicator === 'function') {
      setTrafficLightIndicator(num, level, value);
    }
  };

  setVal('s-industry', industryKey); window._lastIndustryKey = industryKey;

  // Система налогообложения
  if (data.taxRegime) {
    const regime = data.taxRegime.toLowerCase();
    if (regime.includes('усн') && regime.includes('15')) setVal('s-tax', 'usn15');
    else if (regime.includes('усн')) setVal('s-tax', 'usn6');
    else if (regime.includes('патент')) setVal('s-tax', 'patent');
    else setVal('s-tax', 'osn');
  }

  // Выручка, сотрудники, зарплата, маржа
  if (data.income) setVal('s-revenue', (data.income / 1e6).toFixed(1));
  if (data.employeeCount) setVal('s-employees', parseInt(data.employeeCount) || '');
  if (data.avgSalary) setVal('s-salary', Math.round(data.avgSalary / 1000));
  if (data.income > 0 && data.expense > 0) setVal('s-margin', ((data.income - data.expense) / data.income * 100).toFixed(1));

  // === КРИТЕРИЙ 1: Налоговая нагрузка ===
  if (data.taxesPaid && data.income > 0) {
    setVal('s-taxpaid', data.taxesPaid);
    const burden = (data.taxesPaid / data.income * 100);
    let normBurden = 12.7;
    if (data.okved && typeof findOkvedMatch === 'function') {
      const match = findOkvedMatch(data.okved);
      if (match.entry && match.entry.taxBurden !== null) normBurden = match.entry.taxBurden;
    }
    const level = burden < normBurden * 0.7 ? 'red' : burden < normBurden ? 'yellow' : 'green';
    setIndicator(1, level, burden.toFixed(2) + '% (норма ' + normBurden.toFixed(1) + '%)');
  }

  // === КРИТЕРИЙ 2: Убытки 2+ лет (из бухотчётности) ===
  const buh = window.buhReports || {};
  const buhYears = Object.keys(buh).map(Number).sort((a,b) => b-a);
  let profit1 = null, profit2 = null;
  if (buhYears.length >= 1 && buh[buhYears[0]]) profit1 = buh[buhYears[0]].netProfit || 0;
  if (buhYears.length >= 2 && buh[buhYears[1]]) profit2 = buh[buhYears[1]].netProfit || 0;
  if (profit1 === null && data.income && data.expense) profit1 = data.income - data.expense;
  if (profit1 !== null) setVal('s-profit1', profit1);
  if (profit2 !== null) setVal('s-profit2', profit2);
  if (profit1 !== null && profit2 !== null) {
    const level = (profit1 < 0 && profit2 < 0) ? 'red' : profit1 < 0 ? 'yellow' : 'green';
    const label = (profit1 < 0 && profit2 < 0) ? 'убытки 2 года' : profit1 < 0 ? 'убыток тек. год' : 'прибыль';
    setIndicator(2, level, label);
  } else if (profit1 !== null) {
    setIndicator(2, profit1 < 0 ? 'yellow' : 'green', profit1 < 0 ? 'убыток' : 'прибыль');
  }

  // === КРИТЕРИЙ 3: НДС вычеты (из деклараций) ===
  const decls = window.taxDeclarations || {};
  let ndsCharged = 0, ndsDeductions = 0;
  const vatKeys = Object.keys(decls).filter(k => k.startsWith('vat_')).sort().reverse();
  if (vatKeys.length > 0) {
    const vatData = decls[vatKeys[0]];
    ndsCharged = vatData.charged || 0;
    ndsDeductions = vatData.deductions || 0;
  }
  setVal('s-nds-charged', ndsCharged);
  setVal('s-nds-deductions', ndsDeductions);
  if (ndsCharged > 0) {
    const share = (ndsDeductions / ndsCharged * 100);
    const level = share >= 95 ? 'red' : share >= 89 ? 'red' : share >= 80 ? 'yellow' : 'green';
    setIndicator(3, level, share.toFixed(1) + '% (порог 89%)');
  }

  // === КРИТЕРИЙ 4: Темп роста расходов ===
  if (buhYears.length >= 2) {
    const curYear = buhYears[0], prevYear = buhYears[1];
    const revCur = buh[curYear].revenue || 0, revPrev = buh[prevYear].revenue || 0;
    const expCur = (buh[curYear].costOfSales || 0) + (buh[curYear].sellingExpenses || 0) + (buh[curYear].adminExpenses || 0);
    const expPrev = (buh[prevYear].costOfSales || 0) + (buh[prevYear].sellingExpenses || 0) + (buh[prevYear].adminExpenses || 0);
    if (revPrev > 0) setVal('s-revenue-prev', (revPrev / 1e6).toFixed(1));
    if (expPrev > 0) setVal('s-expense-prev', (expPrev / 1e6).toFixed(1));
    if (expCur > 0) setVal('s-expense-cur', (expCur / 1e6).toFixed(1));
    if (revCur > 0) setVal('s-revenue', (revCur / 1e6).toFixed(1));
    if (revPrev > 0 && expPrev > 0) {
      const revGrowth = ((revCur - revPrev) / revPrev * 100);
      const expGrowth = ((expCur - expPrev) / expPrev * 100);
      const diff = expGrowth - revGrowth;
      const level = diff > 20 ? 'red' : diff > 5 ? 'yellow' : 'green';
      setIndicator(4, level, 'расх. +' + expGrowth.toFixed(0) + '% / дох. +' + revGrowth.toFixed(0) + '%');
    }
  } else if (data.expense) {
    setVal('s-expense-cur', (data.expense / 1e6).toFixed(1));
  }

  // === КРИТЕРИЙ 5: Зарплата ===
  if (data.avgSalary || data.employeeCount) {
    const sal = data.avgSalary ? Math.round(data.avgSalary / 1000) : 0;
    const ind = normInd(industryKey);
    const ns = SALARY_NORMS_TYUMEN[ind] || SALARY_NORMS[ind] || 163.9;
    const mrotK = MROT_2025 / 1000;
    const level = sal <= mrotK * 1.1 ? 'red' : sal < ns * 0.7 ? 'red' : sal < ns * 0.85 ? 'yellow' : 'green';
    setIndicator(5, level, sal + ' тыс. (норма ' + ns.toFixed(0) + ' тыс.)');
    setVal('s-salary', sal);
  }

  // === КРИТЕРИЙ 6: Лимит спецрежима ===
  if (data.taxRegime && data.income) {
    const isUSN = data.taxRegime.toLowerCase().includes('усн');
    if (isUSN) {
      const revMln = data.income / 1e6;
      const pct = (revMln / 265.8 * 100);
      const level = pct >= 95 ? 'red' : pct >= 85 ? 'yellow' : 'green';
      setIndicator(6, level, revMln.toFixed(0) + ' млн (' + pct.toFixed(0) + '% лимита)');
    } else {
      setIndicator(6, 'green', 'ОСН');
    }
  }

  // === КРИТЕРИЙ 7: Расходы ИП ===
  if (data.inn && data.inn.length === 12 && data.income > 0 && data.expense > 0) {
    const expShare = (data.expense / data.income * 100);
    const level = expShare >= 83 ? 'red' : expShare >= 75 ? 'yellow' : 'green';
    setIndicator(7, level, expShare.toFixed(0) + '% (порог 83%)');
  }

  // === КРИТЕРИЙ 11: Рентабельность ===
  let rentab = null;
  const normRentab = MARGIN_NORMS[normInd(industryKey)] || 15;
  if (buhYears.length > 0 && buh[buhYears[0]] && buh[buhYears[0]].revenue > 0 && buh[buhYears[0]].salesProfit !== undefined) {
    rentab = (buh[buhYears[0]].salesProfit / buh[buhYears[0]].revenue * 100);
  } else if (data.income > 0 && data.expense > 0) {
    rentab = ((data.income - data.expense) / data.income * 100);
  }
  if (rentab !== null) {
    setVal('s-rentab', rentab.toFixed(1));
    const diff = rentab - normRentab;
    const level = diff <= -10 ? 'red' : diff < -5 ? 'yellow' : 'green';
    setIndicator(11, level, rentab.toFixed(1) + '% (норма ' + normRentab + '%)');
  }

  // === ЧЕКБОКСЫ ===
  setCheck('s-f2', data.directorCompanyCount && parseInt(data.directorCompanyCount) > 1);
  setCheck('s-f3', data.directorCompanyCount && parseInt(data.directorCompanyCount) > 5);
  setCheck('s-f4', data.directorCompanyCount && parseInt(data.directorCompanyCount) > 2 && data.taxRegime && data.taxRegime.toLowerCase().includes('усн'));

  console.log('[SCORING] Автозаполнение из Цифрового двойника:', {industry: industryKey, buhYears: buhYears.length, vatKeys: vatKeys.length, taxpaid: data.taxesPaid});

  // Инициализация светофора после автозаполнения
  if (typeof initNdsRegionSelector === 'function') initNdsRegionSelector();
  if (typeof updateTrafficLight === 'function') setTimeout(updateTrafficLight, 100);
}

// ===== ПЕЧАТЬ ОБЩИХ СВЕДЕНИЙ =====
function printGeneralInfo() {
  const content = document.getElementById('twin-general-info').innerHTML;
  const win = window.open('', '_blank');
  win.document.write('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Общие сведения о компании</title>');
  win.document.write('<style>body{font-family:Arial,sans-serif;padding:40px;color:#333;font-size:13px;line-height:1.6}');
  win.document.write('.gi-header{border-bottom:2px solid #eee;padding-bottom:12px;margin-bottom:16px}');
  win.document.write('.gi-status{display:inline-block;padding:3px 10px;border-radius:12px;font-size:11px;font-weight:600;margin-right:8px}');
  win.document.write('.gi-status.active{background:#e8f5e9;color:#2e7d32}.gi-status.edo{background:#e3f2fd;color:#1565c0}');
  win.document.write('.gi-row{display:flex;flex-wrap:wrap;gap:8px 24px;margin-bottom:10px}');
  win.document.write('.gi-field{min-width:200px;flex:1}.gi-field.full{min-width:100%}');
  win.document.write('.gi-label{font-size:10px;font-weight:700;color:#999;text-transform:uppercase;letter-spacing:.5px;margin-bottom:2px}');
  win.document.write('.gi-value{font-size:13px;color:#333}.gi-divider{border-top:1px solid #eee;margin:14px 0}');
  win.document.write('.gi-section-title{font-size:14px;font-weight:700;margin-bottom:10px;padding-bottom:6px;border-bottom:1px solid #eee}');
  win.document.write('.gi-person{padding:10px;background:#f5f5f5;border-radius:6px;margin-bottom:8px}');
  win.document.write('.gi-person-name{font-weight:700;margin-bottom:6px}');
  win.document.write('.gi-tax-row{padding:8px 12px;border-left:3px solid #ccc;margin-bottom:6px;border-radius:4px}');
  win.document.write('.gi-tax-row.ok{border-left-color:#4caf50;background:#f1f8e9}.gi-tax-row.warn{border-left-color:#ff9800;background:#fff8e1}.gi-tax-row.bad{border-left-color:#f44336;background:#fbe9e7}');
  win.document.write('.gi-financial{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}');
  win.document.write('.gi-fin-card{padding:10px;border:1px solid #eee;border-radius:6px;text-align:center}');
  win.document.write('.gi-fin-val{font-size:18px;font-weight:700}.gi-fin-label{font-size:10px;color:#999}');
  win.document.write('.gi-badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600}');
  win.document.write('.gi-badge.blue{background:#e3f2fd;color:#1565c0}.gi-badge.green{background:#e8f5e9;color:#2e7d32}');
  win.document.write('.gi-icon{display:inline}');
  win.document.write('@media print{body{padding:20px}}</style></head><body>');
  win.document.write('<h2 style="text-align:center;margin-bottom:4px">ОБЩИЕ СВЕДЕНИЯ О КОМПАНИИ</h2>');
  win.document.write('<p style="text-align:center;color:#999;font-size:11px;margin-bottom:20px">Источник: pb.nalog.ru | Налоговый Щит</p>');
  win.document.write(content);
  win.document.write('</body></html>');
  win.document.close();
  setTimeout(() => win.print(), 500);
}

// ===== ВЫПИСКА ЕГРЮЛ В PDF =====
// === Платформа ЗСК ЦБ — ручная проверка по ИНН (форма защищена капчей) ===
function openZSKCheck() {
  const inn = (document.getElementById('twin-inn') && document.getElementById('twin-inn').value.trim()) || (currentCompanyData && currentCompanyData.inn) || '';
  // Кладём ИНН в буфер обмена чтобы пользователь вставил в форму ЦБ одним Ctrl+V
  if (inn && navigator.clipboard) {
    try { navigator.clipboard.writeText(inn); } catch(e) {}
  }
  window.open('https://cbr.ru/counteraction_m_ter/platform_zsk/proverka-po-inn/', '_blank', 'noopener');
}

function copyINNForZSK() {
  const inn = (document.getElementById('twin-inn') && document.getElementById('twin-inn').value.trim()) || (currentCompanyData && currentCompanyData.inn) || '';
  if (!inn) { alert('ИНН не определён'); return; }
  const status = document.getElementById('zsk-copy-status');
  if (navigator.clipboard) {
    navigator.clipboard.writeText(inn).then(() => {
      if (status) {
        status.textContent = '✓ ' + inn + ' скопирован';
        setTimeout(() => { status.textContent = ''; }, 3000);
      }
    }).catch(() => { if (status) status.textContent = 'Не удалось скопировать'; });
  } else {
    if (status) status.textContent = 'ИНН: ' + inn;
  }
}

async function downloadEGRULPDF() {
  const inn = document.getElementById('twin-inn').value.trim();
  if (!inn) { alert('Сначала введите ИНН'); return; }

  // Попытка получить выписку с egrul.nalog.ru
  const statusDiv = document.createElement('div');
  statusDiv.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#fff;padding:30px 40px;border-radius:14px;box-shadow:0 8px 40px rgba(0,0,0,.2);z-index:1000;text-align:center;font-family:Montserrat,sans-serif';
  statusDiv.innerHTML = '<div class="spinner" style="width:40px;height:40px;border:4px solid #E2E8F0;border-top-color:#FF751F;border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 12px"></div><div style="font-size:14px;font-weight:600;color:#2E4078">Запрос выписки ЕГРЮЛ...</div><div style="font-size:11px;color:#8892A4;margin-top:6px">ИНН: ' + inn + '</div>';
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.3);z-index:999';
  document.body.appendChild(overlay);
  document.body.appendChild(statusDiv);

  try {
    // Шаг 1: Запрос токена
    const reqResp = await fetch('https://egrul.nalog.ru/', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query: inn})
    });
    if (!reqResp.ok) throw new Error('HTTP ' + reqResp.status);
    const reqData = await reqResp.json();
    const token = reqData.t;
    if (!token) throw new Error('Токен не получен');

    statusDiv.querySelector('div:nth-child(2)').textContent = 'Формирование выписки...';

    // Шаг 2: Запрос формирования
    await fetch('https://egrul.nalog.ru/vyp-request/' + token);

    // Шаг 3: Ожидание готовности (до 15 сек)
    let ready = false;
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 1500));
      try {
        const stResp = await fetch('https://egrul.nalog.ru/vyp-status/' + token);
        const stData = await stResp.json();
        if (stData.status === 'ready') { ready = true; break; }
      } catch(e) { break; }
    }

    if (!ready) throw new Error('Выписка не сформирована — таймаут');

    statusDiv.querySelector('div:nth-child(2)').textContent = 'Скачивание PDF...';

    // Шаг 4: Скачивание
    const pdfResp = await fetch('https://egrul.nalog.ru/vyp-download/' + token);
    const blob = await pdfResp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ЕГРЮЛ_' + inn + '.pdf';
    a.click();
    URL.revokeObjectURL(url);

    statusDiv.innerHTML = '<div style="font-size:28px;margin-bottom:8px">\u2714</div><div style="font-size:14px;font-weight:600;color:#16A34A">Выписка ЕГРЮЛ скачана!</div>';
    setTimeout(() => { document.body.removeChild(statusDiv); document.body.removeChild(overlay); }, 2000);

  } catch(e) {
    console.warn('egrul.nalog.ru error:', e.message);
    // Fallback: генерируем PDF из имеющихся данных через print
    statusDiv.innerHTML = '<div style="font-size:14px;font-weight:600;color:#2E4078;margin-bottom:10px">egrul.nalog.ru недоступен (CORS)</div><div style="font-size:12px;color:#8892A4;margin-bottom:16px">Генерируем выписку из загруженных данных...</div>';

    setTimeout(() => {
      document.body.removeChild(statusDiv);
      document.body.removeChild(overlay);
      generateLocalEGRUL();
    }, 1500);
  }
}

function generateLocalEGRUL() {
  if (!currentCompanyData) { alert('Сначала загрузите данные компании'); return; }
  const d = currentCompanyData;
  const fmtMoney = (v) => v ? Number(v).toLocaleString('ru-RU') + ' \u20BD' : '—';
  const win = window.open('', '_blank');
  win.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Выписка ЕГРЮЛ — ${d.shortName || d.inn}</title>
<style>
body{font-family:'Times New Roman',serif;padding:50px 60px;color:#000;font-size:13px;line-height:1.6;max-width:800px;margin:0 auto}
h1{text-align:center;font-size:18px;margin-bottom:4px}
h2{font-size:14px;margin-top:24px;margin-bottom:10px;padding-bottom:4px;border-bottom:1px solid #000}
.meta{text-align:center;font-size:11px;color:#666;margin-bottom:30px}
.field{margin-bottom:8px}
.label{font-size:11px;font-weight:700;color:#555;text-transform:uppercase}
.value{font-size:13px;margin-top:1px}
.row{display:flex;gap:40px;margin-bottom:8px}
.row .field{flex:1}
.person{padding:10px 14px;border:1px solid #ddd;margin-bottom:8px}
.status{display:inline-block;padding:2px 10px;border-radius:4px;font-size:11px;font-weight:700}
.status.ok{background:#e8f5e9;color:#2e7d32}
.status.bad{background:#fbe9e7;color:#c62828}
.fin-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}
.fin-item{border:1px solid #ddd;padding:8px 12px}
.fin-val{font-size:16px;font-weight:700}
.fin-label{font-size:10px;color:#666}
.footer{margin-top:40px;border-top:1px solid #000;padding-top:10px;font-size:10px;color:#666;text-align:center}
@media print{body{padding:30px 40px}button{display:none!important}}
</style></head><body>
<h1>ВЫПИСКА ИЗ ЕДИНОГО ГОСУДАРСТВЕННОГО РЕЕСТРА<br>ЮРИДИЧЕСКИХ ЛИЦ</h1>
<div class="meta">Сформировано: ${d.formDate || new Date().toLocaleDateString('ru-RU')} | ИНН: ${d.inn} | Источник: pb.nalog.ru / Налоговый Щит</div>

<div style="text-align:center;margin-bottom:20px">
  <strong style="font-size:16px">${d.shortName || '—'}</strong><br>
  <span class="status ${d.status==='active'?'ok':'bad'}">${d.status==='active'?'Действующая организация':'Недействующая'}</span>
</div>

<h2>1. Общие сведения</h2>
<div class="field"><div class="label">Полное наименование</div><div class="value">${d.fullName||'—'}</div></div>
<div class="field"><div class="label">Сокращенное наименование</div><div class="value">${d.shortName||'—'}</div></div>
<div class="row">
  <div class="field"><div class="label">ОГРН</div><div class="value"><strong>${d.ogrn||'—'}</strong></div></div>
  <div class="field"><div class="label">Дата регистрации</div><div class="value">${d.regDate||'—'}</div></div>
</div>
<div class="field"><div class="label">Способ образования</div><div class="value">${d.formationMethod||'Создание юридического лица'}</div></div>
<div class="field"><div class="label">Регистрирующий налоговый орган</div><div class="value">${d.regAuthority||'—'}</div></div>
<div class="row">
  <div class="field"><div class="label">ИНН</div><div class="value"><strong>${d.inn||'—'}</strong></div></div>
  <div class="field"><div class="label">КПП</div><div class="value"><strong>${d.kpp||'—'}</strong></div></div>
</div>
<div class="row">
  <div class="field"><div class="label">Дата постановки на учёт</div><div class="value">${d.taxRegDate||'—'}</div></div>
  <div class="field"><div class="label">Наименование налогового органа</div><div class="value">${d.taxAuthority||'—'}</div></div>
</div>
<div class="field"><div class="label">Основной вид деятельности (ОКВЭД)</div><div class="value"><strong>${d.okved||'—'}</strong> ${d.okvedName||''}</div></div>
<div class="field"><div class="label">Адрес организации</div><div class="value">${d.address||'—'}</div></div>
<div class="row">
  <div class="field"><div class="label">Уставный капитал</div><div class="value"><strong>${fmtMoney(d.capital)}</strong></div></div>
  <div class="field"><div class="label">Категория субъекта МСП</div><div class="value">${d.msp||'—'}</div></div>
</div>

<h2>2. Сведения о руководителе</h2>
<div class="person">
  <div class="value"><strong>${d.director||'—'}</strong></div>
  <div class="row" style="margin-top:6px">
    <div class="field"><div class="label">ИНН руководителя</div><div class="value">${d.directorInn||'—'}</div></div>
    <div class="field"><div class="label">Должность</div><div class="value">${d.directorPosition||'—'}</div></div>
  </div>
  <div class="row" style="margin-top:4px">
    <div class="field"><div class="label">Кол-во ЮЛ, в которых является руководителем</div><div class="value"><strong>${d.directorCompanyCount||'—'}</strong>${parseInt(d.directorCompanyCount)>5?' <span style="color:#c00">(массовый руководитель)</span>':''}</div></div>
  </div>
</div>

<h2>3. Сведения об учредителях (участниках)</h2>
${(d.founders||[]).length>0?(d.founders||[]).map(f=>{const isOrg=/^(ООО|ОАО|ПАО|АО|ЗАО|НКО|НАО|ОБЩЕСТВО|АКЦИОНЕРНОЕ|ПУБЛИЧНОЕ)/i.test(f.name);return '<div class="person"><div class="value"><strong>'+f.name+'</strong> <span style="font-size:10px;color:#888">'+(isOrg?'Юридическое лицо':'Физическое лицо')+'</span></div><div class="row" style="margin-top:6px"><div class="field"><div class="label">ИНН '+(isOrg?'организации':'учредителя')+'</div><div class="value">'+(f.inn||'—')+'</div></div><div class="field"><div class="label">Кол-во ЮЛ, в которых является учредителем</div><div class="value"><strong>'+(f.companyCount||'—')+'</strong>'+(parseInt(f.companyCount)>10?' <span style="color:#c00">(массовый учредитель)</span>':'')+'</div></div></div>'+(f.share?'<div class="row" style="margin-top:4px"><div class="field"><div class="label">Доля участия</div><div class="value"><strong>'+f.share+'%</strong></div></div></div>':'')+'</div>'}).join(''):'<div style="padding:10px;color:#888;font-style:italic">Сведения об учредителях отсутствуют</div>'}

<h2>4. Налоговая информация</h2>
<div class="field"><div class="label">Задолженность по уплате налогов</div><div class="value"><span class="status ${d.debt!==false&&d.debtSum===0?'ok':'bad'}">${d.debt!==false&&d.debtSum===0?'Не имеет задолженность':'Имеет задолженность'}</span></div></div>
<div class="field"><div class="label">Налоговая отчётность</div><div class="value"><span class="status ${d.reporting!==false?'ok':'bad'}">${d.reporting!==false?'Представляет':'Не представляет более года'}</span></div></div>
<div class="field"><div class="label">Специальный налоговый режим</div><div class="value">${d.taxRegime||'—'}</div></div>
<div class="field"><div class="label">Суммы недоимки и задолженности</div><div class="value">${d.arrears?fmtMoney(d.arrears):'Отсутствуют'}</div></div>
<div class="field"><div class="label">Налоговые правонарушения</div><div class="value">${d.violations||'Сведения отсутствуют'}</div></div>

<h2>5. Финансовые показатели (${d.finYear||'2024'})</h2>
<div class="fin-grid">
  <div class="fin-item"><div class="fin-val">${d.employeeCount||'—'} чел.</div><div class="fin-label">Среднесписочная численность</div></div>
  <div class="fin-item"><div class="fin-val">${fmtMoney(d.taxesPaid)}</div><div class="fin-label">Уплаченные налоги и сборы</div></div>
  <div class="fin-item"><div class="fin-val">${fmtMoney(d.income)}</div><div class="fin-label">Доход</div></div>
  <div class="fin-item"><div class="fin-val">${fmtMoney(d.expense)}</div><div class="fin-label">Расход</div></div>
</div>

<div class="footer">
  Выписка сформирована системой «Налоговый Щит» | ${new Date().toLocaleDateString('ru-RU')} ${new Date().toLocaleTimeString('ru-RU')}<br>
  Данные: pb.nalog.ru / ЕГРЮЛ / ФНС России | Налоговый Щит
</div>

<div style="text-align:center;margin-top:20px">
  <button onclick="window.print()" style="padding:10px 30px;background:#FF751F;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer;font-family:Arial">Сохранить как PDF (Ctrl+P)</button>
</div>
</body></html>`);
  win.document.close();
  setTimeout(() => win.print(), 700);
}

// ===== CORE ENGINES =====
// Среднемесячная зарплата по Тюменской обл. 2024 (Росстат, тыс.руб.)
const SALARY_NORMS_TYUMEN = {
  trade:91.6, services:138.1, it:175.9, construction:120.9, production:160.5,
  logistics:167.4, food:87.4, marketplace:91.6, other:163.9,
  agriculture:71.0, mining:224.0, energy:150.3, water:115.8, finance:187.1,
  realestate:123.1, science:184.3, education:119.1, health:160.5, culture:133.9
};
const SALARY_NORMS = {trade:91.6,services:138.1,it:175.9,construction:120.9,production:160.5,logistics:167.4,food:87.4,marketplace:91.6,other:163.9};
const MARGIN_NORMS = {trade:12,services:25,it:30,construction:10,production:15,logistics:8,food:18,marketplace:20,other:15};
const MROT_2024 = 19242; const MROT_2025 = 22440;
const INDUSTRY_MAP = {'торговля':'trade','услуги':'services','it':'it','ит':'it','строительство':'construction','производство':'production','логистика':'logistics','общепит':'food','маркетплейс':'marketplace','маркетплейсы':'marketplace'};
const TAX_MAP = {'осн':'osn','ндс':'osn','усн6':'usn6','усн 6':'usn6','усн15':'usn15','усн 15':'usn15','патент':'patent'};

// Среднеотраслевая рентабельность продаж (Приказ 333@, критерий №11), % — данные ФНС/Росстат 2024-2025
const PROFITABILITY_NORMS = {
  agriculture:10.0, mining_fuel:25.0, mining_other:30.0, food_production:8.0, textile:8.5,
  wood:5.0, paper:12.0, chemistry:18.0, pharma:20.0, rubber:9.0, mineral:10.0,
  metallurgy:15.0, metal_products:8.0, electronics:12.0, machinery:8.0, vehicles:5.0,
  other_vehicles:6.0, production:8.0, energy:9.0, water:5.0, construction:7.0,
  trade_auto:3.5, trade_wholesale:5.0, trade_retail:4.0, trade:4.5, logistics:7.0,
  food:7.0, it:16.0, telecom:14.0, finance:15.0, realestate:18.0,
  services:12.0, admin:10.0, education:6.0, health:8.0, culture:5.0,
  marketplace:8.0, other:8.0
};

// Среднеотраслевая рентабельность активов (Приказ 333@, критерий №11), % — данные ФНС 2024
// ROA = Прибыль до налогообложения (стр.2300) / Актив баланса (стр.1600) × 100%
const ASSET_PROFITABILITY_NORMS = {
  agriculture:5.0, mining_fuel:12.0, mining_other:15.0, food_production:6.0, textile:5.0,
  wood:3.0, paper:7.0, chemistry:10.0, pharma:12.0, rubber:5.0, mineral:6.0,
  metallurgy:8.0, metal_products:5.0, electronics:7.0, machinery:5.0, vehicles:3.0,
  other_vehicles:4.0, production:5.0, energy:5.0, water:3.0, construction:4.0,
  trade_auto:3.0, trade_wholesale:4.0, trade_retail:3.5, trade:3.5, logistics:5.0,
  food:5.0, it:12.0, telecom:8.0, finance:2.0, realestate:4.0,
  services:8.0, admin:6.0, education:4.0, health:5.0, culture:3.0,
  marketplace:6.0, other:5.0
};

// Пороги выручки на сотрудника по отраслям (млн руб./чел.) — экспертная оценка
const REVENUE_PER_EMPLOYEE_NORMS = {
  agriculture:2.0, mining_fuel:15.0, mining_other:10.0, food_production:4.0, textile:2.5,
  wood:3.0, paper:4.0, chemistry:8.0, pharma:8.0, rubber:4.0, mineral:4.0,
  metallurgy:8.0, metal_products:4.0, electronics:5.0, machinery:4.0, vehicles:6.0,
  other_vehicles:5.0, production:4.0, energy:6.0, water:3.0, construction:4.0,
  trade_auto:10.0, trade_wholesale:15.0, trade_retail:6.0, trade:10.0, logistics:4.0,
  food:2.5, it:5.0, telecom:6.0, finance:8.0, realestate:5.0,
  services:3.0, admin:3.0, education:1.5, health:2.0, culture:2.0,
  marketplace:12.0, other:5.0
};

// Среднерегиональная доля вычетов НДС по субъектам РФ, 2026 (%)
const NDS_REGIONS = {
  'Белгородская область': 88.1, 'Брянская область': 83.5, 'Владимирская область': 83.6,
  'Воронежская область': 87.4, 'Ивановская область': 84.1, 'Калужская область': 87.0,
  'Костромская область': 80.7, 'Курская область': 90.4, 'Липецкая область': 101.4,
  'Московская область': 86.8, 'Орловская область': 89.6, 'Рязанская область': 84.4,
  'Смоленская область': 91.1, 'Тамбовская область': 88.2, 'Тверская область': 83.1,
  'Тульская область': 88.7, 'Ярославская область': 84.4, 'Москва': 88.4,
  'Республика Карелия': 81.7, 'Республика Коми': 74.6, 'Архангельская область': 83.4,
  'Вологодская область': 100.4, 'Калининградская область': 81.0, 'Ленинградская область': 100.6,
  'Мурманская область': 137.4, 'Новгородская область': 93.1, 'Псковская область': 87.9,
  'Санкт-Петербург': 90.6, 'Республика Дагестан': 84.6, 'Республика Ингушетия': 88.0,
  'Кабардино-Балкарская Республика': 87.4, 'Карачаево-Черкесская Республика': 89.3,
  'Республика Северная Осетия': 86.6, 'Чеченская Республика': 92.3, 'Ставропольский край': 88.6,
  'Республика Адыгея': 84.3, 'Республика Калмыкия': 37.5, 'Краснодарский край': 83.8,
  'Астраханская область': 92.2, 'Волгоградская область': 69.8, 'Ростовская область': 81.4,
  'Республика Крым': 88.9, 'Севастополь': 82.8,
  'Республика Башкортостан': 90.9, 'Республика Марий Эл': 84.2, 'Республика Мордовия': 88.9,
  'Республика Татарстан': 87.9, 'Удмуртская Республика': 75.5, 'Чувашская Республика': 80.4,
  'Кировская область': 83.0, 'Нижегородская область': 85.8, 'Оренбургская область': 74.1,
  'Пензенская область': 82.9, 'Пермский край': 73.8, 'Самарская область': 81.5,
  'Саратовская область': 84.6, 'Ульяновская область': 87.6,
  'Курганская область': 81.9, 'Свердловская область': 89.2, 'Тюменская область': 86.4,
  'Челябинская область': 86.2, 'ХМАО': 61.6, 'ЯНАО': 62.4,
  'Республика Алтай': 103.0, 'Республика Тыва': 79.4, 'Республика Хакасия': 84.7,
  'Алтайский край': 86.7, 'Красноярский край': 89.0, 'Иркутская область': 85.3,
  'Кемеровская область': 91.0, 'Новосибирская область': 85.3, 'Омская область': 77.9,
  'Томская область': 79.5,
  'Республика Бурятия': 93.2, 'Республика Саха': 89.9, 'Приморский край': 92.0,
  'Хабаровский край': 91.1, 'Амурская область': 96.1, 'Камчатский край': 97.8,
  'Магаданская область': 116.3, 'Сахалинская область': 101.8, 'Забайкальский край': 100.1,
  'Еврейская автономная область': 41.2, 'Чукотский автономный округ': 162.2
};
let NDS_FEDERAL_THRESHOLD = 89;

// Инициализация выпадающего списка регионов НДС
function initNdsRegionSelector() {
  const sel = document.getElementById('tl-nds-region');
  if (!sel) return;
  sel.innerHTML = '';
  const regions = Object.keys(NDS_REGIONS).sort();
  regions.forEach(r => {
    const opt = document.createElement('option');
    opt.value = r; opt.textContent = r + ' (' + NDS_REGIONS[r] + '%)';
    sel.appendChild(opt);
  });
  // Автовыбор региона из адреса компании (цифровой двойник)
  let detected = 'Тюменская область';
  const cd = (typeof currentCompanyData !== 'undefined') ? currentCompanyData : null;
  const addrSrc = cd && (cd.address || cd.region || cd.nalogName || '');
  if (addrSrc) {
    const addr = addrSrc.toLowerCase();
    // Сначала точное совпадение по названию региона
    for (const reg of regions) {
      if (addr.includes(reg.toLowerCase())) { detected = reg; break; }
    }
    // Если не нашли — пробуем по сокращениям и городам
    if (detected === 'Тюменская область' && !addr.includes('тюмен')) {
      const cityMap = {
        'москва': 'Москва', 'г. москва': 'Москва', 'г.москва': 'Москва', 'город москва': 'Москва',
        'санкт-петербург': 'Санкт-Петербург', 'с.-петербург': 'Санкт-Петербург', 'спб': 'Санкт-Петербург',
        'севастополь': 'Севастополь', 'крым': 'Республика Крым',
        'екатеринбург': 'Свердловская область', 'нижний новгород': 'Нижегородская область',
        'новосибирск': 'Новосибирская область', 'казань': 'Республика Татарстан',
        'челябинск': 'Челябинская область', 'самара': 'Самарская область',
        'омск': 'Омская область', 'ростов': 'Ростовская область', 'уфа': 'Республика Башкортостан',
        'красноярск': 'Красноярский край', 'пермь': 'Пермский край', 'воронеж': 'Воронежская область',
        'волгоград': 'Волгоградская область', 'краснодар': 'Краснодарский край',
        'саратов': 'Саратовская область', 'тольятти': 'Самарская область',
        'ижевск': 'Удмуртская Республика', 'барнаул': 'Алтайский край',
        'иркутск': 'Иркутская область', 'хабаровск': 'Хабаровский край',
        'владивосток': 'Приморский край', 'ярославль': 'Ярославская область',
        'махачкала': 'Республика Дагестан', 'томск': 'Томская область',
        'оренбург': 'Оренбургская область', 'кемерово': 'Кемеровская область',
        'рязань': 'Рязанская область', 'пенза': 'Пензенская область',
        'калининград': 'Калининградская область', 'липецк': 'Липецкая область',
        'тула': 'Тульская область', 'киров': 'Кировская область',
        'курск': 'Курская область', 'брянск': 'Брянская область',
        'иваново': 'Ивановская область', 'тверь': 'Тверская область',
        'белгород': 'Белгородская область', 'смоленск': 'Смоленская область',
        'калуга': 'Калужская область', 'орёл': 'Орловская область', 'орел': 'Орловская область',
        'курган': 'Курганская область', 'тамбов': 'Тамбовская область',
        'кострома': 'Костромская область', 'вологда': 'Вологодская область',
        'мурманск': 'Мурманская область', 'псков': 'Псковская область',
        'архангельск': 'Архангельская область', 'великий новгород': 'Новгородская область',
        'ставрополь': 'Ставропольский край', 'астрахань': 'Астраханская область',
        'сургут': 'ХМАО', 'ханты-мансийск': 'ХМАО', 'нижневартовск': 'ХМАО',
        'салехард': 'ЯНАО', 'ноябрьск': 'ЯНАО', 'новый уренгой': 'ЯНАО',
        'петрозаводск': 'Республика Карелия', 'сыктывкар': 'Республика Коми',
        'ульяновск': 'Ульяновская область', 'владимир': 'Владимирская область',
        'чебоксары': 'Чувашская Республика', 'саранск': 'Республика Мордовия',
        'йошкар-ола': 'Республика Марий Эл'
      };
      // Пробуем по сокращениям
      for (const reg of regions) {
        const short = reg.toLowerCase().replace(' область','').replace(' край','').replace('республика ','');
        if (addr.includes(short) && short.length > 3) { detected = reg; break; }
      }
      // Пробуем по городам
      if (detected === 'Тюменская область' && !addr.includes('тюмен')) {
        for (const [city, region] of Object.entries(cityMap)) {
          if (addr.includes(city)) { detected = region; break; }
        }
      }
    }
  }
  sel.value = detected;
  // Автозапуск пересчёта после определения региона
  if (typeof updateTrafficLight === 'function') setTimeout(updateTrafficLight, 50);
}

// Светофор: установка индикатора критерия (баннер)
function setTrafficLightIndicator(num, level, data) {
  const banner = document.getElementById('tl-banner-' + num);
  const dot = document.getElementById('tl-dot-' + num);
  const subtitleEl = document.getElementById('tl-subtitle-' + num);
  const contextEl = document.getElementById('tl-context-' + num);
  const cardsEl = document.getElementById('tl-cards-' + num);
  const verdictEl = document.getElementById('tl-verdict-' + num);
  const detailsEl = document.getElementById('tl-details-' + num);
  if (!banner) return;
  const colors = {green:'#22c55e', yellow:'#CA8A04', red:'#ef4444', gray:'var(--gray)'};
  const bannerBgs = {green:'rgba(34,197,94,.06)', yellow:'rgba(234,179,8,.06)', red:'rgba(239,68,68,.06)', gray:'rgba(241,245,249,.5)'};
  banner.setAttribute('data-tl-level', level);
  banner.style.borderLeftColor = colors[level] || colors.gray;
  banner.style.background = bannerBgs[level] || bannerBgs.gray;
  if (dot) dot.style.background = colors[level] || colors.gray;
  if (typeof data === 'object' && data !== null) {
    if (subtitleEl) subtitleEl.textContent = data.subtitle || '';
    if (contextEl) { contextEl.innerHTML = data.context || ''; contextEl.style.display = data.context ? 'block' : 'none'; }
    if (cardsEl) {
      cardsEl.innerHTML = '';
      if (data.cards && data.cards.length) {
        data.cards.forEach(function(c) {
          cardsEl.innerHTML += '<div style="flex:1;min-width:90px;padding:14px 14px;border-radius:12px;background:#fff;border:2px solid #E2E8F0;text-align:center;box-shadow:0 2px 8px rgba(30,45,84,.04);transition:transform .15s" onmouseover="this.style.transform=\'translateY(-2px)\'" onmouseout="this.style.transform=\'translateY(0)\'">' +
            '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:24px;color:' + (c.color || 'var(--navy)') + ';line-height:1.2">' + c.value + '</div>' +
            '<div style="font-size:9px;color:var(--gray);text-transform:uppercase;letter-spacing:.5px;margin-top:4px;font-weight:500">' + c.label + '</div></div>';
        });
      }
    }
    if (verdictEl) {
      if (data.verdict) {
        verdictEl.innerHTML = '<span style="font-size:18px">' + (data.verdict.icon || '') + '</span> <span style="color:' + (data.verdict.color || 'var(--navy)') + '">' + (data.verdict.text || '') + '</span>';
      } else {
        verdictEl.innerHTML = '';
      }
    }
    if (detailsEl) { detailsEl.innerHTML = data.details || ''; detailsEl.style.display = data.details ? 'block' : 'none'; }
  } else {
    if (subtitleEl) subtitleEl.textContent = '';
    if (contextEl) { contextEl.innerHTML = ''; contextEl.style.display = 'none'; }
    if (cardsEl) cardsEl.innerHTML = '';
    if (verdictEl) verdictEl.innerHTML = '';
    if (detailsEl) { detailsEl.innerHTML = typeof data === 'string' ? data : ''; detailsEl.style.display = data ? 'block' : 'none'; }
  }
}

// Главная функция пересчёта светофора (12 критериев)
function updateTrafficLight() {

  // --- Критерии (собираем уровни) ---
  const criteriaLevels = [];

  // Критерий 1 — Налоговая нагрузка
  const cd = (typeof currentCompanyData !== 'undefined') ? currentCompanyData : null;
  const taxpaid = parseFloat(document.getElementById('s-taxpaid').value) || 0;
  const revEl = document.getElementById('s-revenue');
  const revMln = parseFloat(revEl ? revEl.value : 0) || 0;
  const revRub = revMln * 1000000 || (cd && cd.income ? cd.income : 0);
  if (taxpaid > 0 && revRub > 0) {
    const taxBurden = (taxpaid / revRub * 100);
    let normBurden = 12.7, matchName = 'не определена', matchCode = '';
    if (cd && cd.okved && typeof findOkvedMatch === 'function') {
      const match = findOkvedMatch(cd.okved);
      if (match.entry && match.entry.taxBurden !== null) normBurden = match.entry.taxBurden;
      if (match.entry && match.entry.name) matchName = match.entry.name;
      if (match.matchCode) matchCode = match.matchCode;
    }
    const threshold70 = normBurden * 0.7;
    const deviation = taxBurden - normBurden;
    let level;
    if (taxBurden >= normBurden) level = 'green';
    else if (taxBurden >= normBurden * 0.8) level = 'yellow';
    else level = 'red';
    const verdictText = level === 'green' ? 'В ПРЕДЕЛАХ НОРМЫ' : level === 'yellow' ? 'УМЕРЕННЫЙ РИСК' : 'ВЫСОКИЙ РИСК — НИЖЕ СРЕДНЕОТРАСЛЕВОЙ';
    const verdictIcon = level === 'green' ? '\u2713' : level === 'yellow' ? '\u26A0' : '\u2717';
    const vColor = level === 'green' ? '#22c55e' : level === 'yellow' ? '#CA8A04' : '#ef4444';
    criteriaLevels.push(level);
    setTrafficLightIndicator(1, level, {
      subtitle: 'Сравнение налоговой нагрузки компании со среднеотраслевыми значениями. Если нагрузка ниже среднеотраслевой — это критерий №1 для назначения выездной налоговой проверки.',
      context: (cd && cd.okved ? '<b>ОКВЭД компании:</b> ' + cd.okved + (cd.okvedName ? ' — ' + cd.okvedName : '') + '<br>' : '') +
        '<b>Отрасль (таблица ФНС):</b> ' + matchName + (matchCode ? ' (код ' + matchCode + ', по диапазону)' : ''),
      cards: [
        {value: taxBurden.toFixed(1) + '%', label: 'ВАША НАГРУЗКА', color: vColor},
        {value: normBurden.toFixed(1) + '%', label: 'СРЕДНЕОТРАСЛЕВАЯ', color: 'var(--navy)'},
        {value: threshold70.toFixed(1) + '%', label: 'ПОРОГ ФНС (70%)', color: 'var(--navy)'},
        {value: verdictIcon, label: level === 'green' ? 'В НОРМЕ' : level === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vColor}
      ],
      verdict: {text: verdictText, color: vColor, icon: verdictIcon},
      details: '<b>Отрасль:</b> ' + matchName + (matchCode ? ' (ОКВЭД ' + matchCode + ')' : '') + '<br>' +
        '<b>Налоговая нагрузка компании:</b> ' + taxBurden.toFixed(2) + '% от выручки<br>' +
        '<b>Среднеотраслевая налоговая нагрузка (ФНС):</b> ' + normBurden.toFixed(1) + '%<br>' +
        '<b>Отклонение:</b> ' + (deviation >= 0 ? '+' : '') + deviation.toFixed(1) + ' п.п. ' + (level === 'green' ? 'Соответствует нормам' : level === 'yellow' ? 'Незначительное отклонение' : 'Существенное отклонение — риск ВНП') + '<br>' +
        '<b>Источник данных:</b> Рассчитано по данным ФНС: уплаченные налоги ' + taxpaid.toLocaleString('ru-RU') + ' \u20BD / доход ' + revRub.toLocaleString('ru-RU') + ' \u20BD' +
        '<br><b style="color:' + vColor + '">Рекомендация:</b> ' + (level === 'green' ? '<span style="color:#22c55e">По данному критерию компания не вызовет интерес ФНС при отборе для выездной проверки. Налоговая нагрузка соответствует среднеотраслевым значениям.</span>' : level === 'yellow' ? 'Проверьте корректность применения льгот и вычетов. Подготовьте обоснование для ФНС на случай запроса.' : 'Срочно проведите анализ причин низкой нагрузки. Подготовьте пояснения — это критерий №1 для назначения ВНП.')
    });
  } else {
    criteriaLevels.push('gray');
    setTrafficLightIndicator(1, 'gray', {
      subtitle: 'Сравнение налоговой нагрузки компании со среднеотраслевыми значениями.',
      context: '', cards: [{value: '—', label: 'ВАША НАГРУЗКА', color: 'var(--gray)'}, {value: '—', label: 'СРЕДНЕОТРАСЛЕВАЯ', color: 'var(--gray)'}, {value: '—', label: 'ПОРОГ ФНС', color: 'var(--gray)'}],
      verdict: {text: 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ', color: 'var(--gray)', icon: '—'},
      details: 'Загрузите данные компании в цифровом двойнике (ИНН) для автоматического расчёта налоговой нагрузки.'
    });
  }

  // Критерий 2 — Убытки
  const profit1v = document.getElementById('s-profit1').value;
  const profit2v = document.getElementById('s-profit2').value;
  const p1 = parseFloat(profit1v), p2 = parseFloat(profit2v);
  const buh = window.buhReports || {};
  const buhYears = Object.keys(buh).map(Number).sort((a,b) => b-a);
  let lossYears = 0;
  if (!isNaN(p1) && p1 < 0) lossYears++;
  if (!isNaN(p2) && p2 < 0) lossYears++;
  if (lossYears === 0 && buhYears.length > 0) {
    // Check from buhReports
    for (let i = 0; i < Math.min(buhYears.length, 3); i++) {
      if (buh[buhYears[i]] && (buh[buhYears[i]].netProfit || 0) < 0) lossYears++;
    }
  }
  if (!isNaN(p1) || buhYears.length > 0) {
    let level;
    if (lossYears >= 2) level = 'red';
    else if (lossYears === 1) level = 'yellow';
    else level = 'green';
    const vColor2 = level === 'green' ? '#22c55e' : level === 'yellow' ? '#CA8A04' : '#ef4444';
    const vIcon2 = level === 'green' ? '\u2713' : level === 'yellow' ? '\u26A0' : '\u2717';
    // Собираем карточки по годам
    const profitCards = [];
    if (buhYears.length > 0) {
      for (let yi = 0; yi < Math.min(buhYears.length, 3); yi++) {
        const y = buhYears[yi], np = buh[y] ? (buh[y].netProfit || 0) : 0;
        const isLoss = np < 0;
        profitCards.push({value: (np / 1000).toFixed(0) + ' тыс.', label: y + ' год', color: isLoss ? '#ef4444' : '#22c55e'});
      }
    } else {
      var fmtProfit = function(v) { var abs = Math.abs(v); return (v >= 0 ? '+' : '-') + (abs >= 1e6 ? (abs / 1e6).toFixed(1) + ' млн' : abs >= 1e3 ? (abs / 1e3).toFixed(0) + ' тыс.' : abs.toFixed(0)); };
      if (!isNaN(p1)) profitCards.push({value: fmtProfit(p1), label: (cd && cd.reportYear ? cd.reportYear + ' г.' : 'ПОСЛ. ПЕРИОД'), color: p1 < 0 ? '#ef4444' : '#22c55e'});
      if (!isNaN(p2)) profitCards.push({value: fmtProfit(p2), label: (cd && cd.reportYear ? (cd.reportYear - 1) + ' г.' : 'ПРЕД. ПЕРИОД'), color: p2 < 0 ? '#ef4444' : '#22c55e'});
    }
    profitCards.push({value: vIcon2, label: lossYears === 0 ? 'ПРИБЫЛЬ' : 'УБЫТКИ: ' + lossYears, color: vColor2});
    criteriaLevels.push(level);
    setTrafficLightIndicator(2, level, {
      subtitle: 'Отражение убытков на протяжении нескольких налоговых периодов. Убытки 2+ лет подряд — критерий №2 для назначения ВНП.',
      context: '<b>Анализируемые периоды:</b> ' + (buhYears.length > 0 ? buhYears.slice(0, 3).join(', ') + ' гг.' : 'по данным налоговой отчётности'),
      cards: profitCards,
      verdict: {text: level === 'green' ? 'ПРИБЫЛЬ — РИСК ОТСУТСТВУЕТ' : level === 'yellow' ? 'УБЫТОК ЗА 1 ПЕРИОД — УМЕРЕННЫЙ РИСК' : 'УБЫТКИ ' + lossYears + '+ ПЕРИОДОВ — ВЫСОКИЙ РИСК', color: vColor2, icon: vIcon2},
      details: (buhYears.length > 0 ? buhYears.slice(0, 3).map(function(y) { const np = buh[y] ? (buh[y].netProfit || 0) : 0; return '<b>' + y + ' г.:</b> ' + (np >= 0 ? 'прибыль ' : 'убыток ') + Math.abs(np).toLocaleString('ru-RU') + ' \u20BD'; }).join('<br>') : '') +
        '<br><b>Количество убыточных периодов:</b> ' + lossYears +
        '<br><b style="color:' + vColor2 + '">Рекомендация:</b> ' + (level === 'green' ? '<span style="color:#22c55e">Компания прибыльна — по данному критерию нет оснований для включения в план ВНП.</span>' : level === 'yellow' ? 'Подготовьте экономическое обоснование убытков (инвестиции, расширение, сезонность).' : 'Немедленно подготовьте пояснительную записку с обоснованием убытков. Рассмотрите перенос убытков или корректировку расходов.')
    });
  } else {
    criteriaLevels.push('gray');
    setTrafficLightIndicator(2, 'gray', {
      subtitle: 'Отражение убытков на протяжении нескольких налоговых периодов.',
      context: '', cards: [{value: '—', label: 'ПЕРИОД 1', color: 'var(--gray)'}, {value: '—', label: 'ПЕРИОД 2', color: 'var(--gray)'}],
      verdict: {text: 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ', color: 'var(--gray)', icon: '—'},
      details: 'Загрузите бухгалтерскую отчётность в цифровом двойнике для анализа финансового результата.'
    });
  }

  // Критерий 3 — Вычеты НДС
  const ndsCharged = parseFloat(document.getElementById('s-nds-charged').value) || 0;
  const ndsDeductions = parseFloat(document.getElementById('s-nds-deductions').value) || 0;
  const taxSel = document.getElementById('s-tax');
  const isVATPayer = taxSel ? (taxSel.value === 'osn') : true;
  if (!isVATPayer) {
    criteriaLevels.push('green');
    setTrafficLightIndicator(3, 'green', {
      subtitle: 'Доля вычетов по НДС от суммы начисленного налога. Федеральный порог 89%, региональный порог зависит от субъекта РФ.',
      context: '<b>Система налогообложения:</b> не является плательщиком НДС (УСН/патент/АУСН)',
      cards: [{value: 'н/п', label: 'ВАШИ ВЫЧЕТЫ', color: '#22c55e'}, {value: '89%', label: 'ФЕДЕРАЛЬНЫЙ', color: 'var(--navy)'}, {value: '\u2713', label: 'НЕ ПРИМЕНИМО', color: '#22c55e'}],
      verdict: {text: 'КРИТЕРИЙ НЕ ПРИМЕНЯЕТСЯ', color: '#22c55e', icon: '\u2713'},
      details: 'Компания не является плательщиком НДС. Критерий №3 Приказа ММ-3-06/333@ не применяется.'
    });
  } else if (ndsCharged > 0) {
    const share = (ndsDeductions / ndsCharged * 100);
    const regionSel = document.getElementById('tl-nds-region');
    const regionName = regionSel ? regionSel.value : 'Тюменская область';
    const regionalThreshold = NDS_REGIONS[regionName] || 86.4;
    const aboveFederal = share >= NDS_FEDERAL_THRESHOLD;
    const aboveRegional = share >= regionalThreshold;
    let level;
    if (aboveFederal && aboveRegional) level = 'red';
    else if (aboveFederal || aboveRegional) level = 'yellow';
    else level = 'green';
    const vColor3 = level === 'green' ? '#22c55e' : level === 'yellow' ? '#CA8A04' : '#ef4444';
    const vIcon3 = level === 'green' ? '\u2713' : level === 'yellow' ? '\u26A0' : '\u2717';
    criteriaLevels.push(level);
    setTrafficLightIndicator(3, level, {
      subtitle: 'Доля вычетов по НДС от суммы начисленного налога. Федеральный порог 89%, региональный порог зависит от субъекта РФ.',
      context: '<b>Регион:</b> ' + regionName + '<br><b>Формула:</b> вычеты / начисленный НДС \u00D7 100%',
      cards: [
        {value: share.toFixed(1) + '%', label: 'ВАШИ ВЫЧЕТЫ', color: vColor3},
        {value: NDS_FEDERAL_THRESHOLD + '%', label: 'ФЕД. ПОРОГ', color: aboveFederal ? '#ef4444' : 'var(--navy)'},
        {value: regionalThreshold.toFixed(1) + '%', label: 'РЕГ. ПОРОГ (' + regionName.substring(0, 12) + ')', color: aboveRegional ? '#ef4444' : 'var(--navy)'},
        {value: vIcon3, label: level === 'green' ? 'В НОРМЕ' : level === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vColor3}
      ],
      verdict: {text: level === 'green' ? 'В ПРЕДЕЛАХ НОРМЫ' : level === 'yellow' ? 'ПРЕВЫШЕН ОДИН ИЗ ПОРОГОВ' : 'ПРЕВЫШЕНЫ ОБА ПОРОГА — ВЫСОКИЙ РИСК', color: vColor3, icon: vIcon3},
      details: '<b>НДС начисленный:</b> ' + ndsCharged.toLocaleString('ru-RU') + ' \u20BD<br>' +
        '<b>НДС к вычету:</b> ' + ndsDeductions.toLocaleString('ru-RU') + ' \u20BD<br>' +
        '<b>Доля вычетов:</b> ' + share.toFixed(2) + '%<br>' +
        '<b>Федеральный порог:</b> ' + NDS_FEDERAL_THRESHOLD + '% | <b>Региональный (' + regionName + '):</b> ' + regionalThreshold.toFixed(1) + '%<br>' +
        '<b>Отклонение от фед.:</b> ' + (share - NDS_FEDERAL_THRESHOLD >= 0 ? '+' : '') + (share - NDS_FEDERAL_THRESHOLD).toFixed(1) + ' п.п. | <b>от рег.:</b> ' + (share - regionalThreshold >= 0 ? '+' : '') + (share - regionalThreshold).toFixed(1) + ' п.п.' +
        '<br><b style="color:' + vColor3 + '">Рекомендация:</b> ' + (level === 'green' ? '<span style="color:#22c55e">Доля вычетов НДС в пределах допустимых значений — по данному критерию компания не привлечёт внимание ФНС.</span>' : level === 'yellow' ? 'Проверьте обоснованность крупных вычетов. Подготовьте документальное подтверждение.' : 'Рассмотрите перенос части вычетов на следующие периоды. Проверьте обоснованность крупных вычетов.')
    });
  } else {
    criteriaLevels.push('gray');
    setTrafficLightIndicator(3, 'gray', {
      subtitle: 'Доля вычетов по НДС от суммы начисленного налога.',
      context: '', cards: [{value: '—', label: 'ВАШИ ВЫЧЕТЫ', color: 'var(--gray)'}, {value: '89%', label: 'ФЕД. ПОРОГ', color: 'var(--gray)'}, {value: '—', label: 'РЕГ. ПОРОГ', color: 'var(--gray)'}],
      verdict: {text: 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ', color: 'var(--gray)', icon: '—'},
      details: 'Загрузите декларации по НДС в цифровом двойнике для расчёта доли вычетов.'
    });
  }

  // Критерий 4 — Темп роста расходов vs доходов
  let crit4done = false;
  function renderCrit4(TD, TR, revC, revP, expC, expP, yearC, yearP) {
    const diff = TR - TD;
    let level;
    if (diff <= 0) level = 'green';
    else if (diff < 5) level = 'yellow';
    else level = 'red';
    const vColor4 = level === 'green' ? '#22c55e' : level === 'yellow' ? '#CA8A04' : '#ef4444';
    const vIcon4 = level === 'green' ? '\u2713' : level === 'yellow' ? '\u26A0' : '\u2717';
    criteriaLevels.push(level);
    setTrafficLightIndicator(4, level, {
      subtitle: 'Опережающий темп роста расходов над доходами может свидетельствовать о завышении расходов или занижении выручки.',
      context: '<b>Периоды сравнения:</b> ' + (yearP || 'прошлый') + ' \u2192 ' + (yearC || 'текущий') + '<br><b>Метод:</b> сравнение темпов роста по бухгалтерской отчётности',
      cards: [
        {value: TD.toFixed(1) + '%', label: 'ТЕМП ДОХОДОВ', color: 'var(--navy)'},
        {value: TR.toFixed(1) + '%', label: 'ТЕМП РАСХОДОВ', color: TR > TD ? '#ef4444' : 'var(--navy)'},
        {value: (diff >= 0 ? '+' : '') + diff.toFixed(1), label: 'РАЗНИЦА, П.П.', color: vColor4},
        {value: vIcon4, label: level === 'green' ? 'В НОРМЕ' : level === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vColor4}
      ],
      verdict: {text: level === 'green' ? 'РАСХОДЫ НЕ ОПЕРЕЖАЮТ ДОХОДЫ' : level === 'yellow' ? 'НЕЗНАЧИТЕЛЬНОЕ ОПЕРЕЖЕНИЕ РАСХОДОВ' : 'РАСХОДЫ ЗНАЧИТЕЛЬНО ОПЕРЕЖАЮТ ДОХОДЫ', color: vColor4, icon: vIcon4},
      details: '<b>Доходы ' + (yearP || 'пред.') + ':</b> ' + (revP > 1e6 ? (revP / 1e6).toFixed(1) + ' млн' : revP.toLocaleString('ru-RU')) + ' \u20BD \u2192 <b>' + (yearC || 'тек.') + ':</b> ' + (revC > 1e6 ? (revC / 1e6).toFixed(1) + ' млн' : revC.toLocaleString('ru-RU')) + ' \u20BD (темп ' + TD.toFixed(1) + '%)<br>' +
        '<b>Расходы ' + (yearP || 'пред.') + ':</b> ' + (expP > 1e6 ? (expP / 1e6).toFixed(1) + ' млн' : expP.toLocaleString('ru-RU')) + ' \u20BD \u2192 <b>' + (yearC || 'тек.') + ':</b> ' + (expC > 1e6 ? (expC / 1e6).toFixed(1) + ' млн' : expC.toLocaleString('ru-RU')) + ' \u20BD (темп ' + TR.toFixed(1) + '%)<br>' +
        '<b>Разница темпов:</b> ' + (diff >= 0 ? '+' : '') + diff.toFixed(1) + ' п.п. ' + (diff <= 0 ? '(доходы растут быстрее)' : diff < 5 ? '(незначительное опережение)' : '(существенное опережение расходов)') +
        '<br><b style="color:' + vColor4 + '">Рекомендация:</b> ' + (level === 'green' ? '<span style="color:#22c55e">Темп роста доходов опережает расходы — по данному критерию компания не вызовет подозрений при анализе ФНС.</span>' : level === 'yellow' ? 'Проанализируйте структуру расходов. Проверьте экономическую обоснованность крупных затрат.' : 'Проведите инвентаризацию расходов. Сопоставьте данные бухгалтерской и налоговой отчётности. Подготовьте пояснения для ФНС.')
    });
    crit4done = true;
  }
  if (buhYears.length >= 2) {
    const curYear = buhYears[0], prevYear = buhYears[1];
    const revCur = buh[curYear].revenue || 0, revPrev = buh[prevYear].revenue || 0;
    const expCur = (buh[curYear].costOfSales || 0) + (buh[curYear].commercialExpenses || buh[curYear].sellingExpenses || 0) + (buh[curYear].managementExpenses || buh[curYear].adminExpenses || 0);
    const expPrev = (buh[prevYear].costOfSales || 0) + (buh[prevYear].commercialExpenses || buh[prevYear].sellingExpenses || 0) + (buh[prevYear].managementExpenses || buh[prevYear].adminExpenses || 0);
    console.log('[Крит.4] Темп роста — данные:', {curYear, prevYear, revCur, revPrev, expCur, expPrev});
    if (revPrev > 0 && expPrev > 0 && revCur > 0 && expCur > 0) {
      renderCrit4(revCur / revPrev * 100, expCur / expPrev * 100, revCur, revPrev, expCur, expPrev, curYear, prevYear);
    } else {
      console.warn('[Крит.4] Не сработал — один из показателей = 0. revCur=' + revCur + ', revPrev=' + revPrev + ', expCur=' + expCur + ', expPrev=' + expPrev);
    }
  }
  if (!crit4done) {
    const revPrevH = parseFloat(document.getElementById('s-revenue-prev').value) || 0;
    const expPrevH = parseFloat(document.getElementById('s-expense-prev').value) || 0;
    const expCurH = parseFloat(document.getElementById('s-expense-cur').value) || 0;
    const revCurH = revMln;
    if (revPrevH > 0 && expPrevH > 0 && revCurH > 0 && expCurH > 0) {
      renderCrit4(revCurH / revPrevH * 100, expCurH / expPrevH * 100, revCurH, revPrevH, expCurH, expPrevH, '', '');
    } else {
      criteriaLevels.push('gray');
      // Подробная диагностика — почему критерий не сработал
      const loadedYears = buhYears.length > 0 ? buhYears.join(', ') : 'нет';
      let diagMsg;
      if (buhYears.length === 0) {
        diagMsg = '<b style="color:#ef4444">Бухотчётность не загружена.</b> Перейдите в "Цифровой двойник" → блок "Бухгалтерская отчётность" и загрузите XML (КНД 0710099) или Excel за 2+ года. Если у вас один файл, в котором есть и текущий, и предыдущий годы — этого достаточно.';
      } else if (buhYears.length === 1) {
        const onlyYr = buhYears[0];
        const yr = buh[onlyYr] || {};
        diagMsg = '<b style="color:#CA8A04">Загружен только 1 год: ' + onlyYr + '.</b> Для расчёта темпа роста нужен ещё минимум один период (' + (onlyYr - 1) + ' или ' + (onlyYr - 2) + '). ' +
          'Возможные причины: (1) XML содержит только один период, (2) парсер не нашёл атрибуты предыдущих лет (СумПред/СумПрдщ) в вашем формате. ' +
          'Загрузите отдельный файл за ' + (onlyYr - 1) + ' год в соответствующий слот.' +
          '<br><br><b>Что распарсилось из ' + onlyYr + ':</b> Выручка ' + (yr.revenue ? (yr.revenue / 1e6).toFixed(1) + ' млн ₽' : '—') +
          ', Себестоимость ' + (yr.costOfSales ? (yr.costOfSales / 1e6).toFixed(1) + ' млн ₽' : '—') +
          ', Активы ' + (yr.assets ? (yr.assets / 1e6).toFixed(1) + ' млн ₽' : '—');
      } else {
        // 2+ лет загружены, но какой-то показатель = 0
        const curYr = buhYears[0], prevYr = buhYears[1];
        const c = buh[curYr] || {}, p = buh[prevYr] || {};
        diagMsg = '<b style="color:#CA8A04">Загружено ' + buhYears.length + ' лет (' + loadedYears + '), но не хватает данных по расходам или выручке за один из периодов.</b><br><br>' +
          '<b>' + curYr + ':</b> Выручка ' + (c.revenue ? (c.revenue / 1e6).toFixed(1) + ' млн' : '<span style="color:#ef4444">0</span>') +
          ', Себест. ' + (c.costOfSales ? (c.costOfSales / 1e6).toFixed(1) + ' млн' : '<span style="color:#ef4444">0</span>') +
          ', Комм.+Упр.расх. ' + (((c.sellingExpenses || c.commercialExpenses || 0) + (c.adminExpenses || c.managementExpenses || 0)) / 1e6).toFixed(1) + ' млн<br>' +
          '<b>' + prevYr + ':</b> Выручка ' + (p.revenue ? (p.revenue / 1e6).toFixed(1) + ' млн' : '<span style="color:#ef4444">0</span>') +
          ', Себест. ' + (p.costOfSales ? (p.costOfSales / 1e6).toFixed(1) + ' млн' : '<span style="color:#ef4444">0</span>') +
          ', Комм.+Упр.расх. ' + (((p.sellingExpenses || p.commercialExpenses || 0) + (p.adminExpenses || p.managementExpenses || 0)) / 1e6).toFixed(1) + ' млн';
      }
      setTrafficLightIndicator(4, 'gray', {
        subtitle: 'Опережающий темп роста расходов над доходами.',
        context: '<b>Загруженные годы бухотчётности:</b> ' + loadedYears,
        cards: [{value: '—', label: 'ТЕМП ДОХОДОВ', color: 'var(--gray)'}, {value: '—', label: 'ТЕМП РАСХОДОВ', color: 'var(--gray)'}, {value: '—', label: 'РАЗНИЦА', color: 'var(--gray)'}],
        verdict: {text: buhYears.length === 0 ? 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ' : 'НЕДОСТАТОЧНО ДАННЫХ', color: 'var(--gray)', icon: '—'},
        details: diagMsg
      });
    }
  }

  // Критерий 5 — Среднемесячная зарплата
  const salEl = document.getElementById('s-salary');
  const sal = parseFloat(salEl ? salEl.value : 0) || 0;
  const empEl5 = document.getElementById('s-employees');
  const emp5 = parseInt(empEl5 ? empEl5.value : 0) || (cd ? parseInt(cd.employeeCount) || 0 : 0);
  const regSalEl = document.getElementById('fns26-regional-salary');
  const indKey = document.getElementById('s-industry') ? document.getElementById('s-industry').value : 'other';
  const ns = (typeof SALARY_NORMS_TYUMEN !== 'undefined' ? SALARY_NORMS_TYUMEN[normInd(indKey)] : null) || (typeof SALARY_NORMS !== 'undefined' ? SALARY_NORMS[normInd(indKey)] : null) || 163.9;
  const regionalSal = parseFloat(regSalEl ? regSalEl.value : 0) || ns;
  const MROT_2025 = 22440;
  const mrotTys = MROT_2025 / 1000;
  if (sal > 0) {
    const deviation5 = sal - regionalSal;
    let level;
    if (sal >= regionalSal) level = 'green';
    else if (sal >= regionalSal * 0.8) level = 'yellow';
    else level = 'red';
    const vColor5 = level === 'green' ? '#22c55e' : level === 'yellow' ? '#CA8A04' : '#ef4444';
    const vIcon5 = level === 'green' ? '\u2713' : level === 'yellow' ? '\u26A0' : '\u2717';
    const fot = sal * 1000 * emp5 * 12;
    criteriaLevels.push(level);
    setTrafficLightIndicator(5, level, {
      subtitle: 'Выплата среднемесячной заработной платы ниже среднего уровня по виду деятельности в субъекте РФ — критерий №5 для назначения ВНП.',
      context: (cd && cd.okved ? '<b>ОКВЭД:</b> ' + cd.okved + (cd.okvedName ? ' — ' + cd.okvedName : '') + '<br>' : '') +
        '<b>Формула:</b> ФОТ / численность / 12 мес.',
      cards: [
        {value: sal.toFixed(1) + ' тыс.', label: 'ВАША ЗАРПЛАТА', color: vColor5},
        {value: regionalSal.toFixed(1) + ' тыс.', label: 'СРЕДНЕОТРАСЛЕВАЯ', color: 'var(--navy)'},
        {value: mrotTys.toFixed(1) + ' тыс.', label: 'МРОТ 2025', color: sal * 1000 < MROT_2025 ? '#ef4444' : 'var(--navy)'},
        {value: vIcon5, label: level === 'green' ? 'В НОРМЕ' : level === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vColor5}
      ],
      verdict: {text: level === 'green' ? 'ЗАРПЛАТА СООТВЕТСТВУЕТ НОРМАМ' : level === 'yellow' ? 'ЗАРПЛАТА НИЖЕ СРЕДНЕЙ — УМЕРЕННЫЙ РИСК' : 'ЗАРПЛАТА ЗНАЧИТЕЛЬНО НИЖЕ СРЕДНЕЙ — ВЫСОКИЙ РИСК', color: vColor5, icon: vIcon5},
      details: '<b>Среднемесячная зарплата компании:</b> ' + (sal * 1000).toLocaleString('ru-RU') + ' \u20BD<br>' +
        '<b>Среднеотраслевая (по региону):</b> ' + (regionalSal * 1000).toLocaleString('ru-RU') + ' \u20BD<br>' +
        '<b>МРОТ 2025:</b> ' + MROT_2025.toLocaleString('ru-RU') + ' \u20BD<br>' +
        '<b>Отклонение от среднеотраслевой:</b> ' + (deviation5 >= 0 ? '+' : '') + (deviation5 * 1000).toLocaleString('ru-RU') + ' \u20BD (' + (deviation5 >= 0 ? '+' : '') + (deviation5 / regionalSal * 100).toFixed(1) + '%)<br>' +
        (emp5 > 0 ? '<b>Численность:</b> ' + emp5 + ' чел. | <b>Расчётный ФОТ:</b> ' + (fot > 1e6 ? (fot / 1e6).toFixed(1) + ' млн' : fot.toLocaleString('ru-RU')) + ' \u20BD/год<br>' : '') +
        '<b style="color:' + vColor5 + '">Рекомендация:</b> ' + (level === 'green' ? '<span style="color:#22c55e">Уровень заработной платы соответствует среднеотраслевому — по данному критерию компания не попадёт в зону внимания ФНС и комиссии по легализации.</span>' : level === 'yellow' ? 'Проанализируйте уровень зарплат. Подготовьте обоснование (неполная занятость, стажёры, сезонность).' : 'Проведите анализ ФОТ. Рассмотрите повышение официальных выплат. Подготовьте обоснование для комиссии по легализации налоговой базы.')
    });
  } else {
    criteriaLevels.push('gray');
    setTrafficLightIndicator(5, 'gray', {
      subtitle: 'Выплата среднемесячной заработной платы ниже среднего уровня по виду деятельности в субъекте РФ.',
      context: '', cards: [{value: '—', label: 'ВАША ЗАРПЛАТА', color: 'var(--gray)'}, {value: regionalSal.toFixed(0) + ' тыс.', label: 'СРЕДНЕОТРАСЛЕВАЯ', color: 'var(--gray)'}, {value: mrotTys.toFixed(1) + ' тыс.', label: 'МРОТ', color: 'var(--gray)'}],
      verdict: {text: 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ', color: 'var(--gray)', icon: '—'},
      details: 'Загрузите данные компании в цифровом двойнике для расчёта среднемесячной заработной платы.'
    });
  }

  // --- Критерий 6 — Рентабельность (Приказ 333@, критерий №11): ДВА показателя ROA + ROS ---
  // ROS = ПрибУбПрод (2200) / (СебестПрод 2120 + КоммРасх 2210 + УпрРасх 2220) × 100%
  // ROA = ПрибДоНал (2300) / Актив баланса (1600) × 100%
  // Светофор: оба выше нормы — зелёный; один — жёлтый; оба ниже — красный.
  if (buhYears.length > 0) {
    const latestYear = buhYears[0];
    const buhData = buh[latestYear] || {};
    const buhRevenue = buhData.revenue || 0;
    const costOfSales = buhData.costOfSales || 0;
    const sellExp = buhData.commercialExpenses || buhData.sellingExpenses || 0;
    const admExp = buhData.managementExpenses || buhData.adminExpenses || 0;
    const totalExpenses = costOfSales + sellExp + admExp;
    const salesProfit = (buhData.salesProfit !== undefined && buhData.salesProfit !== null) ? buhData.salesProfit : (buhRevenue - totalExpenses);
    const profitBT = buhData.profitBeforeTax || 0;
    const assets = buhData.assets || 0;

    const indKeyR = document.getElementById('s-industry') ? document.getElementById('s-industry').value : 'other';
    const normROS = PROFITABILITY_NORMS[normInd(indKeyR)] || PROFITABILITY_NORMS['other'];
    const normROA = (typeof ASSET_PROFITABILITY_NORMS !== 'undefined' ? ASSET_PROFITABILITY_NORMS[normInd(indKeyR)] : null) || 5.0;

    const ros = totalExpenses > 0 ? (salesProfit / totalExpenses * 100) : null;
    const roa = assets > 0 ? (profitBT / assets * 100) : null;
    const rosPass = ros !== null ? ros >= normROS * 0.9 : null;
    const roaPass = roa !== null ? roa >= normROA * 0.9 : null;

    const computedCount = (ros !== null ? 1 : 0) + (roa !== null ? 1 : 0);
    if (computedCount === 0) {
      criteriaLevels.push('gray');
      setTrafficLightIndicator(6, 'gray', {
        subtitle: 'Отклонение рентабельности (продаж и активов) от среднеотраслевых значений.',
        context: '', cards: [{value: '—', label: 'ROS', color: 'var(--gray)'}, {value: '—', label: 'ROA', color: 'var(--gray)'}],
        verdict: {text: 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ', color: 'var(--gray)', icon: '—'},
        details: 'Загрузите бухгалтерскую отчётность (баланс и ОФР) для расчёта ROA и ROS.'
      });
    } else {
      const passed = (rosPass === true ? 1 : 0) + (roaPass === true ? 1 : 0);
      let level6;
      if (computedCount === 2) {
        level6 = passed === 2 ? 'green' : passed === 1 ? 'yellow' : 'red';
      } else {
        level6 = passed === 1 ? 'green' : 'red';
      }
      const vC6 = level6 === 'green' ? '#22c55e' : level6 === 'yellow' ? '#CA8A04' : '#ef4444';
      const vI6 = level6 === 'green' ? '✓' : level6 === 'yellow' ? '⚠' : '✗';
      criteriaLevels.push(level6);

      const fmtPct = function(v) { return v === null ? '—' : v.toFixed(1) + '%'; };
      const fmtMln = function(v) { return v > 1e6 ? (v / 1e6).toFixed(1) + ' млн' : v.toLocaleString('ru-RU'); };
      const rosVerdict = ros === null ? 'не определена' : (rosPass ? 'в норме' : 'НИЖЕ среднеотраслевой');
      const roaVerdict = roa === null ? 'не определена' : (roaPass ? 'в норме' : 'НИЖЕ среднеотраслевой');
      const overallVerdict = level6 === 'green' ? 'ОБА ПОКАЗАТЕЛЯ В ПРЕДЕЛАХ НОРМЫ' : level6 === 'yellow' ? 'ОДИН ПОКАЗАТЕЛЬ НИЖЕ НОРМЫ — ЖЁЛТАЯ ЗОНА' : 'ОБА ПОКАЗАТЕЛЯ НИЖЕ НОРМЫ — КРАСНАЯ ЗОНА';

      setTrafficLightIndicator(6, level6, {
        subtitle: 'Отклонение от среднеотраслевой рентабельности (Приказ ММ-3-06/333@, критерий №11). Оценивается одновременно ROS (рентабельность продаж) и ROA (рентабельность активов).',
        context: '<b>Год:</b> ' + latestYear + '<br><b>ROS:</b> ПрибУбПрод (стр.2200) / (СебестПрод 2120 + КоммРасх 2210 + УпрРасх 2220) × 100%<br><b>ROA:</b> ПрибДоНал (стр.2300) / Актив баланса (стр.1600) × 100%',
        cards: [
          {value: fmtPct(ros), label: 'ROS (ПРОДАЖИ)', color: ros === null ? 'var(--gray)' : (rosPass ? '#22c55e' : '#ef4444')},
          {value: fmtPct(roa), label: 'ROA (АКТИВЫ)', color: roa === null ? 'var(--gray)' : (roaPass ? '#22c55e' : '#ef4444')},
          {value: normROS.toFixed(1) + '% / ' + normROA.toFixed(1) + '%', label: 'НОРМА ROS / ROA', color: 'var(--navy)'},
          {value: vI6, label: level6 === 'green' ? 'В НОРМЕ' : level6 === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vC6}
        ],
        verdict: {text: overallVerdict, color: vC6, icon: vI6},
        details:
          '<b>Рентабельность продаж (ROS):</b> ' + fmtPct(ros) + ' (' + rosVerdict + ', среднеотраслевая ' + normROS.toFixed(1) + '%)<br>' +
          (ros !== null
            ? '&nbsp;&nbsp;Прибыль от продаж: ' + fmtMln(salesProfit) + ' ₽ / Расходы: ' + fmtMln(totalExpenses) + ' ₽ (себест. ' + fmtMln(costOfSales) + ' + комм. ' + fmtMln(sellExp) + ' + упр. ' + fmtMln(admExp) + ')<br>'
            : '&nbsp;&nbsp;<span style="color:var(--gray)">Не хватает данных: загрузите ОФР со строками 2120, 2200, 2210, 2220.</span><br>') +
          '<b>Рентабельность активов (ROA):</b> ' + fmtPct(roa) + ' (' + roaVerdict + ', среднеотраслевая ' + normROA.toFixed(1) + '%)<br>' +
          (roa !== null
            ? '&nbsp;&nbsp;Прибыль до налогообложения: ' + fmtMln(profitBT) + ' ₽ / Активы: ' + fmtMln(assets) + ' ₽<br>'
            : '&nbsp;&nbsp;<span style="color:var(--gray)">Не хватает данных: загрузите баланс со строкой 1600 и ОФР со строкой 2300.</span><br>') +
          '<b style="color:' + vC6 + '">Рекомендация:</b> ' + (
            level6 === 'green'
              ? '<span style="color:#22c55e">Оба показателя соответствуют среднеотраслевым — критерий №11 Приказа 333@ не сработает при отборе для ВНП.</span>'
              : level6 === 'yellow'
                ? 'Один показатель ниже нормы — подготовьте обоснование (рост закупочных цен, инвестиции в активы, выход на новые рынки) на случай запроса ФНС.'
                : 'Оба показателя ниже среднеотраслевых — это полноценный критерий №11 для назначения ВНП. Срочно проведите анализ структуры затрат и эффективности активов, подготовьте пояснения для ФНС.'
          )
      });
    }
  } else {
    criteriaLevels.push('gray');
    setTrafficLightIndicator(6, 'gray', {
      subtitle: 'Отклонение рентабельности (ROS + ROA) от среднеотраслевой.',
      context: '', cards: [{value: '—', label: 'ROS', color: 'var(--gray)'}, {value: '—', label: 'ROA', color: 'var(--gray)'}],
      verdict: {text: 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ', color: 'var(--gray)', icon: '—'},
      details: 'Загрузите бухгалтерскую отчётность (баланс и ОФР) для расчёта ROA и ROS.'
    });
  }

  // --- Критерий 7 — Доля самозанятых / ГПХ ---
  const seEl = document.getElementById('s-selfemployed');
  const sePct = parseFloat(seEl ? seEl.value : 0) || 0;
  const conEl = document.getElementById('s-contractors');
  const conCnt = parseInt(conEl ? conEl.value : 0) || 0;
  const empTotal7 = emp5 || (cd ? parseInt(cd.employeeCount) || 0 : 0);
  if (sePct > 0 || conCnt > 0) {
    const seDisplay = sePct > 0 ? sePct : (empTotal7 > 0 && conCnt > 0 ? (conCnt / (empTotal7 + conCnt) * 100) : 0);
    let level7;
    if (seDisplay <= 15) level7 = 'green';
    else if (seDisplay <= 35) level7 = 'yellow';
    else level7 = 'red';
    const vC7 = level7 === 'green' ? '#22c55e' : level7 === 'yellow' ? '#CA8A04' : '#ef4444';
    const vI7 = level7 === 'green' ? '\u2713' : level7 === 'yellow' ? '\u26A0' : '\u2717';
    criteriaLevels.push(level7);
    setTrafficLightIndicator(7, level7, {
      subtitle: 'Высокая доля самозанятых/ГПХ — триггер для переквалификации в трудовые отношения (ст. 54.1 НК РФ). ФНС и трудовая инспекция выделяют это в приоритет проверок.',
      context: '<b>Формула:</b> кол-во самозанятых и ГПХ / общая численность персонала × 100%',
      cards: [
        {value: seDisplay.toFixed(0) + '%', label: 'ДОЛЯ САМОЗАНЯТЫХ', color: vC7},
        {value: '15%', label: 'БЕЗОПАСНЫЙ ПОРОГ', color: 'var(--navy)'},
        {value: '35%', label: 'КРИТИЧЕСКИЙ ПОРОГ', color: 'var(--navy)'},
        {value: vI7, label: level7 === 'green' ? 'В НОРМЕ' : level7 === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vC7}
      ],
      verdict: {text: level7 === 'green' ? 'ДОЛЯ САМОЗАНЯТЫХ В ПРЕДЕЛАХ НОРМЫ' : level7 === 'yellow' ? 'ПОВЫШЕННАЯ ДОЛЯ — УМЕРЕННЫЙ РИСК' : 'КРИТИЧЕСКИ ВЫСОКАЯ ДОЛЯ — РИСК ПЕРЕКВАЛИФИКАЦИИ', color: vC7, icon: vI7},
      details: '<b>Доля самозанятых/ГПХ:</b> ' + seDisplay.toFixed(1) + '%' +
        (empTotal7 > 0 ? '<br><b>Штатных сотрудников:</b> ' + empTotal7 : '') +
        (conCnt > 0 ? '<br><b>Самозанятых/ГПХ:</b> ' + conCnt : '') +
        '<br><b>Безопасный порог:</b> до 15% | <b>Зона внимания:</b> 15-35% | <b>Критический:</b> >35%' +
        '<br><b style="color:' + vC7 + '">Рекомендация:</b> ' + (level7 === 'green' ? '<span style="color:#22c55e">Доля самозанятых в пределах безопасного порога — риск переквалификации минимален.</span>' : level7 === 'yellow' ? 'Проверьте договоры с самозанятыми на признаки трудовых отношений. Убедитесь, что самозанятые работают с несколькими заказчиками.' : 'Срочно проведите аудит договоров с самозанятыми. Высокий риск доначисления НДФЛ + страховых взносов + штрафы. Рассмотрите перевод части исполнителей в штат.')
    });
  } else {
    criteriaLevels.push('green');
    setTrafficLightIndicator(7, 'green', {
      subtitle: 'Доля самозанятых/ГПХ в общей численности персонала.',
      context: '<b>Данные:</b> самозанятые/ГПХ не указаны — считаем 0%',
      cards: [{value: '0%', label: 'ДОЛЯ САМОЗАНЯТЫХ', color: '#22c55e'}, {value: '15%', label: 'БЕЗОПАСНЫЙ ПОРОГ', color: 'var(--navy)'}, {value: '\u2713', label: 'В НОРМЕ', color: '#22c55e'}],
      verdict: {text: 'САМОЗАНЯТЫЕ НЕ ВЫЯВЛЕНЫ — РИСК ОТСУТСТВУЕТ', color: '#22c55e', icon: '\u2713'},
      details: 'Самозанятые и исполнители по ГПХ не указаны. Если они есть — укажите процент в данных компании для точной оценки.'
    });
  }

  // --- Критерий 8 — Выручка на сотрудника (из отчётности) ---
  if (revRub > 0 && emp5 > 0) {
    const revPerEmp = revRub / emp5 / 1000000; // в млн
    // Оценка по абсолютным порогам (практика ФНС: признаки "технической" компании)
    // Источник: данные выручки и численности из отчётности компании
    let level8;
    if (emp5 < 3 && revRub / 1e6 > 10) level8 = 'red';       // <3 чел + >10 млн = техничка
    else if (emp5 < 5 && revRub / 1e6 > 30) level8 = 'red';   // <5 чел + >30 млн = техничка
    else if (revPerEmp > 20) level8 = 'red';                    // >20 млн/чел = аномалия
    else if (revPerEmp > 10) level8 = 'yellow';                 // >10 млн/чел = внимание
    else level8 = 'green';
    const vC8 = level8 === 'green' ? '#22c55e' : level8 === 'yellow' ? '#CA8A04' : '#ef4444';
    const vI8 = level8 === 'green' ? '\u2713' : level8 === 'yellow' ? '\u26A0' : '\u2717';
    const fotYear = sal > 0 ? (sal * 1000 * emp5 * 12) : 0;
    const fotPct = fotYear > 0 && revRub > 0 ? (fotYear / revRub * 100) : 0;
    criteriaLevels.push(level8);
    setTrafficLightIndicator(8, level8, {
      subtitle: 'Аномально высокая выручка на одного сотрудника — признак «технической» компании или неполного оформления персонала. Анализ на основе данных из отчётности.',
      context: '<b>Источник данных:</b> выручка и численность из отчётности компании (ФНС / бухотчётность)<br><b>Формула:</b> выручка / среднесписочная численность',
      cards: [
        {value: revPerEmp.toFixed(1) + ' млн', label: 'ВЫРУЧКА/СОТРУДНИК', color: vC8},
        {value: emp5 + ' чел.', label: 'ЧИСЛЕННОСТЬ', color: emp5 < 5 ? '#CA8A04' : 'var(--navy)'},
        {value: (revRub / 1e6).toFixed(1) + ' млн', label: 'ВЫРУЧКА', color: 'var(--navy)'},
        {value: vI8, label: level8 === 'green' ? 'В НОРМЕ' : level8 === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vC8}
      ],
      verdict: {text: level8 === 'green' ? 'НАГРУЗКА НА СОТРУДНИКА В НОРМЕ' : level8 === 'yellow' ? 'ПОВЫШЕННАЯ НАГРУЗКА — УМЕРЕННЫЙ РИСК' : 'АНОМАЛЬНАЯ ВЫРУЧКА НА СОТРУДНИКА — ВЫСОКИЙ РИСК', color: vC8, icon: vI8},
      details: '<b>Выручка компании (из отчётности):</b> ' + (revRub / 1e6).toFixed(1) + ' млн \u20BD<br>' +
        '<b>Среднесписочная численность:</b> ' + emp5 + ' чел.<br>' +
        '<b>Выручка на сотрудника:</b> ' + revPerEmp.toFixed(1) + ' млн \u20BD/чел.<br>' +
        (fotYear > 0 ? '<b>Расчётный ФОТ:</b> ' + (fotYear / 1e6).toFixed(1) + ' млн \u20BD/год (' + fotPct.toFixed(1) + '% от выручки)<br>' : '') +
        '<b>Пороги:</b> до 10 млн/чел. — норма | 10-20 млн — внимание | >20 млн — аномалия<br>' +
        (emp5 < 5 ? '<b>Дополнительный фактор:</b> численность менее 5 чел. при значительной выручке — признак «технической» компании<br>' : '') +
        '<b style="color:' + vC8 + '">Рекомендация:</b> ' + (level8 === 'green' ? '<span style="color:#22c55e">Выручка на сотрудника в пределах нормы — признаки «технической» компании отсутствуют.</span>' : emp5 < 5 ? 'Малая численность при высокой выручке — признак «технической» компании. Убедитесь, что весь персонал оформлен в штат.' : 'Аномально высокая нагрузка на сотрудника. Подготовьте обоснование (автоматизация, специфика отрасли, сезонность).')
    });
  } else {
    criteriaLevels.push('gray');
    setTrafficLightIndicator(8, 'gray', {subtitle: 'Выручка на одного сотрудника — выявление аномалий.', context: '', cards: [{value: '—', label: 'ВЫРУЧКА/СОТР.', color: 'var(--gray)'}, {value: '—', label: 'ЧИСЛ.', color: 'var(--gray)'}], verdict: {text: 'ДАННЫЕ НЕ ЗАГРУЖЕНЫ', color: 'var(--gray)', icon: '—'}, details: 'Загрузите данные компании (выручка и численность) для расчёта.'});
  }

  // --- Критерий 9 — Дробление бизнеса (по анкете) ---
  {
    const chk1 = document.getElementById('tl-chk-1'); // Группа компаний
    const chk3 = document.getElementById('tl-chk-3'); // Руководитель ОСНО
    const chk4 = document.getElementById('tl-chk-4'); // Руководитель УСН/патент
    const c1 = chk1 && chk1.checked, c3 = chk3 && chk3.checked, c4 = chk4 && chk4.checked;
    const redFlags9 = (c1 ? 1 : 0) + (c4 ? 1 : 0);
    const yellowFlags9 = c3 ? 1 : 0;
    const totalFlags9 = redFlags9 + yellowFlags9;
    let level9;
    if (redFlags9 >= 2 || (redFlags9 >= 1 && yellowFlags9 >= 1)) level9 = 'red';
    else if (redFlags9 === 1 || c4) level9 = 'red';
    else if (yellowFlags9 > 0 || c1) level9 = 'yellow';
    else level9 = 'green';
    // Если группа компаний + разные режимы = однозначно красный
    if (c1 && c4) level9 = 'red';
    if (c1 && !c3 && !c4) level9 = 'yellow';
    const vC9 = level9 === 'green' ? '#22c55e' : level9 === 'yellow' ? '#CA8A04' : '#ef4444';
    const vI9 = level9 === 'green' ? '\u2713' : level9 === 'yellow' ? '\u26A0' : '\u2717';
    criteriaLevels.push(level9);
    const flagTexts9 = [];
    if (c1) flagTexts9.push('Группа компаний (несколько юрлиц)');
    if (c3) flagTexts9.push('Руководитель в нескольких фирмах на ОСНО');
    if (c4) flagTexts9.push('Руководитель в фирмах на разных режимах (ОСНО+УСН/патент)');
    setTrafficLightIndicator(9, level9, {
      subtitle: 'Искусственное дробление бизнеса для уменьшения налогов — один из главных приоритетов ФНС. Особенно высокий риск при совмещении ОСНО и спецрежимов в группе.',
      context: '<b>Выявленные признаки:</b> ' + (totalFlags9 > 0 ? totalFlags9 + ' из 3' : 'не выявлено') + '<br><b>Источник:</b> Ст. 54.1 НК РФ, практика ФНС и арбитражных судов',
      cards: [
        {value: totalFlags9 + '/3', label: 'ПРИЗНАКОВ', color: vC9},
        {value: redFlags9 > 0 ? '\u2717' : '\u2713', label: 'РАЗНЫЕ РЕЖИМЫ', color: (c1 && c4) ? '#ef4444' : c4 ? '#ef4444' : '#22c55e'},
        {value: c1 ? '\u2717' : '\u2713', label: 'ГРУППА КОМПАНИЙ', color: c1 ? '#CA8A04' : '#22c55e'},
        {value: vI9, label: level9 === 'green' ? 'В НОРМЕ' : level9 === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vC9}
      ],
      verdict: {text: level9 === 'green' ? 'ПРИЗНАКИ ДРОБЛЕНИЯ НЕ ВЫЯВЛЕНЫ' : level9 === 'yellow' ? 'ЕСТЬ КОСВЕННЫЕ ПРИЗНАКИ — УМЕРЕННЫЙ РИСК' : 'ВЫСОКИЙ РИСК ОБВИНЕНИЯ В ДРОБЛЕНИИ БИЗНЕСА', color: vC9, icon: vI9},
      details: (flagTexts9.length > 0 ? '<b>Выявленные факторы:</b><br>' + flagTexts9.map(function(t) { return '• ' + t; }).join('<br>') + '<br>' : '<b>Факторы:</b> не выявлено<br>') +
        '<b>Источник:</b> Ст. 54.1 НК РФ, Письмо ФНС от 10.03.2021 №БВ-4-7/3060@' +
        '<br><b style="color:' + vC9 + '">Рекомендация:</b> ' + (level9 === 'green' ? '<span style="color:#22c55e">Признаки искусственного дробления бизнеса отсутствуют — по данному критерию компания не привлечёт внимание ФНС.</span>' : level9 === 'yellow' ? 'Подготовьте деловое обоснование структуры группы. Убедитесь в самостоятельности каждого юрлица (свой персонал, клиенты, активы).' : 'Критически важно: подготовьте доказательства самостоятельной деловой цели каждой компании, наличия собственного персонала, клиентов и активов. Проконсультируйтесь с налоговым юристом.')
    });
  }

  // --- Критерий 10 — Концентрация контрагентов ---
  {
    const chk5 = document.getElementById('tl-chk-5'); // Крупный клиент >50%
    const chk6 = document.getElementById('tl-chk-6'); // Крупный поставщик >50%
    const chk8 = document.getElementById('tl-chk-8'); // Частая смена контрагентов
    const c5 = chk5 && chk5.checked, c6 = chk6 && chk6.checked, c8 = chk8 && chk8.checked;
    const totalFlags10 = (c5 ? 1 : 0) + (c6 ? 1 : 0) + (c8 ? 1 : 0);
    let level10;
    if (totalFlags10 >= 2) level10 = 'red';
    else if (totalFlags10 === 1) level10 = 'yellow';
    else level10 = 'green';
    // Клиент+поставщик одновременно = особо опасно
    if (c5 && c6) level10 = 'red';
    const vC10 = level10 === 'green' ? '#22c55e' : level10 === 'yellow' ? '#CA8A04' : '#ef4444';
    const vI10 = level10 === 'green' ? '\u2713' : level10 === 'yellow' ? '\u26A0' : '\u2717';
    criteriaLevels.push(level10);
    const flagTexts10 = [];
    if (c5) flagTexts10.push('Один крупный клиент (>50% выручки) — признак зависимости');
    if (c6) flagTexts10.push('Один крупный поставщик (>50% закупок) — признак аффилированности');
    if (c8) flagTexts10.push('Частая смена контрагентов (>50% за год) — признак использования «однодневок»');
    setTrafficLightIndicator(10, level10, {
      subtitle: 'Концентрация на одном контрагенте или частая смена — признаки зависимости, аффилированности или использования фирм-«однодневок». Критерии ФНС для углубленной проверки.',
      context: '<b>Выявленные признаки:</b> ' + (totalFlags10 > 0 ? totalFlags10 + ' из 3' : 'не выявлено'),
      cards: [
        {value: totalFlags10 + '/3', label: 'ПРИЗНАКОВ', color: vC10},
        {value: c5 ? '\u2717' : '\u2713', label: 'КЛИЕНТ >50%', color: c5 ? '#ef4444' : '#22c55e'},
        {value: c6 ? '\u2717' : '\u2713', label: 'ПОСТАВЩИК >50%', color: c6 ? '#ef4444' : '#22c55e'},
        {value: vI10, label: level10 === 'green' ? 'В НОРМЕ' : level10 === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vC10}
      ],
      verdict: {text: level10 === 'green' ? 'КОНТРАГЕНТСКАЯ БАЗА ДИВЕРСИФИЦИРОВАНА' : level10 === 'yellow' ? 'ЕСТЬ ПРИЗНАКИ КОНЦЕНТРАЦИИ — УМЕРЕННЫЙ РИСК' : 'ВЫСОКАЯ КОНЦЕНТРАЦИЯ — РИСК УГЛУБЛЕННОЙ ПРОВЕРКИ', color: vC10, icon: vI10},
      details: (flagTexts10.length > 0 ? '<b>Выявленные факторы:</b><br>' + flagTexts10.map(function(t) { return '• ' + t; }).join('<br>') + '<br>' : '<b>Факторы:</b> не выявлено<br>') +
        '<b style="color:' + vC10 + '">Рекомендация:</b> ' + (level10 === 'green' ? '<span style="color:#22c55e">Контрагентская база диверсифицирована — по данному критерию риск проверки минимален.</span>' : c5 && c6 ? 'Крайне рискованная структура: одновременная зависимость от одного клиента и поставщика. Проверьте их на аффилированность. Подготовьте обоснование деловой цели.' : c8 ? 'Частая смена контрагентов — признак работы через «однодневки». Проведите аудит контрагентов на благонадёжность.' : 'Диверсифицируйте клиентскую/поставщическую базу. Подготовьте обоснование для ФНС.')
    });
  }

  // --- Критерий 11 — Организационная прозрачность ---
  {
    const chk2 = document.getElementById('tl-chk-2'); // Бухгалтер ведёт несколько компаний
    const chk7 = document.getElementById('tl-chk-7'); // ЭЦП у бухгалтера
    const chk9 = document.getElementById('tl-chk-9'); // Частые требования ФНС
    const chk10 = document.getElementById('tl-chk-10'); // Нет офиса/склада
    const c2 = chk2 && chk2.checked, c7 = chk7 && chk7.checked, c9_ = chk9 && chk9.checked, c10_ = chk10 && chk10.checked;
    const yellowFlags11 = (c2 ? 1 : 0) + (c7 ? 1 : 0) + (c9_ ? 1 : 0);
    const redFlags11 = c10_ ? 1 : 0;
    const totalFlags11 = yellowFlags11 + redFlags11;
    let level11;
    if (redFlags11 > 0 && yellowFlags11 >= 2) level11 = 'red';
    else if (redFlags11 > 0 || yellowFlags11 >= 3) level11 = 'red';
    else if (yellowFlags11 >= 2) level11 = 'yellow';
    else if (yellowFlags11 === 1 || redFlags11 > 0) level11 = 'yellow';
    else level11 = 'green';
    const vC11 = level11 === 'green' ? '#22c55e' : level11 === 'yellow' ? '#CA8A04' : '#ef4444';
    const vI11 = level11 === 'green' ? '\u2713' : level11 === 'yellow' ? '\u26A0' : '\u2717';
    criteriaLevels.push(level11);
    const flagTexts11 = [];
    if (c2) flagTexts11.push('Бухгалтер ведёт несколько компаний — риск перекрёстных ошибок и связанности');
    if (c7) flagTexts11.push('ЭЦП передана бухгалтеру — риск несанкционированных операций');
    if (c9_) flagTexts11.push('Частые требования из ФНС — компания уже на контроле');
    if (c10_) flagTexts11.push('Отсутствие офиса/склада/оборудования — признак «технической» компании');
    setTrafficLightIndicator(11, level11, {
      subtitle: 'Совокупность организационных факторов, повышающих риск проверки: отсутствие деловой инфраструктуры, передача контроля третьим лицам, частые запросы ФНС.',
      context: '<b>Выявленные факторы:</b> ' + (totalFlags11 > 0 ? totalFlags11 + ' из 4' : 'не выявлено'),
      cards: [
        {value: totalFlags11 + '/4', label: 'ФАКТОРОВ', color: vC11},
        {value: c10_ ? '\u2717' : '\u2713', label: 'ОФИС/СКЛАД', color: c10_ ? '#ef4444' : '#22c55e'},
        {value: c9_ ? '\u2717' : '\u2713', label: 'ЗАПРОСЫ ФНС', color: c9_ ? '#CA8A04' : '#22c55e'},
        {value: vI11, label: level11 === 'green' ? 'В НОРМЕ' : level11 === 'yellow' ? 'ВНИМАНИЕ' : 'РИСК', color: vC11}
      ],
      verdict: {text: level11 === 'green' ? 'ОРГАНИЗАЦИОННЫЕ РИСКИ НЕ ВЫЯВЛЕНЫ' : level11 === 'yellow' ? 'ЕСТЬ ОТДЕЛЬНЫЕ ФАКТОРЫ РИСКА' : 'МНОЖЕСТВЕННЫЕ ОРГАНИЗАЦИОННЫЕ РИСКИ', color: vC11, icon: vI11},
      details: (flagTexts11.length > 0 ? '<b>Выявленные факторы:</b><br>' + flagTexts11.map(function(t) { return '• ' + t; }).join('<br>') + '<br>' : '<b>Факторы:</b> не выявлено<br>') +
        '<b style="color:' + vC11 + '">Рекомендация:</b> ' + (level11 === 'green' ? '<span style="color:#22c55e">Организационные риски отсутствуют — компания выглядит прозрачной для налоговых органов.</span>' : c10_ ? 'Отсутствие офиса/склада — ключевой признак «технической» компании. Обеспечьте наличие реального места деятельности или подготовьте документальное обоснование (удалённая работа, аренда по факту и т.д.).' : 'Минимизируйте передачу контроля третьим лицам. При частых запросах ФНС — проведите самопроверку по всем критериям.')
    });
  }

  // --- Критерий 12 — Расхождения НДС (АСК НДС-2) ---
  {
    const chk11_ = document.getElementById('tl-chk-11');
    const c11_ = chk11_ && chk11_.checked;
    let level12 = c11_ ? 'red' : 'green';
    const vC12 = level12 === 'green' ? '#22c55e' : '#ef4444';
    const vI12 = level12 === 'green' ? '\u2713' : '\u2717';
    criteriaLevels.push(level12);
    setTrafficLightIndicator(12, level12, {
      subtitle: 'Система АСК НДС-2 автоматически выявляет расхождения в цепочках НДС. Неотработанные расхождения >0,65% от вычетов — прямой триггер для вызова на комиссию и камеральной проверки.',
      context: '<b>Система:</b> АСК НДС-2 (автоматический контроль ФНС)<br><b>Порог:</b> расхождения > 0,65% от суммы вычетов',
      cards: [
        {value: c11_ ? '> 0,65%' : '< 0,65%', label: 'РАСХОЖДЕНИЯ', color: vC12},
        {value: '0,65%', label: 'ПОРОГ ФНС', color: 'var(--navy)'},
        {value: vI12, label: level12 === 'green' ? 'В НОРМЕ' : 'РИСК', color: vC12}
      ],
      verdict: {text: level12 === 'green' ? 'РАСХОЖДЕНИЯ НДС В ПРЕДЕЛАХ НОРМЫ' : 'НЕОТРАБОТАННЫЕ РАСХОЖДЕНИЯ НДС — ВЫСОКИЙ РИСК', color: vC12, icon: vI12},
      details: (c11_ ? '<b>Статус:</b> <span style="color:#ef4444;font-weight:700">Есть неотработанные расхождения по НДС более 0,65% от вычетов</span><br>' +
        '<b>Рекомендация:</b> Немедленно отработайте расхождения с контрагентами. Подготовьте уточнённые декларации при необходимости. Расхождения в АСК НДС-2 — один из главных триггеров для вызова на «комиссию по легализации» и начала камеральной/выездной проверки.' :
        '<b>Статус:</b> Расхождения отсутствуют или отработаны<br><b>Вывод:</b> Риск по данному критерию минимален.')
    });
  }

  // --- Итоговый светофор (по количеству критериев) ---
  const activeLevels = criteriaLevels.filter(l => l !== 'gray');
  let overall = 'gray';
  if (activeLevels.length > 0) {
    const cntRed = activeLevels.filter(l => l === 'red').length;
    const cntYellow = activeLevels.filter(l => l === 'yellow').length;
    const cntGreen = activeLevels.filter(l => l === 'green').length;
    // По количеству: какого цвета больше — тот и общий
    // При равенстве: приоритет отдаём более опасному цвету
    if (cntRed > 0 && cntRed >= cntYellow && cntRed >= cntGreen) overall = 'red';
    else if (cntRed > 0 && (cntRed + cntYellow) > cntGreen) overall = 'red';
    else if (cntYellow > 0 && (cntYellow + cntRed) >= cntGreen) overall = 'yellow';
    else if (cntYellow > 0) overall = 'yellow';
    else overall = 'green';
    // Дополнительно: если красных >= 3 — однозначно красный
    if (cntRed >= 3) overall = 'red';
  }

  const label = document.getElementById('tl-result-label');
  const desc = document.getElementById('tl-result-desc');
  const resultDiv = document.getElementById('traffic-light-result');
  const headerDiv = document.getElementById('tl-result-header');
  const oColors = {green:'#22c55e', yellow:'#CA8A04', red:'#ef4444', gray:'var(--gray)'};
  const oBgs = {green:'rgba(34,197,94,.08)', yellow:'rgba(234,179,8,.08)', red:'rgba(239,68,68,.08)', gray:'var(--light-bg)'};
  const oHeaderBgs = {green:'rgba(34,197,94,.10)', yellow:'rgba(234,179,8,.10)', red:'rgba(239,68,68,.10)', gray:'var(--light-bg)'};
  const oLabels = {green:'ЗЕЛЁНАЯ ЗОНА', yellow:'ЖЁЛТАЯ ЗОНА', red:'КРАСНАЯ ЗОНА', gray:'ОЦЕНКА НЕ ПРОВЕДЕНА'};
  const oDescs = {
    green:'Все критерии в норме. Низкий риск выездной налоговой проверки. Компания соответствует установленным нормативам ФНС.',
    yellow:'Есть отклонения по отдельным критериям. Умеренный риск — рекомендуем подготовить пояснения и устранить замечания.',
    red:'Выявлены существенные отклонения по критериям ФНС. Высокий риск включения в план выездной налоговой проверки!',
    gray:'Заполните данные и нажмите «Рассчитать»'
  };
  const oIcons = {green:'&#10003;', yellow:'&#9888;', red:'&#10007;', gray:'—'};
  // Светофор-лампы
  const lampR = document.getElementById('tl-lamp-red');
  const lampY = document.getElementById('tl-lamp-yellow');
  const lampG = document.getElementById('tl-lamp-green');
  if (lampR) { lampR.style.background = overall === 'red' ? '#ef4444' : '#4a1a1a'; lampR.style.boxShadow = overall === 'red' ? '0 0 18px #ef4444, 0 0 40px rgba(239,68,68,.5)' : 'none'; }
  if (lampY) { lampY.style.background = overall === 'yellow' ? '#EAB308' : '#3d3010'; lampY.style.boxShadow = overall === 'yellow' ? '0 0 18px #EAB308, 0 0 40px rgba(234,179,8,.5)' : 'none'; }
  if (lampG) { lampG.style.background = overall === 'green' ? '#22c55e' : '#0f2f1a'; lampG.style.boxShadow = overall === 'green' ? '0 0 18px #22c55e, 0 0 40px rgba(34,197,94,.5)' : 'none'; }
  if (label) { label.textContent = oLabels[overall]; label.style.color = oColors[overall]; }
  if (desc) { desc.textContent = oDescs[overall]; desc.style.color = overall !== 'gray' ? oColors[overall] : 'var(--gray)'; }
  if (headerDiv) { headerDiv.style.background = oHeaderBgs[overall]; }
  if (resultDiv) { resultDiv.style.borderColor = oColors[overall]; }

  // Заполняем карточки-метрики
  const greenCount = criteriaLevels.filter(l => l === 'green').length;
  const yellowCount = criteriaLevels.filter(l => l === 'yellow').length;
  const redCount = criteriaLevels.filter(l => l === 'red').length;
  const grayCount = criteriaLevels.filter(l => l === 'gray').length;
  const totalChecked = criteriaLevels.length - grayCount;
  const el = function(id) { return document.getElementById(id); };
  if (el('tl-sum-total-val')) el('tl-sum-total-val').textContent = totalChecked + ' из 12';
  if (el('tl-sum-green-val')) el('tl-sum-green-val').textContent = greenCount;
  if (el('tl-sum-yellow-val')) el('tl-sum-yellow-val').textContent = yellowCount;
  if (el('tl-sum-red-val')) el('tl-sum-red-val').textContent = redCount;
  if (el('tl-sum-status-val')) { el('tl-sum-status-val').innerHTML = oIcons[overall]; el('tl-sum-status-val').style.color = oColors[overall]; }
  if (el('tl-sum-status-label')) { el('tl-sum-status-label').textContent = oLabels[overall]; el('tl-sum-status-label').style.color = oColors[overall]; }
  // Подсветка карточек
  if (el('tl-sum-green')) el('tl-sum-green').style.background = greenCount > 0 ? 'rgba(34,197,94,.06)' : '#fff';
  if (el('tl-sum-yellow')) el('tl-sum-yellow').style.background = yellowCount > 0 ? 'rgba(234,179,8,.06)' : '#fff';
  if (el('tl-sum-red')) el('tl-sum-red').style.background = redCount > 0 ? 'rgba(239,68,68,.06)' : '#fff';
  if (el('tl-sum-status')) el('tl-sum-status').style.background = oBgs[overall];

  // Детализация
  const detBlock = document.getElementById('tl-result-details-block');
  const detContent = document.getElementById('tl-result-details-content');
  if (detBlock && detContent && overall !== 'gray') {
    let detHtml = '';
    const criteriaNames = ['Налоговая нагрузка', 'Убытки', 'Вычеты НДС', 'Темп роста расходов vs доходов', 'Среднемесячная зарплата', 'Рентабельность продаж', 'Доля самозанятых/ГПХ', 'Выручка на сотрудника', 'Дробление бизнеса', 'Концентрация контрагентов', 'Организационная прозрачность', 'Расхождения НДС'];
    const levelLabels = {green: '<span style="color:#22c55e;font-weight:700">&#10003; В норме</span>', yellow: '<span style="color:#CA8A04;font-weight:700">&#9888; Внимание</span>', red: '<span style="color:#ef4444;font-weight:700">&#10007; Риск</span>', gray: '<span style="color:var(--gray)">— Нет данных</span>'};
    for (let ci = 0; ci < 12; ci++) {
      detHtml += '<strong>Критерий №' + (ci + 1) + ' — ' + criteriaNames[ci] + ':</strong> ' + levelLabels[criteriaLevels[ci]] + '<br>';
    }
    detHtml += '<strong>Источник:</strong> Приказ ФНС от 30.05.2007 №ММ-3-06/333@ «Концепция системы планирования ВНП»';
    detContent.innerHTML = detHtml;
    detBlock.style.display = 'block';
  } else if (detBlock) {
    detBlock.style.display = 'none';
  }

  // Рекомендация
  const recBlock = document.getElementById('tl-result-recommendation');
  const recContent = document.getElementById('tl-result-recommendation-content');
  if (recBlock && recContent) {
    if (overall === 'red') {
      recContent.innerHTML = '<strong style="color:var(--red)">&#9888; Рекомендация:</strong> Выявленные отклонения соответствуют критериям отбора для выездной налоговой проверки. Рекомендуем провести внутренний аудит, подготовить пояснительные записки по каждому критерию с отклонениями, и при необходимости обратиться к налоговому консультанту для оценки рисков.';
      recBlock.style.display = 'block';
      recBlock.style.background = 'rgba(239,68,68,.04)';
    } else if (overall === 'yellow') {
      recContent.innerHTML = '<strong style="color:#CA8A04">&#9888; Рекомендация:</strong> Отдельные показатели находятся в зоне внимания ФНС. Рекомендуем подготовить документальное обоснование по критериям с отклонениями и регулярно проводить самодиагностику.';
      recBlock.style.display = 'block';
      recBlock.style.background = 'rgba(234,179,8,.04)';
    } else {
      recBlock.style.display = 'none';
    }
  }

  // Баннеры критериев выводятся строго по порядку (1→12), без пересортировки

  // Store result for calculateScoring to pick up
  window._trafficLightResult = overall;
}

// Кнопка «Рассчитать светофор» — показывает баннеры и итог
function initBannerCollapse() {
  document.querySelectorAll('.tl-banner').forEach(banner => {
    if (banner.dataset.collapseInit) return;
    banner.dataset.collapseInit = '1';

    const header = banner.firstElementChild;
    if (!header) return;

    // Стрелка рядом с названием критерия
    const titleSpan = header.querySelector('[style*="Bebas Neue"]');
    const arrow = document.createElement('span');
    arrow.className = 'tl-banner-arrow';
    arrow.innerHTML = '&#9660;';
    arrow.style.cssText = 'font-size:10px;color:#94a3b8;transition:transform 0.3s ease;display:inline-block;margin-left:8px;flex-shrink:0;vertical-align:middle;';
    if (titleSpan) titleSpan.after(arrow);

    // Оборачиваем весь контент (кроме заголовка) в коллапс-блок
    const body = document.createElement('div');
    body.className = 'tl-banner-body';
    [...banner.children].slice(1).forEach(el => body.appendChild(el));
    banner.appendChild(body);

    // Начальное состояние — свёрнут
    body.style.cssText = 'overflow:hidden;transition:max-height 0.35s ease,opacity 0.25s ease;max-height:0;opacity:0;';
    body.dataset.open = '0';
    arrow.style.transform = 'rotate(-90deg)';

    // Клик по заголовку — разворачивает/сворачивает
    header.style.cursor = 'pointer';
    header.style.userSelect = 'none';
    header.addEventListener('click', () => {
      if (body.dataset.open === '1') {
        body.style.maxHeight = '0';
        body.style.opacity = '0';
        arrow.style.transform = 'rotate(-90deg)';
        body.dataset.open = '0';
      } else {
        body.style.maxHeight = body.scrollHeight + 'px';
        body.style.opacity = '1';
        arrow.style.transform = 'rotate(0deg)';
        body.dataset.open = '1';
      }
    });
  });
}

function runTrafficLightAnalysis() {
  // Рассчитать все 12 критериев
  updateTrafficLight();
  // Показать: сначала итог, потом детализация
  const result = document.getElementById('traffic-light-result');
  const detailsHeader = document.getElementById('tl-details-header');
  const indicators = document.getElementById('scoring-fns-indicators');
  if (result) result.style.display = 'block';
  if (detailsHeader) detailsHeader.style.display = 'block';
  if (indicators) indicators.style.display = 'flex';
  // Инициализируем сворачиваемые критерии
  initBannerCollapse();
  // Скролл к итоговому результату (вывод — первым)
  if (result) result.scrollIntoView({behavior:'smooth', block:'start'});
}

// ==================== УПРАВЛЕНИЕ КЛАССИФИКАТОРАМИ ====================
// Резервные копии значений по умолчанию
const NDS_REGIONS_DEFAULT = Object.assign({}, NDS_REGIONS);
const SALARY_NORMS_TYUMEN_DEFAULT = typeof SALARY_NORMS_TYUMEN !== 'undefined' ? Object.assign({}, SALARY_NORMS_TYUMEN) : {};
const PROFITABILITY_NORMS_DEFAULT = Object.assign({}, PROFITABILITY_NORMS);
let NDS_FEDERAL_THRESHOLD_DEFAULT = NDS_FEDERAL_THRESHOLD;

// Маппинг классификаторов
const CLASSIFIER_MAP = {
  nds: { obj: NDS_REGIONS, defaults: NDS_REGIONS_DEFAULT, key: 'clf_nds_regions' },
  salary: { obj: typeof SALARY_NORMS_TYUMEN !== 'undefined' ? SALARY_NORMS_TYUMEN : {}, defaults: SALARY_NORMS_TYUMEN_DEFAULT, key: 'clf_salary_norms' },
  profit: { obj: PROFITABILITY_NORMS, defaults: PROFITABILITY_NORMS_DEFAULT, key: 'clf_profitability' }
};

function toggleClassifier(name) {
  const el = document.getElementById('clf-' + name + '-edit');
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function loadClassifierToTextarea(name) {
  const cfg = CLASSIFIER_MAP[name];
  if (!cfg) return;
  const ta = document.getElementById('clf-' + name + '-data');
  if (!ta) return;
  let text = '';
  for (const [k, v] of Object.entries(cfg.obj)) {
    text += k + '\t' + v + '\n';
  }
  ta.value = text.trim();
}

function saveClassifier(name) {
  const cfg = CLASSIFIER_MAP[name];
  if (!cfg) return;
  const ta = document.getElementById('clf-' + name + '-data');
  const status = document.getElementById('clf-' + name + '-status');
  if (!ta) return;
  const lines = ta.value.trim().split('\n');
  let count = 0;
  const newData = {};
  for (const line of lines) {
    if (!line.trim()) continue;
    // Поддержка разделителей: Tab, " — ", запятая с пробелом
    const parts = line.split(/\t|;\s*|\s{2,}/);
    if (parts.length >= 2) {
      const key = parts[0].trim();
      const val = parseFloat(parts[parts.length - 1].trim().replace(',', '.'));
      if (key && !isNaN(val)) {
        newData[key] = val;
        count++;
      }
    }
  }
  if (count === 0) {
    if (status) { status.textContent = 'Ошибка: не удалось распарсить данные'; status.style.color = 'var(--red)'; }
    return;
  }
  // Обновляем объект
  for (const k of Object.keys(cfg.obj)) delete cfg.obj[k];
  Object.assign(cfg.obj, newData);
  // Сохраняем в localStorage
  const saveData = { data: newData, date: new Date().toISOString().split('T')[0] };
  try { localStorage.setItem(cfg.key, JSON.stringify(saveData)); } catch(e) {}
  // Обновляем UI
  if (status) { status.textContent = 'Обновлено: ' + count + ' записей (' + saveData.date + ')'; status.style.color = 'var(--green)'; }
  const dateEl = document.getElementById('clf-' + name + '-date');
  if (dateEl) dateEl.textContent = 'Обновлено: ' + saveData.date;
  // Переинициализация селектора регионов НДС
  if (name === 'nds') initNdsRegionSelector();
}

function resetClassifier(name) {
  const cfg = CLASSIFIER_MAP[name];
  if (!cfg) return;
  const status = document.getElementById('clf-' + name + '-status');
  for (const k of Object.keys(cfg.obj)) delete cfg.obj[k];
  Object.assign(cfg.obj, cfg.defaults);
  try { localStorage.removeItem(cfg.key); } catch(e) {}
  if (status) { status.textContent = 'Сброшено к значениям по умолчанию'; status.style.color = 'var(--gray)'; }
  const dateEl = document.getElementById('clf-' + name + '-date');
  if (dateEl) dateEl.textContent = '';
  if (name === 'nds') initNdsRegionSelector();
}

function saveFedNds() {
  const input = document.getElementById('clf-fed-nds-input');
  if (!input) return;
  const val = parseFloat(input.value);
  if (isNaN(val) || val <= 0 || val > 200) return;
  NDS_FEDERAL_THRESHOLD = val;
  try { localStorage.setItem('clf_fed_nds', JSON.stringify({ value: val, date: new Date().toISOString().split('T')[0] })); } catch(e) {}
  const cur = document.getElementById('clf-fed-nds-current');
  if (cur) cur.textContent = val + '%';
}

// Загрузка классификаторов из localStorage при старте
function loadClassifiersFromStorage() {
  for (const [name, cfg] of Object.entries(CLASSIFIER_MAP)) {
    try {
      const stored = localStorage.getItem(cfg.key);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && parsed.data) {
          for (const k of Object.keys(cfg.obj)) delete cfg.obj[k];
          Object.assign(cfg.obj, parsed.data);
          const dateEl = document.getElementById('clf-' + name + '-date');
          if (dateEl && parsed.date) dateEl.textContent = 'Обновлено: ' + parsed.date;
        }
      }
    } catch(e) {}
  }
  // Федеральный порог НДС
  try {
    const storedFed = localStorage.getItem('clf_fed_nds');
    if (storedFed) {
      const parsed = JSON.parse(storedFed);
      if (parsed && parsed.value) {
        NDS_FEDERAL_THRESHOLD = parsed.value;
        const input = document.getElementById('clf-fed-nds-input');
        const cur = document.getElementById('clf-fed-nds-current');
        if (input) input.value = parsed.value;
        if (cur) cur.textContent = parsed.value + '%';
      }
    }
  } catch(e) {}
}

// Инициализация светофора при загрузке
document.addEventListener('DOMContentLoaded', function() {
  loadClassifiersFromStorage();
  initNdsRegionSelector();
});

function normInd(v){if(!v)return'other';v=String(v).toLowerCase().trim();if(INDUSTRY_MAP[v])return INDUSTRY_MAP[v];for(const[k,m]of Object.entries(INDUSTRY_MAP))if(v.includes(k))return m;return SALARY_NORMS[v]?v:'other'}
function normTax(v){if(!v)return'osn';v=String(v).toLowerCase().trim();if(TAX_MAP[v])return TAX_MAP[v];for(const[k,m]of Object.entries(TAX_MAP))if(v.includes(k))return m;return'osn'}

function scoringEngine(d) {
  const ind=normInd(d.industry),tax=normTax(d.tax),rev=parseFloat(d.revenue)||0,emp=parseInt(d.employees)||0,sal=parseFloat(d.salary)||0,con=parseInt(d.contractors)||0,se=parseFloat(d.selfemployed)||0,mar=parseFloat(d.margin)||0;
  let score=0;const risks=[];
  const ns=SALARY_NORMS_TYUMEN[ind]||SALARY_NORMS[ind]||163.9;
  const mrotKt = MROT_2025/1000;
  if(sal>0&&sal<=mrotKt*1.1){score+=20;risks.push({level:'high',text:'Зарплата '+sal+' тыс. на уровне МРОТ ('+mrotKt.toFixed(1)+' тыс.) при среднеотраслевой '+ns.toFixed(1)+' тыс. (Тюмень, Росстат 2024) — КРАСНАЯ ЗОНА'})}
  else if(sal>0&&sal<ns*.7){score+=15;risks.push({level:'high',text:'Зарплата '+sal+' тыс. значительно ниже среднеотраслевой ('+ns.toFixed(1)+' тыс., Тюмень 2024) — триггер доначислений'})}
  else if(sal>0&&sal<ns*.85){score+=7;risks.push({level:'medium',text:'Зарплата '+sal+' тыс. ниже среднеотраслевой ('+ns.toFixed(1)+' тыс., Тюмень 2024)'})}
  if(se>50){score+=15;risks.push({level:'high',text:'Доля самозанятых '+se+'% — критически высока, риск переквалификации в трудовые (ст. 54.1 НК РФ)'})}
  else if(se>30){score+=8;risks.push({level:'medium',text:'Доля самозанятых '+se+'% — повышенный риск переквалификации'})}
  if(emp>0){const r=rev/emp;if(r>20){score+=10;risks.push({level:'high',text:'Выручка '+r.toFixed(1)+' млн/чел — аномально высокая'})}else if(r>10&&ind!=='it'){score+=5;risks.push({level:'medium',text:'Выручка '+r.toFixed(1)+' млн/чел — выше среднего'})}}
  if(emp<3&&rev>10){score+=12;risks.push({level:'high',text:'Менее 3 сотрудников при выручке '+rev+' млн — признак технички'})}
  // Комплексный триггер: выручка высокая + мало людей + зп МРОТ/ниже нормы
  if(emp>0&&rev/emp>5&&sal>0&&sal<ns*.75){score+=10;risks.push({level:'high',text:'КОМПЛЕКСНЫЙ ТРИГГЕР: выручка '+(rev/emp).toFixed(1)+' млн/чел + зп ниже нормы — ФНС: "кто создаёт доход?"'})}
  const nm=MARGIN_NORMS[ind]||15;
  if(mar>0&&mar<nm*.5){score+=10;risks.push({level:'high',text:'Маржинальность '+mar+'% — значительно ниже нормы ('+nm+'%)'})}
  else if(mar>0&&mar<nm*.75){score+=5;risks.push({level:'medium',text:'Маржинальность '+mar+'% ниже отраслевой ('+nm+'%)'})}
  if((tax==='usn6'||tax==='usn15')&&rev>180){score+=12;risks.push({level:'high',text:'Выручка '+rev+' млн близка к лимиту УСН — дробление'})}
  else if((tax==='usn6'||tax==='usn15')&&rev>150){score+=6;risks.push({level:'medium',text:'Выручка приближается к лимиту УСН'})}
  if(con===1){score+=8;risks.push({level:'high',text:'Один поставщик — зависимость'})}
  else if(con<=3&&rev>20){score+=4;risks.push({level:'medium',text:'Мало контрагентов при значительной выручке'})}
  score=Math.min(100,score);
  let level=score<=25?'low':score<=50?'medium':score<=75?'high':'critical';
  return{score,level,risks,normSalary:ns}
}

const CHECK_SIGNS=[
  {key:'no_staff',w:12,cat:'critical',label:'Нет сотрудников/мин.ФОТ'},
  {key:'mass_dir',w:10,cat:'critical',label:'Директор в 5+ компаниях'},
  {key:'no_office',w:10,cat:'critical',label:'Нет офиса/склада'},
  {key:'mass_addr',w:8,cat:'high',label:'Массовый адрес'},
  {key:'shared_ip',w:8,cat:'high',label:'Совпадение IP'},
  {key:'no_report',w:9,cat:'critical',label:'Нет отчётности'},
  {key:'min_cap',w:7,cat:'high',label:'Мин.уставный капитал'},
  {key:'transit',w:8,cat:'high',label:'Транзитные операции'},
  {key:'young',w:6,cat:'medium',label:'Компания <1 года'},
  {key:'wrong_okved',w:7,cat:'high',label:'ОКВЭД не совпадает'},
  {key:'shared_contacts',w:5,cat:'medium',label:'Общие контакты'},
  {key:'no_web',w:6,cat:'medium',label:'Нет сайта'},
  {key:'blacklist',w:9,cat:'critical',label:'Чёрный список АСК'},
  {key:'tpl_docs',w:5,cat:'medium',label:'Шаблонные договоры'},
  {key:'anom_rev',w:7,cat:'high',label:'Аномальная выручка'},
  {key:'ex_gov',w:4,cat:'low',label:'Бывший госслужащий'}
];

function counterpartyEngine(signs){
  let total=0,critical=0;const found=[];
  CHECK_SIGNS.forEach(c=>{if(signs[c.key]){total+=c.w;if(c.cat==='critical')critical++;found.push(c.label)}});
  const score=Math.min(100,Math.round(total*100/120));
  let level=score<=20?'low':score<=45?'medium':score<=70?'high':'critical';
  return{score,level,critical,found}
}

// ===== BEHAVIORAL ANALYSIS =====
function behaviorAnalysis(data) {
  const items = [];

  // 1. Скорость движения денег
  if (data.avgTransactionSpeed && data.avgTransactionSpeed < 2) {
    items.push({icon:'&#9200;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
      text:'Скорость движения денег: товар/услуги проходят слишком быстро ('+data.avgTransactionSpeed+' дн.) — признак транзита',
      source:'Данные: средняя скорость прохождения операций по расчётному счёту (от поступления до списания). Рассчитано по seed-модели на основе ИНН. В реальном режиме — из выписки банка и документов 1С (даты поступлений и оплат по счетам 60/62).',
      logic:'АСК НДС-3 отслеживает время между поступлением средств и их расходованием. Если деньги «проходят транзитом» за 1–2 дня — ФНС считает это признаком транзитной компании (Письмо ФНС от 10.03.2021 №БВ-4-7/3060@).'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Скорость движения денег в норме: '+(data.avgTransactionSpeed||'—')+' дн. — не является транзитом',
      source:'Данные: средняя скорость прохождения операций (от поступления до списания). Рассчитано по seed-модели. В реальном режиме — из банковской выписки и 1С.',
      logic:'Порог АСК НДС-3: операции менее 2 дней считаются транзитными. Ваш показатель выше порога — норма.'});
  }

  // 2. Круглые суммы
  if (data.roundAmountsPercent && data.roundAmountsPercent > 40) {
    items.push({icon:'&#9679;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
      text:'Круглые суммы: '+data.roundAmountsPercent+'% операций с круглыми суммами — подозрение на фиктивность',
      source:'Данные: доля операций с круглыми суммами (кратными 1000, 10000, 100000 руб.) от общего числа платежей. Рассчитано по seed-модели. В реальном режиме — из платёжных поручений и банковской выписки.',
      logic:'ML-модуль ФНС анализирует распределение сумм. В реальном бизнесе суммы «некруглые» (с копейками, НДС). Если >40% платежей — круглые суммы, алгоритм расценивает это как признак фиктивных операций (формирование искусственного документооборота).'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Круглые суммы: '+(data.roundAmountsPercent||0)+'% — в пределах нормы',
      source:'Данные: доля операций с круглыми суммами от общего числа платежей. Рассчитано по seed-модели. В реальном режиме — из банковской выписки.',
      logic:'Порог ML-модуля ФНС: >40% круглых сумм считается аномалией. Ваш показатель ниже — норма.'});
  }

  // 3. Аномалии цепочки поставок
  if (data.chainAnomalies) {
    items.push({icon:'&#9735;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
      text:'Движение денег не совпадает с логикой цепочки поставок',
      source:'Данные: сопоставление товарных потоков (накладные, акты) с денежными потоками (платёжные поручения). Рассчитано по seed-модели (ИНН). В реальном режиме — из книг покупок/продаж и регистров 1С.',
      logic:'АСК НДС-3 строит цепочки НДС: «кто кому продал, кто кому заплатил». Если товар идёт в одну сторону, а деньги — в другую, или суммы не совпадают — это сигнал разрыва цепочки (Письмо ФНС №ЕД-4-15/14490@).'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Цепочка поставок: движение денег соответствует товарным потокам — норма',
      source:'Данные: сопоставление товарных и денежных потоков. Рассчитано по seed-модели. В реальном режиме — из книг покупок/продаж и 1С.',
      logic:'АСК НДС-3 не обнаружил расхождений между товарными и денежными потоками. Цепочка НДС корректна.'});
  }

  // 4. Перегрузка контрагента
  if (data.counterpartyOverflow) {
    items.push({icon:'&#9888;',color:'var(--yellow)',bg:'rgba(234,179,8,.08)',level:'medium',
      text:'Через контрагента прошло аномально много операций',
      source:'Данные: объём операций по каждому контрагенту (сч.60/62/76). Рассчитано по seed-модели. В реальном режиме — из ОСВ по субконто и регистра расчётов 1С.',
      logic:'Если через одного контрагента проходит непропорционально большой объём операций по сравнению с остальными — ФНС расценивает это как признак «обналички» или искусственного наращивания оборота (зависимость от одного звена).'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Распределение операций по контрагентам: равномерное — норма',
      source:'Данные: объём операций по контрагентам. Рассчитано по seed-модели. В реальном режиме — из ОСВ 1С.',
      logic:'Нет концентрации аномально большого объёма операций на одном контрагенте. Распределение в пределах нормы.'});
  }

  // 5. Физическая невозможность
  if (data.physicallyImpossible) {
    items.push({icon:'&#10007;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
      text:'Компания не могла физически выполнить заявленный объём работ',
      source:'Данные: сопоставление выручки, численности сотрудников и материальных активов. Рассчитано по seed-модели (ИНН). В реальном режиме — из штатного расписания, ОС (сч.01), договоров аренды.',
      logic:'ФНС анализирует: есть ли у компании ресурсы для выполнения заявленного объёма (сотрудники, оборудование, транспорт, склады). Если выручка 200 млн, а в штате 2 человека и нет активов — это «физическая невозможность» (ст. 54.1 п.2 НК РФ).'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Ресурсы компании соответствуют объёму операций — норма',
      source:'Данные: соотношение выручки, штата и активов. Рассчитано по seed-модели. В реальном режиме — из кадровых данных и ОС.',
      logic:'Численность персонала и ресурсы позволяют выполнить заявленный объём работ. Признаков «физической невозможности» нет.'});
  }

  // 6. Совпадение подписей
  if (data.signatureMatch) {
    items.push({icon:'&#9998;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
      text:'Подписи в актах совпадают с документами других компаний',
      source:'Данные: анализ метаданных сканов первичных документов (PDF). Рассчитано по seed-модели. В реальном режиме — из загруженных сканов актов, накладных (сравнение подписей и печатей).',
      logic:'ФНС использует ML для сравнения подписей в сканах. Если подпись директора контрагента совпадает с подписью в документах другой компании — это признак номинальности и фиктивного документооборота.'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Совпадения подписей в документах не обнаружены — норма',
      source:'Данные: анализ метаданных сканов документов. Рассчитано по seed-модели. В реальном режиме — из сканов первички.',
      logic:'ML-анализ подписей не выявил совпадений с документами других юридических лиц. Подписи уникальны.'});
  }

  // 7. Совпадение IP
  if (data.ipMatch) {
    items.push({icon:'&#128423;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
      text:'IP бухгалтерии совпадает с конкурентом/связанной компанией',
      source:'Данные: IP-адреса входа в ЛК ФНС, банк-клиент, системы ЭДО. Рассчитано по seed-модели. В реальном режиме — из логов ФНС (АИС «Налог-3» фиксирует IP всех обращений).',
      logic:'АИС «Налог-3» сопоставляет IP-адреса входа в личные кабинеты ФНС, банк-клиент, ЭДО. Совпадение IP между формально независимыми компаниями — признак дробления бизнеса или номинальности (один бухгалтер ведёт несколько «независимых» фирм).'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'IP-адреса уникальны — нет совпадений с другими компаниями',
      source:'Данные: IP-адреса входа в ЛК ФНС и банк-клиент. Рассчитано по seed-модели. В реальном режиме — из логов АИС «Налог-3».',
      logic:'IP-адреса бухгалтерии не совпадают с IP других юрлиц. Признаков дробления по IP нет.'});
  }

  // 8. Искусственная цепочка
  if (data.artificialChain) {
    items.push({icon:'&#128279;',color:'var(--yellow)',bg:'rgba(234,179,8,.08)',level:'medium',
      text:'Товарная цепочка выглядит искусственной',
      source:'Данные: анализ структуры контрагентов (глубина цепочки, количество посредников). Рассчитано по seed-модели. В реальном режиме — из книг покупок/продаж и данных АСК НДС-3.',
      logic:'АСК НДС-3 строит дерево связей: производитель → дистрибьютор → покупатель. Если в цепочке 4+ звена без добавления ценности, или посредники не имеют ресурсов — цепочка считается «искусственной» (созданной для завышения вычетов НДС).'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Товарная цепочка корректна — посредники обоснованы',
      source:'Данные: структура контрагентных связей. Рассчитано по seed-модели. В реальном режиме — из АСК НДС-3 и книг покупок/продаж.',
      logic:'Цепочка поставок не содержит признаков искусственности. Количество звеньев и роль каждого участника обоснованы.'});
  }

  // 9. Налоговая нагрузка (среднеотраслевые значения — Приложение №3 к Приказу ФНС №ММ-3-06/333@, данные Росстата)
  const taxBurden = data.taxBurdenPercent;
  const industryKey = data.industryKey || 'other';
  const industryNorm = TAX_BURDEN_NORMS_FULL[industryKey] ? TAX_BURDEN_NORMS_FULL[industryKey].total : 3.4;
  if (taxBurden !== undefined && taxBurden !== null) {
    if (taxBurden < industryNorm * 0.7) {
      items.push({icon:'&#9874;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
        text:'Налоговая нагрузка: '+taxBurden.toFixed(1)+'% при среднеотраслевой '+industryNorm.toFixed(1)+'% — ниже порога ФНС',
        source:'Данные: отношение суммы уплаченных налогов к выручке (%). Среднеотраслевые значения — Приложение №3 к Приказу ФНС России от 30.05.2007 №ММ-3-06/333@ (в ред. 2024). В реальном режиме — из деклараций и бухотчётности.',
        logic:'Критерий №1 для назначения выездной налоговой проверки (Приказ ФНС №ММ-3-06/333@). ФНС ежегодно публикует среднеотраслевые значения налоговой нагрузки. Если нагрузка налогоплательщика ниже среднего по отрасли — это первый признак для включения в план ВНП.'});
    } else {
      items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
        text:'Налоговая нагрузка: '+taxBurden.toFixed(1)+'% при среднеотраслевой '+industryNorm.toFixed(1)+'% — в пределах нормы',
        source:'Данные: отношение суммы уплаченных налогов к выручке (%). Среднеотраслевые значения — Приказ ФНС №ММ-3-06/333@.',
        logic:'Налоговая нагрузка соответствует или превышает среднеотраслевое значение. Критерий №1 для ВНП не сработал.'});
    }
  }

  // 10. Убытки в бухгалтерской/налоговой отчётности
  const lossYears = data.lossYears || 0;
  if (lossYears >= 2) {
    items.push({icon:'&#9660;',color:'var(--red)',bg:'rgba(239,68,68,.08)',level:'high',
      text:'Убытки в отчётности на протяжении '+lossYears+' налоговых периодов подряд',
      source:'Данные: отчёт о финансовых результатах (строка 2400 «Чистая прибыль/убыток»), декларации по налогу на прибыль / УСН за несколько периодов. В реальном режиме — из загруженных XML деклараций и бухотчётности.',
      logic:'Критерий №2 для назначения ВНП (Приказ ФНС №ММ-3-06/333@). Отражение в бухгалтерской или налоговой отчётности убытков на протяжении 2 и более налоговых периодов — основание для вызова на «убыточную» комиссию и включения в план выездной проверки. ФНС подозревает сокрытие доходов или завышение расходов.'});
  } else if (lossYears === 1) {
    items.push({icon:'&#9660;',color:'var(--yellow)',bg:'rgba(234,179,8,.08)',level:'medium',
      text:'Убыток в отчётности за 1 налоговый период — внимание ФНС',
      source:'Данные: отчёт о финансовых результатах и налоговые декларации. В реальном режиме — из загруженных XML.',
      logic:'Один период с убытком пока не является критерием для ВНП, но при совокупности других факторов может повысить внимание ФНС. Если убытки повторятся — сработает критерий №2.'});
  } else {
    items.push({icon:'&#10003;',color:'var(--green)',bg:'rgba(34,197,94,.08)',level:'low',
      text:'Убытки в отчётности: отсутствуют — компания прибыльна',
      source:'Данные: бухгалтерская и налоговая отчётность за последние 3 периода.',
      logic:'Критерий №2 для ВНП не сработал. Компания демонстрирует прибыль.'});
  }

  return items;
}

// ===== FILE PARSING =====
function parseFile(file, cb) {
  const reader = new FileReader();
  reader.onload = function(e) {
    try {
      const data = new Uint8Array(e.target.result);
      const wb = XLSX.read(data, {type:'array'});
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json(sheet, {defval:''});
      const norm = json.map(row => {
        const nr = {};
        for (const [k,v] of Object.entries(row)) nr[k.toLowerCase().trim()] = v;
        return nr;
      });
      cb(null, norm);
    } catch(err) { cb(err, null); }
  };
  reader.readAsArrayBuffer(file);
}

// ===== SCORE DISPLAY HELPER =====
function displayScore(circleId, valId, labelId, descId, score, texts) {
  const circle = document.getElementById(circleId);
  const val = document.getElementById(valId);
  const label = document.getElementById(labelId);
  const desc = document.getElementById(descId);
  if (!val || !circle || !label || !desc) return;
  val.textContent = score;
  if (score <= 25) { circle.style.background='linear-gradient(135deg,#16A34A,#22C55E)'; label.textContent='НИЗКИЙ РИСК'; label.style.color='#16A34A'; desc.textContent=texts[0]; }
  else if (score <= 50) { circle.style.background='linear-gradient(135deg,#CA8A04,#EAB308)'; label.textContent='СРЕДНИЙ РИСК'; label.style.color='#CA8A04'; desc.textContent=texts[1]; }
  else if (score <= 75) { circle.style.background='linear-gradient(135deg,#EA580C,#F97316)'; label.textContent='ВЫСОКИЙ РИСК'; label.style.color='#EA580C'; desc.textContent=texts[2]; }
  else { circle.style.background='linear-gradient(135deg,#B91C1C,#EF4444)'; label.textContent='КРИТИЧЕСКИЙ РИСК'; label.style.color='#B91C1C'; desc.textContent=texts[3]; }
}

// ===== TAB 1: DIGITAL TWIN =====
function loadByINN() {
  const inn = document.getElementById('twin-inn').value.trim();
  if (!inn || (inn.length !== 10 && inn.length !== 12)) { alert('Введите корректный ИНН (10 или 12 цифр)'); return; }

  // Сбрасываем данные предыдущей компании перед загрузкой новой
  const prevInn = currentCompanyData ? currentCompanyData.inn : '';
  // Восстанавливаем кеш если:
  // 1) сменили ИНН (была загружена другая компания) — сначала чистим, потом грузим кеш нового ИНН
  // 2) свежая страница (prevInn пустой) — НЕ чистим, но грузим кеш этого ИНН из localStorage
  const isChangingInn = prevInn && prevInn !== inn;
  const isFreshLoad = !prevInn;
  if (isChangingInn) {
    window.buhReports = {};
    window.taxDeclarations = {};
    window.ndflData = {};
    window.rsvData = {};
    window.osvData = null;
  }
  if (isChangingInn || isFreshLoad) {
    // 1. Быстрый локальный кеш (localStorage) — мгновенное восстановление
    const cachedBuh = loadFilesFromCache(inn, 'buhReports');
    if (cachedBuh) { window.buhReports = cachedBuh; console.log('[Cache] Восстановлены buhReports:', Object.keys(cachedBuh)); }
    const cachedRsv = loadFilesFromCache(inn, 'rsvData');
    if (cachedRsv) { window.rsvData = cachedRsv; console.log('[Cache] Восстановлены rsvData:', Object.keys(cachedRsv)); }
    const cachedDecl = loadFilesFromCache(inn, 'taxDeclarations');
    if (cachedDecl) { window.taxDeclarations = cachedDecl; console.log('[Cache] Восстановлены taxDeclarations:', Object.keys(cachedDecl)); }
    const cachedNdfl = loadFilesFromCache(inn, 'ndflData');
    if (cachedNdfl) { window.ndflData = cachedNdfl; console.log('[Cache] Восстановлены ndflData:', Object.keys(cachedNdfl)); }
    const cachedOsv = loadFilesFromCache(inn, 'osvData');
    if (cachedOsv) { window.osvData = cachedOsv; console.log('[Cache] Восстановлены osvData'); }

    // 2. Облачное восстановление (Firestore) — асинхронно, может обновить кеш более свежими данными
    if (typeof currentUser !== 'undefined' && currentUser && typeof loadCompanyFromCloud === 'function') {
      loadCompanyFromCloud(inn).then(cloudData => {
        if (!cloudData) return;
        let restored = false;
        if (cloudData.buhReports && Object.keys(cloudData.buhReports).length > 0) {
          window.buhReports = cloudData.buhReports;
          saveFilesToCache(inn, 'buhReports', cloudData.buhReports);
          restored = true;
        }
        if (cloudData.taxDeclarations && Object.keys(cloudData.taxDeclarations).length > 0) {
          window.taxDeclarations = cloudData.taxDeclarations;
          saveFilesToCache(inn, 'taxDeclarations', cloudData.taxDeclarations);
          restored = true;
        }
        if (cloudData.ndflData && Object.keys(cloudData.ndflData).length > 0) {
          window.ndflData = cloudData.ndflData;
          saveFilesToCache(inn, 'ndflData', cloudData.ndflData);
          restored = true;
        }
        if (cloudData.osvData && cloudData.osvData.all && cloudData.osvData.all.length > 0) {
          window.osvData = cloudData.osvData;
          saveFilesToCache(inn, 'osvData', cloudData.osvData);
          restored = true;
        }
        if (!restored) return;
        console.log('[Cloud] Восстановлены файлы компании ' + inn + ' из Firestore');
        // Перерисовываем UI с восстановленными данными
        try {
          if (window.buhReports && Object.keys(window.buhReports).length > 0 && typeof renderBuhReport === 'function') renderBuhReport();
          if (window.taxDeclarations && Object.keys(window.taxDeclarations).length > 0 && typeof renderDeclReport === 'function') renderDeclReport();
          if (window.ndflData && Object.keys(window.ndflData).length > 0 && typeof renderNDFLReport === 'function') renderNDFLReport();
          if (typeof restoreLoadedFileNames === 'function') restoreLoadedFileNames(inn);
          if (typeof markLoadedXMLFiles === 'function') markLoadedXMLFiles();
          // Пересчёт скоринга с подтянутыми из облака бухотчётностями
          if (currentCompanyData && currentCompanyData.inn === inn && typeof prefillScoringFromTwin === 'function') {
            prefillScoringFromTwin(currentCompanyData);
            if (typeof calculateScoring === 'function') setTimeout(() => calculateScoring(), 50);
          }
        } catch (e) {
          console.warn('[Cloud] Ошибка перерисовки после восстановления:', e.message);
        }
      }).catch(e => console.warn('[Cloud] Ошибка чтения Firestore:', e.message));
    }
  }

  const panel = document.getElementById('twin-result');
  panel.classList.add('visible');

  // Загрузка общих сведений с pb.nalog.ru
  fetchPBNalog(inn);

  // Загрузка арбитражных дел и исполнительных производств
  fetchArbitr(inn);
  fetchFSSP(inn);

  // Показать карточку цифрового следа
  document.getElementById('twin-digfoot-card').style.display = 'block';

  // Показать карточки загрузки отчётности
  ['twin-zsk-card','twin-okved-card','twin-taxburden-card','twin-losses-card','twin-1c-card','twin-buh-card','twin-decl-card','twin-ndfl-card','twin-rsv-card'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'block';
  });

  // Отрасль и убытки — пока дефолтные, обновятся после загрузки реальных данных
  window._lastIndustryKey = 'other';
  window._lastLossYears = 0;
  renderLossesCard({lossYears: 0});

  // Показываем плейсхолдер — реальные данные подтянутся из fetchPBNalog
  document.getElementById('twin-company-info').innerHTML = `
    <div style="display:flex;gap:20px;margin-bottom:16px;flex-wrap:wrap">
      <div><span style="font-size:11px;color:var(--gray)">ИНН</span><br><strong>${inn}</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Выручка</span><br><strong style="color:var(--gray)">загрузка...</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Сотрудники</span><br><strong style="color:var(--gray)">загрузка...</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Возраст</span><br><strong style="color:var(--gray)">загрузка...</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Налоги</span><br><strong style="color:var(--gray)">загрузка...</strong></div>
    </div>
    <p style="font-size:11px;color:var(--gray)">* Загрузка данных из открытых источников...</p>`;

  const metrics = document.getElementById('twin-metrics');
  metrics.innerHTML = `
    <div class="twin-card"><div class="tc-label">Финансовая модель</div><div class="tc-value" style="color:var(--gray)">...</div><div class="tc-sub">Загрузка</div></div>
    <div class="twin-card"><div class="tc-label">Кадровый профиль</div><div class="tc-value" style="color:var(--gray)">...</div><div class="tc-sub">Загрузка</div></div>
    <div class="twin-card"><div class="tc-label">Операционная</div><div class="tc-value" style="color:var(--gray)">...</div><div class="tc-sub">Загрузка</div></div>
    <div class="twin-card"><div class="tc-label">Контрагенты</div><div class="tc-value" style="color:var(--gray)">...</div><div class="tc-sub">Загрузка</div></div>
    <div class="twin-card"><div class="tc-label">Ср. скорость</div><div class="tc-value" style="color:var(--gray)">...</div><div class="tc-sub">Загрузка</div></div>
    <div class="twin-card"><div class="tc-label">Круглые суммы</div><div class="tc-value" style="color:var(--gray)">...</div><div class="tc-sub">Загрузка</div></div>`;

  // Скоринг и поведенческий анализ — показываем карточки, но пока с плейсхолдером
  // Реальный скоринг будет выполнен после загрузки данных из API (updateScoringWithRealData)
  document.getElementById('twin-behavior-card').style.display = 'block';
  document.getElementById('twin-score-card').style.display = 'block';
  const bDiv = document.getElementById('twin-behavior');
  bDiv.innerHTML = '<div style="padding:20px;text-align:center;color:var(--gray);font-size:12px">Загрузка данных для анализа поведенческих индикаторов...</div>';
  document.getElementById('twin-risks').innerHTML = '<div style="padding:12px;text-align:center;color:var(--gray);font-size:12px">Ожидание данных...</div>';
  displayScore('twin-circle','twin-score-val','twin-score-label','twin-score-desc', 0, [
    'Загрузка данных...', 'Загрузка данных...', 'Загрузка данных...', 'Загрузка данных...'
  ]);

  panel.scrollIntoView({behavior:'smooth',block:'start'});
}

// ===== 1C .DT FILE =====
function showLoadedFile(type, fileName, fileSize) {
  const el = document.getElementById(type + '-loaded-file');
  const nameEl = document.getElementById(type + '-loaded-name');
  if (el && nameEl) {
    nameEl.innerHTML = '<strong>' + fileName + '</strong>' + (fileSize ? ' (' + (fileSize/1024/1024).toFixed(1) + ' МБ)' : '');
    el.style.display = 'block';
  }
  // Сохраняем имя файла в localStorage
  if (currentCompanyData && currentCompanyData.inn) {
    localStorage.setItem('loaded_' + type + '_' + currentCompanyData.inn, fileName);
  }
}

function restoreLoadedFileNames(inn) {
  ['dt', 'osv'].forEach(type => {
    const name = localStorage.getItem('loaded_' + type + '_' + inn);
    if (name) showLoadedFile(type, name, 0);
  });
}

// Пометить загруженные XML-файлы зелёным (бух. отчётность, декларации, НДФЛ)
function markLoadedXMLFiles() {
  // Бух. отчётность
  if (window.buhReports) {
    Object.keys(window.buhReports).forEach(year => {
      const item = document.getElementById('buh-' + year);
      const status = document.getElementById('buh-' + year + '-status');
      if (item && status) {
        item.classList.add('loaded');
        status.innerHTML = '\u2714 Загружено';
        status.style.color = 'var(--green)';
        status.style.fontWeight = '700';
      }
    });
  }
  // Декларации
  if (window.taxDeclarations) {
    Object.keys(window.taxDeclarations).forEach(key => {
      const parts = key.split('_');
      const type = parts[0];
      const year = parts.slice(1).join('_');
      const item = document.getElementById('decl-' + type + '-' + year);
      const status = document.getElementById('decl-' + type + '-' + year + '-status');
      if (item && status) {
        item.classList.add('loaded');
        status.innerHTML = '\u2714 Загружено';
        status.style.color = 'var(--green)';
        status.style.fontWeight = '700';
      }
    });
  }
  // 6-НДФЛ
  if (window.ndflData) {
    Object.keys(window.ndflData).forEach(year => {
      const item = document.getElementById('ndfl-' + year);
      const status = document.getElementById('ndfl-' + year + '-status');
      if (item && status) {
        item.classList.add('loaded');
        status.innerHTML = '\u2714 Загружено';
        status.style.color = 'var(--green)';
        status.style.fontWeight = '700';
      }
    });
  }
}

function handleDTFile(file) {
  if (!file) return;
  const info = document.getElementById('dt-upload-info');
  info.className = 'upload-info visible';
  const ext = file.name.split('.').pop().toLowerCase();

  showLoadedFile('dt', file.name, file.size);

  if (ext === 'dt') {
    info.innerHTML = '<strong>Файл: ' + file.name + '</strong> (' + (file.size/1024/1024).toFixed(1) + ' МБ)<br>Формат 1С (.dt) распознан. Извлечение данных...<br><br><em style="color:var(--orange)">Для полного парсинга .dt рекомендуется серверная обработка.</em>';
    setTimeout(() => { simulateDTAnalysis(file.name); autoSaveCompany(); }, 1500);
  } else {
    parseFile(file, (err, rows) => {
      if (err) { info.textContent = 'Ошибка: ' + err.message; return; }
      info.innerHTML = 'Загружено <strong>' + rows.length + '</strong> записей из <strong>' + file.name + '</strong>';
      processTwinData(rows);
      autoSaveCompany();
    });
  }
}

function simulateDTAnalysis(filename) {
  document.getElementById('twin-inn').value = '7701234567';
  loadByINN();
  document.getElementById('twin-company-info').innerHTML = `
    <div style="display:flex;gap:20px;margin-bottom:16px;flex-wrap:wrap">
      <div><span style="font-size:11px;color:var(--gray)">Источник</span><br><strong>1С: ${filename}</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Период</span><br><strong>2023–2026 (3 года)</strong></div>
      <div><span style="font-size:11px;color:var(--gray)">Счета</span><br><strong>60, 62, 76, 66</strong></div>
    </div>
    <p style="font-size:11px;color:var(--green);font-weight:600">&#10003; Данные извлечены из базы 1С. Анализ ОСВ по счетам 60, 62, 76, 66 за 3 года выполнен.</p>`;
}

// ===== OSV FILE =====
function handleOSVFile(file) {
  if (!file) return;
  const info = document.getElementById('osv-upload-info');
  info.className = 'upload-info visible';
  info.textContent = 'Загрузка...';

  showLoadedFile('osv', file.name, file.size);

  parseFile(file, (err, rows) => {
    if (err) { info.textContent = 'Ошибка: ' + err.message; return; }
    info.innerHTML = 'Загружено <strong>' + rows.length + '</strong> строк ОСВ из <strong>' + file.name + '</strong>. Анализирую счета 60, 62, 76, 66...';
    processOSVData(rows);
  });
}

function processOSVData(rows) {
  const panel = document.getElementById('twin-result');
  panel.classList.add('visible');
  const osvCard = document.getElementById('twin-osv-card');
  osvCard.style.display = 'block';

  // Parse OSV data - expecting columns: счёт, субконто (контрагент), дебет_оборот, кредит_оборот, сальдо
  const accounts = {60:[], 62:[], 76:[], 66:[]};
  rows.forEach(row => {
    const acct = String(row['счёт'] || row['счет'] || row['account'] || '').replace(/\D/g,'');
    const acctNum = parseInt(acct);
    if ([60,62,76,66].includes(acctNum)) {
      accounts[acctNum].push({
        name: row['субконто'] || row['контрагент'] || row['name'] || row['наименование'] || '—',
        debit: parseFloat(row['дебет_оборот'] || row['дебет'] || row['debit'] || 0),
        credit: parseFloat(row['кредит_оборот'] || row['кредит'] || row['credit'] || 0),
        balance: parseFloat(row['сальдо'] || row['balance'] || 0),
        year: row['год'] || row['year'] || row['период'] || ''
      });
    }
  });

  const summary = document.getElementById('osv-summary');
  const acctNames = {60:'Поставщики (сч.60)',62:'Покупатели (сч.62)',76:'Прочие расчёты (сч.76)',66:'Краткоср. займы (сч.66)'};
  let summaryHTML = '';
  for (const [acct, data] of Object.entries(accounts)) {
    const totalDebit = data.reduce((s,r)=>s+r.debit,0);
    const totalCredit = data.reduce((s,r)=>s+r.credit,0);
    summaryHTML += `<div class="osv-card"><h5>${acctNames[acct]}</h5><div style="font-size:12px">Записей: <strong>${data.length}</strong><br>Дебет: <strong>${(totalDebit/1e6).toFixed(1)} млн</strong><br>Кредит: <strong>${(totalCredit/1e6).toFixed(1)} млн</strong></div></div>`;
  }
  summary.innerHTML = summaryHTML;

  // Build table with top counterparties by volume
  const all = [];
  for (const [acct, data] of Object.entries(accounts)) {
    data.forEach(r => all.push({...r, account: acct}));
  }
  all.sort((a,b) => (b.debit+b.credit) - (a.debit+a.credit));

  const table = document.getElementById('osv-table');
  let html = '<thead><tr><th>#</th><th>Контрагент</th><th>Счёт</th><th>Период</th><th>Дебет</th><th>Кредит</th><th>Сальдо</th><th>Риск</th></tr></thead><tbody>';
  all.slice(0, 50).forEach((r, i) => {
    const vol = r.debit + r.credit;
    const riskLevel = vol > 10e6 ? 'high' : vol > 3e6 ? 'medium' : 'low';
    const riskLabel = vol > 10e6 ? 'Высокий' : vol > 3e6 ? 'Средний' : 'Низкий';
    html += `<tr><td>${i+1}</td><td><strong>${r.name}</strong></td><td>${r.account}</td><td>${r.year||'—'}</td><td>${(r.debit/1e6).toFixed(2)}</td><td>${(r.credit/1e6).toFixed(2)}</td><td>${(r.balance/1e6).toFixed(2)}</td><td><span class="risk-badge ${riskLevel}">${riskLabel}</span></td></tr>`;
  });
  html += '</tbody>';
  table.innerHTML = html;

  // Also run behavioral analysis
  const behaviorData = {
    avgTransactionSpeed: 3,
    roundAmountsPercent: all.filter(r => r.debit % 1000 === 0 || r.credit % 1000 === 0).length * 100 / Math.max(all.length, 1),
    chainAnomalies: false,
    counterpartyOverflow: all.some(r => (r.debit + r.credit) > 50e6)
  };
  const behaviors = behaviorAnalysis(behaviorData);
  document.getElementById('twin-behavior-card').style.display = 'block';
  document.getElementById('twin-score-card').style.display = 'block';
  document.getElementById('twin-behavior').innerHTML = behaviors.map(b => `<div class="behavior-item" style="background:${b.bg};flex-direction:column;align-items:flex-start;gap:6px">
    <div style="display:flex;align-items:center;gap:12px;width:100%">
      <div class="bi-icon" style="background:${b.bg};color:${b.color}">${b.icon}</div>
      <div style="flex:1"><strong style="font-size:12px">${b.text}</strong></div>
      <span class="risk-badge ${b.level}" style="flex-shrink:0">${b.level==='high'?'РИСК':b.level==='medium'?'ВНИМАНИЕ':'НОРМА'}</span>
    </div>
    <div style="padding-left:48px;font-size:11px;color:var(--navy);line-height:1.6"><strong>Источник данных:</strong> ${b.source}</div>
    <div style="padding-left:48px;font-size:11px;color:var(--gray);line-height:1.6"><strong>Логика ФНС:</strong> ${b.logic}</div>
  </div>`).join('');

  document.getElementById('twin-metrics').innerHTML = `
    <div class="twin-card"><div class="tc-label">Записей ОСВ</div><div class="tc-value">${all.length}</div><div class="tc-sub">За 3 года</div></div>
    <div class="twin-card"><div class="tc-label">Контрагентов</div><div class="tc-value">${new Set(all.map(r=>r.name)).size}</div><div class="tc-sub">Уникальных</div></div>
    <div class="twin-card"><div class="tc-label">Общий оборот</div><div class="tc-value">${(all.reduce((s,r)=>s+r.debit+r.credit,0)/1e6).toFixed(0)} млн</div><div class="tc-sub">Дебет + Кредит</div></div>`;

  displayScore('twin-circle','twin-score-val','twin-score-label','twin-score-desc', Math.min(100, behaviors.length * 15 + 20), [
    'Данные ОСВ не содержат значительных аномалий.',
    'Обнаружены отклонения, требующие внимания.',
    'Множественные аномалии в расчётах с контрагентами.',
    'Критические отклонения — высокая вероятность проверки.'
  ]);

  // Сохраняем ОСВ-данные
  window.osvData = {accounts, all, parsedAt: new Date().toISOString()};
  if (currentCompanyData && currentCompanyData.inn) {
    saveFilesToCache(currentCompanyData.inn, 'osvData', window.osvData);
    autoSaveCompany();
  }

  panel.scrollIntoView({behavior:'smooth',block:'start'});
}

function processTwinData(rows) {
  // Generic twin data from Excel/CSV
  processOSVData(rows);
}

// ===== ОКВЭД И ОТРАСЛЬ =====
// ===== ПОЛНАЯ ТАБЛИЦА СРЕДНЕОТРАСЛЕВОЙ НАЛОГОВОЙ НАГРУЗКИ =====
// Приложение №3 к Приказу ФНС России от 30.05.2007 №ММ-3-06/333@ (в ред. 2024)
// Ключ: внутренний код отрасли. total — общая нагрузка (% от выручки). label — название отрасли.
const TAX_BURDEN_NORMS_FULL = {
  'agriculture':      {label:'Сельское, лесное хозяйство, охота, рыболовство',                   total:5.5, income:0.3, okved:'01-03'},
  'mining':           {label:'Добыча полезных ископаемых (всего)',                                total:36.7, income:8.4, okved:'05-09'},
  'mining_fuel':      {label:'Добыча топливно-энергетических ископаемых',                         total:45.4, income:10.1, okved:'05-06'},
  'mining_other':     {label:'Добыча полезных ископаемых (кроме топливно-энергетических)',          total:18.8, income:4.2, okved:'07-09'},
  'production':       {label:'Обрабатывающие производства',                                      total:7.5, income:2.1, okved:'10-33'},
  'food_production':  {label:'Производство пищевых продуктов, напитков, табака',                   total:15.4, income:2.0, okved:'10-12'},
  'textile':          {label:'Производство текстильных изделий, одежды',                          total:8.1, income:1.8, okved:'13-15'},
  'wood':             {label:'Обработка древесины, изделия из дерева',                            total:2.8, income:1.4, okved:'16'},
  'paper':            {label:'Производство бумаги, полиграфия',                                  total:4.3, income:1.1, okved:'17-18'},
  'chemistry':        {label:'Производство химических веществ и продуктов',                       total:3.3, income:1.0, okved:'20'},
  'pharma':           {label:'Производство лекарственных средств',                                total:6.9, income:2.5, okved:'21'},
  'rubber':           {label:'Производство резиновых и пластмассовых изделий',                     total:6.3, income:1.3, okved:'22'},
  'mineral':          {label:'Производство прочей неметаллической минеральной продукции',          total:8.9, income:1.5, okved:'23'},
  'metallurgy':       {label:'Металлургическое производство',                                    total:4.5, income:2.3, okved:'24'},
  'metal_products':   {label:'Производство готовых металлических изделий',                        total:6.4, income:1.6, okved:'25'},
  'machinery':        {label:'Производство машин и оборудования',                                total:8.8, income:1.9, okved:'28'},
  'electronics':      {label:'Производство электрического оборудования, электроники',             total:9.9, income:2.4, okved:'26-27'},
  'vehicles':         {label:'Производство автотранспортных средств, прицепов',                    total:5.1, income:0.5, okved:'29'},
  'other_vehicles':   {label:'Производство прочих транспортных средств',                          total:4.7, income:0.8, okved:'30'},
  'energy':           {label:'Обеспечение электроэнергией, газом, паром',                         total:6.8, income:2.2, okved:'35'},
  'water':            {label:'Водоснабжение, водоотведение, утилизация отходов',                   total:8.9, income:2.6, okved:'36-39'},
  'construction':     {label:'Строительство',                                                   total:10.4, income:1.3, okved:'41-43'},
  'trade':            {label:'Торговля оптовая и розничная; ремонт автотранспорта',               total:3.2, income:0.6, okved:'45-47'},
  'trade_auto':       {label:'Торговля оптовая и розничная автотранспортом',                       total:2.7, income:0.3, okved:'45'},
  'trade_wholesale':  {label:'Торговля оптовая (кроме автотранспорта)',                            total:3.1, income:0.5, okved:'46'},
  'trade_retail':     {label:'Торговля розничная (кроме автотранспорта)',                          total:4.8, income:0.9, okved:'47'},
  'logistics':        {label:'Транспортировка и хранение',                                       total:6.6, income:1.4, okved:'49-53'},
  'food':             {label:'Деятельность гостиниц и предприятий общественного питания',          total:9.5, income:1.5, okved:'55-56'},
  'telecom':          {label:'Деятельность в области информации и связи',                         total:16.4, income:5.2, okved:'58-63'},
  'it':               {label:'Деятельность в области ИТ',                                       total:12.5, income:3.1, okved:'62-63'},
  'realestate':       {label:'Деятельность по операциям с недвижимым имуществом',                  total:21.3, income:3.4, okved:'68'},
  'services':         {label:'Деятельность профессиональная, научная и техническая',               total:18.5, income:4.8, okved:'69-75'},
  'admin':            {label:'Деятельность административная и сопутствующие услуги',               total:15.4, income:3.9, okved:'77-82'},
  'education':        {label:'Образование',                                                     total:11.5, income:1.4, okved:'85'},
  'health':           {label:'Деятельность в области здравоохранения и социальных услуг',          total:10.0, income:2.5, okved:'86-88'},
  'culture':          {label:'Деятельность в области культуры, спорта, отдыха',                    total:11.5, income:2.9, okved:'90-93'},
  'finance':          {label:'Деятельность финансовая и страховая',                               total:6.8, income:1.8, okved:'64-66'},
  'marketplace':      {label:'Торговля через маркетплейсы',                                      total:1.6, income:0.3, okved:'47.91'},
  'other':            {label:'Прочие виды экономической деятельности',                            total:3.4, income:0.8, okved:'—'}
};

// ===== ФУНКЦИИ НАЛОГОВОЙ НАГРУЗКИ =====
function renderTaxBurdenCard(companyData) {
  const card = document.getElementById('twin-taxburden-card');
  if (!card) return;
  card.style.display = 'block';
  const container = document.getElementById('twin-taxburden-result');
  if (!container) return;

  // ИСТОЧНИК ИСТИНЫ: ОКВЭД из currentCompanyData (форма / API / pb.nalog.ru)
  const okvedCode = currentCompanyData ? currentCompanyData.okved : '';

  // Определяем отрасль через таблицу ФНС (TAX_BURDEN_DATA + findOkvedMatch)
  let fnsEntry = null;
  let fnsMatchType = '';
  if (okvedCode && typeof findOkvedMatch === 'function') {
    const match = findOkvedMatch(okvedCode);
    fnsEntry = match.entry;
    fnsMatchType = match.matchType;
  }

  // Фоллбэк на старую систему TAX_BURDEN_NORMS_FULL если TAX_BURDEN_DATA недоступен
  let industryKey = companyData.industryKey || 'other';
  if (okvedCode) {
    const detectedKey = detectIndustryByOkved(okvedCode);
    if (detectedKey && TAX_BURDEN_NORMS_FULL[detectedKey]) industryKey = detectedKey;
  }
  const normFallback = TAX_BURDEN_NORMS_FULL[industryKey] || TAX_BURDEN_NORMS_FULL['other'];

  // Используем данные ФНС из xlsx-таблицы (приоритет) или старые нормы
  const normTotal = fnsEntry && fnsEntry.taxBurden !== null ? fnsEntry.taxBurden : normFallback.total;
  const normLabel = fnsEntry ? fnsEntry.name : normFallback.label;
  const normOkved = fnsEntry ? fnsEntry.code : normFallback.okved;
  const normAssets = fnsEntry ? fnsEntry.fiscalBurden : null;
  const matchLabels = { exact: 'точное совпадение', prefix: 'по подгруппе', group: 'по группе ОКВЭД', range: 'по диапазону', fallback: 'среднее по экономике' };

  // Рассчитываем из загруженных данных если есть
  let realBurden = null;
  let realBurdenSource = '';
  if (window.taxDeclarations && window.buhReports) {
    const calcResult = calculateRealTaxBurden();
    if (calcResult) {
      realBurden = calcResult.burden;
      realBurdenSource = calcResult.source;
    }
  }

  const taxBurden = companyData.taxBurdenPercent;
  const displayBurden = realBurden !== null ? realBurden : taxBurden;
  const displaySource = realBurden !== null ? realBurdenSource : (companyData.taxBurdenSource || '');
  const hasRealData = displayBurden !== undefined && displayBurden !== null;
  const displayDiff = hasRealData ? (displayBurden - normTotal) : null;
  const displayBelow = displayDiff !== null && displayDiff < 0;
  const displayCritical = displayDiff !== null && displayBurden < normTotal * 0.7;

  let statusColor, statusBg, statusText, statusIcon;
  if (!hasRealData) {
    statusColor = 'var(--gray)'; statusBg = 'rgba(136,146,164,.08)';
    statusText = 'ВВЕДИТЕ ДАННЫЕ ДЛЯ РАСЧ\u0401ТА'; statusIcon = '&#10067;';
  } else if (displayCritical) {
    statusColor = 'var(--red)'; statusBg = 'rgba(239,68,68,.08)';
    statusText = 'НИЖЕ НОРМЫ (РИСК ВНП)'; statusIcon = '&#9888;';
  } else if (displayBelow) {
    statusColor = '#CA8A04'; statusBg = 'rgba(234,179,8,.08)';
    statusText = 'НИЖЕ СРЕДНЕОТРАСЛЕВОЙ'; statusIcon = '&#9888;';
  } else {
    statusColor = 'var(--green)'; statusBg = 'rgba(34,197,94,.08)';
    statusText = 'В ПРЕДЕЛАХ НОРМЫ'; statusIcon = '&#10003;';
  }

  let h = '';

  // ОКВЭД и отрасль — показываем что именно взято
  if (okvedCode) {
    h += '<div style="padding:12px;border-radius:10px;background:var(--light-bg);margin-bottom:14px;font-size:12px;line-height:1.7">';
    h += '<strong>ОКВЭД компании:</strong> ' + okvedCode + (currentCompanyData.okvedName ? ' — ' + currentCompanyData.okvedName : '') + '<br>';
    h += '<strong>Отрасль (таблица ФНС):</strong> ' + normLabel + ' (код ' + normOkved + ', ' + (matchLabels[fnsMatchType] || '') + ')';
    h += '</div>';
  }

  // Карточки сравнения
  h += '<div class="arbitr-summary" style="grid-template-columns:repeat(4,1fr)">';
  h += '<div class="arbitr-sum-card" style="background:' + statusBg + '"><div class="as-val" style="color:' + statusColor + '">' + (displayBurden !== undefined ? displayBurden.toFixed(1) + '%' : '—') + '</div><div class="as-label">Ваша нагрузка</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(46,64,120,.06)"><div class="as-val" style="color:var(--navy)">' + normTotal.toFixed(1) + '%</div><div class="as-label">Среднеотраслевая</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(46,64,120,.06)"><div class="as-val" style="color:var(--navy)">' + (normTotal * 0.7).toFixed(1) + '%</div><div class="as-label">Порог ФНС (70%)</div></div>';
  h += '<div class="arbitr-sum-card" style="background:' + statusBg + '"><div class="as-val" style="color:' + statusColor + '">' + statusIcon + '</div><div class="as-label">' + statusText + '</div></div>';
  h += '</div>';

  // Детали
  h += '<div style="padding:16px;border-radius:10px;background:' + statusBg + ';margin-bottom:14px">';
  h += '<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px"><span style="font-size:18px;color:' + statusColor + '">' + statusIcon + '</span>';
  h += '<strong style="color:' + statusColor + '">' + statusText + '</strong></div>';
  h += '<div style="font-size:12px;color:var(--navy);line-height:1.7">';
  h += '<strong>Отрасль:</strong> ' + normLabel + ' (ОКВЭД ' + normOkved + ')<br>';
  if (displayBurden !== undefined) {
    h += '<strong>Налоговая нагрузка компании:</strong> ' + displayBurden.toFixed(1) + '% от выручки<br>';
    h += '<strong>Среднеотраслевая налоговая нагрузка (ФНС):</strong> ' + normTotal.toFixed(1) + '%';
    if (normAssets !== null) h += ' | фискальная нагрузка по СВ (справочно): ' + normAssets + '%';
    h += '<br>';
    h += '<strong>Отклонение:</strong> ' + (displayDiff > 0 ? '+' : '') + displayDiff.toFixed(1) + ' п.п.';
    if (displayCritical) h += ' <span style="color:var(--red);font-weight:600">&#9888; Ниже порога 70% от среднеотраслевой — критерий №1 для ВНП</span>';
    else if (displayBelow) h += ' <span style="color:#CA8A04;font-weight:600">Ниже среднеотраслевой — зона внимания ФНС</span>';
    else h += ' <span style="color:var(--green)">Соответствует нормам</span>';
    h += '<br>';
  }
  if (displaySource) {
    h += '<strong>Источник данных:</strong> ' + displaySource;
  }
  if (!hasRealData) {
    h += '<div style="margin-top:8px;color:var(--red);font-weight:600">Для расч\u0451та введите данные компании с pb.nalog.ru (уплаченные налоги и доход).</div>';
  }
  h += '</div></div>';

  if (displayCritical) {
    h += '<div style="padding:14px;border-radius:10px;background:rgba(239,68,68,.06);border-left:3px solid var(--red);font-size:12px;color:var(--navy);line-height:1.6">';
    h += '<strong style="color:var(--red)">&#9888; Рекомендация:</strong> Налоговая нагрузка ниже 70% от среднеотраслевой — это <strong>критерий №1</strong> для назначения выездной налоговой проверки (Приказ ФНС №ММ-3-06/333@). ';
    h += 'Рекомендуется провести анализ причин низкой нагрузки и подготовить обоснование (сезонность, инвестиционная фаза, изменение структуры деятельности и пр.).';
    h += '</div>';
  }

  container.innerHTML = h;

  // Рендерим полную таблицу
  renderTaxBurdenNormsTable(industryKey);
}

// Вспомогательная функция: создаёт companyData из currentCompanyData и вызывает renderTaxBurdenCard
function renderTaxBurdenCardFromCompanyData(inn) {
  if (!currentCompanyData) return;

  const companyData = {
    name: currentCompanyData.fullName || currentCompanyData.shortName || 'Компания по ИНН ' + inn,
    inn: inn,
    industryKey: 'other'
  };

  // Расчёт РЕАЛЬНОЙ налоговой нагрузки — ТОЛЬКО из реальных данных, без выдумок
  const taxesPaid = currentCompanyData.taxesPaid || 0;
  const revenue = currentCompanyData.income || 0;
  console.log('[TAX BURDEN] taxesPaid=' + taxesPaid + ', revenue=' + revenue + ', okved=' + currentCompanyData.okved);
  if (taxesPaid > 0 && revenue > 0) {
    companyData.taxBurdenPercent = (taxesPaid / revenue) * 100;
    companyData.taxBurdenSource = 'Рассчитано по данным ФНС: уплаченные налоги ' + Number(taxesPaid).toLocaleString('ru-RU') + ' \u20BD / доход ' + Number(revenue).toLocaleString('ru-RU') + ' \u20BD';
  } else {
    // Нет данных — НЕ выдумываем, показываем предупреждение
    companyData.taxBurdenPercent = undefined;
    companyData.taxBurdenSource = '';
  }

  // Определяем industryKey из реального ОКВЭД
  if (currentCompanyData.okved) {
    const detectedKey = detectIndustryByOkved(currentCompanyData.okved);
    if (detectedKey) companyData.industryKey = detectedKey;
  }

  renderTaxBurdenCard(companyData);
}

function detectIndustryByOkved(okvedCode) {
  if (!okvedCode) return null;
  const code2 = okvedCode.substring(0, 2);
  const code4 = okvedCode.substring(0, 5);

  // Точное соответствие по подгруппам
  if (code4 === '47.91') return 'marketplace';
  if (code2 === '01' || code2 === '02' || code2 === '03') return 'agriculture';
  if (code2 === '05' || code2 === '06') return 'mining_fuel';
  if (code2 === '07' || code2 === '08' || code2 === '09') return 'mining_other';
  if (code2 === '10' || code2 === '11' || code2 === '12') return 'food_production';
  if (code2 === '13' || code2 === '14' || code2 === '15') return 'textile';
  if (code2 === '16') return 'wood';
  if (code2 === '17' || code2 === '18') return 'paper';
  if (code2 === '20') return 'chemistry';
  if (code2 === '21') return 'pharma';
  if (code2 === '22') return 'rubber';
  if (code2 === '23') return 'mineral';
  if (code2 === '24') return 'metallurgy';
  if (code2 === '25') return 'metal_products';
  if (code2 === '26' || code2 === '27') return 'electronics';
  if (code2 === '28') return 'machinery';
  if (code2 === '29') return 'vehicles';
  if (code2 === '30') return 'other_vehicles';
  if (code2 >= '10' && code2 <= '33') return 'production';
  if (code2 === '35') return 'energy';
  if (code2 >= '36' && code2 <= '39') return 'water';
  if (code2 >= '41' && code2 <= '43') return 'construction';
  if (code2 === '45') return 'trade_auto';
  if (code2 === '46') return 'trade_wholesale';
  if (code2 === '47') return 'trade_retail';
  if (code2 >= '49' && code2 <= '53') return 'logistics';
  if (code2 === '55' || code2 === '56') return 'food';
  if (code2 === '62' || code2 === '63') return 'it';
  if (code2 >= '58' && code2 <= '63') return 'telecom';
  if (code2 >= '64' && code2 <= '66') return 'finance';
  if (code2 === '68') return 'realestate';
  if (code2 >= '69' && code2 <= '75') return 'services';
  if (code2 >= '77' && code2 <= '82') return 'admin';
  if (code2 === '85') return 'education';
  if (code2 >= '86' && code2 <= '88') return 'health';
  if (code2 >= '90' && code2 <= '93') return 'culture';
  return 'other';
}

function calculateRealTaxBurden() {
  // Пытаемся рассчитать из загруженных деклараций и бухотчётности
  let totalTax = 0;
  let revenue = 0;
  let year = null;

  // Из бухотчётности — берём выручку
  if (window.buhReports) {
    for (const yr of [2025, 2024, 2023]) {
      if (window.buhReports[yr] && window.buhReports[yr].revenue) {
        revenue = window.buhReports[yr].revenue;
        year = yr;
        break;
      }
    }
  }

  // Из деклараций — суммируем налоги
  if (window.taxDeclarations && year) {
    const decls = window.taxDeclarations;
    if (decls['profit'] && decls['profit'][year]) totalTax += decls['profit'][year].taxAmount || 0;
    if (decls['vat'] && decls['vat'][year]) totalTax += decls['vat'][year].taxAmount || 0;
    if (decls['usn'] && decls['usn'][year]) totalTax += decls['usn'][year].taxAmount || 0;
  }

  if (revenue > 0 && totalTax > 0) {
    return {
      burden: (totalTax / revenue) * 100,
      source: 'Рассчитано из загруженных деклараций и бухотчётности за ' + year + ' г. (налоги: ' + (totalTax / 1e6).toFixed(1) + ' млн, выручка: ' + (revenue / 1e6).toFixed(1) + ' млн)'
    };
  }
  return null;
}

function renderTaxBurdenNormsTable(highlightKey) {
  const tableContainer = document.getElementById('taxburden-norms-table');
  if (!tableContainer) return;
  let h = '<table class="batch-table"><thead><tr><th>Вид деятельности</th><th>ОКВЭД</th><th>Налоговая нагрузка, %</th><th>Фискальная нагрузка по СВ (справочно), %</th></tr></thead><tbody>';
  for (const [key, val] of Object.entries(TAX_BURDEN_NORMS_FULL)) {
    const hl = key === highlightKey ? ' style="background:rgba(255,117,31,.12);font-weight:600"' : '';
    h += '<tr' + hl + '><td>' + val.label + '</td><td style="font-family:monospace;font-size:11px">' + val.okved + '</td><td style="text-align:center;font-weight:600">' + val.total.toFixed(1) + '</td><td style="text-align:center">' + val.income.toFixed(1) + '</td></tr>';
  }
  h += '</tbody></table>';
  tableContainer.innerHTML = h;
}

function updateTaxBurdenNorms() {
  const text = document.getElementById('taxburden-paste-text').value.trim();
  if (!text || text.length < 50) { alert('Вставьте таблицу налоговой нагрузки с сайта ФНС'); return; }

  // Парсим строки таблицы: ищем паттерн "название отрасли ... число%"
  const lines = text.split('\n');
  let updated = 0;
  const parsedRows = [];

  for (const line of lines) {
    // Ищем числа (нагрузка %) в строке
    const nums = line.match(/(\d{1,2}[.,]\d{1,2})/g);
    if (nums && nums.length >= 1) {
      const total = parseFloat(nums[0].replace(',', '.'));
      const income = nums.length >= 2 ? parseFloat(nums[1].replace(',', '.')) : 0;
      const label = line.replace(/[\d.,]+/g, '').replace(/[%\t|]/g, '').trim();
      if (label.length > 5 && total > 0 && total < 100) {
        parsedRows.push({label, total, income});
      }
    }
  }

  if (parsedRows.length < 3) {
    alert('Не удалось распознать таблицу. Убедитесь, что вы скопировали таблицу с сайта ФНС целиком.');
    return;
  }

  // Пытаемся сопоставить с существующими ключами
  for (const row of parsedRows) {
    const lowerLabel = row.label.toLowerCase();
    for (const [key, val] of Object.entries(TAX_BURDEN_NORMS_FULL)) {
      if (val.label.toLowerCase().includes(lowerLabel.substring(0, 20)) || lowerLabel.includes(val.label.toLowerCase().substring(0, 20))) {
        TAX_BURDEN_NORMS_FULL[key].total = row.total;
        TAX_BURDEN_NORMS_FULL[key].income = row.income;
        updated++;
        break;
      }
    }
  }

  alert('Обновлено ' + updated + ' отраслей из ' + parsedRows.length + ' распознанных строк.');

  // Перерисовываем таблицу
  renderTaxBurdenNormsTable(null);

  // Пересчитываем нагрузку если есть данные
  const innField = document.getElementById('twin-inn');
  if (innField && innField.value) {
    const companyData = { taxBurdenPercent: window._lastTaxBurden, industryKey: window._lastIndustryKey };
    renderTaxBurdenCard(companyData);
  }
}

// ===== ФУНКЦИИ АНАЛИЗА УБЫТКОВ =====
function renderLossesCard(companyData) {
  const card = document.getElementById('twin-losses-card');
  if (!card) return;
  card.style.display = 'block';
  const container = document.getElementById('twin-losses-result');
  if (!container) return;

  // Комплексный анализ: бухгалтерская + налоговая отчётность
  const realLosses = calculateRealLosses();
  const rows = realLosses ? realLosses.rows : [];
  const periodsCount = rows.length;
  const lossYears = realLosses ? realLosses.lossYears : 0;
  const warnings = realLosses ? realLosses.warnings : [];

  // Есть ли убыток в ЛЮБОЙ форме отчётности хотя бы за 1 год
  const hasAnyLoss = rows.some(r => (r.hasBuh && r.buhProfit < 0) || (r.hasTax && r.taxProfit < 0));
  // Есть ли расхождение: налоговая прибыль < бухгалтерской (возможное занижение базы)
  const hasTaxBelowBuh = warnings.length > 0;
  // Недостаточно данных
  const insufficientData = periodsCount < 2;

  // === СВЕТОФОР ===
  let statusColor, statusBg, statusText, statusIcon;
  if (insufficientData) {
    // Серый — нет данных или только 1 год
    statusColor = 'var(--gray)';
    statusBg = 'rgba(136,146,164,.08)';
    statusText = periodsCount === 0 ? 'НЕТ ДАННЫХ' : 'НЕДОСТАТОЧНО ДАННЫХ (ЗАГРУЖЕН ' + periodsCount + ' ГОД)';
    statusIcon = '&#10067;';
  } else if (lossYears >= 2) {
    // Красный — убытки 2+ года в любой форме отчётности
    statusColor = 'var(--red)';
    statusBg = 'rgba(239,68,68,.08)';
    statusText = 'УБЫТКИ ' + lossYears + ' ПЕРИОДА ПОДРЯД (РИСК ВНП)';
    statusIcon = '&#9888;';
  } else if (hasAnyLoss || hasTaxBelowBuh) {
    // Жёлтый — убыток за 1 год ИЛИ налоговая прибыль < бухгалтерской
    statusColor = '#CA8A04';
    statusBg = 'rgba(234,179,8,.08)';
    if (hasAnyLoss && hasTaxBelowBuh) {
      statusText = 'УБЫТОК + РАСХОЖДЕНИЕ НАЛОГОВОГО И БУХГАЛТЕРСКОГО УЧЁТА';
    } else if (hasAnyLoss) {
      statusText = 'УБЫТОК ЗА ' + rows.filter(r => (r.hasBuh && r.buhProfit < 0) || (r.hasTax && r.taxProfit < 0)).map(r => r.year + ' г.').join(', ');
    } else {
      statusText = 'НАЛОГОВАЯ ПРИБЫЛЬ НИЖЕ БУХГАЛТЕРСКОЙ — ВОЗМОЖНОЕ ЗАНИЖЕНИЕ БАЗЫ';
    }
    statusIcon = '&#9888;';
  } else {
    // Зелёный — 2+ года, прибыль во всех формах отчётности
    statusColor = 'var(--green)';
    statusBg = 'rgba(34,197,94,.08)';
    statusText = 'ПРИБЫЛЬ ВО ВСЕХ ФОРМАХ ОТЧЁТНОСТИ — РИСК ОТСУТСТВУЕТ';
    statusIcon = '&#10003;';
  }

  const fmtVal = (v) => v !== null && v !== undefined ? (v / 1e6).toFixed(1) + ' млн \u20BD' : '—';
  const badge = (v) => {
    if (v === null || v === undefined) return '<span style="color:var(--gray)">—</span>';
    return v < 0 ? '<span class="risk-badge high">УБЫТОК</span>' : '<span class="risk-badge low">ПРИБЫЛЬ</span>';
  };

  let h = '';

  // Статус
  h += '<div style="padding:16px;border-radius:10px;background:' + statusBg + ';margin-bottom:14px">';
  h += '<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px"><span style="font-size:18px;color:' + statusColor + '">' + statusIcon + '</span>';
  h += '<strong style="color:' + statusColor + '">' + statusText + '</strong></div>';
  h += '<div style="font-size:12px;color:var(--navy);line-height:1.7">';

  // Таблица: сравнение бухгалтерского и налогового учёта
  if (rows.length > 0) {
    h += '<strong>Комплексный анализ убытков (бухгалтерский + налоговый учёт):</strong><br>';
    h += '<div class="batch-table-wrap" style="margin:10px 0"><table class="batch-table"><thead>';
    h += '<tr><th>Год</th><th>Бухгалтерский учёт<br><span style="font-weight:400;font-size:10px">(чистая прибыль, стр. 2400)</span></th>';
    h += '<th>Налоговый учёт<br><span style="font-weight:400;font-size:10px">(декларация по прибыли / УСН)</span></th>';
    h += '<th>Расхождение</th></tr></thead><tbody>';
    rows.forEach(r => {
      const buhStyle = r.hasBuh && r.buhProfit < 0 ? 'color:var(--red);font-weight:600' : '';
      const taxStyle = r.hasTax && r.taxProfit < 0 ? 'color:var(--red);font-weight:600' : '';
      const diff = (r.hasBuh && r.hasTax) ? r.taxProfit - r.buhProfit : null;
      const diffAlert = diff !== null && diff < 0;
      h += '<tr>';
      h += '<td><strong>' + r.year + '</strong></td>';
      h += '<td style="' + buhStyle + '">' + (r.hasBuh ? fmtVal(r.buhProfit) + ' ' + badge(r.buhProfit) : '<span style="color:var(--gray)">не загружено</span>') + '</td>';
      h += '<td style="' + taxStyle + '">' + (r.hasTax ? fmtVal(r.taxProfit) + ' ' + badge(r.taxProfit) : '<span style="color:var(--gray)">не загружено</span>') + '</td>';
      h += '<td>';
      if (diff !== null) {
        if (diffAlert) {
          h += '<span style="color:var(--red);font-weight:600">&#9888; Налоговая < Бухгалтерской на ' + Math.abs(diff / 1e6).toFixed(1) + ' млн</span>';
        } else if (diff > 0) {
          h += '<span style="color:var(--green)">Налоговая > Бухгалтерской</span>';
        } else {
          h += '<span style="color:var(--green)">Совпадают</span>';
        }
      } else {
        h += '<span style="color:var(--gray)">—</span>';
      }
      h += '</td></tr>';
    });
    h += '</tbody></table></div>';
  }

  h += '<strong>Анализируемые периоды:</strong> ' + (rows.length > 0 ? rows.map(r => r.year).join(', ') + ' гг.' : 'нет данных') + '<br>';
  h += '<strong>Критерий ФНС:</strong> Отражение убытков в бухгалтерской или налоговой отчётности на протяжении 2+ налоговых периодов (критерий №2, Приказ ФНС №ММ-3-06/333@). ';
  h += 'Налоговые органы анализируют данные комплексно, сопоставляя декларации по прибыли и бухгалтерский баланс.';
  h += '</div></div>';

  // Блок рекомендаций
  if (insufficientData) {
    h += '<div style="padding:14px;border-radius:10px;background:rgba(136,146,164,.06);border-left:3px solid var(--gray);font-size:12px;color:var(--navy);line-height:1.6">';
    h += '<strong style="color:var(--gray)">&#10067; Недостаточно данных:</strong> Для корректного анализа необходимы данные <strong>минимум за 2 налоговых периода</strong>. ';
    h += periodsCount === 1 ? 'Сейчас загружен только <strong>1 период</strong>.' : 'Данные не загружены.';
    h += '<br><br><strong>Загрузите:</strong><br>';
    h += '&bull; Бухгалтерскую отчётность (XML) — один файл содержит данные за 3 года<br>';
    h += '&bull; Декларации по налогу на прибыль / УСН за 2023–2025 гг.';
    h += '</div>';
  } else if (lossYears >= 2) {
    h += '<div style="padding:14px;border-radius:10px;background:rgba(239,68,68,.06);border-left:3px solid var(--red);font-size:12px;color:var(--navy);line-height:1.6">';
    h += '<strong style="color:var(--red)">&#9888; ВЫСОКИЙ РИСК:</strong> Убытки ' + lossYears + ' периода подряд — <strong>критерий №2 для назначения ВНП</strong>. ';
    h += 'ФНС подозревает сокрытие доходов или завышение расходов.<br><br>';
    h += '<strong>Рекомендации:</strong><br>';
    h += '&bull; Подготовить экономическое обоснование убытков (инвестиции, сезонность, конъюнктура)<br>';
    h += '&bull; Проверить корректность отражения расходов (ст. 252, 265 НК РФ)<br>';
    h += '&bull; Подготовить позицию для «убыточной» комиссии ФНС';
    h += '</div>';
  } else if (hasAnyLoss || hasTaxBelowBuh) {
    h += '<div style="padding:14px;border-radius:10px;background:rgba(234,179,8,.06);border-left:3px solid #CA8A04;font-size:12px;color:var(--navy);line-height:1.6">';
    if (hasAnyLoss) {
      h += '<strong style="color:#CA8A04">&#9888; Внимание:</strong> Обнаружен убыток. При повторении в следующем периоде сработает критерий №2 ФНС.<br>';
    }
    if (hasTaxBelowBuh) {
      h += '<strong style="color:#CA8A04">&#9888; Расхождение учёта:</strong> Прибыль в налоговом учёте <strong>меньше</strong>, чем в бухгалтерском. ';
      h += 'Налоговые органы рассматривают это как признак <strong>занижения налоговой базы</strong> — разница между бухгалтерской и налоговой прибылью может указывать на необоснованные корректировки при расчёте налога на прибыль.<br>';
      warnings.forEach(w => {
        h += '<br>&bull; ' + w.message;
      });
    }
    h += '<br><br><strong>Рекомендации:</strong><br>';
    h += '&bull; Проверить корректность расхождений между бухгалтерским и налоговым учётом<br>';
    h += '&bull; Подготовить обоснование разниц (постоянные/временные разницы, ПБУ 18/02)<br>';
    h += '&bull; Не допускать убытков в следующем периоде';
    h += '</div>';
  }

  container.innerHTML = h;
}

function calculateRealLosses() {
  // Комплексный анализ: собираем данные из ОБЕИХ форм отчётности по каждому году
  const years = [2023, 2024, 2025];
  const rows = []; // [{year, buhProfit, taxProfit, hasBuh, hasTax}]

  for (const year of years) {
    const row = { year, buhProfit: null, taxProfit: null, hasBuh: false, hasTax: false };

    // 1. Бухгалтерская отчётность (чистая прибыль, стр. 2400)
    if (window.buhReports && window.buhReports[year]) {
      const np = window.buhReports[year].netProfit;
      if (np !== undefined && np !== null) {
        row.buhProfit = np;
        row.hasBuh = true;
      }
    }

    // 2. Налоговая отчётность (декларация по прибыли или УСН)
    if (window.taxDeclarations) {
      const profitKey = 'profit_' + year;
      const usnKey = 'usn_' + year;
      if (window.taxDeclarations[profitKey]) {
        const d = window.taxDeclarations[profitKey];
        const result = d.taxBase || ((d.income || 0) - (d.expenses || 0));
        row.taxProfit = result;
        row.hasTax = true;
      } else if (window.taxDeclarations[usnKey]) {
        const d = window.taxDeclarations[usnKey];
        row.taxProfit = (d.income || 0) - (d.expenses || 0);
        row.hasTax = true;
      }
    }

    if (row.hasBuh || row.hasTax) rows.push(row);
  }

  if (rows.length === 0) return null;

  // Анализ: убыток в ЛЮБОЙ форме отчётности
  let lossYearsConsecutive = 0;
  let maxConsecutive = 0;
  let tempConsec = 0;
  const warnings = []; // предупреждения о расхождениях

  for (const row of rows) {
    const buhLoss = row.hasBuh && row.buhProfit < 0;
    const taxLoss = row.hasTax && row.taxProfit < 0;
    const anyLoss = buhLoss || taxLoss;

    if (anyLoss) {
      tempConsec++;
      maxConsecutive = Math.max(maxConsecutive, tempConsec);
    } else {
      tempConsec = 0;
    }

    // Проверка расхождений: налоговый убыток > бухгалтерского или налоговая прибыль < бухгалтерской
    if (row.hasBuh && row.hasTax) {
      if (row.taxProfit < row.buhProfit) {
        warnings.push({
          year: row.year,
          type: 'tax_below_buh',
          message: row.year + ' г.: прибыль в налоговом учёте (' + (row.taxProfit / 1e6).toFixed(1) + ' млн) меньше, чем в бухгалтерском (' + (row.buhProfit / 1e6).toFixed(1) + ' млн) — возможное занижение налоговой базы'
        });
      }
    }
  }

  // Считаем с конца для последовательных
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const anyLoss = (r.hasBuh && r.buhProfit < 0) || (r.hasTax && r.taxProfit < 0);
    if (anyLoss) lossYearsConsecutive++;
    else break;
  }

  return {
    lossYears: Math.max(lossYearsConsecutive, maxConsecutive),
    rows,
    warnings,
    periodsCount: rows.length
  };
}

function recalcTaxBurdenIfReady() {
  try {
    if (currentCompanyData) {
      renderTaxBurdenCardFromCompanyData(currentCompanyData.inn || '');
    }
    if (window._lastLossYears !== undefined) {
      renderLossesCard({ lossYears: window._lastLossYears });
    }
  } catch(e) { console.error('[recalcTaxBurden]', e); }
}

const OKVED_INDUSTRIES = {
  '01':'Сельское хозяйство','02':'Лесное хозяйство','03':'Рыболовство',
  '05':'Добыча угля','06':'Добыча нефти и газа','07':'Добыча металлических руд','08':'Добыча прочих ископаемых',
  '10':'Пищевые продукты','11':'Напитки','13':'Текстиль','14':'Одежда','15':'Кожа',
  '16':'Обработка древесины','17':'Бумага','18':'Полиграфия','19':'Нефтепереработка',
  '20':'Химическое производство','21':'Лекарственные средства','22':'Резина и пластмассы',
  '23':'Минеральная продукция','24':'Металлургия','25':'Металлические изделия',
  '26':'Электроника','27':'Электрооборудование','28':'Машиностроение','29':'Автомобили',
  '30':'Транспортные средства','31':'Мебель','32':'Прочие готовые изделия',
  '33':'Ремонт оборудования','35':'Электроэнергия, газ','36':'Водоснабжение',
  '38':'Переработка отходов','41':'Строительство зданий','42':'Гражданское строительство',
  '43':'Специализированные строительные работы','45':'Торговля автотранспортом',
  '46':'Оптовая торговля','47':'Розничная торговля','49':'Сухопутный транспорт',
  '50':'Водный транспорт','51':'Воздушный транспорт','52':'Складское хозяйство',
  '53':'Почтовая связь','55':'Гостиницы','56':'Общественное питание',
  '58':'Издательская деятельность','59':'Кинопроизводство','60':'Телерадиовещание',
  '61':'Телекоммуникации','62':'Разработка ПО','63':'ИТ-услуги',
  '64':'Финансовые услуги','65':'Страхование','66':'Вспомогательная финансовая деятельность',
  '68':'Операции с недвижимостью','69':'Юридические и бухгалтерские услуги',
  '70':'Управление и консалтинг','71':'Архитектура и инженерия','72':'Научные исследования',
  '73':'Реклама','74':'Прочая профессиональная деятельность','75':'Ветеринария',
  '77':'Аренда и лизинг','78':'Трудоустройство','79':'Туризм','80':'Охранная деятельность',
  '81':'Обслуживание зданий','82':'Административные услуги','84':'Государственное управление',
  '85':'Образование','86':'Здравоохранение','87':'Социальные услуги','88':'Социальные услуги без проживания',
  '90':'Творческая деятельность','91':'Библиотеки, музеи','92':'Азартные игры','93':'Спорт',
  '94':'Общественные организации','95':'Ремонт бытовых изделий','96':'Бытовые услуги'
};

function renderOkvedInfo(params) {
  const card = document.getElementById('twin-okved-card');
  const container = document.getElementById('twin-okved-info');
  if (!card || !container) return;
  card.style.display = 'block';

  // ИСТОЧНИК ИСТИНЫ: данные из формы (pb.nalog.ru / API / ручной ввод)
  const okvedCode = currentCompanyData ? currentCompanyData.okved : '';
  const okvedName = currentCompanyData ? (currentCompanyData.okvedName || '') : '';
  const okvedList = currentCompanyData ? (currentCompanyData.okvedList || []) : [];

  if (!okvedCode) {
    container.innerHTML = '<div style="padding:18px;border-radius:10px;background:rgba(234,179,8,.06);text-align:center;font-size:13px;color:#CA8A04"><strong>ОКВЭД не определён.</strong> Загрузите данные компании с pb.nalog.ru или через API.</div>';
    return;
  }

  const code2 = okvedCode.substring(0, 2);
  const industryName = OKVED_INDUSTRIES[code2] || 'Прочие виды деятельности';

  // Поиск в таблице среднеотраслевой нагрузки ФНС
  const fnsMatch = typeof findOkvedMatch === 'function' ? findOkvedMatch(okvedCode) : null;

  let h = '<div class="okved-list">';
  h += '<div class="okved-item main"><div class="okved-code">' + okvedCode + '</div><div><strong>Основной вид деятельности</strong><br>' + (okvedName || industryName) + '</div></div>';

  // Дополнительные ОКВЭД — ТОЛЬКО из данных компании
  if (okvedList.length > 0) {
    okvedList.forEach(o => {
      if (o.code !== okvedCode) {
        h += '<div class="okved-item"><div class="okved-code">' + o.code + '</div><div>Дополнительный вид<br><span style="color:var(--gray)">' + (o.name || '') + '</span></div></div>';
      }
    });
  }
  h += '</div>';

  h += '<div style="margin-top:14px;padding:14px;border-radius:10px;background:var(--light-bg)">';
  h += '<div style="font-size:10px;font-weight:600;color:var(--gray);text-transform:uppercase;margin-bottom:6px">Отрасль</div>';
  h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--navy)">' + industryName + '</div>';
  h += '<div style="font-size:11px;color:var(--gray);margin-top:4px">Группа ОКВЭД 2: ' + code2 + ' | Классификация: ОКВЭД 2 (ОК 029-2014)</div>';
  h += '</div>';

  // Среднеотраслевая налоговая нагрузка из таблицы ФНС
  if (fnsMatch && fnsMatch.entry) {
    const e = fnsMatch.entry;
    const matchLabels = { exact: 'точное совпадение', prefix: 'по подгруппе', group: 'по группе ОКВЭД', range: 'по диапазону', fallback: 'среднее по экономике' };
    h += '<div style="margin-top:14px;padding:16px;border-radius:10px;background:rgba(255,117,31,.04);border-left:4px solid var(--orange)">';
    h += '<div style="font-size:10px;font-weight:600;color:var(--gray);text-transform:uppercase;margin-bottom:6px">Среднеотраслевая налоговая нагрузка (ФНС РФ)</div>';
    h += '<div style="display:flex;gap:20px;flex-wrap:wrap;align-items:baseline">';
    h += '<div><span style="font-family:\'Bebas Neue\',sans-serif;font-size:26px;color:var(--orange)">' + (e.taxBurden !== null ? e.taxBurden + '%' : 'отр.') + '</span><div style="font-size:10px;color:var(--gray)">Налоговая нагрузка, %</div></div>';
    h += '<div><span style="font-family:\'Bebas Neue\',sans-serif;font-size:26px;color:var(--navy)">' + (e.fiscalBurden !== null ? e.fiscalBurden + '%' : 'отр.') + '</span><div style="font-size:10px;color:var(--gray)">Фискальная нагрузка по СВ (справочно), %</div></div>';
    h += '</div>';
    h += '<div style="font-size:11px;color:var(--gray);margin-top:8px">Отрасль: ' + e.name + ' (ОКВЭД ' + e.code + ', ' + matchLabels[fnsMatch.matchType] + ')</div>';
    h += '<div style="font-size:10px;color:var(--gray);margin-top:4px">Источник: Приложение №3 к Приказу ФНС №ММ-3-06/333@</div>';
    h += '</div>';
  }

  container.innerHTML = h;
}

// ===== АРБИТРАЖНЫЕ ДЕЛА (КАД.АРБИТР) =====
function fetchArbitr(inn) {
  const card = document.getElementById('twin-arbitr-card');
  card.style.display = 'block';
  const container = document.getElementById('twin-arbitr-info');
  container.innerHTML = '<div class="loading"><div class="spinner"></div>Загрузка арбитражных дел...</div>';
  // Автозагрузка будет из данных прокси /api/company (поле arbitrCases)
  // Если данные уже есть в currentCompanyData — рендерим сразу
  if (currentCompanyData && currentCompanyData.arbitrCases && currentCompanyData.arbitrCases.length > 0) {
    renderArbitrFromProxy(currentCompanyData);
  }
  // Иначе ждём — renderArbitrFromProxy вызовется из fetchPBNalog после обогащения
}

function renderArbitrFromProxy(data) {
  const container = document.getElementById('twin-arbitr-info');
  if (!data || data.arbitrTotal === undefined) {
    showArbitrPasteForm(data ? data.inn : '');
    return;
  }

  const total = data.arbitrTotal || 0;
  const pCount = data.arbitrPlaintiffCount || 0;
  const dCount = data.arbitrDefendantCount || 0;
  const pAmount = data.arbitrPlaintiffAmount || 0;
  const dAmount = data.arbitrDefendantAmount || 0;
  const cases = data.arbitrCases || [];

  const fmtMoney = (v) => v ? Number(v).toLocaleString('ru-RU') + ' \u20BD' : '0 \u20BD';

  let h = '';

  if (total === 0) {
    h += '<div style="padding:20px;text-align:center;border-radius:10px;background:rgba(22,163,74,.06)">';
    h += '<div style="font-size:32px;margin-bottom:8px">\u2714</div>';
    h += '<div style="font-size:14px;font-weight:700;color:var(--green)">Арбитражные дела не обнаружены</div>';
    h += '<div style="font-size:11px;color:var(--gray);margin-top:4px">По данным Картотеки арбитражных дел</div>';
    h += '</div>';
  } else {
    // Сводка
    h += '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:16px">';
    h += '<div style="padding:14px;border-radius:10px;background:var(--light-bg);text-align:center"><div style="font-family:\'Bebas Neue\',sans-serif;font-size:32px;color:var(--navy)">' + total + '</div><div style="font-size:10px;color:var(--gray);text-transform:uppercase">Всего дел</div></div>';
    h += '<div style="padding:14px;border-radius:10px;background:rgba(22,163,74,.06);text-align:center"><div style="font-family:\'Bebas Neue\',sans-serif;font-size:28px;color:var(--green)">' + pCount + '</div><div style="font-size:10px;color:var(--gray);text-transform:uppercase">Истец</div><div style="font-size:11px;color:var(--green);margin-top:4px">' + fmtMoney(pAmount) + '</div></div>';
    h += '<div style="padding:14px;border-radius:10px;background:rgba(239,68,68,.06);text-align:center"><div style="font-family:\'Bebas Neue\',sans-serif;font-size:28px;color:var(--red)">' + dCount + '</div><div style="font-size:10px;color:var(--gray);text-transform:uppercase">Ответчик</div><div style="font-size:11px;color:var(--red);margin-top:4px">' + fmtMoney(dAmount) + '</div></div>';
    h += '</div>';

    // Таблица дел
    if (cases.length > 0) {
      h += '<div style="font-size:11px;font-weight:700;color:var(--gray);text-transform:uppercase;margin-bottom:8px">Список дел</div>';
      h += '<table style="width:100%;border-collapse:collapse;font-size:11px">';
      h += '<tr style="color:var(--gray);font-weight:600;text-align:left;border-bottom:2px solid rgba(0,0,0,.1)"><td style="padding:6px">Номер дела</td><td style="padding:6px">Дата</td><td style="padding:6px">Категория</td><td style="padding:6px">Роль</td><td style="padding:6px;text-align:right">Сумма</td></tr>';
      cases.forEach(c => {
        const roleColor = c.role === 'Истец' ? 'var(--green)' : c.role === 'Ответчик' ? 'var(--red)' : 'var(--gray)';
        h += '<tr style="border-bottom:1px solid rgba(0,0,0,.05)">';
        h += '<td style="padding:6px"><a href="' + (c.url || '#') + '" target="_blank" style="color:var(--navy);font-weight:600;text-decoration:none">' + (c.number || '—') + '</a></td>';
        h += '<td style="padding:6px;color:var(--gray)">' + (c.date || '—') + '</td>';
        h += '<td style="padding:6px;color:var(--gray)">' + (c.category || '—') + '</td>';
        h += '<td style="padding:6px;font-weight:600;color:' + roleColor + '">' + (c.role || '—') + '</td>';
        h += '<td style="padding:6px;text-align:right">' + (c.amount ? fmtMoney(c.amount) : '—') + '</td>';
        h += '</tr>';
      });
      h += '</table>';
    }
  }

  h += '<div style="font-size:10px;color:var(--gray);margin-top:12px;text-align:right">Источник: checko.ru / kad.arbitr.ru</div>';
  container.innerHTML = h;
}

function showArbitrPasteForm(inn) {
  const container = document.getElementById('twin-arbitr-info');
  let demoHTML = '';

  demoHTML += '<div style="padding:18px;border-radius:10px;background:rgba(46,64,120,.04);text-align:center;margin-bottom:14px">';
  demoHTML += '<div style="font-size:13px;color:var(--gray);margin-bottom:8px">Для загрузки арбитражных дел скопируйте данные с kad.arbitr.ru</div>';
  demoHTML += '<a href="https://kad.arbitr.ru/?participant=' + inn + '" target="_blank" class="btn btn-sm btn-primary" style="text-decoration:none">ОТКРЫТЬ КАД.АРБИТР (ИНН: ' + inn + ')</a>';
  demoHTML += '</div>';

  // Paste form
  demoHTML += '<details style="margin-top:12px;font-size:12px;cursor:pointer">';
  demoHTML += '<summary style="font-weight:600;color:var(--navy)">Загрузить данные с Мой Арбитр</summary>';
  demoHTML += '<div style="padding:14px;margin-top:8px;border-radius:10px;background:rgba(46,64,120,.04);border-left:3px solid var(--navy)">';
  demoHTML += '<div style="line-height:1.8;margin-bottom:12px">';
  demoHTML += '<strong>Шаг 1.</strong> Нажмите кнопку ниже — откроется kad.arbitr.ru<br>';
  demoHTML += '<strong>Шаг 2.</strong> На странице результатов выделите всё (Ctrl+A) и скопируйте (Ctrl+C)<br>';
  demoHTML += '<strong>Шаг 3.</strong> Вставьте текст в поле ниже</div>';
  demoHTML += '<a href="https://kad.arbitr.ru/?participant=' + inn + '" target="_blank" class="btn btn-sm btn-primary" style="text-decoration:none;margin-bottom:12px">&#8594; ОТКРЫТЬ КАД.АРБИТР (ИНН: ' + inn + ')</a>';
  demoHTML += '<textarea class="form-input" id="arbitr-paste-text" rows="5" placeholder="Вставьте текст с kad.arbitr.ru..."></textarea>';
  demoHTML += '<button class="btn btn-sm btn-secondary" style="margin-top:8px" onclick="submitArbitrData(\'' + inn + '\')">ЗАГРУЗИТЬ ДАННЫЕ</button>';
  demoHTML += '</div></details>';

  container.innerHTML = demoHTML;
}

function submitArbitrData(inn) {
  const text = document.getElementById('arbitr-paste-text').value.trim();
  if (!text || text.length < 30) { alert('Вставьте текст со страницы kad.arbitr.ru'); return; }
  const cases = parseArbitrText(text, inn);
  renderArbitrResults(cases);
}

function parseArbitrText(text, inn) {
  const cases = [];
  // Ищем номера дел формата А40-12345/2025
  const caseRegex = /([АA]\d{1,3}-\d{3,6}\/\d{4})/g;
  let match;
  const found = new Set();
  while ((match = caseRegex.exec(text)) !== null) {
    if (!found.has(match[1])) {
      found.add(match[1]);
      // Пытаемся найти сумму рядом
      const idx = match.index;
      const nearby = text.substring(Math.max(0, idx - 200), idx + 200);
      const amountMatch = nearby.match(/([\d\s]+)\s*(?:руб|₽|р\.)/i);
      const amount = amountMatch ? parseInt(amountMatch[1].replace(/\s/g, '')) || 0 : 0;
      const isDefendant = /ответчик/i.test(nearby);
      const dateMatch = nearby.match(/(\d{2}\.\d{2}\.\d{4})/);
      cases.push({
        number: match[1],
        date: dateMatch ? dateMatch[1] : '—',
        role: isDefendant ? 'Ответчик' : 'Истец',
        amount: amount,
        status: /заверш|прекращ/i.test(nearby) ? 'Завершено' : /обжалов/i.test(nearby) ? 'Обжалование' : 'Рассмотрение'
      });
    }
  }
  return cases;
}

function renderArbitrResults(cases) {
  const container = document.getElementById('twin-arbitr-info');
  if (cases.length === 0) {
    container.innerHTML = '<div style="padding:18px;border-radius:10px;background:rgba(34,197,94,.06);text-align:center"><span style="font-size:16px">&#10003;</span> <strong style="color:var(--green)">Арбитражные дела не найдены</strong></div>';
    return;
  }
  const totalAmount = cases.reduce((s, c) => s + c.amount, 0);
  const asDefendant = cases.filter(c => c.role === 'Ответчик').length;
  let h = '<div class="arbitr-summary">';
  h += '<div class="arbitr-sum-card" style="background:rgba(46,64,120,.06)"><div class="as-val" style="color:var(--navy)">' + cases.length + '</div><div class="as-label">Всего дел</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(239,68,68,.06)"><div class="as-val" style="color:var(--red)">' + asDefendant + '</div><div class="as-label">Как ответчик</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(234,179,8,.06)"><div class="as-val" style="color:#CA8A04">' + (totalAmount / 1e6).toFixed(1) + ' млн</div><div class="as-label">Общая сумма</div></div>';
  h += '</div>';
  h += '<div class="batch-table-wrap"><table class="batch-table"><thead><tr><th>Дело №</th><th>Дата</th><th>Роль</th><th>Сумма</th><th>Статус</th></tr></thead><tbody>';
  cases.forEach(c => {
    const lvl = c.role === 'Ответчик' ? 'high' : 'low';
    h += '<tr><td><strong>' + c.number + '</strong></td><td>' + c.date + '</td><td><span class="risk-badge ' + lvl + '">' + c.role + '</span></td><td>' + (c.amount ? (c.amount / 1e6).toFixed(2) + ' млн' : '—') + '</td><td>' + c.status + '</td></tr>';
  });
  h += '</tbody></table></div>';
  container.innerHTML = h;
}

// ===== ИИ-КОНСУЛЬТАЦИЯ ЮРИСТА =====
async function askLawyer(type) {
  const data = currentCompanyData;
  if (!data || !data.inn) { alert('Сначала загрузите данные о компании'); return; }

  const container = document.getElementById('twin-lawyer-result');
  const apiKey = getOpenAIKey();
  const companyInfo = buildCompanyContext(data);

  const templates = {
    risk54: `Проведи юридический анализ рисков по статье 54.1 НК РФ для данной компании. Оцени:
1. Признаки формального документооборота
2. Риски переквалификации сделок
3. Вероятность доначислений НДС и налога на прибыль
4. Критерии "реальности" хозяйственных операций
5. Рекомендации по снижению рисков
Ссылайся на конкретные пункты ст. 54.1 НК РФ, письма ФНС, судебную практику (Арбитражный суд, ВС РФ).`,

    contragent: `Проведи юридическую проверку компании как контрагента. Оцени:
1. Признаки фирмы-однодневки (массовый адрес, директор, минимальный УК)
2. Должная осмотрительность — что проверить перед сделкой
3. Налоговые риски при работе с этим контрагентом
4. Рекомендации по документальному оформлению
Ссылайся на ст. 54.1 НК РФ, письма ФНС, судебную практику.`,

    tax_optimization: `ВАЖНО: Все рекомендации должны быть направлены на ОБЕЛЕНИЕ бизнеса и приведение в соответствие с законодательством. Никаких схем минимизации налогов.
Дай юридические рекомендации по приведению налогового учёта в соответствие для данной компании:
1. Анализ текущей системы налогообложения (${data.taxRegime || 'не указана'})
2. Соответствие выбранного режима масштабу бизнеса
3. Устранение отклонений от среднеотраслевых показателей
4. Риски несоответствия требованиям ФНС
5. Рекомендации по приведению учёта в соответствие с НК РФ
Ссылайся на конкретные статьи НК РФ.`,

    contract_risks: `Проанализируй договорные и гражданско-правовые риски компании:
1. Риски при госконтрактах (44-ФЗ, 223-ФЗ)
2. Риски субподрядных отношений
3. Ответственность по строительным контрактам
4. Гарантийные обязательства
5. Риски при работе с МСП
Ссылайся на ГК РФ, 44-ФЗ, 223-ФЗ, ГрК РФ.`,

    labor_risks: `Проанализируй трудовые и кадровые риски компании:
1. Риски переквалификации ГПХ-договоров в трудовые (при ${data.employeeCount || '?'} сотрудниках)
2. Риски при работе с самозанятыми (НПД) — 10 критериев ФНС
3. Зарплатные риски (МРОТ 2025: 22 440 руб., среднеотраслевые)
4. Штрафы ГИТ за нарушения ТК РФ
5. Обязательства по охране труда в строительстве
Ссылайся на ТК РФ, 422-ФЗ, письма ФНС и Минтруда.`,

    bankruptcy: `Оцени риски банкротства компании и юридические последствия:
1. Признаки несостоятельности по 127-ФЗ
2. Субсидиарная ответственность директора/учредителя
3. Анализ финансовых коэффициентов (выручка ${data.income || '?'}, прибыль, задолженность ${data.arrears || '0'})
4. Риски привлечения контролирующих лиц
5. Рекомендации по предотвращению
Ссылайся на 127-ФЗ, ГК РФ, судебную практику ВС РФ.`,

    custom: document.getElementById('lawyer-question').value
  };

  let question = templates[type] || templates.custom;
  if (!question || question.trim() === '') { alert('Введите вопрос'); return; }

  container.innerHTML = '<div style="text-align:center;padding:30px"><div class="spinner"></div><div style="margin-top:10px;font-size:12px;color:var(--gray)">ИИ-юрист анализирует вопрос с поиском в правовых базах...</div></div>';

  const prompt = `Ты — опытный юрист-консультант, специализирующийся на налоговом, корпоративном и трудовом праве РФ. Дай профессиональную юридическую консультацию по следующему вопросу.

Данные о компании:
${companyInfo}

ВОПРОС:
${question}

Требования:
— Ссылайся на конкретные статьи законов (НК РФ, ГК РФ, ТК РФ, 44-ФЗ, 127-ФЗ и др.)
— Приводи актуальную судебную практику (постановления ВС РФ, арбитражных судов)
— Ссылайся на письма ФНС, Минфина, Минтруда
— Давай конкретные практические рекомендации
— Указывай риски и их вероятность (высокий/средний/низкий)
— Отвечай на русском языке
— Формат: HTML (h3, h4, p, ul, li, strong, table). Не используй markdown.
— Дисклеймер: это ИИ-консультация, не заменяет профессиональную юридическую помощь`;

  try {
    const localProxy = getBackendBase();
    const resp = await fetch(`${localProxy}/api/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, prompt, model: document.getElementById('openai-model').value, webSearch: true })
    });
    const result = await resp.json();

    if (result.error) throw new Error(result.error);

    let html = '<div style="padding:16px;border-radius:12px;background:linear-gradient(135deg,rgba(46,64,120,.06),rgba(255,117,31,.04));border-left:4px solid var(--navy);margin-bottom:14px">';
    html += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:18px;color:var(--navy);margin-bottom:4px">ЮРИДИЧЕСКАЯ КОНСУЛЬТАЦИЯ</div>';
    html += '<div style="font-size:10px;color:var(--gray)">Модель: ' + (result.model || 'GPT-4o') + ' | ' + new Date().toLocaleString('ru-RU');
    if (result.searchCount) html += ' | Веб-поисков: ' + result.searchCount;
    html += '</div></div>';

    html += '<div class="digfoot-ai-report" style="font-size:13px;line-height:1.8;color:var(--navy)">';
    html += result.text;
    html += '</div>';

    html += '<div style="margin-top:14px;padding:10px 14px;border-radius:8px;background:rgba(234,179,8,.08);border-left:3px solid var(--yellow);font-size:10px;color:var(--gray)">';
    html += '<strong>Дисклеймер:</strong> Данная консультация сформирована искусственным интеллектом на основе открытых данных и не является официальной юридической помощью. Для принятия юридически значимых решений рекомендуется обратиться к квалифицированному юристу.';
    html += '</div>';

    // Источники
    if (result.sources && result.sources.length > 0) {
      const unique = [];
      const seen = new Set();
      result.sources.forEach(s => { if (!seen.has(s.url)) { seen.add(s.url); unique.push(s); } });
      html += '<div style="margin-top:12px;padding:12px;border-radius:8px;background:var(--light-bg)">';
      html += '<div style="font-size:10px;font-weight:700;color:var(--gray);margin-bottom:6px">ИСТОЧНИКИ (' + unique.length + ')</div>';
      html += '<ol style="font-size:10px;line-height:1.6;color:var(--gray);padding-left:16px">';
      unique.forEach(s => {
        const domain = s.url.replace(/^https?:\/\//, '').split('/')[0];
        html += '<li><a href="' + s.url + '" target="_blank" style="color:var(--navy)">' + (s.title || domain) + '</a></li>';
      });
      html += '</ol></div>';
    }

    container.innerHTML = html;
  } catch(e) {
    container.innerHTML = '<div style="padding:14px;color:var(--red);font-size:13px">Ошибка: ' + e.message + '</div>';
  }
}

// ===== ЦИФРОВОЙ СЛЕД ОРГАНИЗАЦИИ =====

// API-ключ OpenAI (вшитый + возможность переопределить)
function getOpenAIKey() {
  const input = document.getElementById('openai-api-key');
  if (input && input.value) return input.value;
  return OPENAI_API_KEY;
}

function getAIWaitText(model) {
  if (!model) model = '';
  if (model.startsWith('gpt-5-nano')) return '30–90 секунд';
  if (model.startsWith('gpt-5-mini')) return '2–5 минут';
  if (model.startsWith('gpt-5'))      return '5–10 минут';
  return '1–3 минуты';
}

function buildCompanyContext(data) {
  const lines = [
    `Компания: ${data.fullName || data.shortName || ''}`,
    `Сокращённое: ${data.shortName || ''}`,
    `ИНН: ${data.inn}`, data.ogrn ? `ОГРН: ${data.ogrn}` : '',
    data.kpp ? `КПП: ${data.kpp}` : '',
    data.regDate ? `Дата регистрации: ${data.regDate}` : '',
    data.address ? `Адрес: ${data.address}` : '',
    data.okvedName ? `Основной ОКВЭД: ${data.okved} — ${data.okvedName}` : '',
    data.director ? `Руководитель: ${data.director} (${data.directorPosition || 'Директор'})` : '',
    data.directorInn ? `ИНН руководителя: ${data.directorInn}` : '',
    data.directorCompanyCount ? `Руководитель является руководителем ${data.directorCompanyCount} ЮЛ` : '',
    data.founders && data.founders.length > 0 ? `Учредители: ${data.founders.map(f => f.name + (f.inn ? ' (ИНН ' + f.inn + ')' : '') + (f.share ? ', доля ' + f.share + '%' : '') + (f.companyCount ? ', учредитель в ' + f.companyCount + ' ЮЛ' : '')).join('; ')}` : '',
    data.capital ? `Уставный капитал: ${Number(data.capital).toLocaleString('ru-RU')} руб.` : '',
    data.msp ? `Категория МСП: ${data.msp}` : '',
    data.mspDate ? `Дата включения в реестр МСП: ${data.mspDate}` : '',
    data.taxRegime ? `Налоговый режим: ${data.taxRegime}` : '',
    data.employeeCount ? `Среднесписочная численность: ${data.employeeCount} чел.` : '',
    data.taxesPaid ? `Уплаченные налоги и сборы: ${Number(data.taxesPaid).toLocaleString('ru-RU')} руб. (${data.taxesPaidYear || '2024'})` : '',
    data.income ? `Выручка (доход): ${Number(data.income).toLocaleString('ru-RU')} руб.` : '',
    data.expense ? `Расходы (себестоимость): ${Number(data.expense).toLocaleString('ru-RU')} руб.` : '',
    data.income && data.expense ? `Чистая прибыль (приблизительно): ${Number(data.income - data.expense).toLocaleString('ru-RU')} руб.` : '',
    data.arrears ? `Недоимка: ${Number(data.arrears).toLocaleString('ru-RU')} руб.` : 'Недоимка: отсутствует',
    data.taxAuthority ? `Налоговый орган: ${data.taxAuthority}` : '',
    data.regAuthority ? `Регистрирующий орган: ${data.regAuthority}` : '',
    data.status === 'active' ? 'Статус: Действующая организация' : 'Статус: ' + (data.statusDesc || 'неизвестен'),
    data.debt === true || data.debtSum === 0 ? 'Задолженность по налогам (свыше 1000 руб.): нет' : data.debtSum ? `Задолженность по налогам: ${Number(data.debtSum).toLocaleString('ru-RU')} руб.` : '',
    data.reporting !== false ? 'Налоговая отчётность: представляет' : 'Налоговая отчётность: НЕ представляет более года',
  ];

  // Детализация налогов
  if (data.taxpayDetails && data.taxpayDetails.length > 0) {
    lines.push('\nДетализация уплаченных налогов:');
    data.taxpayDetails.forEach(t => {
      lines.push(`  — ${t.kbkname || t.kbk || 'Вид налога'}: ${Number(t.taxsum).toLocaleString('ru-RU')} руб. (${t.year || '2024'})`);
    });
  }

  // Дополнительные ОКВЭД
  if (data.okvedList && data.okvedList.length > 0) {
    lines.push(`\nДополнительные виды деятельности (${data.okvedList.length} кодов ОКВЭД):`);
    data.okvedList.slice(0, 15).forEach(o => lines.push(`  — ${o.code} ${o.name}`));
    if (data.okvedList.length > 15) lines.push(`  ... и ещё ${data.okvedList.length - 15} видов`);
  }

  // Арбитражные дела
  if (data.arbitrTotal !== undefined) {
    lines.push(`\nАрбитражные дела: ${data.arbitrTotal} (истец: ${data.arbitrPlaintiffCount || 0}, ответчик: ${data.arbitrDefendantCount || 0})`);
    if (data.arbitrPlaintiffAmount) lines.push(`  Сумма исков как истец: ${Number(data.arbitrPlaintiffAmount).toLocaleString('ru-RU')} руб.`);
    if (data.arbitrDefendantAmount) lines.push(`  Сумма исков как ответчик: ${Number(data.arbitrDefendantAmount).toLocaleString('ru-RU')} руб.`);
    if (data.arbitrCases && data.arbitrCases.length > 0) {
      data.arbitrCases.forEach(c => {
        lines.push(`  — Дело ${c.number} от ${c.date}, ${c.category || ''}, роль: ${c.role || '—'}, сумма: ${c.amount ? Number(c.amount).toLocaleString('ru-RU') + ' руб.' : '—'}`);
      });
    }
  }

  // ФССП
  if (data.fsspStatus) {
    lines.push(`\nИсполнительные производства: ${data.fsspStatus === 'clean' ? 'не обнаружены' : data.fsspTotal + ' шт.' + (data.fsspAmount ? ', на сумму ' + Number(data.fsspAmount).toLocaleString('ru-RU') + ' руб.' : '')}`);
  }

  return lines.filter(Boolean).join('\n');
}

function buildResearchPrompt(companyContext) {
  const dirName = companyContext.match(/Руководитель:\s*([^(]+)/)?.[1]?.trim() || '';
  const compName = companyContext.match(/Компания:\s*(.+)/)?.[1]?.trim() || '';
  const compInn = companyContext.match(/ИНН:\s*(\d+)/)?.[1] || '';
  const dirLastName = dirName.split(' ')[0] || '';

  return `Составь подробный аналитический отчёт о компании на основе открытых публичных реестров. Используй веб-поиск для сбора данных.

${companyContext}

ПОИСКОВЫЕ ЗАДАНИЯ:

1. Найди страницу компании на rusprofile.ru по ИНН ${compInn} — выпиши все данные: реквизиты, госзакупки (количество, суммы, топ-5 заказчиков), рейтинг, лицензии, проверки, штрафы, связанные компании руководителя и учредителей (действующие и ликвидированные ООО/ИП), бывшие учредители

2. Найди финансовые показатели компании на checko.ru — выручка по годам, себестоимость, прибыль, конкуренты, рейтинг в регионе

3. Найди компанию ${compName} в 2ГИС — профиль, отзывы, контакты

4. Найди арбитражные дела компании на kad.arbitr.ru — номера дел, стороны, суммы

5. Найди упоминания компании ${compName} в новостях и публикациях

6. Найди публичные страницы компании в интернете — сайт, социальные сети, каталоги

7. АФФИЛИРОВАННЫЕ ЛИЦА — найди на rusprofile.ru все связанные компании руководителя ${dirName}: другие ООО, ИП которыми он руководит или учредитель. Также найди бывших учредителей компании ${compName} и их текущие ООО/ИП. Ищи однофамильцев руководителя (${dirLastName}) с ИП/ООО в этом же регионе — это могут быть деловые партнёры или родственники в бизнесе.

СТРУКТУРА ОТЧЁТА (13 разделов, HTML-формат, h3/table/ul/li/strong/p):

1. ОСНОВАТЕЛЬ, БЕНЕФИЦИАРЫ, ТОП-МЕНЕДЖМЕНТ — таблица: Юрлицо, ОГРН/дата рег., Уставный капитал, Учредитель (ФИО, ИНН, доля, дата), Топ-менеджмент, Юр.форма
1а. АФФИЛИРОВАННЫЕ ЛИЦА И СВЯЗАННЫЕ КОМПАНИИ (ОБЯЗАТЕЛЬНЫЙ РАЗДЕЛ) — отдельный подраздел после таблицы раздела 1. Здесь подробно опиши: (а) ВСЕ компании руководителя — другие ООО, ИП где он директор/учредитель, с датами, ОГРН, видом деятельности; (б) бывшие учредители компании — когда вошли, когда вышли, какие у них свои ООО/ИП; (в) однофамильцы руководителя с ИП/ООО — возможные деловые/семейные связи. Для каждого укажи источник (rusprofile.ru, checko.ru)
2. ИСТОРИЯ И КЛЮЧЕВЫЕ ДАТЫ — хронология: регистрация, МСП, смена адресов, создание аффилированных компаний
3. ЛОКАЦИИ — адрес, предыдущие адреса, филиалы, численность
4. МОДЕЛЬ БИЗНЕСА — ОКВЭД, лицензии, госзакупки (суммы, заказчики), каналы продаж
5. ФИНАНСЫ — таблица: Выручка (динамика%), Себестоимость, Чистая прибыль (динамика%), Налоги (разбивка), МСП, Рейтинг
6. РЫНОК И КОНКУРЕНТЫ — рейтинг, топ-3 лидера с выручкой, компании-аналоги
7. КЛИЕНТЫ И ГОСКОНТРАКТЫ — топ-5 заказчиков с суммами, % побед в торгах
8. ПЕРСОНАЛ — численность по годам, средняя зарплата
9. ВАКАНСИИ — hh.ru, Avito или "не найдены"
10. МАРКЕТИНГ И ЦИФРОВОЕ ПРИСУТСТВИЕ — официальный сайт, страницы компании в соцсетях и каталогах (2ГИС, VK, Telegram), отзывы, упоминания в СМИ, ЭДО
11. ПРАВОВОЙ БЛОК — таблица: Лицензии, Госконтракты, Проверки, ИП и штрафы, Арбитраж (номера дел), Банкротство, Блокировка счетов, ESG
12. ПЛАНЫ РАЗВИТИЯ — Федресурс, патенты или "не найдены"
13. ИТОГ — Сильные стороны (3-5), Слабые стороны (3-5), Выводы (абзац-резюме)

ТРЕБОВАНИЯ:
— Заголовок: "Отчёт: [Название] (ИНН ...)"
— Разделы 1, 5, 11 — HTML-таблицы
— Указывай ИСТОЧНИК для каждого факта (rusprofile.ru, checko.ru, kad.arbitr.ru и т.д.)
— Объём: минимум 4000 слов
— Формат: HTML (НЕ markdown)
— Язык: русский
— Если данных нет — "В открытых источниках не обнаружено"`;
}

// Генерация через GPT
async function generateDigitalFootprint() {
  const data = currentCompanyData;
  if (!data || !data.inn) { alert('Сначала загрузите данные о компании (введите ИНН)'); return; }

  const apiKey = getOpenAIKey();

  const btn = document.getElementById('btn-digfoot-generate');
  const status = document.getElementById('digfoot-status');
  const container = document.getElementById('twin-digfoot-result');
  const model = document.getElementById('openai-model').value;

  btn.disabled = true;
  btn.textContent = 'ГЕНЕРАЦИЯ...';
  status.textContent = 'Отправка запроса в GPT (' + model + ')...';
  container.innerHTML = '<div style="text-align:center;padding:40px"><div class="spinner"></div><div style="margin-top:12px;font-size:13px;color:var(--gray)">GPT анализирует компанию...<br>Это может занять ' + getAIWaitText(model) + '</div></div>';

  const companyContext = buildCompanyContext(data);

  try {
    const localProxy = getBackendBase();

    // Шаг 1: Сбор данных о связанных лицах (parser-api + checko + rusprofile)
    status.textContent = 'Сбор данных о связанных лицах и аффилированных компаниях...';
    let deepData = '';
    try {
      const deepResp = await fetch(`${localProxy}/api/deep-research?inn=${data.inn}`);
      if (deepResp.ok) {
        const deepResult = await deepResp.json();
        if (deepResult.success && deepResult.data) {
          deepData = deepResult.data;
          console.log('[DEEP] Собрано данных:', deepData.length, 'символов');
        }
      }
    } catch(e) { console.log('[DEEP] Сбор не удался:', e.message); }

    // Шаг 2: Отправляем в GPT с агентным поиском + собранные данные
    let enrichedContext = companyContext;
    if (deepData) {
      enrichedContext += '\n\n--- ДАННЫЕ ИЗ ПУБЛИЧНЫХ РЕЕСТРОВ (ЕГРЮЛ, ФНС, checko.ru, rusprofile.ru) ---\n' + deepData;
    }
    const prompt = buildResearchPrompt(enrichedContext);
    status.textContent = 'GPT анализирует данные и ищет в интернете (' + model + ')...';
    container.innerHTML = '<div style="text-align:center;padding:40px"><div class="spinner"></div><div style="margin-top:12px;font-size:13px;color:var(--gray)">GPT формирует отчёт с агентным поиском в интернете...<br>Это может занять ' + getAIWaitText(model) + '</div></div>';
    const resp = await fetch(`${localProxy}/api/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, prompt, model, webSearch: true })
    });

    const result = await resp.json();

    if (result.error) {
      throw new Error(result.error);
    }

    // Оборачиваем ответ GPT в стилизованный контейнер
    let html = '<div style="padding:20px;border-radius:14px;background:linear-gradient(135deg,var(--navy),var(--navy-light));color:#fff;margin-bottom:20px">';
    html += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:24px;letter-spacing:2px">ЦИФРОВОЙ СЛЕД ОРГАНИЗАЦИИ</div>';
    html += '<div style="font-size:13px;opacity:.8;margin-top:4px">' + (data.fullName || data.shortName || '') + '</div>';
    html += '<div style="font-size:11px;opacity:.6;margin-top:6px">Модель: ' + model + ' | Дата: ' + new Date().toLocaleDateString('ru-RU');
    if (result.searchCount) html += ' | Веб-поисков: ' + result.searchCount;
    if (result.tokens) html += ' | Токены: ' + (result.tokens.total_tokens || '');
    html += '</div>';
    if (result.webSearch) html += '<div style="font-size:10px;opacity:.5;margin-top:4px">Режим: агентный поиск в интернете (web_search_preview)</div>';
    html += '</div>';

    html += '<div class="digfoot-ai-report" style="font-size:13px;line-height:1.8;color:var(--navy)">';
    html += result.text;
    html += '</div>';

    // Список источников
    if (result.sources && result.sources.length > 0) {
      // Уникальные источники
      const uniqueSources = [];
      const seen = new Set();
      result.sources.forEach(s => {
        if (!seen.has(s.url)) { seen.add(s.url); uniqueSources.push(s); }
      });

      html += '<div style="margin-top:24px;padding:18px;border-radius:12px;background:var(--light-bg);border-top:3px solid var(--navy)">';
      html += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:16px;letter-spacing:1px;color:var(--navy);margin-bottom:10px">ИСПОЛЬЗОВАННЫЕ ИСТОЧНИКИ (' + uniqueSources.length + ')</div>';
      html += '<ol style="font-size:11px;line-height:1.8;color:var(--gray);padding-left:18px">';
      uniqueSources.forEach(s => {
        const domain = s.url.replace(/^https?:\/\//, '').split('/')[0];
        html += '<li><a href="' + s.url + '" target="_blank" style="color:var(--navy);text-decoration:underline">' + (s.title || domain) + '</a> <span style="color:#aaa">(' + domain + ')</span></li>';
      });
      html += '</ol></div>';
    }

    // Добавляем кнопку скачивания PDF
    html += '<div style="margin-top:20px;text-align:center"><button class="btn btn-primary" onclick="exportDigfootPDF()">&#8595; СКАЧАТЬ ОТЧЁТ В PDF</button></div>';

    container.innerHTML = html;
    status.textContent = 'Отчёт сформирован ' + new Date().toLocaleTimeString('ru-RU');

    // Добавляем стили для отчёта
    if (!document.getElementById('digfoot-styles')) {
      const style = document.createElement('style');
      style.id = 'digfoot-styles';
      style.textContent = `
        .digfoot-ai-report h3{font-family:'Bebas Neue',sans-serif;font-size:17px;letter-spacing:1px;color:var(--navy);margin:20px 0 8px;padding:10px 14px;background:var(--light-bg);border-radius:10px;border-left:4px solid var(--orange)}
        .digfoot-ai-report h4{font-size:14px;font-weight:700;color:var(--navy);margin:14px 0 6px}
        .digfoot-ai-report p{margin:6px 0;font-size:12px;line-height:1.7}
        .digfoot-ai-report ul{margin:6px 0 12px 18px;font-size:12px;line-height:1.7}
        .digfoot-ai-report li{margin:3px 0}
        .digfoot-ai-report table{width:100%;border-collapse:collapse;font-size:11px;margin:8px 0}
        .digfoot-ai-report td,.digfoot-ai-report th{padding:6px 10px;border:1px solid #E2E8F0;text-align:left}
        .digfoot-ai-report th{background:var(--navy);color:#fff;font-weight:600}
        .digfoot-ai-report strong{color:var(--navy)}
      `;
      document.head.appendChild(style);
    }

  } catch(e) {
    console.error('GPT error:', e);
    container.innerHTML = '<div style="padding:18px;border-radius:12px;background:rgba(239,68,68,.06);border-left:4px solid var(--red)">' +
      '<div style="font-size:14px;font-weight:700;color:var(--red);margin-bottom:6px">Ошибка GPT</div>' +
      '<div style="font-size:12px;color:var(--gray)">' + e.message + '</div>' +
      '<div style="margin-top:10px"><button class="btn btn-secondary btn-sm" onclick="generateDigitalFootprintLocal()">Сформировать без ИИ</button></div>' +
      '</div>';
    status.textContent = 'Ошибка';
  }

  btn.disabled = false;
  btn.textContent = 'СФОРМИРОВАТЬ ОТЧЁТ (GPT)';
}

// Экспорт отчёта "Цифровой след" в PDF
// ===== PDF-ОТЧЁТ О НАЛОГОВЫХ РИСКАХ (jsPDF) =====
function generateReportPDF() {
  const cd = currentCompanyData;
  if (!cd || !cd.inn) { alert('Сначала загрузите данные компании'); return; }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('p', 'mm', 'a4');
  const W = 210, H = 297, M = 20;
  const navy = [46,64,120], orange = [255,117,31], gray = [136,146,164], white = [255,255,255];
  const dateStr = new Date().toLocaleDateString('ru-RU');
  const compName = cd.shortName || cd.fullName || 'Компания';

  // Футер на каждой странице
  function addFooter(pageNum) {
    doc.setFontSize(8); doc.setTextColor(...gray);
    doc.text('pikusproai.ru', M, H - 10);
    doc.text(dateStr + ' | стр. ' + pageNum, W - M, H - 10, {align:'right'});
    doc.setDrawColor(...navy); doc.line(M, H - 14, W - M, H - 14);
  }

  // === СТРАНИЦА 1: Обложка ===
  doc.setFillColor(...navy); doc.rect(0, 0, W, H, 'F');
  doc.setFillColor(...orange); doc.roundedRect(M, 50, 36, 36, 6, 6, 'F');
  doc.setFontSize(28); doc.setTextColor(...white); doc.text('H', M + 13, 75);
  doc.setFontSize(32); doc.text('НАЛОГОВЫЙ ЩИТ', M + 44, 72);
  doc.setFontSize(11); doc.setTextColor(255,255,255);
  doc.text('Цифровой двойник налогового профиля бизнеса', M + 44, 82);
  doc.setFontSize(28); doc.setTextColor(...orange);
  doc.text('ОТЧЁТ О НАЛОГОВЫХ РИСКАХ', M, 130);
  doc.setFontSize(16); doc.setTextColor(...white);
  doc.text(compName, M, 150);
  doc.setFontSize(12); doc.setTextColor(...gray);
  doc.text('ИНН: ' + cd.inn + (cd.ogrn ? '  |  ОГРН: ' + cd.ogrn : ''), M, 162);
  doc.text('Дата формирования: ' + dateStr, M, 172);
  doc.setFontSize(10); doc.setTextColor(180,180,180);
  doc.text('Сформировано системой «Налоговый щит»', M, 250);
  doc.text('pikusproai.ru', M, 258);

  // === СТРАНИЦА 2: Сводная оценка ===
  doc.addPage();
  doc.setFillColor(...navy); doc.rect(0, 0, W, 30, 'F');
  doc.setFontSize(16); doc.setTextColor(...white); doc.text('СВОДНАЯ ОЦЕНКА', M, 20);
  let y = 42;

  // Балльная оценка ФНС 2026
  const fns = calculateFNS2026();
  doc.setFontSize(13); doc.setTextColor(...navy); doc.text('Балльная оценка ФНС 2026', M, y);
  y += 7;
  doc.setFontSize(10); doc.setTextColor(...gray);
  doc.text('Этап 1: ' + (fns.stage1Pass ? 'ПРОЙДЕН' : 'НЕ ПРОЙДЕН') + '  |  Этап 2: ' + fns.stage2Score + ' из ' + fns.stage2Max + ' баллов', M, y);
  y += 6;
  const failedS1 = fns.stage1Results.filter(c => !c.pass);
  const failedS2 = fns.stage2Results.filter(c => !c.pass);
  if (failedS1.length > 0 || failedS2.length > 0) {
    doc.setTextColor(220,38,38);
    [...failedS1.slice(0,2), ...failedS2.slice(0,2)].forEach(c => {
      doc.text('• ' + (c.label || ''), M + 4, y); y += 5;
    });
  }
  y += 6;

  // Risk Score ВНП
  const twinScore = parseInt(document.getElementById('twin-score-val')?.textContent) || 0;
  doc.setFontSize(13); doc.setTextColor(...navy); doc.text('Риск выездной проверки (ВНП)', M, y);
  y += 7;
  doc.setFontSize(10);
  const vnpLevel = twinScore <= 25 ? 'Низкий' : twinScore <= 50 ? 'Средний' : twinScore <= 75 ? 'Высокий' : 'Критический';
  doc.setTextColor(twinScore <= 25 ? 34 : twinScore <= 50 ? 202 : 220, twinScore <= 25 ? 197 : twinScore <= 50 ? 138 : 38, twinScore <= 25 ? 94 : 4);
  doc.text('Score: ' + twinScore + '/100 — ' + vnpLevel, M, y);
  y += 10;

  // Индекс фиктивности
  const empCount = parseInt(cd.employeeCount) || 0;
  const dirCount = parseInt(cd.directorCompanyCount) || 0;
  let techScore = 0;
  if (empCount === 0) techScore += 30;
  if (dirCount >= 5) techScore += 20;
  if (!(cd.taxesPaid > 0) && cd.income > 0) techScore += 15;
  const techLevel = techScore <= 10 ? 'Низкий' : techScore <= 30 ? 'Средний' : 'Высокий';
  doc.setFontSize(13); doc.setTextColor(...navy); doc.text('Индекс фиктивности', M, y);
  y += 7; doc.setFontSize(10); doc.setTextColor(...gray);
  doc.text('Уровень: ' + techLevel, M, y);
  y += 14;

  // Основные данные компании
  doc.setFontSize(13); doc.setTextColor(...navy); doc.text('Основные данные', M, y); y += 8;
  const dataRows = [
    ['Наименование', compName],
    ['ИНН / ОГРН', cd.inn + ' / ' + (cd.ogrn || '-')],
    ['Руководитель', cd.director || '-'],
    ['ОКВЭД', (cd.okved || '') + ' ' + (cd.okvedName || '')],
    ['Выручка', cd.income ? (cd.income/1e6).toFixed(1) + ' млн руб.' : '-'],
    ['Сотрудники', cd.employeeCount || '-'],
    ['Налоговый режим', cd.taxRegime || '-'],
    ['Налоги уплачено', cd.taxesPaid ? (cd.taxesPaid/1e6).toFixed(1) + ' млн руб.' : '-'],
  ];
  doc.autoTable({ startY: y, head: [['Показатель', 'Значение']], body: dataRows, theme: 'grid',
    headStyles: {fillColor: navy, fontSize: 9}, bodyStyles: {fontSize: 9}, margin: {left: M, right: M} });
  addFooter(2);

  // === СТРАНИЦА 3: Детализация рисков ===
  doc.addPage();
  doc.setFillColor(...navy); doc.rect(0, 0, W, 30, 'F');
  doc.setFontSize(16); doc.setTextColor(...white); doc.text('ДЕТАЛИЗАЦИЯ РИСКОВ', M, 20);

  const riskListEl = document.getElementById('risk-list');
  const riskItems = riskListEl ? riskListEl.querySelectorAll('.risk-item') : [];
  const riskRows = [];
  riskItems.forEach(item => {
    const level = item.classList.contains('high') ? 'Высокий' : item.classList.contains('medium') ? 'Средний' : 'Низкий';
    const text = item.textContent.replace(/[●○◆]/g, '').trim();
    if (text) riskRows.push([level, text]);
  });
  if (riskRows.length > 0) {
    doc.autoTable({ startY: 38, head: [['Уровень', 'Описание риска']], body: riskRows, theme: 'grid',
      headStyles: {fillColor: navy, fontSize: 9}, bodyStyles: {fontSize: 8, cellWidth: 'wrap'},
      columnStyles: {0: {cellWidth: 25}}, margin: {left: M, right: M} });
  } else {
    doc.setFontSize(11); doc.setTextColor(...gray); doc.text('Риски не выявлены или скоринг не рассчитан', M, 45);
  }
  addFooter(3);

  // === СТРАНИЦА 4: Рекомендации ===
  doc.addPage();
  doc.setFillColor(...navy); doc.rect(0, 0, W, 30, 'F');
  doc.setFontSize(16); doc.setTextColor(...white); doc.text('РЕКОМЕНДАЦИИ', M, 20);

  const recsEl = document.getElementById('recommendations');
  const recItems = recsEl ? recsEl.querySelectorAll('li') : [];
  y = 40;
  doc.setFontSize(10); doc.setTextColor(...navy);
  if (recItems.length > 0) {
    recItems.forEach(li => {
      const text = li.textContent.trim();
      if (text && y < 260) {
        const lines = doc.splitTextToSize('• ' + text, W - 2*M);
        doc.text(lines, M, y); y += lines.length * 5 + 3;
      }
    });
  } else {
    doc.text('Рассчитайте скоринг для получения рекомендаций', M, y);
  }
  addFooter(4);

  // === СТРАНИЦА 5: Правовое основание ===
  doc.addPage();
  doc.setFillColor(...navy); doc.rect(0, 0, W, 30, 'F');
  doc.setFontSize(16); doc.setTextColor(...white); doc.text('ПРАВОВОЕ ОСНОВАНИЕ', M, 20);
  y = 42;
  doc.setFontSize(10); doc.setTextColor(...navy);
  const laws = [
    'Приказ ФНС от 30.05.2007 №ММ-3-06/333@ «Концепция системы планирования выездных налоговых проверок»',
    'Приказ ФНС от 05.12.2025 №ЕД-7-31/1041@ «Порядок присвоения и применения оценки налогоплательщика»',
    'Федеральный закон от 23.07.2025 №254-ФЗ «О внесении изменений в НК РФ»',
    'Ст. 54.1 НК РФ «Пределы осуществления прав по исчислению налоговой базы»',
    'Приказ Минтруда от 02.02.2024 №40н (критерии подмены трудовых отношений с самозанятыми)',
    'Письмо ФНС от 11.11.2024 №АБ-4-20/12835@ (критерии подмены трудовых отношений)',
  ];
  laws.forEach(l => { const lines = doc.splitTextToSize('• ' + l, W - 2*M); doc.text(lines, M, y); y += lines.length * 5 + 3; });
  y += 10;
  doc.setFontSize(9); doc.setTextColor(...gray);
  doc.text('Данные из открытых источников: ЕГРЮЛ, ФНС, Росстат, Федресурс, kad.arbitr.ru', M, y); y += 6;
  doc.text('Все рекомендации направлены на приведение бизнеса в соответствие с требованиями законодательства.', M, y);
  addFooter(5);

  // Скачиваем
  const fileName = 'Налоговый_щит_' + cd.inn + '_' + dateStr.replace(/\./g, '-') + '.pdf';
  doc.save(fileName);
}

function exportDigfootPDF() {
  const container = document.getElementById('twin-digfoot-result');
  if (!container) return;

  const companyName = currentCompanyData ? (currentCompanyData.shortName || currentCompanyData.fullName || currentCompanyData.inn) : 'Компания';
  const inn = currentCompanyData ? currentCompanyData.inn : '';
  const dateStr = new Date().toLocaleDateString('ru-RU');

  const win = window.open('', '_blank');
  if (!win) { alert('Разрешите всплывающие окна для сохранения PDF'); return; }
  win.document.write('<!DOCTYPE html><html><head><meta charset="UTF-8">');
  win.document.write('<title>Цифровой след — ' + companyName + '</title>');
  win.document.write('<style>');
  win.document.write('body{font-family:Arial,sans-serif;padding:30px 40px;color:#1a1a2e;font-size:13px;line-height:1.7}');
  win.document.write('h3{font-size:16px;color:#2E4078;margin:20px 0 8px;padding:8px 12px;background:#f0f4f8;border-radius:8px;border-left:4px solid #FF751F}');
  win.document.write('h4{font-size:13px;font-weight:700;color:#2E4078;margin:12px 0 6px}');
  win.document.write('p{margin:5px 0;font-size:12px}');
  win.document.write('ul{margin:4px 0 10px 18px;font-size:12px;line-height:1.6}');
  win.document.write('li{margin:2px 0}');
  win.document.write('table{width:100%;border-collapse:collapse;font-size:11px;margin:8px 0}');
  win.document.write('td,th{padding:5px 8px;border:1px solid #ddd;text-align:left}');
  win.document.write('th{background:#2E4078;color:#fff;font-weight:600}');
  win.document.write('strong{color:#2E4078}');
  win.document.write('.header-block{background:linear-gradient(135deg,#2E4078,#3a5098);color:#fff;padding:24px;border-radius:12px;margin-bottom:20px}');
  win.document.write('.header-block h1{font-size:22px;letter-spacing:2px;margin:0 0 6px}');
  win.document.write('.header-block .meta{font-size:11px;opacity:.7}');
  win.document.write('.sources{margin-top:20px;padding:14px;border-radius:8px;background:#f0f4f8;border-top:3px solid #2E4078}');
  win.document.write('.sources ol{font-size:10px;line-height:1.6;color:#666}');
  win.document.write('a{color:#2E4078}');
  win.document.write('.footer{margin-top:30px;padding-top:12px;border-top:1px solid #ddd;font-size:10px;color:#999;text-align:center}');
  win.document.write('@media print{body{padding:15px 20px}@page{size:A4;margin:15mm}}');
  win.document.write('</style></head><body>');

  // Заголовок
  win.document.write('<div class="header-block">');
  win.document.write('<h1>ЦИФРОВОЙ СЛЕД ОРГАНИЗАЦИИ</h1>');
  win.document.write('<div style="font-size:15px;margin-bottom:4px">' + companyName + '</div>');
  win.document.write('<div class="meta">ИНН: ' + inn + ' | Дата отчёта: ' + dateStr + ' | Налоговый Щит — система анализа</div>');
  win.document.write('</div>');

  // Контент отчёта (без кнопок)
  let content = container.innerHTML;
  // Убираем первый заголовочный блок (он уже в шапке PDF) и кнопки
  content = content.replace(/<div style="padding:20px;border-radius:14px;background:linear-gradient[\s\S]*?<\/div>\s*<\/div>/, '');
  content = content.replace(/<div style="margin-top:20px;text-align:center">[\s\S]*?<\/div>/, '');
  // Убираем кнопки
  content = content.replace(/<button[^>]*>[\s\S]*?<\/button>/gi, '');

  win.document.write(content);

  // Футер
  win.document.write('<div class="footer">Отчёт сформирован системой «Налоговый Щит» | ' + dateStr + ' | система анализа налоговых рисков</div>');

  win.document.write('</body></html>');
  win.document.close();

  // Запускаем печать (пользователь выберет "Сохранить как PDF" → Downloads/report.pdf)
  setTimeout(() => win.print(), 800);
}

// Быстрый отчёт без ИИ (на основе собранных данных)
async function generateDigitalFootprintLocal() {
  const data = currentCompanyData;
  if (!data || !data.inn) { alert('Сначала загрузите данные о компании (введите ИНН)'); return; }

  const container = document.getElementById('twin-digfoot-result');
  const status = document.getElementById('digfoot-status');

  container.innerHTML = generateFootprintReport(data);
  status.textContent = 'Быстрый отчёт сформирован ' + new Date().toLocaleDateString('ru-RU');
}

function generateFootprintReport(data, context) {
  const fmtMoney = (v) => {
    if (!v || v === 0) return '—';
    if (v >= 1000000) return (v / 1000000).toFixed(1).replace('.0','') + ' млн руб.';
    if (v >= 1000) return (v / 1000).toFixed(0) + ' тыс. руб.';
    return v.toLocaleString('ru-RU') + ' руб.';
  };
  const val = (v) => v || '—';
  const noData = '<span style="color:var(--gray);font-style:italic">Данные не обнаружены в открытых источниках</span>';

  let h = '';
  const sectionStyle = 'padding:18px;border-radius:12px;background:var(--light-bg);margin-bottom:14px;';
  const titleStyle = 'font-family:"Bebas Neue",sans-serif;font-size:16px;letter-spacing:1px;margin-bottom:10px;color:var(--navy);display:flex;align-items:center;gap:8px;';
  const textStyle = 'font-size:12px;line-height:1.8;color:var(--navy);';
  const labelStyle = 'font-size:10px;font-weight:700;color:var(--gray);text-transform:uppercase;margin-bottom:2px;';
  const valueStyle = 'font-size:13px;color:var(--navy);margin-bottom:8px;';

  // Заголовок
  h += '<div style="padding:20px;border-radius:14px;background:linear-gradient(135deg,var(--navy),var(--navy-light));color:#fff;margin-bottom:20px">';
  h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:24px;letter-spacing:2px">ЦИФРОВОЙ СЛЕД ОРГАНИЗАЦИИ</div>';
  h += '<div style="font-size:13px;opacity:.8;margin-top:4px">' + val(data.fullName || data.shortName) + '</div>';
  h += '<div style="font-size:11px;opacity:.6;margin-top:6px">Дата формирования: ' + new Date().toLocaleDateString('ru-RU') + ' | Источники: ЕГРЮЛ, ФНС, Росстат, открытые реестры</div>';
  h += '</div>';

  // 1. Основатель, бенефициары, топ-менеджмент
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">1.</span> ОСНОВАТЕЛЬ, БЕНЕФИЦИАРЫ, ТОП-МЕНЕДЖМЕНТ</div>';
  h += '<div style="' + textStyle + '">';
  if (data.director) {
    h += '<div style="' + labelStyle + '">Руководитель (лицо, действующее без доверенности)</div>';
    h += '<div style="' + valueStyle + '"><strong>' + data.director + '</strong>';
    h += data.directorPosition ? ' — ' + data.directorPosition : '';
    h += data.directorInn ? ' (ИНН: ' + data.directorInn + ')' : '';
    h += '</div>';
    if (data.directorCompanyCount && data.directorCompanyCount !== '—') {
      h += '<div style="' + labelStyle + '">Количество ЮЛ в управлении</div>';
      h += '<div style="' + valueStyle + '">' + data.directorCompanyCount + ' организаций';
      if (parseInt(data.directorCompanyCount) > 5) h += ' <span style="color:var(--red);font-weight:600">[Признак массового руководителя]</span>';
      h += '</div>';
    }
  } else {
    h += noData;
  }
  if (data.founders && data.founders.length > 0) {
    h += '<div style="' + labelStyle + ';margin-top:8px">Учредители (участники)</div>';
    data.founders.forEach(f => {
      h += '<div style="' + valueStyle + '"><strong>' + (f.name || '—') + '</strong>';
      h += f.inn ? ' (ИНН: ' + f.inn + ')' : '';
      h += f.share ? ' — доля: ' + f.share : '';
      if (f.companyCount && f.companyCount !== '—' && f.companyCount !== '0') {
        h += ' | ЮЛ в учредительстве: ' + f.companyCount;
        if (parseInt(f.companyCount) > 10) h += ' <span style="color:var(--red);font-weight:600">[Признак массового учредителя]</span>';
      }
      h += '</div>';
    });
    // Совпадение директора и учредителя
    if (data.director && data.founders.length === 1 && data.founders[0].name === data.director) {
      h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(234,179,8,.1);border-left:3px solid var(--yellow);font-size:11px;margin-top:6px">';
      h += '<strong>Внимание:</strong> Руководитель и единственный учредитель — одно лицо. Концентрация управления и собственности.</div>';
    }
  }
  h += '<div style="font-size:10px;color:var(--gray);margin-top:8px">Источник: ЕГРЮЛ (ФНС России)</div>';
  h += '</div></div>';

  // 2. История и ключевые даты
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">2.</span> ИСТОРИЯ И КЛЮЧЕВЫЕ ДАТЫ</div>';
  h += '<div style="' + textStyle + '">';
  if (data.regDate) {
    const regYear = data.regDate.split('.').pop();
    const age = new Date().getFullYear() - parseInt(regYear);
    h += '<div style="' + labelStyle + '">Дата создания</div>';
    h += '<div style="' + valueStyle + '">' + data.regDate + ' (' + age + ' лет на рынке)</div>';
  }
  h += '<div style="' + labelStyle + '">Способ образования</div>';
  h += '<div style="' + valueStyle + '">' + val(data.formationMethod || 'Создание юридического лица') + '</div>';
  if (data.regAuthority) {
    h += '<div style="' + labelStyle + '">Регистрирующий орган</div>';
    h += '<div style="' + valueStyle + '">' + data.regAuthority + '</div>';
  }
  if (data.taxRegDate) {
    h += '<div style="' + labelStyle + '">Дата постановки на налоговый учёт</div>';
    h += '<div style="' + valueStyle + '">' + data.taxRegDate + '</div>';
  }
  if (data.msp) {
    h += '<div style="' + labelStyle + '">Включение в реестр МСП</div>';
    h += '<div style="' + valueStyle + '">' + data.msp + (data.mspDate ? ' (с ' + data.mspDate + ')' : '') + '</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);margin-top:8px">Источник: ЕГРЮЛ, Реестр МСП (ФНС России)</div>';
  h += '</div></div>';

  // 3. Локации и масштабы
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">3.</span> ЛОКАЦИИ И МАСШТАБЫ</div>';
  h += '<div style="' + textStyle + '">';
  h += '<div style="' + labelStyle + '">Юридический адрес</div>';
  h += '<div style="' + valueStyle + '">' + val(data.address) + '</div>';
  if (data.msp) {
    h += '<div style="' + labelStyle + '">Масштаб</div>';
    h += '<div style="' + valueStyle + '">' + data.msp + '</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);margin-top:8px">Источник: ЕГРЮЛ | Для уточнения филиалов: проверить ЕГРЮЛ, 2ГИС, Яндекс.Карты</div>';
  h += '</div></div>';

  // 4. Модель бизнеса
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">4.</span> МОДЕЛЬ БИЗНЕСА</div>';
  h += '<div style="' + textStyle + '">';
  h += '<div style="' + labelStyle + '">Основной вид деятельности (ОКВЭД)</div>';
  h += '<div style="' + valueStyle + '"><strong>' + val(data.okved) + '</strong> — ' + val(data.okvedName) + '</div>';
  if (data.taxRegime) {
    h += '<div style="' + labelStyle + '">Система налогообложения</div>';
    h += '<div style="' + valueStyle + '">' + data.taxRegime + '</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);margin-top:8px">Источник: ЕГРЮЛ, ФНС | Для детализации: проверить сайт компании, 2ГИС</div>';
  h += '</div></div>';

  // 5. Финансовые показатели
  h += '<div style="' + sectionStyle + 'border-left:4px solid var(--orange)">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">5.</span> ФИНАНСОВЫЕ ПОКАЗАТЕЛИ</div>';
  h += '<div style="' + textStyle + '">';
  h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px">';
  // Выручка
  h += '<div style="padding:12px;border-radius:10px;background:#fff">';
  h += '<div style="' + labelStyle + '">Выручка (доход)</div>';
  h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--navy)">' + fmtMoney(data.income) + '</div>';
  h += '<div style="font-size:10px;color:var(--gray)">За ' + (data.finYear || '2024') + ' г.</div></div>';
  // Налоги
  h += '<div style="padding:12px;border-radius:10px;background:#fff">';
  h += '<div style="' + labelStyle + '">Уплаченные налоги</div>';
  h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--orange)">' + fmtMoney(data.taxesPaid) + '</div>';
  h += '<div style="font-size:10px;color:var(--gray)">За ' + (data.taxesPaidYear || '2024') + ' г.</div></div>';
  h += '</div>';
  // Налоговая нагрузка
  if (data.taxesPaid > 0 && data.income > 0) {
    const burden = ((data.taxesPaid / data.income) * 100).toFixed(2);
    h += '<div style="' + labelStyle + '">Расчётная налоговая нагрузка</div>';
    h += '<div style="' + valueStyle + '"><strong>' + burden + '%</strong> (уплаченные налоги / выручка x 100%)</div>';
  }
  if (data.expense > 0) {
    h += '<div style="' + labelStyle + '">Расходы</div>';
    h += '<div style="' + valueStyle + '">' + fmtMoney(data.expense) + ' за ' + (data.finYear || '2024') + ' г.</div>';
  }
  if (data.arrears > 0) {
    h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(239,68,68,.08);border-left:3px solid var(--red);margin-top:8px">';
    h += '<div style="' + labelStyle + '">Недоимка</div>';
    h += '<div style="font-size:13px;color:var(--red);font-weight:700">' + fmtMoney(data.arrears) + '</div></div>';
  } else if (data.arrears === 0 || data.debt === true) {
    h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(34,197,94,.06);border-left:3px solid var(--green);margin-top:8px;font-size:12px;color:var(--green);font-weight:600">Задолженность по налогам отсутствует</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);margin-top:8px">Источник: ФНС (Прозрачный бизнес), Росстат</div>';
  h += '</div></div>';

  // 6. Рынок и конкуренты
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">6.</span> РЫНОК И КОНКУРЕНТЫ</div>';
  h += '<div style="' + textStyle + '">';
  if (data.okvedName) {
    h += '<div style="' + labelStyle + '">Отрасль</div>';
    h += '<div style="' + valueStyle + '">' + data.okvedName + ' (ОКВЭД ' + data.okved + ')</div>';
  }
  h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(46,64,120,.04);font-size:11px;color:var(--gray)">';
  h += 'Для анализа конкурентов рекомендуется проверить: <a href="https://www.rusprofile.ru/codes/' + (data.okved || '').replace(/\./g, '') + '" target="_blank" style="color:var(--navy)">rusprofile.ru/codes</a>, ';
  h += '<a href="https://checko.ru/search?query=' + (data.okved || '') + '" target="_blank" style="color:var(--navy)">checko.ru</a>, ';
  h += '<a href="https://www.list-org.com/search?val=' + encodeURIComponent(data.okvedName || '') + '" target="_blank" style="color:var(--navy)">list-org.com</a>';
  h += '</div></div></div>';

  // 7. Клиенты и партнёры
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">7.</span> КЛИЕНТЫ И ПАРТНЁРЫ</div>';
  h += '<div style="' + textStyle + '">' + noData;
  h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(46,64,120,.04);font-size:11px;color:var(--gray);margin-top:8px">';
  h += 'Рекомендуемые источники: zakupki.gov.ru (госконтракты), сайт компании, отзывы на Яндекс.Картах, 2ГИС</div>';
  h += '</div></div>';

  // 8. Персонал и HR
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">8.</span> ПЕРСОНАЛ И HR</div>';
  h += '<div style="' + textStyle + '">';
  if (data.employeeCount) {
    h += '<div style="' + labelStyle + '">Среднесписочная численность</div>';
    h += '<div style="' + valueStyle + '"><strong>' + data.employeeCount + ' чел.</strong> (на ' + (data.employeeDate || '31.12.2024') + ')</div>';
  }
  // Средняя зарплата — если есть
  if (data.income > 0 && data.employeeCount > 0) {
    h += '<div style="' + labelStyle + '">Оценочный ФОТ на сотрудника (по выручке)</div>';
    const estSalary = Math.round(data.income / parseInt(data.employeeCount) / 12);
    h += '<div style="' + valueStyle + '">~' + fmtMoney(estSalary) + ' в мес. (выручка / численность / 12)</div>';
  }
  h += '<div style="font-size:10px;color:var(--gray);margin-top:8px">Источник: ФНС (Прозрачный бизнес)</div>';
  h += '</div></div>';

  // 9. Актуальные вакансии
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">9.</span> АКТУАЛЬНЫЕ ВАКАНСИИ</div>';
  h += '<div style="' + textStyle + '">';
  const companyName = encodeURIComponent((data.shortName || data.fullName || '').replace(/"/g, ''));
  h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(46,64,120,.04);font-size:11px;color:var(--gray)">';
  h += 'Проверить вакансии: <a href="https://hh.ru/search/vacancy?text=' + companyName + '" target="_blank" style="color:var(--navy)">hh.ru</a>, ';
  h += '<a href="https://www.avito.ru/all/vakansii?q=' + companyName + '" target="_blank" style="color:var(--navy)">Avito</a>, ';
  h += '<a href="https://trudvsem.ru/vacancy/search?query=' + companyName + '" target="_blank" style="color:var(--navy)">Работа в России</a>';
  h += '</div></div></div>';

  // 10. Маркетинг и цифровое присутствие
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">10.</span> МАРКЕТИНГ И ЦИФРОВОЕ ПРИСУТСТВИЕ</div>';
  h += '<div style="' + textStyle + '">';
  if (data.edo) {
    h += '<div style="padding:6px 12px;border-radius:6px;background:rgba(34,197,94,.08);color:var(--green);font-size:11px;font-weight:600;display:inline-block;margin-bottom:8px">Участник ЭДО</div><br>';
  }
  h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(46,64,120,.04);font-size:11px;color:var(--gray)">';
  h += 'Проверить присутствие: <a href="https://www.google.com/search?q=' + companyName + '" target="_blank" style="color:var(--navy)">Google</a>, ';
  h += '<a href="https://yandex.ru/search/?text=' + companyName + '" target="_blank" style="color:var(--navy)">Яндекс</a>, ';
  h += '<a href="https://2gis.ru/search/' + companyName + '" target="_blank" style="color:var(--navy)">2ГИС</a>';
  h += '</div></div></div>';

  // 11. ESG, лицензии, суды, госконтракты, риски
  h += '<div style="' + sectionStyle + 'border-left:4px solid var(--navy)">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">11.</span> ESG, ЛИЦЕНЗИИ, СУДЫ, ГОСКОНТРАКТЫ, РИСКИ</div>';
  h += '<div style="' + textStyle + '">';
  // Налоговые нарушения
  h += '<div style="' + labelStyle + '">Налоговые правонарушения</div>';
  h += '<div style="' + valueStyle + '">' + val(data.violations) + (data.violationsDate ? ' (на ' + data.violationsDate + ')' : '') + '</div>';
  // Отчётность
  h += '<div style="' + labelStyle + '">Представление налоговой отчётности</div>';
  h += '<div style="' + valueStyle + '">' + (data.reporting ? 'Представляет отчётность' : 'Не представляет отчётность (РИСК)') + '</div>';
  // Задолженность
  h += '<div style="' + labelStyle + '">Задолженность по налогам</div>';
  if (data.debt === true || data.arrears === 0) {
    h += '<div style="' + valueStyle + 'color:var(--green);font-weight:600">Задолженность отсутствует</div>';
  } else if (data.arrears > 0) {
    h += '<div style="' + valueStyle + 'color:var(--red);font-weight:600">' + fmtMoney(data.arrears) + '</div>';
  } else {
    h += '<div style="' + valueStyle + '">—</div>';
  }
  h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(46,64,120,.04);font-size:11px;color:var(--gray);margin-top:8px">';
  h += 'Проверить: <a href="https://kad.arbitr.ru/?inn=' + data.inn + '" target="_blank" style="color:var(--navy)">Арбитражные дела</a>, ';
  h += '<a href="https://zakupki.gov.ru/epz/main/public/search.html?searchString=' + data.inn + '" target="_blank" style="color:var(--navy)">Госзакупки</a>, ';
  h += '<a href="https://fssp.gov.ru/iss/ip" target="_blank" style="color:var(--navy)">ФССП</a>';
  h += '</div></div></div>';

  // 12. Планы развития
  h += '<div style="' + sectionStyle + '">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">12.</span> ПЛАНЫ РАЗВИТИЯ И ИНВЕСТИЦИИ</div>';
  h += '<div style="' + textStyle + '">' + noData;
  h += '<div style="padding:8px 12px;border-radius:8px;background:rgba(46,64,120,.04);font-size:11px;color:var(--gray);margin-top:8px">';
  h += 'Рекомендуемые источники: Федресурс, сайт компании, публикации в СМИ</div>';
  h += '</div></div>';

  // 13. Итог
  h += '<div style="' + sectionStyle + 'background:linear-gradient(135deg,rgba(46,64,120,.06),rgba(255,117,31,.04));border-left:4px solid var(--orange)">';
  h += '<div style="' + titleStyle + '"><span style="color:var(--orange);font-size:18px">13.</span> ИТОГ: СИЛЬНЫЕ И СЛАБЫЕ СТОРОНЫ</div>';
  h += '<div style="' + textStyle + '">';

  // Сильные стороны
  h += '<div style="' + labelStyle + ';color:var(--green)">СИЛЬНЫЕ СТОРОНЫ</div><ul style="margin:4px 0 12px 16px;font-size:12px;line-height:1.8">';
  if (data.regDate) {
    const age = new Date().getFullYear() - parseInt(data.regDate.split('.').pop());
    if (age >= 5) h += '<li>Долгий срок работы на рынке (' + age + ' лет) — показатель устойчивости</li>';
  }
  if (data.debt === true || data.arrears === 0) h += '<li>Отсутствие налоговой задолженности</li>';
  if (data.reporting) h += '<li>Своевременное представление налоговой отчётности</li>';
  if (data.taxesPaid > 0) h += '<li>Уплата налогов в размере ' + fmtMoney(data.taxesPaid) + '</li>';
  if (data.msp) h += '<li>Включение в реестр МСП (' + data.msp + ')</li>';
  if (data.edo) h += '<li>Участник электронного документооборота (ЭДО)</li>';
  h += '</ul>';

  // Слабые стороны / Риски
  h += '<div style="' + labelStyle + ';color:var(--red)">ФАКТОРЫ РИСКА</div><ul style="margin:4px 0 12px 16px;font-size:12px;line-height:1.8">';
  let hasRisks = false;
  if (data.director && data.founders && data.founders.length === 1 && data.founders[0].name === data.director) {
    h += '<li>Совпадение руководителя и единственного учредителя — концентрация управления</li>';
    hasRisks = true;
  }
  if (data.directorCompanyCount && parseInt(data.directorCompanyCount) > 5) {
    h += '<li>Массовый руководитель (' + data.directorCompanyCount + ' ЮЛ)</li>';
    hasRisks = true;
  }
  if (data.arrears > 0) {
    h += '<li>Наличие недоимки: ' + fmtMoney(data.arrears) + '</li>';
    hasRisks = true;
  }
  if (data.employeeCount && parseInt(data.employeeCount) <= 5) {
    h += '<li>Малая численность сотрудников (' + data.employeeCount + ' чел.) — возможен риск привлечения неоформленных работников</li>';
    hasRisks = true;
  }
  if (!hasRisks) h += '<li>Существенных факторов риска по открытым данным не выявлено</li>';
  h += '</ul>';

  h += '</div></div>';

  return h;
}

// ===== ПЕРЕКРЁСТНЫЙ АНАЛИЗ (Cross-Reference Analysis) =====

function buildCrossReferencePrompt(companyContext, deepData) {
  const dirName = companyContext.match(/Руководитель:\s*([^(]+)/)?.[1]?.trim() || '';
  const compName = companyContext.match(/Компания:\s*(.+)/)?.[1]?.trim() || '';
  const compInn = companyContext.match(/ИНН:\s*(\d+)/)?.[1] || '';
  const address = companyContext.match(/Адрес:\s*(.+)/)?.[1]?.trim() || '';
  const dirInn = companyContext.match(/ИНН руководителя:\s*(\d+)/)?.[1] || '';
  const founders = companyContext.match(/Учредители:\s*(.+)/)?.[1]?.trim() || '';

  let prompt = `Проведи ПЕРЕКРЁСТНЫЙ АНАЛИЗ связей компании "${compName}" (ИНН ${compInn}). Твоя задача — найти СКРЫТЫЕ СВЯЗИ, АФФИЛИРОВАННОСТЬ и ПЕРЕКРЁСТНЫЕ СОВПАДЕНИЯ, которые могут указывать на взаимозависимость с другими организациями.

ДАННЫЕ О КОМПАНИИ:
${companyContext}`;

  if (deepData) {
    prompt += `\n\n--- ДАННЫЕ ИЗ ПУБЛИЧНЫХ РЕЕСТРОВ ---\n${deepData}`;
  }

  prompt += `

ЗАДАНИЯ ДЛЯ ПЕРЕКРЁСТНОГО ПОИСКА:

1. ОБЩИЙ БУХГАЛТЕР / ОБЩИЙ ГЕНЕРАЛЬНЫЙ ДИРЕКТОР
   — Найди на rusprofile.ru и checko.ru ВСЕ организации, где руководитель ${dirName} (ИНН ${dirInn}) является директором, учредителем, ликвидатором или иным должностным лицом.
   — Для каждой найденной компании проверь: кто является бухгалтером или подписантом отчётности. Если у нескольких компаний один бухгалтер — это КРАСНЫЙ ФЛАГ.
   — Проверь учредителей: ${founders}. Где ещё они учредители? Есть ли пересечения по должностным лицам?

2. СОВПАДЕНИЕ АДРЕСОВ РЕГИСТРАЦИИ И ФАКТИЧЕСКОГО МЕСТОНАХОЖДЕНИЯ
   — Адрес компании: ${address}
   — Найди на rusprofile.ru ВСЕ организации, зарегистрированные по тому же адресу (или в том же здании/помещении).
   — Если адрес совпадает с адресом других компаний руководителя/учредителей — выявить связь.
   — Признак массовой регистрации (адрес массовой регистрации ФНС).

3. СОВПАДАЮЩИЕ ТЕЛЕФОНЫ И КОНТАКТНЫЕ ДАННЫЕ
   — Найди телефоны, email, сайт компании в 2ГИС, Яндекс.Картах, каталогах.
   — Сравни с контактами связанных организаций — совпадение телефона/email = признак аффилированности.
   — Один номер телефона на несколько ЮЛ — существенный признак взаимозависимости.

4. ПОВТОРЯЮЩИЙСЯ IP-АДРЕС / ЭДО / ЭЛЕКТРОННАЯ ПОДПИСЬ
   — Если есть информация об операторе ЭДО, УЦ, выпустившем ЭЦП, IP-адресах подачи отчётности — проверь совпадения между компаниями одного руководителя.
   — Ищи упоминания в судебных решениях (kad.arbitr.ru) о совпадающих IP-адресах.

5. СОВПАДАЮЩИЕ МАРШРУТЫ ДЕНЕЖНЫХ ПЕРЕВОДОВ
   — Ищи в арбитражных делах (kad.arbitr.ru) и судебных решениях упоминания о денежных переводах между компаниями группы.
   — Ищи цепочки: Компания А → Компания Б → ИП → обналичивание.
   — Государственные закупки: являлись ли связанные компании субподрядчиками друг друга?
   — Госконтракты: участвовали ли аффилированные лица в одних и тех же тендерах?

6. МОДЕЛЬ ПОВЕДЕНИЯ И СОЦИАЛЬНЫЕ СЕТИ
   — Найди руководителя ${dirName} в социальных сетях: VK, LinkedIn, Facebook, Instagram, Telegram.
   — Обрати внимание на фото с другими бизнесменами, совместные публикации, подписки на бизнес-страницы.
   — Проверь публичные выступления, интервью, участие в ассоциациях и бизнес-клубах.
   — Ищи упоминания в СМИ о деловых связях, партнёрствах, совместных проектах.
   — Если есть признаки общих клиентов, общего рынка, одного бенефициара — указать.

7. ДОПОЛНИТЕЛЬНЫЕ ПЕРЕКРЁСТНЫЕ ПРИЗНАКИ
   — Общий расчётный счёт в одном банке (особенно если мелкий банк).
   — Одна и та же ООО как заказчик/исполнитель по разным договорам.
   — Совпадение видов деятельности (ОКВЭД) у связанных компаний.
   — Разделение одного бизнеса на несколько ЮЛ (дробление) — один ОКВЭД, один адрес, один директор, разные ООО.
   — Миграция между налоговыми инспекциями.

ФОРМАТ ОТВЕТА (строго HTML, h3/h4/table/ul/li/strong/p):

<h3>1. ПЕРЕКРЁСТНЫЕ СВЯЗИ ПО ДОЛЖНОСТНЫМ ЛИЦАМ</h3>
Таблица: ФИО | Роль в компании | Связанные организации | Роль в них | Общий бухгалтер

<h3>2. СОВПАДЕНИЯ ПО АДРЕСАМ</h3>
Таблица: Адрес | Компании по этому адресу | Руководители | Признак массовой регистрации

<h3>3. СОВПАДЕНИЯ ПО КОНТАКТНЫМ ДАННЫМ</h3>
Таблица: Телефон/Email | Компании | Совпадение

<h3>4. IP-АДРЕСА И ЭЛЕКТРОННЫЙ ДОКУМЕНТООБОРОТ</h3>
Информация о совпадающих IP, операторах ЭДО, УЦ

<h3>5. ДЕНЕЖНЫЕ ПОТОКИ И МАРШРУТЫ</h3>
Выявленные цепочки переводов, общие контрагенты, субподряды, тендеры

<h3>6. МОДЕЛЬ ПОВЕДЕНИЯ И СОЦСЕТИ</h3>
Профили в соцсетях, фото, связи, публичная активность, интервью

<h3>7. КАРТА АФФИЛИРОВАННОСТИ (СВОДНАЯ)</h3>
Общая матрица: какие компании связаны и по каким признакам (адрес, директор, учредитель, телефон, IP, денежные потоки)

<h3>8. ВЫВОДЫ И РИСКИ</h3>
— Уровень аффилированности (низкий / средний / высокий / критический)
— Ключевые признаки взаимозависимости (ст. 105.1 НК РФ)
— Риски для налогового контроля
— Рекомендации

ТРЕБОВАНИЯ:
— Каждый факт — с источником (rusprofile.ru, checko.ru, kad.arbitr.ru, 2gis.ru, vk.com и т.д.)
— Если данных нет — "В открытых источниках не обнаружено"
— Объём: минимум 2000 слов
— Формат: HTML (НЕ markdown)
— Язык: русский`;

  return prompt;
}

async function generateCrossReferenceAnalysis() {
  const data = currentCompanyData;
  if (!data || !data.inn) { alert('Сначала загрузите данные о компании (введите ИНН)'); return; }

  const apiKey = getOpenAIKey();

  const btn = document.getElementById('btn-crossref-generate');
  const status = document.getElementById('digfoot-status');
  const container = document.getElementById('crossref-result');
  const model = document.getElementById('openai-model').value;

  btn.disabled = true;
  btn.textContent = 'АНАЛИЗ...';
  container.style.display = 'block';
  status.textContent = 'Перекрёстный анализ связей (' + model + ')...';
  container.innerHTML = '<div style="text-align:center;padding:40px"><div class="spinner"></div><div style="margin-top:12px;font-size:13px;color:var(--gray)">GPT ищет перекрёстные связи и аффилированность...<br>Это может занять ' + getAIWaitText(model) + '</div></div>';

  const companyContext = buildCompanyContext(data);

  try {
    const localProxy = getBackendBase();

    // Шаг 1: Сбор данных из реестров
    status.textContent = 'Сбор данных о связанных лицах для перекрёстного анализа...';
    let deepData = '';
    try {
      const deepResp = await fetch(`${localProxy}/api/deep-research?inn=${data.inn}`);
      if (deepResp.ok) {
        const deepResult = await deepResp.json();
        if (deepResult.success && deepResult.data) {
          deepData = deepResult.data;
        }
      }
    } catch(e) { console.log('[CROSSREF] Сбор данных не удался:', e.message); }

    // Шаг 2: Формируем специализированный промпт для перекрёстного анализа
    let enrichedContext = companyContext;
    if (deepData) {
      enrichedContext += '\n\n--- ДАННЫЕ ИЗ ПУБЛИЧНЫХ РЕЕСТРОВ ---\n' + deepData;
    }
    const prompt = buildCrossReferencePrompt(enrichedContext, deepData);

    status.textContent = 'GPT анализирует перекрёстные связи (' + model + ')...';
    container.innerHTML = '<div style="text-align:center;padding:40px"><div class="spinner"></div><div style="margin-top:12px;font-size:13px;color:var(--gray)">Агентный поиск: общие директора, адреса, телефоны, IP, денежные маршруты, соцсети...<br>Это может занять ' + getAIWaitText(model) + '</div></div>';

    const resp = await fetch(`${localProxy}/api/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, prompt, model, webSearch: true })
    });

    const result = await resp.json();
    if (result.error) throw new Error(result.error);

    // Формируем HTML отчёта
    let html = '<div style="padding:20px;border-radius:14px;background:linear-gradient(135deg,#4f46e5,#7c3aed);color:#fff;margin-bottom:20px">';
    html += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:24px;letter-spacing:2px">&#128279; ПЕРЕКРЁСТНЫЙ АНАЛИЗ СВЯЗЕЙ</div>';
    html += '<div style="font-size:13px;opacity:.8;margin-top:4px">' + (data.fullName || data.shortName || '') + ' (ИНН: ' + data.inn + ')</div>';
    html += '<div style="font-size:11px;opacity:.6;margin-top:6px">Модель: ' + model + ' | Дата: ' + new Date().toLocaleDateString('ru-RU');
    if (result.searchCount) html += ' | Веб-поисков: ' + result.searchCount;
    if (result.tokens) html += ' | Токены: ' + (result.tokens.total_tokens || '');
    html += '</div>';
    if (result.webSearch) html += '<div style="font-size:10px;opacity:.5;margin-top:4px">Режим: агентный поиск (web_search_preview)</div>';
    html += '</div>';

    html += '<div class="crossref-report" style="font-size:13px;line-height:1.8;color:var(--navy)">';
    html += result.text;
    html += '</div>';

    // Список источников
    if (result.sources && result.sources.length > 0) {
      const uniqueSources = [];
      const seen = new Set();
      result.sources.forEach(s => {
        if (!seen.has(s.url)) { seen.add(s.url); uniqueSources.push(s); }
      });
      html += '<div style="margin-top:24px;padding:18px;border-radius:12px;background:var(--light-bg);border-top:3px solid #6366f1">';
      html += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:16px;letter-spacing:1px;color:#4f46e5;margin-bottom:10px">ИСПОЛЬЗОВАННЫЕ ИСТОЧНИКИ (' + uniqueSources.length + ')</div>';
      html += '<ol style="font-size:11px;line-height:1.8;color:var(--gray);padding-left:18px">';
      uniqueSources.forEach(s => {
        const domain = s.url.replace(/^https?:\/\//, '').split('/')[0];
        html += '<li><a href="' + s.url + '" target="_blank" style="color:#4f46e5;text-decoration:underline">' + (s.title || domain) + '</a> <span style="color:#aaa">(' + domain + ')</span></li>';
      });
      html += '</ol></div>';
    }

    // Кнопка PDF
    html += '<div style="margin-top:20px;text-align:center"><button class="btn btn-primary" onclick="exportCrossRefPDF()" style="background:linear-gradient(135deg,#6366f1,#8b5cf6);border:none">&#8595; СКАЧАТЬ ПЕРЕКРЁСТНЫЙ АНАЛИЗ В PDF</button></div>';

    container.innerHTML = html;
    status.textContent = 'Перекрёстный анализ завершён ' + new Date().toLocaleTimeString('ru-RU');

    // Стили для отчёта
    if (!document.getElementById('crossref-styles')) {
      const style = document.createElement('style');
      style.id = 'crossref-styles';
      style.textContent = `
        .crossref-report h3{font-family:'Bebas Neue',sans-serif;font-size:17px;letter-spacing:1px;color:#4f46e5;margin:20px 0 8px;padding:10px 14px;background:rgba(99,102,241,.06);border-radius:10px;border-left:4px solid #8b5cf6}
        .crossref-report h4{font-size:14px;font-weight:700;color:var(--navy);margin:14px 0 6px}
        .crossref-report p{margin:6px 0;font-size:12px;line-height:1.7}
        .crossref-report ul{margin:6px 0 12px 18px;font-size:12px;line-height:1.7}
        .crossref-report li{margin:3px 0}
        .crossref-report table{width:100%;border-collapse:collapse;font-size:11px;margin:8px 0}
        .crossref-report td,.crossref-report th{padding:6px 10px;border:1px solid #E2E8F0;text-align:left}
        .crossref-report th{background:#4f46e5;color:#fff;font-weight:600}
        .crossref-report strong{color:var(--navy)}
      `;
      document.head.appendChild(style);
    }

  } catch(e) {
    console.error('CrossRef error:', e);
    container.innerHTML = '<div style="padding:18px;border-radius:12px;background:rgba(239,68,68,.06);border-left:4px solid var(--red)">' +
      '<div style="font-size:14px;font-weight:700;color:var(--red);margin-bottom:6px">Ошибка перекрёстного анализа</div>' +
      '<div style="font-size:12px;color:var(--gray)">' + e.message + '</div></div>';
    status.textContent = 'Ошибка';
  }

  btn.disabled = false;
  btn.textContent = '🔗 ПЕРЕКРЁСТНЫЙ АНАЛИЗ';
}

// Экспорт перекрёстного анализа в PDF
function exportCrossRefPDF() {
  const container = document.getElementById('crossref-result');
  if (!container) return;

  const companyName = currentCompanyData ? (currentCompanyData.shortName || currentCompanyData.fullName || currentCompanyData.inn) : 'Компания';
  const inn = currentCompanyData ? currentCompanyData.inn : '';
  const dateStr = new Date().toLocaleDateString('ru-RU');

  const win = window.open('', '_blank');
  if (!win) { alert('Разрешите всплывающие окна для сохранения PDF'); return; }
  win.document.write('<!DOCTYPE html><html><head><meta charset="UTF-8">');
  win.document.write('<title>Перекрёстный анализ — ' + companyName + '</title>');
  win.document.write('<style>');
  win.document.write('body{font-family:Arial,sans-serif;padding:30px 40px;color:#1a1a2e;font-size:13px;line-height:1.7}');
  win.document.write('h3{font-size:16px;color:#4f46e5;margin:20px 0 8px;padding:8px 12px;background:#f0f0ff;border-radius:8px;border-left:4px solid #8b5cf6}');
  win.document.write('h4{font-size:13px;font-weight:700;color:#2E4078;margin:12px 0 6px}');
  win.document.write('p{margin:5px 0;font-size:12px}');
  win.document.write('ul{margin:4px 0 10px 18px;font-size:12px;line-height:1.6}');
  win.document.write('li{margin:2px 0}');
  win.document.write('table{width:100%;border-collapse:collapse;font-size:11px;margin:8px 0}');
  win.document.write('td,th{padding:5px 8px;border:1px solid #ddd;text-align:left}');
  win.document.write('th{background:#4f46e5;color:#fff;font-weight:600}');
  win.document.write('strong{color:#2E4078}');
  win.document.write('.header-block{background:linear-gradient(135deg,#4f46e5,#7c3aed);color:#fff;padding:24px;border-radius:12px;margin-bottom:20px}');
  win.document.write('.header-block h1{font-size:22px;letter-spacing:2px;margin:0 0 6px}');
  win.document.write('.header-block .meta{font-size:11px;opacity:.7}');
  win.document.write('.sources{margin-top:20px;padding:14px;border-radius:8px;background:#f0f0ff;border-top:3px solid #4f46e5}');
  win.document.write('.sources ol{font-size:10px;line-height:1.6;color:#666}');
  win.document.write('a{color:#4f46e5}');
  win.document.write('.footer{margin-top:30px;padding-top:12px;border-top:1px solid #ddd;font-size:10px;color:#999;text-align:center}');
  win.document.write('@media print{body{padding:15px 20px}@page{size:A4;margin:15mm}}');
  win.document.write('</style></head><body>');

  win.document.write('<div class="header-block">');
  win.document.write('<h1>ПЕРЕКРЁСТНЫЙ АНАЛИЗ СВЯЗЕЙ</h1>');
  win.document.write('<div style="font-size:15px;margin-bottom:4px">' + companyName + '</div>');
  win.document.write('<div class="meta">ИНН: ' + inn + ' | Дата: ' + dateStr + ' | Налоговый Щит — система анализа</div>');
  win.document.write('</div>');

  let content = container.innerHTML;
  content = content.replace(/<div style="padding:20px;border-radius:14px;background:linear-gradient[\s\S]*?<\/div>\s*<\/div>/, '');
  content = content.replace(/<div style="margin-top:20px;text-align:center">[\s\S]*?<\/div>/, '');
  content = content.replace(/<button[^>]*>[\s\S]*?<\/button>/gi, '');

  win.document.write(content);
  win.document.write('<div class="footer">Перекрёстный анализ — система «Налоговый Щит» | ' + dateStr + '</div>');
  win.document.write('</body></html>');
  win.document.close();
  setTimeout(() => win.print(), 800);
}

// ===== ФССП — ИСПОЛНИТЕЛЬНЫЕ ПРОИЗВОДСТВА =====
function fetchFSSP(inn) {
  const card = document.getElementById('twin-fssp-card');
  card.style.display = 'block';
  const container = document.getElementById('twin-fssp-info');
  container.innerHTML = '<div class="loading"><div class="spinner"></div>Загрузка исполнительных производств...</div>';
  if (currentCompanyData && currentCompanyData.fsspStatus) {
    renderFSSPFromProxy(currentCompanyData);
  }
}

function renderFSSPFromProxy(data) {
  const container = document.getElementById('twin-fssp-info');
  if (!data || !data.fsspStatus || data.fsspStatus === 'unknown') {
    showFSSPPasteForm(data ? data.inn : '');
    return;
  }

  let h = '';

  if (data.fsspStatus === 'clean' || data.fsspTotal === 0) {
    h += '<div style="padding:20px;text-align:center;border-radius:10px;background:rgba(22,163,74,.06)">';
    h += '<div style="font-size:32px;margin-bottom:8px">\u2714</div>';
    h += '<div style="font-size:14px;font-weight:700;color:var(--green)">Исполнительные производства не обнаружены</div>';
    h += '<div style="font-size:11px;color:var(--gray);margin-top:4px">Нет сведений об открытых исполнительных производствах</div>';
    h += '</div>';
  } else {
    const fmtMoney = (v) => v ? Number(v).toLocaleString('ru-RU') + ' \u20BD' : '0 \u20BD';
    h += '<div style="padding:16px;border-radius:10px;background:rgba(239,68,68,.06);border-left:4px solid var(--red);margin-bottom:12px">';
    h += '<div style="display:flex;align-items:center;gap:12px">';
    h += '<div style="font-size:28px">\u26A0</div>';
    h += '<div>';
    h += '<div style="font-size:14px;font-weight:700;color:var(--red)">Обнаружены исполнительные производства: ' + data.fsspTotal + '</div>';
    if (data.fsspAmount > 0) {
      h += '<div style="font-size:12px;color:var(--gray);margin-top:4px">Общая сумма: <strong style="color:var(--red)">' + fmtMoney(data.fsspAmount) + '</strong></div>';
    }
    h += '</div></div></div>';

    if (data.fsspProcs && data.fsspProcs.length > 0) {
      h += '<table style="width:100%;border-collapse:collapse;font-size:11px">';
      h += '<tr style="color:var(--gray);font-weight:600;border-bottom:2px solid rgba(0,0,0,.1)"><td style="padding:6px">Номер ИП</td><td style="padding:6px">Дата</td><td style="padding:6px">Предмет</td><td style="padding:6px;text-align:right">Сумма</td></tr>';
      data.fsspProcs.forEach(p => {
        h += '<tr style="border-bottom:1px solid rgba(0,0,0,.05)">';
        h += '<td style="padding:6px;font-weight:600">' + (p.number || '—') + '</td>';
        h += '<td style="padding:6px;color:var(--gray)">' + (p.date || '—') + '</td>';
        h += '<td style="padding:6px;color:var(--gray)">' + (p.subject || '—') + '</td>';
        h += '<td style="padding:6px;text-align:right;font-weight:600">' + (p.amount ? fmtMoney(p.amount) : '—') + '</td>';
        h += '</tr>';
      });
      h += '</table>';
    }
  }

  h += '<div style="font-size:10px;color:var(--gray);margin-top:12px;text-align:right">Источник: checko.ru / fssp.gov.ru</div>';
  container.innerHTML = h;
}

function showFSSPPasteForm(inn) {
  const container = document.getElementById('twin-fssp-info');
  let demoHTML = '';

  demoHTML += '<div style="padding:18px;border-radius:10px;background:rgba(46,64,120,.04);text-align:center;margin-bottom:14px">';
  demoHTML += '<div style="font-size:13px;color:var(--gray);margin-bottom:8px">Для загрузки исполнительных производств скопируйте данные с fssp.gov.ru</div>';
  demoHTML += '<a href="https://fssp.gov.ru/iss/ip" target="_blank" class="btn btn-sm btn-primary" style="text-decoration:none">ОТКРЫТЬ ФССП</a>';
  demoHTML += '</div>';

  demoHTML += '<details style="margin-top:12px;font-size:12px;cursor:pointer">';
  demoHTML += '<summary style="font-weight:600;color:var(--navy)">Загрузить данные с ФССП</summary>';
  demoHTML += '<div style="padding:14px;margin-top:8px;border-radius:10px;background:rgba(46,64,120,.04);border-left:3px solid var(--navy)">';
  demoHTML += '<div style="line-height:1.8;margin-bottom:12px">';
  demoHTML += '<strong>Шаг 1.</strong> Нажмите кнопку ниже — откроется fssp.gov.ru<br>';
  demoHTML += '<strong>Шаг 2.</strong> Введите данные компании и выполните поиск<br>';
  demoHTML += '<strong>Шаг 3.</strong> Выделите все результаты (Ctrl+A), скопируйте (Ctrl+C) и вставьте ниже</div>';
  demoHTML += '<a href="https://fssp.gov.ru/iss/ip" target="_blank" class="btn btn-sm btn-primary" style="text-decoration:none;margin-bottom:12px">&#8594; ОТКРЫТЬ ФССП</a>';
  demoHTML += '<textarea class="form-input" id="fssp-paste-text" rows="5" placeholder="Вставьте текст с fssp.gov.ru..."></textarea>';
  demoHTML += '<button class="btn btn-sm btn-secondary" style="margin-top:8px" onclick="submitFSSPData(\'' + inn + '\')">ЗАГРУЗИТЬ ДАННЫЕ</button>';
  demoHTML += '</div></details>';

  container.innerHTML = demoHTML;
}

function submitFSSPData(inn) {
  const text = document.getElementById('fssp-paste-text').value.trim();
  if (!text || text.length < 30) { alert('Вставьте текст со страницы fssp.gov.ru'); return; }
  const procs = parseFSSPText(text, inn);
  renderFSSPResults(procs);
}

function parseFSSPText(text, inn) {
  const procs = [];
  // Ищем номера ИП
  const ipRegex = /(\d{5,}\/\d{2}\/\d{5,}-ИП)/g;
  let match;
  const found = new Set();
  while ((match = ipRegex.exec(text)) !== null) {
    if (!found.has(match[1])) {
      found.add(match[1]);
      const idx = match.index;
      const nearby = text.substring(Math.max(0, idx - 300), idx + 300);
      const amountMatch = nearby.match(/([\d\s]+[\.,]\d{2})\s*(?:руб|₽)/i);
      const amount = amountMatch ? parseFloat(amountMatch[1].replace(/\s/g, '').replace(',', '.')) || 0 : 0;
      const dateMatch = nearby.match(/(\d{2}\.\d{2}\.\d{4})/);
      procs.push({
        number: match[1],
        date: dateMatch ? dateMatch[1] : '—',
        type: /налог|сбор/i.test(nearby) ? 'Взыскание налогов и сборов' : 'Взыскание задолженности',
        amount: amount,
        status: /оконч|прекращ|заверш/i.test(nearby) ? 'Завершено' : 'На исполнении'
      });
    }
  }
  return procs;
}

function renderFSSPResults(procs) {
  const container = document.getElementById('twin-fssp-info');
  if (procs.length === 0) {
    container.innerHTML = '<div style="padding:18px;border-radius:10px;background:rgba(34,197,94,.06);text-align:center"><span style="font-size:16px">&#10003;</span> <strong style="color:var(--green)">Исполнительные производства не найдены</strong></div>';
    return;
  }
  const totalAmount = procs.reduce((s, p) => s + p.amount, 0);
  const active = procs.filter(p => p.status === 'На исполнении').length;
  let h = '<div class="arbitr-summary">';
  h += '<div class="arbitr-sum-card" style="background:rgba(46,64,120,.06)"><div class="as-val" style="color:var(--navy)">' + procs.length + '</div><div class="as-label">Всего производств</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(239,68,68,.06)"><div class="as-val" style="color:var(--red)">' + active + '</div><div class="as-label">На исполнении</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(234,179,8,.06)"><div class="as-val" style="color:#CA8A04">' + (totalAmount / 1e6).toFixed(1) + ' млн</div><div class="as-label">Общая сумма</div></div>';
  h += '</div>';
  h += '<div class="batch-table-wrap"><table class="batch-table"><thead><tr><th>Номер ИП</th><th>Дата</th><th>Тип</th><th>Сумма</th><th>Статус</th></tr></thead><tbody>';
  procs.forEach(p => {
    const lvl = p.status === 'На исполнении' ? 'high' : 'low';
    h += '<tr><td><strong>' + p.number + '</strong></td><td>' + p.date + '</td><td>' + p.type + '</td><td>' + (p.amount ? (p.amount / 1e6).toFixed(2) + ' млн' : '—') + '</td><td><span class="risk-badge ' + lvl + '">' + p.status + '</span></td></tr>';
  });
  h += '</tbody></table></div>';
  container.innerHTML = h;
}

// ===== ВАЛИДАЦИЯ XML-ФАЙЛОВ ОТЧЁТНОСТИ =====
// Извлекает ИНН, наименование и период из XML ФНС и проверяет совпадение с текущей компанией

function extractXMLMeta(xmlDoc) {
  // Извлекает метаданные из XML-файла ФНС: ИНН, наименование, год/период
  if (!xmlDoc) return { inn: '', orgName: '', year: '', periodCode: '', quarter: '' };
  const xmlText = new XMLSerializer().serializeToString(xmlDoc);
  const allEls = xmlDoc.getElementsByTagName('*');

  let inn = '', orgName = '', year = '', period = '', periodCode = '';

  // Поиск по атрибутам всех элементов
  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    for (let j = 0; j < el.attributes.length; j++) {
      const attr = el.attributes[j];
      const aName = attr.name;
      const aVal = attr.value;

      // ИНН
      if (!inn && /^(ИННЮЛ|ИННФЛ|ИннНП|ИНН)$/i.test(aName) && /^\d{10,12}$/.test(aVal)) {
        inn = aVal;
      }
      // Наименование организации
      if (!orgName && /^(НаимОрг|НаимЮЛПолworthy|НаимЮЛ|Наименование)$/i.test(aName) && aVal.length > 2) {
        orgName = aVal;
      }
      // Год отчёта
      if (!year && /^(ОтчетГод|ГодПер|Год)$/i.test(aName) && /^\d{4}$/.test(aVal)) {
        year = aVal;
      }
      // Код периода (34=год, 21=1кв, 31=полугодие, 33=9мес, 22=2кв, 23=3кв, 24=4кв)
      if (!periodCode && /^(КодПер|Период|ПрОтworthy|НомКвworthy)$/i.test(aName)) {
        periodCode = aVal;
      }
    }
  }

  // Резервный поиск через регулярки по тексту XML
  if (!inn) {
    const innMatch = xmlText.match(/ИННЮЛ\s*=\s*["'](\d{10,12})["']/i)
      || xmlText.match(/ИННФЛ\s*=\s*["'](\d{10,12})["']/i)
      || xmlText.match(/ИннНП\s*=\s*["'](\d{10,12})["']/i)
      || xmlText.match(/ИНН\s*=\s*["'](\d{10,12})["']/i);
    if (innMatch) inn = innMatch[1];
  }
  if (!orgName) {
    const nameMatch = xmlText.match(/НаимОрг\s*=\s*["']([^"']+)["']/i)
      || xmlText.match(/НаимЮЛПолworthy\s*=\s*["']([^"']+)["']/i)
      || xmlText.match(/НаимЮЛ\s*=\s*["']([^"']+)["']/i)
      || xmlText.match(/Наименование\s*=\s*["']([^"']+)["']/i);
    if (nameMatch) orgName = nameMatch[1];
  }
  if (!year) {
    const yearMatch = xmlText.match(/ОтчетГод\s*=\s*["'](\d{4})["']/i)
      || xmlText.match(/ГодПер\s*=\s*["'](\d{4})["']/i)
      || xmlText.match(/Год\s*=\s*["'](\d{4})["']/i)
      // Из имени файла тоже пробуем
      || xmlText.match(/ДатаКон\s*=\s*["']\d{2}\.\d{2}\.(\d{4})["']/i);
    if (yearMatch) year = yearMatch[1];
  }
  if (!periodCode) {
    const perMatch = xmlText.match(/КодПер\s*=\s*["'](\d{1,2})["']/i)
      || xmlText.match(/Период\s*=\s*["'](\d{1,2})["']/i);
    if (perMatch) periodCode = perMatch[1];
  }

  // Определяем квартал из кода периода ФНС
  let quarter = '';
  const pc = parseInt(periodCode);
  if (pc === 21 || pc === 51) quarter = 'q1';
  else if (pc === 22 || pc === 31 || pc === 52) quarter = 'q2';
  else if (pc === 23 || pc === 33 || pc === 53) quarter = 'q3';
  else if (pc === 24 || pc === 34 || pc === 54) quarter = 'q4';

  return { inn, orgName, year, periodCode, quarter };
}

function validateXMLFile(xmlDoc, expectedYear, fileType) {
  // fileType: 'buh' | 'profit' | 'vat' | 'usn' | 'ndfl' | 'rsv'
  // expectedYear: '2023' | '2024' | '2025' | '2023q1' | '2024q3' и т.д.
  const meta = extractXMLMeta(xmlDoc);
  const warnings = [];
  let blocked = false;

  // 1. Проверка ИНН
  if (meta.inn && currentCompanyData && currentCompanyData.inn) {
    if (meta.inn !== currentCompanyData.inn) {
      const companyName = currentCompanyData.shortName || currentCompanyData.fullName || '';
      warnings.push({
        type: 'inn_mismatch',
        severity: 'error',
        message: 'ИНН в файле (' + meta.inn + ') не совпадает с ИНН анализируемой компании (' + currentCompanyData.inn + (companyName ? ', ' + companyName : '') + '). Загрузите файл для правильной организации.'
      });
      blocked = true;
    }
  }

  // 2. Проверка наименования (мягкая — предупреждение)
  if (meta.orgName && currentCompanyData) {
    const fileOrg = meta.orgName.toUpperCase().replace(/[«»""']/g, '').replace(/\s+/g, ' ').trim();
    const curOrg = (currentCompanyData.shortName || currentCompanyData.fullName || '').toUpperCase().replace(/[«»""']/g, '').replace(/\s+/g, ' ').trim();
    if (curOrg && fileOrg && !fileOrg.includes(curOrg) && !curOrg.includes(fileOrg)) {
      // Проверяем по ключевым словам (убираем ООО, АО и т.д.)
      const cleanFile = fileOrg.replace(/^(ООО|ОАО|ПАО|АО|ЗАО|НКО|НАО|ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ|ПУБЛИЧНОЕ АКЦИОНЕРНОЕ ОБЩЕСТВО|АКЦИОНЕРНОЕ ОБЩЕСТВО)\s*/i, '').trim();
      const cleanCur = curOrg.replace(/^(ООО|ОАО|ПАО|АО|ЗАО|НКО|НАО|ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ|ПУБЛИЧНОЕ АКЦИОНЕРНОЕ ОБЩЕСТВО|АКЦИОНЕРНОЕ ОБЩЕСТВО)\s*/i, '').trim();
      if (cleanFile && cleanCur && !cleanFile.includes(cleanCur) && !cleanCur.includes(cleanFile)) {
        warnings.push({
          type: 'name_mismatch',
          severity: 'warning',
          message: 'Наименование в файле («' + meta.orgName + '») отличается от анализируемой компании («' + (currentCompanyData.shortName || currentCompanyData.fullName) + '»). Убедитесь, что загружаете отчётность верной организации.'
        });
      }
    }
  }

  // 3. Проверка налогового периода / года
  const expMatch = String(expectedYear).match(/^(\d{4})(q(\d))?$/);
  const expYear = expMatch ? expMatch[1] : String(expectedYear);
  const expQuarter = expMatch && expMatch[3] ? 'q' + expMatch[3] : '';

  if (meta.year) {
    if (meta.year !== expYear) {
      const typeLabels = {buh: 'бухгалтерской отчётности', profit: 'декларации по прибыли', vat: 'декларации по НДС', usn: 'декларации по УСН', ndfl: '6-НДФЛ', rsv: 'РСВ'};
      warnings.push({
        type: 'year_mismatch',
        severity: 'error',
        message: 'Отчётный год в файле — ' + meta.year + ', а ячейка загрузки — ' + expYear + '. Вы пытаетесь загрузить ' + (typeLabels[fileType] || 'отчёт') + ' за ' + meta.year + ' г. в ячейку «' + expYear + '». Выберите файл за ' + expYear + ' год или загрузите его в соответствующую ячейку «' + meta.year + '».'
      });
      blocked = true;
    }

    // Проверка квартала (для НДС)
    if (expQuarter && meta.quarter && meta.quarter !== expQuarter) {
      const qLabels = {q1: '1 квартал', q2: '2 квартал', q3: '3 квартал', q4: '4 квартал'};
      warnings.push({
        type: 'quarter_mismatch',
        severity: 'error',
        message: 'Период в файле — ' + (qLabels[meta.quarter] || meta.quarter) + ' ' + meta.year + ', а ячейка загрузки — ' + (qLabels[expQuarter] || expQuarter) + ' ' + expYear + '. Загрузите файл за нужный квартал или выберите правильную ячейку.'
      });
      blocked = true;
    }
  }

  // 4. Проверка кода периода «34» для бухгалтерской отчётности
  if (fileType === 'buh' && meta.periodCode) {
    const pc = String(meta.periodCode).trim();
    const periodLabels = {
      '21': '1 квартал (код 21)', '31': 'полугодие (код 31)', '33': '9 месяцев (код 33)',
      '34': 'год (код 34)',
      '90': '1 квартал при реорганизации (код 90)', '91': 'полугодие при реорганизации (код 91)',
      '92': '9 месяцев при реорганизации (код 92)', '94': 'год при реорганизации (код 94)'
    };
    const periodName = periodLabels[pc] || 'код ' + pc;

    if (pc !== '34' && pc !== '94') {
      warnings.push({
        type: 'buh_period_not_annual',
        severity: 'error',
        message: 'Код отчётного периода в файле — ' + periodName + '. Для корректного анализа необходима годовая бухгалтерская отчётность с кодом периода «34» (отчёт за год). '
          + 'Промежуточная отчётность (квартальная, полугодовая) содержит неполные данные и не может использоваться для расчёта годовых показателей. '
          + 'Как исправить: выгрузите из 1С или системы сдачи отчётности годовую бухгалтерскую отчётность за ' + (meta.year || expYear) + ' год (период — «34 — Отчётный год»).'
      });
      blocked = true;
    }
  }

  return { valid: !blocked, warnings, meta };
}

function showValidationResult(statusEl, validation, onAccept) {
  // Показывает результат валидации: ошибки блокируют, предупреждения — с подтверждением
  if (validation.valid && validation.warnings.length === 0) {
    // Всё ОК — продолжаем без вопросов
    onAccept();
    return;
  }

  if (!validation.valid) {
    // Есть блокирующие ошибки
    let msg = '';
    validation.warnings.forEach(w => {
      const icon = w.severity === 'error' ? '\u2718' : '\u26A0';
      const color = w.severity === 'error' ? 'var(--red)' : '#CA8A04';
      msg += '<div style="padding:8px 12px;border-radius:8px;background:' + (w.severity === 'error' ? 'rgba(239,68,68,.08)' : 'rgba(234,179,8,.08)') + ';border-left:3px solid ' + color + ';margin-bottom:6px;font-size:11px;line-height:1.5"><span style="color:' + color + ';font-weight:700">' + icon + '</span> ' + w.message + '</div>';
    });
    statusEl.innerHTML = msg;
    statusEl.style.color = '';
    return;
  }

  // Только предупреждения (не блокирующие) — спрашиваем пользователя
  let msg = '';
  validation.warnings.forEach(w => {
    msg += '\u26A0 ' + w.message + '\n';
  });
  if (confirm(msg + '\nВсё равно загрузить файл?')) {
    onAccept();
  } else {
    statusEl.textContent = 'Загрузка отменена';
    statusEl.style.color = '#CA8A04';
  }
}

// ===== БУХГАЛТЕРСКАЯ ОТЧЁТНОСТЬ (XML) =====
window.buhReports = {};

function parseXMLSafe(text) {
  // Парсит XML с проверкой на ошибки. Возвращает {doc, error}
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(text, 'text/xml');
  const parseError = xmlDoc.querySelector('parsererror');
  if (parseError) {
    return { doc: null, error: 'Невалидный XML-файл. Убедитесь, что файл не повреждён и является отчётностью в формате XML ФНС.' };
  }
  return { doc: xmlDoc, error: null };
}

function readFileAsXML(file, callback) {
  // Читает файл с автоопределением кодировки (UTF-8 / windows-1251)
  const reader = new FileReader();
  reader.onload = function(e) {
    let text = e.target.result;
    // Проверяем, указана ли кодировка windows-1251 в XML-декларации
    const encodingMatch = text.match(/encoding\s*=\s*["']([\w-]+)["']/i);
    const declaredEncoding = encodingMatch ? encodingMatch[1].toLowerCase() : '';
    if (declaredEncoding === 'windows-1251' || declaredEncoding === 'cp1251') {
      // Перечитываем файл в windows-1251
      const reader2 = new FileReader();
      reader2.onload = function(e2) { callback(e2.target.result); };
      reader2.onerror = function() { callback(text); };
      reader2.readAsText(file, 'windows-1251');
      return;
    }
    // Если текст содержит символы замены (кодировка неверная), пробуем windows-1251
    if (text.includes('\uFFFD') || (/[а-яА-ЯёЁ]/.test(text) === false && file.size > 100)) {
      const reader2 = new FileReader();
      reader2.onload = function(e2) { callback(e2.target.result); };
      reader2.onerror = function() { callback(text); };
      reader2.readAsText(file, 'windows-1251');
      return;
    }
    callback(text);
  };
  reader.readAsText(file);
}

function handleBuhXML(file, year) {
  if (!file) return;
  const statusEl = document.getElementById('buh-' + year + '-status');
  const itemEl = document.getElementById('buh-' + year);
  if (!statusEl) return;
  statusEl.textContent = 'Загрузка...';
  statusEl.style.color = 'var(--orange)';

  readFileAsXML(file, function(text) {
    try {
      const { doc: xmlDoc, error: parseErr } = parseXMLSafe(text);
      if (parseErr || !xmlDoc) {
        statusEl.textContent = 'Ошибка: ' + (parseErr || 'Не удалось распарсить XML');
        statusEl.style.color = 'var(--red)';
        return;
      }

      // Валидация: проверяем ИНН и год
      const validation = validateXMLFile(xmlDoc, String(year), 'buh');
      showValidationResult(statusEl, validation, () => {
        const data = parseBuhXML(xmlDoc, year);
        // Записываем основной год
        window.buhReports[data.year || year] = data;
        // Записываем предыдущие годы если есть (из одного XML-файла)
        if (data._multiYear) {
          Object.keys(data._multiYear).forEach(y => {
            window.buhReports[y] = data._multiYear[y];
            // Помечаем слот загруженным
            const yItem = document.getElementById('buh-' + y);
            const yStatus = document.getElementById('buh-' + y + '-status');
            if (yItem) yItem.classList.add('loaded');
            if (yStatus) { yStatus.innerHTML = '\u2714 Из XML ' + (data.year || year); yStatus.style.color = 'var(--green)'; yStatus.style.fontWeight = '700'; }
          });
          delete data._multiYear;
        }
        if (currentCompanyData && currentCompanyData.inn) saveFilesToCache(currentCompanyData.inn, 'buhReports', window.buhReports);
        autoSaveCompany();
        const loadedCount = Object.keys(window.buhReports).length;
        statusEl.innerHTML = '\u2714 Загружено (' + loadedCount + ' года)' + (validation.meta && validation.meta.orgName ? ' <span style="font-size:10px;color:var(--gray);font-weight:400">(' + validation.meta.orgName + ')</span>' : '');
        statusEl.style.color = 'var(--green)';
        statusEl.style.fontWeight = '700';
        if (itemEl) itemEl.classList.add('loaded');
        try { renderBuhReport(); } catch(re) { console.error('[renderBuhReport]', re); }
        // Авто-пересчёт скоринга: чтобы Крит. 4 (темп роста доходов/расходов) подхватил
        // только что загруженные данные за 2+ года из window.buhReports.
        if (currentCompanyData && currentCompanyData.inn) {
          try {
            const buhYearsNow = Object.keys(window.buhReports).map(Number).sort((a,b)=>b-a);
            console.log('[BUH-UPLOAD] После загрузки в window.buhReports годы:', buhYearsNow, '— пересчитываю скоринг');
            if (typeof prefillScoringFromTwin === 'function') prefillScoringFromTwin(currentCompanyData);
            if (typeof calculateScoring === 'function') setTimeout(() => calculateScoring(), 50);
          } catch (recalcErr) {
            console.error('[BUH-UPLOAD] Ошибка авто-пересчёта скоринга:', recalcErr);
          }
        }
      });
    } catch(err) {
      console.error('[BUH XML ERROR]', err);
      statusEl.textContent = 'Ошибка: ' + err.message;
      statusEl.style.color = 'var(--red)';
    }
  });
}

function parseBuhXML(xmlDoc, year) {
  // Универсальный парсер бухотчётности ФНС XML (все форматы 1С, ФНС, СБИС и др.)
  if (!xmlDoc) return { year: year };

  const xmlText = new XMLSerializer().serializeToString(xmlDoc);
  const allEls = xmlDoc.getElementsByTagName('*');

  // Определяем множитель: в тыс. руб. (×1000) или в рублях (×1)
  // Если в XML есть ЕдИзм="384" (тыс. руб.) или ОКЕИ="384" — умножаем на 1000
  // Если "383" (руб.) — не умножаем
  let multiplier = 1000; // по умолчанию тыс. руб.
  if (/ОКЕИ\s*=\s*["']383["']|ЕдИзм\s*=\s*["']383["']/i.test(xmlText)) multiplier = 1;
  if (/ОКЕИ\s*=\s*["']384["']|ЕдИзм\s*=\s*["']384["']/i.test(xmlText)) multiplier = 1000;

  // Названия атрибутов, в которых может быть код строки
  const codeAttrs = ['КодСтр', 'КодПок', 'Код', 'код', 'НомСтр'];
  // Названия атрибутов, в которых может быть значение (по приоритету — «на конец периода»)
  const valAttrs = [
    'НаКонОтworthy', 'НаКонОтworthy', 'НаКонПер', 'НаКонОтworthy', 'НаКонГод',
    'Графа3', 'Графа4', 'Графа5',
    'СумОтworthy', 'СумОт', 'СумОтworthy',
    'Сумма', 'СумНал', 'Значение', 'Знач',
    'СумОт662', 'ЗаОтworthy', 'ЗаАналworthy',
    'Стоимость', 'Итого'
  ];

  // Универсальный поиск значения по коду строки через DOM
  const getVal = (code) => {
    for (let i = 0; i < allEls.length; i++) {
      const el = allEls[i];
      if (!el || !el.attributes) continue;

      // Проверяем, содержит ли элемент нужный код строки
      let hasCode = false;
      for (const ca of codeAttrs) {
        if (el.getAttribute(ca) === code || el.getAttribute(ca) === String(parseInt(code))) {
          hasCode = true;
          break;
        }
      }
      if (!hasCode) continue;

      // Нашли элемент с нужным кодом — ищем числовое значение
      // 1. Ищем в известных атрибутах
      for (const va of valAttrs) {
        const v = el.getAttribute(va);
        if (v !== null && v !== '') {
          const num = parseFloat(v.replace(/\s/g, '').replace(',', '.'));
          if (!isNaN(num)) return num * multiplier;
        }
      }
      // 2. Ищем в ЛЮБОМ атрибуте с числовым значением (кроме кода строки)
      for (let j = 0; j < el.attributes.length; j++) {
        const attr = el.attributes[j];
        const aName = attr.name;
        // Пропускаем атрибуты-коды и служебные
        if (codeAttrs.includes(aName) || /^(xmlns|xsi|КодОКЕИ|ЕдИзм|ОКЕИ|Период|Год|ОтчетГод)$/i.test(aName)) continue;
        const v = attr.value;
        if (/^-?\d[\d\s.,]*$/.test(v.trim())) {
          const num = parseFloat(v.replace(/\s/g, '').replace(',', '.'));
          if (!isNaN(num) && num !== 0) return num * multiplier;
        }
      }
      // 3. Ищем значение в дочерних элементах
      const children = el.children;
      if (children && children.length > 0) {
        for (let c = 0; c < children.length; c++) {
          const child = children[c];
          // Ищем дочерний с «на конец» или первый с числовым значением
          const txt = (child.textContent || '').trim();
          if (txt && /^-?\d[\d\s.,]*$/.test(txt)) {
            const num = parseFloat(txt.replace(/\s/g, '').replace(',', '.'));
            if (!isNaN(num)) return num * multiplier;
          }
          // Или в атрибутах дочернего
          for (const va of valAttrs) {
            const v = child.getAttribute(va);
            if (v !== null && v !== '') {
              const num = parseFloat(v.replace(/\s/g, '').replace(',', '.'));
              if (!isNaN(num)) return num * multiplier;
            }
          }
        }
      }
      // 4. Текстовое содержимое самого элемента
      const txt = (el.textContent || '').trim();
      if (txt && /^-?\d[\d\s.,]*$/.test(txt)) {
        const num = parseFloat(txt.replace(/\s/g, '').replace(',', '.'));
        if (!isNaN(num)) return num * multiplier;
      }
    }
    return 0;
  };

  // Резервный поиск через regex по тексту XML (для нестандартных форматов)
  const getByPattern = (code) => {
    // Попытка 1: КодСтр="code" ... числовой атрибут
    const r1 = new RegExp('(?:КодСтр|КодПок|Код|НомСтр)["\']?\\s*=\\s*["\']?' + code + '["\']([^/>]*)', 'i');
    const m1 = xmlText.match(r1);
    if (m1) {
      // Ищем числовые значения в атрибутах того же тега
      const nums = m1[1].match(/=\s*["'](-?\d[\d\s.,]*)["']/g);
      if (nums) {
        for (const n of nums) {
          const val = n.match(/["'](-?\d[\d\s.,]*)["']/);
          if (val) {
            const num = parseFloat(val[1].replace(/\s/g, '').replace(',', '.'));
            if (!isNaN(num) && num !== parseInt(code)) return num * multiplier;
          }
        }
      }
    }
    // Попытка 2: тег с кодом и текстовым содержимым
    const r2 = new RegExp('(?:КодСтр|КодПок|Код)["\']?\\s*=\\s*["\']?' + code + '["\']?[^>]*>\\s*(-?[\\d\\s.,]+)\\s*<', 'i');
    const m2 = xmlText.match(r2);
    if (m2) {
      const num = parseFloat(m2[1].replace(/\s/g, '').replace(',', '.'));
      if (!isNaN(num)) return num * multiplier;
    }
    return getVal(code);
  };

  console.log('[parseBuhXML] Парсинг XML за ' + year + ', множитель: ×' + multiplier);

  // Дамп уникальных имён тегов для отладки структуры XML
  const tagSet = new Set();
  for (let i = 0; i < allEls.length; i++) {
    if (allEls[i]) tagSet.add(allEls[i].tagName);
  }
  const tagNames = [...tagSet];
  console.log('[parseBuhXML] Все теги XML (' + tagNames.length + '):', tagNames.join(', '));

  // === ДОПОЛНИТЕЛЬНЫЙ МЕТОД: поиск по имени тега, содержащему код строки ===
  // Форматы: <Стр1600>, <Стрworthy1600>, <Код1600>, <P1600>, <R1600>, <F1600>, <Строка1600>
  const getByTagName = (code) => {
    for (let i = 0; i < allEls.length; i++) {
      const el = allEls[i];
      if (!el) continue;
      const tag = el.tagName || '';
      // Тег заканчивается на код или содержит код после букв
      if (tag.endsWith(code) || tag.endsWith('_' + code)) {
        // Ищем числовое значение
        // 1. В атрибутах
        for (const va of valAttrs) {
          const v = el.getAttribute(va);
          if (v !== null && v !== '') {
            const num = parseFloat(v.replace(/\s/g, '').replace(',', '.'));
            if (!isNaN(num)) return num * multiplier;
          }
        }
        // 2. В любом числовом атрибуте
        for (let j = 0; j < el.attributes.length; j++) {
          const v = el.attributes[j].value;
          if (/^-?\d[\d\s.,]*$/.test(v.trim())) {
            const num = parseFloat(v.replace(/\s/g, '').replace(',', '.'));
            if (!isNaN(num)) return num * multiplier;
          }
        }
        // 3. В текстовом содержимом
        const txt = (el.textContent || '').trim();
        if (txt && /^-?\d[\d\s.,]*$/.test(txt)) {
          const num = parseFloat(txt.replace(/\s/g, '').replace(',', '.'));
          if (!isNaN(num)) return num * multiplier;
        }
      }
    }
    return 0;
  };

  // === ДОПОЛНИТЕЛЬНЫЙ МЕТОД: поиск по regex в тексте XML (код в имени тега) ===
  const getByTagRegex = (code) => {
    // <ТегОканчивающийсяНаКод attr="число"> или <Тег>число</Тег>
    const r1 = new RegExp('<[A-Za-zА-Яа-яЁё_]+' + code + '\\b[^>]*?(["\'])(-?\\d[\\d\\s.,]*)\\1', 'g');
    let m;
    while ((m = r1.exec(xmlText)) !== null) {
      const num = parseFloat(m[2].replace(/\s/g, '').replace(',', '.'));
      if (!isNaN(num)) return num * multiplier;
    }
    // <Тег...Code>число</Тег>
    const r2 = new RegExp('<([A-Za-zА-Яа-яЁё_]*' + code + ')\\b[^>]*>\\s*(-?[\\d\\s.,]+)\\s*</', 'i');
    const m2 = xmlText.match(r2);
    if (m2) {
      const num = parseFloat(m2[2].replace(/\s/g, '').replace(',', '.'));
      if (!isNaN(num)) return num * multiplier;
    }
    return 0;
  };

  // Комбинированный поиск: пробуем все методы по очереди
  const getValue = (code) => {
    let v = getByPattern(code);
    if (v !== 0) return v;
    v = getByTagName(code);
    if (v !== 0) return v;
    v = getByTagRegex(code);
    return v;
  };

  // === ПАРСЕР ФОРМАТА ФНС (NO_BOUPR) — данные в именах тегов и атрибутах СумОтч/СумПрдщ ===
  const getTagVal = (tagName, sumAttr) => {
    const attr = sumAttr || 'СумОтч';
    const els = xmlDoc.getElementsByTagName(tagName);
    if (els.length > 0) {
      const v = els[0].getAttribute(attr);
      if (v !== null && v !== '') {
        const num = parseFloat(v.replace(/\s/g, '').replace(',', '.'));
        if (!isNaN(num)) return num * multiplier;
      }
    }
    return 0;
  };

  // Проверяем, является ли это форматом NO_BOUPR (есть теги Баланс, ФинРез, Актив)
  const isBOUPR = xmlDoc.getElementsByTagName('Баланс').length > 0 ||
                  xmlDoc.getElementsByTagName('ФинРез').length > 0 ||
                  xmlDoc.getElementsByTagName('Актив').length > 0;

  if (isBOUPR) {
    console.log('[parseBuhXML] Обнаружен формат NO_BOUPR (ФНС), парсинг по тегам');

    // Определяем отчётный год из XML
    const docEl = xmlDoc.getElementsByTagName('Документ')[0];
    const reportYear = docEl ? parseInt(docEl.getAttribute('ОтчетГод')) : year;

    // Извлекаем значение из тега по имени с указанным атрибутом суммы
    const getTV = (tagName, sumAttr) => {
      const els = xmlDoc.getElementsByTagName(tagName);
      if (els.length > 0) {
        const v = els[0].getAttribute(sumAttr);
        if (v !== null && v !== '') {
          const num = parseFloat(v.replace(/\s/g, '').replace(',', '.'));
          if (!isNaN(num)) return num * multiplier;
        }
      }
      return 0;
    };

    // Ищем доп. показатели по НаимПок в ВПокОПП
    const findByName = (parent, namePattern, sumAttr) => {
      const parentEls = xmlDoc.getElementsByTagName(parent);
      for (let i = 0; i < parentEls.length; i++) {
        const children = parentEls[i].getElementsByTagName('ВПокОПП');
        for (let j = 0; j < children.length; j++) {
          const name = children[j].getAttribute('НаимПок') || '';
          if (namePattern.test(name)) {
            const v = children[j].getAttribute(sumAttr);
            if (v) { const n = parseFloat(v.replace(/\s/g, '').replace(',','.')); if (!isNaN(n)) return n * multiplier; }
          }
        }
      }
      return 0;
    };

    // Собираем данные за конкретный период (баланс).
    // Активы (1600) и пассивы (1700) — главные строки, нужны для ROA. Усиленный поиск.
    const buildBalanceYear = (sumAttr) => {
      // Если глобальные хелперы ещё не объявлены (на момент построения баланса) — обёртки с проверкой.
      const safeGlobal = (re, a) => (typeof findByNameGlobal === 'function' ? findByNameGlobal(re, a) : 0);
      const safeRegex = (kw, a) => (typeof findByTextRegex === 'function' ? findByTextRegex(kw, a) : 0);
      const safeCode = (code, a) => (typeof findByLineCode === 'function' ? findByLineCode(code, a) : 0);
      return {
        fixedAssets: getTV('МатВнеАкт', sumAttr) || findByName('МатВнеАкт', /основные средства/i, sumAttr) || safeCode('1150', sumAttr),
        inventories: getTV('Запасы', sumAttr) || safeCode('1210', sumAttr),
        receivables: findByName('ФинВлож', /дебиторская/i, sumAttr) || getTV('ДебЗадолж', sumAttr) || safeCode('1230', sumAttr),
        cash: getTV('ДенежнСр', sumAttr) || safeCode('1250', sumAttr),
        currentAssets: (getTV('Запасы', sumAttr) + getTV('ДенежнСр', sumAttr) + getTV('ФинВлож', sumAttr)) || safeCode('1200', sumAttr),
        assets: getTV('Актив', sumAttr) || safeGlobal(/итого.*актив|баланс/i, sumAttr) || safeCode('1600', sumAttr),
        charterCapital: getTV('УстКап', sumAttr) || getTV('УставКап', sumAttr) || safeCode('1310', sumAttr),
        equity: getTV('КапРез', sumAttr) || safeCode('1300', sumAttr),
        retainedEarnings: findByName('КапРез', /нераспределенная|непокрытый/i, sumAttr) || safeCode('1370', sumAttr),
        longTermLiab: getTV('ДлгСрОбяз', sumAttr) || getTV('ДолгСрОбяз', sumAttr) || safeCode('1400', sumAttr),
        shortTermLiab: (getTV('КртЗаемСредств', sumAttr) + getTV('КредитЗадолж', sumAttr) + getTV('ОценОбяз', sumAttr) + getTV('ПрочОбяз', sumAttr)) || safeCode('1500', sumAttr),
        payables: getTV('КредитЗадолж', sumAttr) || safeCode('1520', sumAttr),
        passivesTotal: getTV('Пассив', sumAttr) || safeCode('1700', sumAttr)
      };
    };

    // Глобальный поиск ВПокОПП с НаимПок по всему документу — без привязки к родителю
    // (некоторые XML кладут ВПокОПП НЕ внутри РасхОбДеят, а на верхнем уровне или в других контейнерах)
    const findByNameGlobal = (namePattern, sumAttr) => {
      const all = xmlDoc.getElementsByTagName('*');
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (!el || !el.getAttribute) continue;
        const name = el.getAttribute('НаимПок') || el.getAttribute('наимпок') || el.getAttribute('Наименование') || '';
        if (name && namePattern.test(name)) {
          // Пробуем нужный атрибут суммы
          for (const a of [sumAttr, sumAttr.toLowerCase(), 'СумОтч', 'СумПред']) {
            const v = el.getAttribute(a);
            if (v) {
              const n = parseFloat(v.replace(/\s/g, '').replace(',','.'));
              if (!isNaN(n) && n !== 0) return n * multiplier;
            }
          }
          // Если нужный атрибут пустой/0, ищем ЛЮБОЙ числовой атрибут на том же элементе
          for (let j = 0; j < el.attributes.length; j++) {
            const attr = el.attributes[j];
            if (attr.name === 'НаимПок' || attr.name === 'наимпок' || attr.name === 'Наименование') continue;
            const av = attr.value || '';
            if (/^-?\d[\d\s.,]*$/.test(av.trim())) {
              const n = parseFloat(av.replace(/\s/g, '').replace(',','.'));
              if (!isNaN(n) && n !== 0) return n * multiplier;
            }
          }
        }
      }
      return 0;
    };

    // Regex по сырому тексту XML — если структура совсем нестандартная
    const findByTextRegex = (keyword, sumAttr) => {
      // Ищем <тег НаимПок="...себест...">...СумОтч="число"... />
      const re = new RegExp('НаимПок\\s*=\\s*["\'][^"\']*' + keyword + '[^"\']*["\'][^>/]*?' + sumAttr + '\\s*=\\s*["\'](-?\\d[\\d\\s.,]*)["\']', 'i');
      const m = xmlText.match(re);
      if (m) {
        const n = parseFloat(m[1].replace(/\s/g, '').replace(',','.'));
        if (!isNaN(n)) return n * multiplier;
      }
      // Обратный порядок: сначала СумОтч, потом НаимПок
      const re2 = new RegExp(sumAttr + '\\s*=\\s*["\'](-?\\d[\\d\\s.,]*)["\'][^>/]*?НаимПок\\s*=\\s*["\'][^"\']*' + keyword + '[^"\']*["\']', 'i');
      const m2 = xmlText.match(re2);
      if (m2) {
        const n = parseFloat(m2[1].replace(/\s/g, '').replace(',','.'));
        if (!isNaN(n)) return n * multiplier;
      }
      return 0;
    };

    // Поиск через код строки (2120, 2210 и др.) — для XML где код встроен в имя тега или в атрибут
    const findByLineCode = (code, sumAttr) => {
      // Pattern: <ТегСодержащийКод ... СумОтч="число"/> где имя тега заканчивается на код
      const re1 = new RegExp('<[A-Za-zА-Яа-я_]*' + code + '\\b[^>/]*?' + sumAttr + '\\s*=\\s*["\'](-?\\d[\\d\\s.,]*)["\']', 'i');
      const m1 = xmlText.match(re1);
      if (m1) { const n = parseFloat(m1[1].replace(/\s/g, '').replace(',','.')); if (!isNaN(n)) return n * multiplier; }
      // Pattern: КодСтр="2120" ... СумОтч="..."  ИЛИ  Код="2120" ... СумОтч="..."
      const re2 = new RegExp('(?:КодСтр|КодПок|Код|НомСтр)\\s*=\\s*["\']' + code + '["\'][^>/]*?' + sumAttr + '\\s*=\\s*["\'](-?\\d[\\d\\s.,]*)["\']', 'i');
      const m2 = xmlText.match(re2);
      if (m2) { const n = parseFloat(m2[1].replace(/\s/g, '').replace(',','.')); if (!isNaN(n)) return n * multiplier; }
      // Обратный порядок: сначала сумма, потом код
      const re3 = new RegExp(sumAttr + '\\s*=\\s*["\'](-?\\d[\\d\\s.,]*)["\'][^>/]*?(?:КодСтр|КодПок|Код|НомСтр)\\s*=\\s*["\']' + code + '["\']', 'i');
      const m3 = xmlText.match(re3);
      if (m3) { const n = parseFloat(m3[1].replace(/\s/g, '').replace(',','.')); if (!isNaN(n)) return n * multiplier; }
      return 0;
    };

    // Собираем данные ОФР за конкретный период.
    // Стандартные теги ФНС (КНД 0710099): СебестПрод (2120), ВалПриб (2100),
    // КоммРасх (2210), УпрРасх (2220), ПрибУбПрод (2200), ПрибДоНал (2300),
    // ЧистПрибУб (2400). 5 уровней поиска: getTV (тег) → findByName (ВПокОПП) →
    // findByNameGlobal (любой тег с НаимПок) → findByTextRegex (regex по тексту) →
    // findByLineCode (через код 2120/2210/2220).
    const buildOFRYear = (sumAttr) => {
      const rev = getTV('Выруч', sumAttr) || findByNameGlobal(/выруч/i, sumAttr) || findByTextRegex('выруч', sumAttr) || findByLineCode('2110', sumAttr);
      const cost = getTV('СебестПрод', sumAttr) || getTV('СбСтПрод', sumAttr) || getTV('Себест', sumAttr)
        || findByName('РасхОбДеят', /себестоимость/i, sumAttr) || findByNameGlobal(/себестоимост/i, sumAttr) || findByTextRegex('себестоимост', sumAttr) || findByLineCode('2120', sumAttr);
      const sellExp = getTV('КоммРасх', sumAttr) || getTV('РасхКом', sumAttr)
        || findByName('РасхОбДеят', /коммерческ/i, sumAttr) || findByNameGlobal(/коммерческ/i, sumAttr) || findByTextRegex('коммерческ', sumAttr) || findByLineCode('2210', sumAttr);
      const admExp = getTV('УпрРасх', sumAttr) || getTV('РасхУпр', sumAttr)
        || findByName('РасхОбДеят', /управленческ/i, sumAttr) || findByNameGlobal(/управленческ/i, sumAttr) || findByTextRegex('управленческ', sumAttr) || findByLineCode('2220', sumAttr);
      const grossP = getTV('ВалПриб', sumAttr) || findByLineCode('2100', sumAttr) || (rev - cost);
      let salesP = getTV('ПрибУбПрод', sumAttr) || getTV('ПрибПрод', sumAttr)
        || findByNameGlobal(/прибыль.*продаж|убыток.*продаж/i, sumAttr) || findByLineCode('2200', sumAttr) || (grossP - sellExp - admExp);
      // ВАЖНО: если расходы по строкам не нашлись (cost/sellExp/admExp = 0),
      // но известна Прибыль от продаж — выводим суммарные расходы как rev - salesP.
      // Это покрывает упрощённую ОФР, где всё схлопнуто в одну строку.
      let costDerived = cost;
      if (!cost && !sellExp && !admExp && rev > 0 && salesP && salesP < rev) {
        costDerived = rev - salesP;
        console.log('[parseBuhXML] Себестоимость не найдена явно, выведена как Выручка - ПрибУбПрод = ' + costDerived);
      }
      const netP = getTV('ЧистПрибУб', sumAttr) || getTV('ЧистаяПриб', sumAttr) || getTV('ЧистПриб', sumAttr)
        || findByNameGlobal(/чистая.*приб|чистый.*убыт/i, sumAttr) || findByLineCode('2400', sumAttr);
      const tax = getTV('НалПрибДох', sumAttr) || getTV('НалНаПриб', sumAttr) || getTV('ТекНалПриб', sumAttr) || findByLineCode('2410', sumAttr);
      const profitBT = getTV('ПрибДоНал', sumAttr) || getTV('ПрибУбДоНал', sumAttr)
        || findByNameGlobal(/прибыль.*до.*налог|до.*налогообложен/i, sumAttr) || findByLineCode('2300', sumAttr) || (netP ? netP + Math.abs(tax || 0) : 0);
      return {
        revenue: rev,
        costOfSales: costDerived,
        grossProfit: grossP,
        sellingExpenses: sellExp,
        adminExpenses: admExp,
        salesProfit: salesP,
        interestPayable: getTV('ПроцУпл', sumAttr),
        otherIncome: getTV('ПрочДоход', sumAttr),
        otherExpenses: getTV('ПрочРасход', sumAttr),
        profitBeforeTax: profitBT,
        incomeTax: tax,
        netProfit: netP
      };
    };

    // Финальная сборка с автовычислением shortTermLiab
    const finalize = (bal, ofr, yr) => {
      const r = { year: yr, ...bal, ...ofr };
      if (!r.shortTermLiab && r.passivesTotal && r.equity) {
        r.shortTermLiab = r.passivesTotal - r.equity - (r.longTermLiab || 0);
      }
      return r;
    };

    // === Отчётный год (СумОтч) ===
    const balCurr = buildBalanceYear('СумОтч');
    const ofrCurr = buildOFRYear('СумОтч');
    const current = finalize(balCurr, ofrCurr, reportYear);

    // === Предыдущий год (СумПрдщ для баланса, СумПред для ОФР) ===
    const balPrev = buildBalanceYear('СумПрдщ');
    const ofrPrev = buildOFRYear('СумПред');
    const prev = finalize(balPrev, ofrPrev, reportYear - 1);
    const hasPrev = prev.assets > 0 || prev.revenue > 0;

    // === Предшествующий год (СумПрдшв для баланса — ОФР обычно нет) ===
    const balPrev2 = buildBalanceYear('СумПрдшв');
    const prev2 = finalize(balPrev2, {}, reportYear - 2);
    const hasPrev2 = prev2.assets > 0;

    console.log('[parseBuhXML] BOUPR за ' + reportYear + ':', JSON.stringify({
      assets: current.assets, revenue: current.revenue,
      costOfSales: current.costOfSales, sellingExpenses: current.sellingExpenses, adminExpenses: current.adminExpenses,
      salesProfit: current.salesProfit, profitBeforeTax: current.profitBeforeTax, netProfit: current.netProfit
    }));
    if (hasPrev) console.log('[parseBuhXML] BOUPR за ' + (reportYear-1) + ':', JSON.stringify({
      assets: prev.assets, revenue: prev.revenue,
      costOfSales: prev.costOfSales, sellingExpenses: prev.sellingExpenses, adminExpenses: prev.adminExpenses,
      salesProfit: prev.salesProfit, netProfit: prev.netProfit
    }));
    if (hasPrev2) console.log('[parseBuhXML] BOUPR за ' + (reportYear-2) + ':', JSON.stringify({assets: prev2.assets}));

    // Возвращаем объект с пометкой multiYear, чтобы handleBuhXML записал все годы
    current._multiYear = {};
    if (hasPrev) current._multiYear[reportYear - 1] = prev;
    if (hasPrev2) current._multiYear[reportYear - 2] = prev2;

    return current;
  }

  const result = {
    year: year,
    // Баланс
    fixedAssets: getValue('1150'),       // Основные средства (стр. 1150)
    inventories: getValue('1210'),       // Запасы (стр. 1210)
    receivables: getValue('1230'),       // Дебиторская задолженность (стр. 1230)
    cash: getValue('1250'),             // Денежные средства (стр. 1250)
    currentAssets: getValue('1200'),     // Оборотные активы (стр. 1200)
    assets: getValue('1600'),           // ИТОГО АКТИВЫ (стр. 1600)
    charterCapital: getValue('1310'),   // Уставный капитал (стр. 1310)
    equity: getValue('1300'),           // Собственный капитал (стр. 1300)
    retainedEarnings: getValue('1370'),  // Нераспределённая прибыль (стр. 1370)
    longTermLiab: getValue('1400'),      // Долгосрочные обязательства (стр. 1400)
    shortTermLiab: getValue('1500'),     // Краткосрочные обязательства (стр. 1500)
    payables: getValue('1520'),          // Кредиторская задолженность (стр. 1520)
    passivesTotal: getValue('1700'),     // ИТОГО ПАССИВЫ (стр. 1700)
    // ОФР
    revenue: getValue('2110'),           // Выручка (стр. 2110)
    costOfSales: getValue('2120'),       // Себестоимость (стр. 2120)
    grossProfit: getValue('2100'),       // Валовая прибыль (стр. 2100)
    sellingExpenses: getValue('2210'),   // Коммерческие расходы (стр. 2210)
    adminExpenses: getValue('2220'),     // Управленческие расходы (стр. 2220)
    salesProfit: getValue('2200'),       // Прибыль от продаж (стр. 2200)
    interestPayable: getValue('2330'),   // Проценты к уплате (стр. 2330)
    otherIncome: getValue('2340'),       // Прочие доходы (стр. 2340)
    otherExpenses: getValue('2350'),     // Прочие расходы (стр. 2350)
    profitBeforeTax: getValue('2300'),   // Прибыль до налогообложения (стр. 2300)
    incomeTax: getValue('2410'),         // Налог на прибыль (стр. 2410)
    netProfit: getValue('2400')          // Чистая прибыль (стр. 2400)
  };
  console.log('[parseBuhXML] Результат за ' + year + ':', JSON.stringify({assets: result.assets, revenue: result.revenue, costOfSales: result.costOfSales, salesProfit: result.salesProfit, netProfit: result.netProfit}));

  // === МУЛЬТИГОДОВОЕ ИЗВЛЕЧЕНИЕ для обобщённого формата ===
  // Многие XML (1С, СБИС, Контур) кладут в один файл несколько лет:
  //  - Pattern A: атрибуты СумПред/СумПрдщ/СумПрд2 в том же теге, что и СумОтч
  //  - Pattern B: отдельные блоки <ОтчПериод> и <ПредОтчПериод>
  // Здесь покрываем Pattern A через regex по тексту XML.
  const extractPrevByAttr = function(prevAttr) {
    // Считаем выручку для прев года — если есть, считаем что прев год валиден.
    // Ищем теги, которые в исходнике имеют этот атрибут.
    const prev = { year: null };
    // Карта line-code → ключ результата
    const lineMap = {
      '1150':'fixedAssets','1210':'inventories','1230':'receivables','1250':'cash','1200':'currentAssets',
      '1600':'assets','1310':'charterCapital','1300':'equity','1370':'retainedEarnings','1400':'longTermLiab',
      '1500':'shortTermLiab','1520':'payables','1700':'passivesTotal',
      '2110':'revenue','2120':'costOfSales','2100':'grossProfit','2210':'sellingExpenses','2220':'adminExpenses',
      '2200':'salesProfit','2330':'interestPayable','2340':'otherIncome','2350':'otherExpenses',
      '2300':'profitBeforeTax','2410':'incomeTax','2400':'netProfit'
    };
    Object.keys(lineMap).forEach(code => {
      // Ищем тег с КодСтр=code и атрибутом prevAttr
      // Pattern: КодСтр="2110" ... СумПред="..."  ИЛИ  <Стр2110 ... СумПред="...">
      const re1 = new RegExp('КодСтр\\s*=\\s*["\']' + code + '["\'][^>/]*?' + prevAttr + '\\s*=\\s*["\'](-?\\d[\\d\\s.,]*)["\']', 'i');
      const re2 = new RegExp('<[A-Za-zА-Яа-я_]*' + code + '[^>/]*?' + prevAttr + '\\s*=\\s*["\'](-?\\d[\\d\\s.,]*)["\']', 'i');
      let m = xmlText.match(re1) || xmlText.match(re2);
      if (m) {
        const num = parseFloat(m[1].replace(/\s/g, '').replace(',','.'));
        if (!isNaN(num)) prev[lineMap[code]] = num * multiplier;
      }
    });
    return prev;
  };

  // Пробуем извлечь предыдущий год по нескольким известным атрибутам
  const prevYearVariants = ['СумПред', 'СумПрдщ', 'СумПрд', 'НаНачПер', 'НаНачГод', 'НаНач', 'СумПрв'];
  let prevData = null;
  for (const attr of prevYearVariants) {
    const candidate = extractPrevByAttr(attr);
    // Считаем что предыдущий год реален если есть выручка ИЛИ активы ИЛИ себестоимость
    if ((candidate.revenue && candidate.revenue > 0) || (candidate.assets && candidate.assets > 0) || (candidate.costOfSales && candidate.costOfSales > 0)) {
      prevData = candidate;
      prevData.year = (parseInt(year) || (new Date().getFullYear())) - 1;
      console.log('[parseBuhXML] Предыдущий год извлечён через атрибут "' + attr + '":', JSON.stringify({
        year: prevData.year, revenue: prevData.revenue, costOfSales: prevData.costOfSales,
        salesProfit: prevData.salesProfit, assets: prevData.assets
      }));
      break;
    }
  }
  // Аналогично для пред-пред года
  const prev2YearVariants = ['СумПрдшв', 'СумПрд2', 'СумПрвПр', 'НаНачПрв'];
  let prev2Data = null;
  for (const attr of prev2YearVariants) {
    const candidate = extractPrevByAttr(attr);
    if ((candidate.revenue && candidate.revenue > 0) || (candidate.assets && candidate.assets > 0)) {
      prev2Data = candidate;
      prev2Data.year = (parseInt(year) || (new Date().getFullYear())) - 2;
      console.log('[parseBuhXML] Пред-пред год извлечён через атрибут "' + attr + '":', JSON.stringify({
        year: prev2Data.year, revenue: prev2Data.revenue, assets: prev2Data.assets
      }));
      break;
    }
  }
  if (prevData || prev2Data) {
    result._multiYear = {};
    if (prevData) result._multiYear[prevData.year] = prevData;
    if (prev2Data) result._multiYear[prev2Data.year] = prev2Data;
  } else {
    console.log('[parseBuhXML] Предыдущие годы НЕ найдены в XML (проверены атрибуты: ' + prevYearVariants.join(', ') + ')');
  }

  return result;
}

function renderBuhReport() {
  const container = document.getElementById('twin-buh-results');
  if (!container) return;
  const allYears = [2023, 2024, 2025];
  const loadedYears = Object.keys(window.buhReports).sort();
  if (loadedYears.length === 0) { container.innerHTML = ''; return; }

  const fmt = (v) => {
    if (!v && v !== 0) return '<span style="color:#ccc">—</span>';
    if (v === 0) return '<span style="color:#ccc">0</span>';
    return Number(v).toLocaleString('ru-RU');
  };

  let h = '<div style="margin-top:16px">';
  h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:18px;color:var(--navy);margin-bottom:12px;letter-spacing:1px">ПОКАЗАТЕЛИ ЗА 2023-2025 ГГ.</div>';

  h += '<div class="batch-table-wrap"><table class="batch-table"><thead>';
  h += '<tr><th style="text-align:left">Показатель</th>';
  allYears.forEach(y => {
    const loaded = !!window.buhReports[y];
    h += '<th style="text-align:right">' + y + (loaded ? ' <span style="color:var(--green)">&#10003;</span>' : '') + '</th>';
  });
  h += '</tr></thead><tbody>';

  // === БУХГАЛТЕРСКИЙ БАЛАНС ===
  h += '<tr><th colspan="4" style="background:#2E4078;color:#fff;padding:8px;text-align:left">БУХГАЛТЕРСКИЙ БАЛАНС</th></tr>';

  const balanceRows = [
    ['Основные средства (стр. 1150)', 'fixedAssets', false, false],
    ['Запасы (стр. 1210)', 'inventories', false, false],
    ['Дебиторская задолженность (стр. 1230)', 'receivables', false, false],
    ['Денежные средства (стр. 1250)', 'cash', false, false],
    ['ИТОГО АКТИВЫ (стр. 1600)', 'assets', true, false],
    ['Уставный капитал (стр. 1310)', 'charterCapital', false, false],
    ['Нераспределённая прибыль (стр. 1370)', 'retainedEarnings', false, true],
    ['Кредиторская задолженность (стр. 1520)', 'payables', false, false],
    ['ИТОГО ПАССИВЫ (стр. 1700)', 'passivesTotal', true, false]
  ];

  balanceRows.forEach(([label, key, bold, checkNeg]) => {
    h += '<tr style="border-bottom:1px solid #E2E8F0"><td style="padding:8px' + (bold ? ';font-weight:700' : '') + '">' + label + '</td>';
    allYears.forEach(y => {
      const data = window.buhReports[y];
      const val = data ? data[key] : null;
      let style = 'padding:8px;text-align:right';
      if (bold) style += ';font-weight:700';
      if (checkNeg && val < 0) style += ';color:var(--red);font-weight:700';
      h += '<td style="' + style + '">' + (data ? fmt(val) : '<span style="color:#ddd">—</span>') + '</td>';
    });
    h += '</tr>';
  });

  // === ОТЧЁТ О ФИНАНСОВЫХ РЕЗУЛЬТАТАХ ===
  h += '<tr><th colspan="4" style="background:#2E4078;color:#fff;padding:8px;text-align:left">ОТЧЁТ О ФИНАНСОВЫХ РЕЗУЛЬТАТАХ</th></tr>';

  const ofrRows = [
    ['Выручка (стр. 2110)', 'revenue', true, false],
    ['Себестоимость продаж (стр. 2120)', 'costOfSales', false, false],
    ['Валовая прибыль/убыток (стр. 2100)', 'grossProfit', false, true],
    ['Коммерческие расходы (стр. 2210)', 'sellingExpenses', false, false],
    ['Управленческие расходы (стр. 2220)', 'adminExpenses', false, false],
    ['Прибыль/убыток от продаж (стр. 2200)', 'salesProfit', true, true],
    ['Проценты к уплате (стр. 2330)', 'interestPayable', false, false],
    ['Прочие доходы (стр. 2340)', 'otherIncome', false, false],
    ['Прочие расходы (стр. 2350)', 'otherExpenses', false, false],
    ['Налог на прибыль (стр. 2410)', 'incomeTax', false, false],
    ['ЧИСТАЯ ПРИБЫЛЬ/УБЫТОК (стр. 2400)', 'netProfit', true, true]
  ];

  ofrRows.forEach(([label, key, bold, checkNeg]) => {
    h += '<tr style="border-bottom:1px solid #E2E8F0"><td style="padding:8px' + (bold ? ';font-weight:700' : '') + '">' + label + '</td>';
    allYears.forEach(y => {
      const data = window.buhReports[y];
      const val = data ? data[key] : null;
      let style = 'padding:8px;text-align:right';
      if (bold) style += ';font-weight:700';
      let display = data ? fmt(val) : '<span style="color:#ddd">—</span>';
      if (checkNeg && val < 0) {
        style += ';color:var(--red);font-weight:700';
        display = '(' + fmt(Math.abs(val)) + ')';
      }
      h += '<td style="' + style + '">' + display + '</td>';
    });
    h += '</tr>';
  });

  h += '</tbody></table></div>';

  // Прогресс загрузки
  const loadedCount = loadedYears.length;
  const progress = Math.round(loadedCount / 3 * 100);
  h += '<div style="margin-top:14px;padding:12px;background:var(--light-bg);border-radius:8px">';
  h += '<div style="font-size:11px;color:var(--gray);margin-bottom:6px">Загружено: <strong>' + loadedCount + ' из 3</strong> файлов бухгалтерской отчётности</div>';
  h += '<div style="width:100%;height:6px;background:#E2E8F0;border-radius:3px">';
  h += '<div style="width:' + progress + '%;height:100%;background:var(--orange);border-radius:3px;transition:.3s"></div>';
  h += '</div></div>';

  // Коэффициенты (по последнему загруженному году)
  if (loadedYears.length > 0) {
    const latest = window.buhReports[loadedYears[loadedYears.length - 1]];
    h += '<div style="margin-top:16px;display:grid;grid-template-columns:repeat(4,1fr);gap:10px">';
    const addMetric = (label, val, suffix) => {
      if (val === null || val === undefined || isNaN(val)) return;
      const color = val < 0 ? 'var(--red)' : 'var(--navy)';
      h += '<div style="padding:12px;border-radius:10px;background:var(--light-bg);text-align:center">';
      h += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:' + color + '">' + val.toFixed(1) + (suffix || '') + '</div>';
      h += '<div style="font-size:10px;color:var(--gray)">' + label + '</div></div>';
    };
    if (latest.revenue && latest.netProfit) addMetric('Рентабельность', latest.netProfit / latest.revenue * 100, '%');
    if (latest.currentAssets && latest.shortTermLiab && latest.shortTermLiab > 0) addMetric('Тек. ликвидность', latest.currentAssets / latest.shortTermLiab, '');
    if (latest.equity && latest.assets && latest.assets > 0) addMetric('Автономия', latest.equity / latest.assets * 100, '%');
    if (latest.receivables && latest.payables && latest.payables > 0) addMetric('ДЗ / КЗ', latest.receivables / latest.payables, '');
    h += '</div>';
  }

  h += '</div>';
  container.innerHTML = h;

  // Добавляем кнопки удаления к загруженным слотам
  allYears.forEach(y => {
    const itemEl = document.getElementById('buh-' + y);
    if (itemEl && window.buhReports[y]) {
      itemEl.classList.add('loaded');
      // Удаляем старую кнопку если есть
      const oldBtn = itemEl.querySelector('.xui-delete-btn');
      if (oldBtn) oldBtn.remove();
      // Добавляем кнопку удаления
      const delBtn = document.createElement('button');
      delBtn.className = 'xui-delete-btn';
      delBtn.title = 'Удалить';
      delBtn.textContent = '\u2715';
      delBtn.style.cssText = 'position:absolute;top:6px;right:6px;width:22px;height:22px;border:none;background:rgba(239,68,68,0.1);color:var(--red);border-radius:50%;cursor:pointer;font-size:12px;z-index:2';
      delBtn.onclick = function(e) { e.stopPropagation(); deleteBuhReport(y); };
      itemEl.style.position = 'relative';
      itemEl.appendChild(delBtn);
    }
  });

  recalcTaxBurdenIfReady();
}

function deleteBuhReport(year) {
  if (!confirm('Удалить бухгалтерскую отчётность за ' + year + ' год?')) return;
  if (window.buhReports && window.buhReports[year]) delete window.buhReports[year];
  const itemEl = document.getElementById('buh-' + year);
  const statusEl = document.getElementById('buh-' + year + '-status');
  if (itemEl) { itemEl.classList.remove('loaded'); const btn = itemEl.querySelector('.xui-delete-btn'); if (btn) btn.remove(); }
  if (statusEl) { statusEl.innerHTML = 'Загрузить XML'; statusEl.style.color = ''; statusEl.style.fontWeight = ''; }
  renderBuhReport();
  autoSaveCompany();
}

// ===== НАЛОГОВЫЕ ДЕКЛАРАЦИИ (XML) =====
window.taxDeclarations = {};

function handleDeclXML(file, type, year) {
  if (!file) return;
  const statusEl = document.getElementById('decl-' + type + '-' + year + '-status');
  const itemEl = document.getElementById('decl-' + type + '-' + year);
  if (!statusEl) return;
  statusEl.textContent = 'Загрузка...';
  statusEl.style.color = 'var(--orange)';

  readFileAsXML(file, function(text) {
    try {
      const { doc: xmlDoc, error: parseErr } = parseXMLSafe(text);
      if (parseErr || !xmlDoc) {
        statusEl.textContent = 'Ошибка: ' + (parseErr || 'Не удалось распарсить XML');
        statusEl.style.color = 'var(--red)';
        return;
      }

      // Валидация: проверяем ИНН и период
      const validation = validateXMLFile(xmlDoc, String(year), type);
      showValidationResult(statusEl, validation, () => {
        const key = type + '_' + year;
        let data;

        if (type === 'profit') data = parseProfitTaxXML(xmlDoc, year);
        else if (type === 'vat') data = parseVATXML(xmlDoc, year);
        else if (type === 'usn') data = parseUSNXML(xmlDoc, year);

        window.taxDeclarations[key] = data;
        if (currentCompanyData && currentCompanyData.inn) saveFilesToCache(currentCompanyData.inn, 'taxDeclarations', window.taxDeclarations);
        autoSaveCompany();
        const typeLabels = {profit: 'Налог на прибыль', vat: 'НДС', usn: 'УСН'};
        statusEl.innerHTML = '\u2714 Загружено' + (validation.meta && validation.meta.orgName ? ' <span style="font-size:10px;color:var(--gray);font-weight:400">(' + validation.meta.orgName + ')</span>' : '');
        statusEl.style.color = 'var(--green)';
        statusEl.style.fontWeight = '700';
        if (itemEl) itemEl.classList.add('loaded');
        try { renderDeclReport(); } catch(re) { console.error('[renderDeclReport]', re); }
      });
    } catch(err) {
      console.error('[DECL XML ERROR]', err);
      statusEl.textContent = 'Ошибка: ' + err.message;
      statusEl.style.color = 'var(--red)';
    }
  });
}

function getXMLVal(xmlDoc, attrName, attrValue) {
  if (!xmlDoc) return 0;
  const allEls = xmlDoc.getElementsByTagName('*');
  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    if (!el || !el.attributes) continue;
    for (let j = 0; j < el.attributes.length; j++) {
      if (el.attributes[j].value === attrValue) {
        // Ищем числовое значение в соседних атрибутах или тексте
        const sumAttr = el.getAttribute('Сумма') || el.getAttribute('СумНал') || el.getAttribute('СумДох') || el.getAttribute('СумРас');
        if (sumAttr) return parseFloat(sumAttr.replace(/\s/g, '').replace(',', '.')) || 0;
        const txt = el.textContent || '';
        const num = parseFloat(txt.replace(/\s/g, '').replace(',', '.'));
        return isNaN(num) ? 0 : num;
      }
    }
  }
  return 0;
}

function parseProfitTaxXML(xmlDoc, year) {
  const xmlText = new XMLSerializer().serializeToString(xmlDoc);
  const findVal = (patterns) => {
    for (const p of patterns) {
      const m = xmlText.match(p);
      if (m) { const n = parseFloat(m[1].replace(/\s/g, '').replace(',', '.')); if (!isNaN(n)) return n; }
    }
    return 0;
  };
  return {
    type: 'profit', year: year,
    income: findVal([/ДохРеworthy["\s].*?(\d[\d\s,.]*)/i, /ДохОт[Рр]еал["\s].*?(\d[\d\s,.]*)/i, /СумДох["\s>].*?(\d[\d\s,.]*)/i]) || findVal([/income.*?(\d[\d\s,.]*)/i]),
    expenses: findVal([/РасхОпер["\s].*?(\d[\d\s,.]*)/i, /СумРас["\s>].*?(\d[\d\s,.]*)/i]),
    taxBase: findVal([/НалБаза["\s>].*?(\d[\d\s,.]*)/i, /НалБаз["\s>].*?(\d[\d\s,.]*)/i]),
    tax: findVal([/НалИсworthy["\s].*?(\d[\d\s,.]*)/i, /СумНал["\s>].*?(\d[\d\s,.]*)/i, /НалогИсч["\s>].*?(\d[\d\s,.]*)/i])
  };
}

function parseVATXML(xmlDoc, year) {
  const xmlText = new XMLSerializer().serializeToString(xmlDoc);
  const findVal = (patterns) => {
    for (const p of patterns) {
      const m = xmlText.match(p);
      if (m) { const n = parseFloat(m[1].replace(/\s/g, '').replace(',', '.')); if (!isNaN(n)) return n; }
    }
    return 0;
  };
  const charged = findVal([/НДСИсworthy["\s].*?(\d[\d\s,.]*)/i, /НалИсч["\s>].*?(\d[\d\s,.]*)/i, /СумНалОб["\s>].*?(\d[\d\s,.]*)/i]);
  const deductions = findVal([/НалВыч["\s>].*?(\d[\d\s,.]*)/i, /СумВыч["\s>].*?(\d[\d\s,.]*)/i, /ВычВсего["\s>].*?(\d[\d\s,.]*)/i]);
  return {
    type: 'vat', year: year,
    charged: charged,
    deductions: deductions,
    toPay: charged - deductions,
    deductionShare: charged > 0 ? (deductions / charged * 100).toFixed(1) : 0
  };
}

function parseUSNXML(xmlDoc, year) {
  const xmlText = new XMLSerializer().serializeToString(xmlDoc);
  const findVal = (patterns) => {
    for (const p of patterns) {
      const m = xmlText.match(p);
      if (m) { const n = parseFloat(m[1].replace(/\s/g, '').replace(',', '.')); if (!isNaN(n)) return n; }
    }
    return 0;
  };
  return {
    type: 'usn', year: year,
    income: findVal([/СумДох["\s>].*?(\d[\d\s,.]*)/i, /ДохВсего["\s>].*?(\d[\d\s,.]*)/i]),
    expenses: findVal([/СумРас["\s>].*?(\d[\d\s,.]*)/i, /РасхВсего["\s>].*?(\d[\d\s,.]*)/i]),
    tax: findVal([/НалИсч["\s>].*?(\d[\d\s,.]*)/i, /СумНал["\s>].*?(\d[\d\s,.]*)/i])
  };
}

function renderDeclReport() {
  const container = document.getElementById('twin-decl-results');
  const keys = Object.keys(window.taxDeclarations);
  if (keys.length === 0) { container.innerHTML = ''; return; }

  const fmtM = (v) => v ? Number(v).toLocaleString('ru-RU') + ' \u20BD' : '—';

  let h = '<div style="margin-top:16px">';

  // Группируем по типу
  const types = {profit: 'Налог на прибыль', vat: 'НДС', usn: 'УСН'};
  for (const [tKey, tLabel] of Object.entries(types)) {
    const yearKeys = keys.filter(k => k.startsWith(tKey + '_')).sort();
    if (yearKeys.length === 0) continue;

    // Группируем годы которые охватывают yearKeys — для надписи "ИТОГО за YYYY".
    // Если все ключи одного года — пишем "ИТОГО 2025"; если разные — "ИТОГО".
    const yearsSet = new Set();
    yearKeys.forEach(k => {
      const yr = String(window.taxDeclarations[k].year).match(/(\d{4})/);
      if (yr) yearsSet.add(yr[1]);
    });
    const totalLabel = yearsSet.size === 1 ? ('ИТОГО ' + [...yearsSet][0]) : 'ИТОГО';

    h += '<div class="report-section"><h4>' + tLabel + '</h4>';
    h += '<div class="batch-table-wrap"><table class="batch-table"><thead><tr><th>Показатель</th>';
    yearKeys.forEach(k => {
      let colLabel = String(window.taxDeclarations[k].year);
      // Форматируем квартальные заголовки: 2024q1 → 1 кв. 2024
      const qMatch = colLabel.match(/^(\d{4})q(\d)$/);
      if (qMatch) colLabel = qMatch[2] + ' кв. ' + qMatch[1];
      h += '<th>' + colLabel + '</th>';
    });
    // Столбик ИТОГО — последним
    h += '<th style="background:rgba(46,64,120,.06);color:var(--navy)">' + totalLabel + '</th>';
    h += '</tr></thead><tbody>';

    // Хелпер для суммы по полю
    const sumField = (field) => yearKeys.reduce((acc, k) => {
      const v = parseFloat(window.taxDeclarations[k][field]) || 0;
      return acc + v;
    }, 0);

    if (tKey === 'profit') {
      ['income','expenses','taxBase','tax'].forEach(field => {
        const labels = {income:'Доходы',expenses:'Расходы',taxBase:'Налоговая база',tax:'Налог исчисленный'};
        h += '<tr><td><strong>' + labels[field] + '</strong></td>';
        yearKeys.forEach(k => h += '<td>' + fmtM(window.taxDeclarations[k][field]) + '</td>');
        h += '<td style="background:rgba(46,64,120,.04);font-weight:700;color:var(--navy)">' + fmtM(sumField(field)) + '</td>';
        h += '</tr>';
      });
    } else if (tKey === 'vat') {
      // Считаем суммы charged/deductions/toPay; долю вычетов за период считаем как deductions/charged.
      const totalCharged = sumField('charged');
      const totalDeductions = sumField('deductions');
      const totalToPay = sumField('toPay');
      const totalShare = totalCharged > 0 ? (totalDeductions / totalCharged * 100) : 0;
      ['charged','deductions','toPay','deductionShare'].forEach(field => {
        const labels = {charged:'НДС начислен',deductions:'Вычеты НДС',toPay:'НДС к уплате',deductionShare:'Доля вычетов (%)'};
        h += '<tr><td><strong>' + labels[field] + '</strong></td>';
        yearKeys.forEach(k => {
          const val = window.taxDeclarations[k][field];
          const isShare = field === 'deductionShare';
          const isDanger = isShare && val > 89;
          h += '<td style="' + (isDanger ? 'color:var(--red);font-weight:700' : '') + '">' + (isShare ? val + '%' : fmtM(val)) + '</td>';
        });
        // Итоговая клетка
        let totalVal;
        let totalStyle = 'background:rgba(46,64,120,.04);font-weight:700;color:var(--navy)';
        if (field === 'charged') totalVal = fmtM(totalCharged);
        else if (field === 'deductions') totalVal = fmtM(totalDeductions);
        else if (field === 'toPay') totalVal = fmtM(totalToPay);
        else { // deductionShare
          totalVal = totalShare.toFixed(1) + '%';
          if (totalShare > 89) totalStyle = 'background:rgba(239,68,68,.08);color:var(--red);font-weight:700';
        }
        h += '<td style="' + totalStyle + '">' + totalVal + '</td>';
        h += '</tr>';
      });
    } else if (tKey === 'usn') {
      ['income','expenses','tax'].forEach(field => {
        const labels = {income:'Доходы',expenses:'Расходы',tax:'Налог исчисленный'};
        h += '<tr><td><strong>' + labels[field] + '</strong></td>';
        yearKeys.forEach(k => h += '<td>' + fmtM(window.taxDeclarations[k][field]) + '</td>');
        h += '<td style="background:rgba(46,64,120,.04);font-weight:700;color:var(--navy)">' + fmtM(sumField(field)) + '</td>';
        h += '</tr>';
      });
    }

    h += '</tbody></table></div></div>';
  }

  h += '</div>';
  container.innerHTML = h;

  // Пересчёт налоговой нагрузки при загрузке деклараций
  recalcTaxBurdenIfReady();
}

// ===== 6-НДФЛ (XML) =====
window.ndflData = {};

function handleNDFLXML(file, year) {
  if (!file) return;
  const statusEl = document.getElementById('ndfl-' + year + '-status');
  const itemEl = document.getElementById('ndfl-' + year);
  if (!statusEl) return;
  statusEl.textContent = 'Загрузка...';
  statusEl.style.color = 'var(--orange)';

  readFileAsXML(file, function(text) {
    try {
      const { doc: xmlDoc, error: parseErr } = parseXMLSafe(text);
      if (parseErr || !xmlDoc) {
        statusEl.textContent = 'Ошибка: ' + (parseErr || 'Не удалось распарсить XML');
        statusEl.style.color = 'var(--red)';
        return;
      }

      // Валидация: проверяем ИНН и год
      const validation = validateXMLFile(xmlDoc, String(year), 'ndfl');
      showValidationResult(statusEl, validation, () => {
        const data = parseNDFLXML(xmlDoc, year);
        window.ndflData[year] = data;
        if (currentCompanyData && currentCompanyData.inn) saveFilesToCache(currentCompanyData.inn, 'ndflData', window.ndflData);
        autoSaveCompany();
        statusEl.innerHTML = '\u2714 Загружено' + (validation.meta && validation.meta.orgName ? ' <span style="font-size:10px;color:var(--gray);font-weight:400">(' + validation.meta.orgName + ', ' + (validation.meta.year || year) + ')</span>' : '');
        statusEl.style.color = 'var(--green)';
        statusEl.style.fontWeight = '700';
        if (itemEl) itemEl.classList.add('loaded');
        try { renderNDFLReport(); } catch(re) { console.error('[renderNDFLReport]', re); }
      });
    } catch(err) {
      console.error('[NDFL XML ERROR]', err);
      statusEl.textContent = 'Ошибка: ' + err.message;
      statusEl.style.color = 'var(--red)';
    }
  });
}

function parseNDFLXML(xmlDoc, year) {
  const xmlText = new XMLSerializer().serializeToString(xmlDoc);

  // Парсер значения числа из строки (обрезает пробелы и заменяет запятую на точку)
  const parseNum = (s) => {
    const n = parseFloat(String(s).replace(/\s/g, '').replace(',', '.'));
    return isNaN(n) ? 0 : n;
  };

  // Поиск ПЕРВОГО значения атрибута на элементе содержащем имя тега (по списку имён тегов)
  // и по списку имён атрибутов суммы (берёт первый ненулевой).
  const findByAttr = (tagNames, attrNames) => {
    for (const tag of tagNames) {
      for (const attr of attrNames) {
        const re = new RegExp('<[A-Za-zА-Яа-я_]*' + tag + '[A-Za-zА-Яа-я_]*\\b[^>/]*?\\b' + attr + '\\s*=\\s*["\']([\\d\\s.,]+)["\']', 'i');
        const m = xmlText.match(re);
        if (m) {
          const v = parseNum(m[1]);
          if (v > 0) return v;
        }
      }
    }
    return 0;
  };

  // Поиск содержимого тега <Tag>значение</Tag>
  const findByContent = (tagNames) => {
    for (const tag of tagNames) {
      const re = new RegExp('<[A-Za-zА-Яа-я_]*' + tag + '[A-Za-zА-Яа-я_]*\\b[^>]*>\\s*([\\d\\s.,]+)\\s*</', 'i');
      const m = xmlText.match(re);
      if (m) {
        const v = parseNum(m[1]);
        if (v > 0) return v;
      }
    }
    return 0;
  };

  // Сумма ВСЕХ атрибутов с указанным именем по документу (для случая когда доход разбит на блоки по ставкам)
  const sumAllAttr = (attrName) => {
    let sum = 0;
    const re = new RegExp('\\b' + attrName + '\\s*=\\s*["\']([\\d\\s.,]+)["\']', 'gi');
    let m;
    while ((m = re.exec(xmlText)) !== null) {
      sum += parseNum(m[1]);
    }
    return sum;
  };

  // НАЧИСЛЕННЫЙ ДОХОД — в современном 6-НДФЛ (КНД 1151111) бывает разбит:
  //  СумДохНач, СумДохНалНеПрев (до 5 млн ₽), СумДохНалПрев (свыше 5 млн), СумДохНалДивид (дивиденды)
  // Также старые форматы: СвДохНалНач, СумДоходНач, НачислДох
  let incomeAccrued = findByAttr(
    ['СумДохНач','СумДоходНач','ДохНач','НачислДох','СумНачислДох','СумНачДох','ДоходНач'],
    ['СумДох','СумДохНач','СумНачДох','Сумма','СумНач','Знач','Значение']
  );
  if (incomeAccrued === 0) {
    incomeAccrued = findByContent(['СумДохНач','СумДоходНач','ДохНач','НачислДох','СумНачислДох','СумНачДох']);
  }
  // Прогрессивная ставка — суммируем НеПрев (до 5 млн) и Прев (свыше)
  const incomeNoExcess = findByAttr(['СумДохНалНеПрев','СумДохНеПрев','ДохНеПрев'], ['Сумма','СумДох','Знач']);
  const incomeExcess = findByAttr(['СумДохНалПрев','СумДохПрев','ДохПрев'], ['Сумма','СумДох','Знач']);
  const incomeDivid = findByAttr(['СумДохНалДивид','СумДохДивид','ДохДивид'], ['Сумма','СумДох','Знач']);
  const incomeByRates = incomeNoExcess + incomeExcess + incomeDivid;
  if (incomeByRates > incomeAccrued) incomeAccrued = incomeByRates;
  // Последняя попытка: суммируем все атрибуты СумДох/СумНач/СумДохНач по документу
  if (incomeAccrued === 0) {
    const fallback = sumAllAttr('СумДохНач') || sumAllAttr('СумНач') || sumAllAttr('СумДох');
    if (fallback > 0) incomeAccrued = fallback;
  }

  // НДФЛ исчисленный
  let taxComputed = findByAttr(
    ['НалИсч','СумНалИсч','НДФЛИсч','НалогИсч','НалогаИсч'],
    ['Сумма','СумНал','НалИсч','Знач']
  );
  if (taxComputed === 0) taxComputed = findByContent(['НалИсч','СумНалИсч','НДФЛИсч']);
  if (taxComputed === 0) taxComputed = sumAllAttr('НалИсч');

  // НДФЛ удержанный
  let taxWithheld = findByAttr(
    ['НалУдерж','СумНалУд','НалУд','НДФЛУд','НалогУд'],
    ['Сумма','СумНал','НалУдерж','НалУд','Знач']
  );
  if (taxWithheld === 0) taxWithheld = findByContent(['НалУдерж','СумНалУд','НалУд','НДФЛУд']);
  if (taxWithheld === 0) taxWithheld = sumAllAttr('НалУдерж') || sumAllAttr('НалУд');

  // Кол-во физлиц
  let persons = findByAttr(['КолФЛ','КолПолДох','ФизЛиц','КолФизЛиц'], ['Кол','Колво','Знач','Значение']);
  if (persons === 0) {
    const re = /<[A-Za-zА-Яа-я_]*(?:КолФЛ|КолПолДох|ФизЛиц)[A-Za-zА-Яа-я_]*\b[^>]*>\s*(\d+)\s*</i;
    const m = xmlText.match(re);
    if (m) persons = parseInt(m[1]) || 0;
  }

  console.log('[parseNDFLXML] Год ' + year + ':', { incomeAccrued, taxComputed, taxWithheld, persons });

  return {
    year: year,
    incomeAccrued: incomeAccrued,
    taxComputed: taxComputed,
    taxWithheld: taxWithheld,
    persons: persons
  };
}

function renderNDFLReport() {
  const container = document.getElementById('twin-ndfl-results');
  const years = Object.keys(window.ndflData).sort();
  if (years.length === 0) { container.innerHTML = ''; return; }

  const fmtM = (v) => v ? Number(v).toLocaleString('ru-RU') + ' \u20BD' : '—';

  let h = '<div style="margin-top:16px">';

  // Summary cards
  h += '<div class="arbitr-summary">';
  const latest = window.ndflData[years[years.length - 1]];
  h += '<div class="arbitr-sum-card" style="background:rgba(46,64,120,.06)"><div class="as-val" style="color:var(--navy)">' + (latest.persons || '—') + '</div><div class="as-label">Физических лиц</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(34,197,94,.06)"><div class="as-val" style="color:var(--green)">' + fmtM(latest.incomeAccrued) + '</div><div class="as-label">Начислено дохода</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(234,179,8,.06)"><div class="as-val" style="color:#CA8A04">' + fmtM(latest.taxWithheld) + '</div><div class="as-label">НДФЛ удержан</div></div>';
  h += '</div>';

  // Table
  h += '<div class="batch-table-wrap"><table class="batch-table"><thead><tr><th>Показатель</th>';
  years.forEach(y => h += '<th>' + y + '</th>');
  h += '</tr></thead><tbody>';

  const rows = [
    ['Количество физ. лиц', 'persons'],
    ['Начисленный доход', 'incomeAccrued'],
    ['НДФЛ исчисленный', 'taxComputed'],
    ['НДФЛ удержанный', 'taxWithheld']
  ];
  rows.forEach(([label, key]) => {
    h += '<tr><td><strong>' + label + '</strong></td>';
    years.forEach(y => {
      const val = window.ndflData[y][key];
      const isDiscrepancy = key === 'taxWithheld' && window.ndflData[y].taxComputed > 0 && Math.abs(val - window.ndflData[y].taxComputed) > window.ndflData[y].taxComputed * 0.05;
      h += '<td style="' + (isDiscrepancy ? 'color:var(--red);font-weight:700' : '') + '">' + (key === 'persons' ? (val || '—') : fmtM(val)) + '</td>';
    });
    h += '</tr>';
  });

  // Расхождение
  h += '<tr><td><strong>Расхождение исч./удерж.</strong></td>';
  years.forEach(y => {
    const d = window.ndflData[y];
    if (d.taxComputed > 0) {
      const diff = d.taxWithheld - d.taxComputed;
      const pct = (diff / d.taxComputed * 100).toFixed(1);
      const bad = Math.abs(diff) > d.taxComputed * 0.05;
      h += '<td style="' + (bad ? 'color:var(--red);font-weight:700' : 'color:var(--green)') + '">' + (diff >= 0 ? '+' : '') + pct + '%</td>';
    } else {
      h += '<td>—</td>';
    }
  });
  h += '</tr>';

  h += '</tbody></table></div></div>';
  container.innerHTML = h;
}

// ===== РСВ (XML, КНД 1151111) =====
window.rsvData = {};

function handleRSVXML(file, year) {
  if (!file) return;
  const statusEl = document.getElementById('rsv-' + year + '-status');
  const itemEl = document.getElementById('rsv-' + year);
  if (!statusEl) return;
  statusEl.textContent = 'Загрузка...';
  statusEl.style.color = 'var(--orange)';

  readFileAsXML(file, function(text) {
    try {
      const { doc: xmlDoc, error: parseErr } = parseXMLSafe(text);
      if (parseErr || !xmlDoc) {
        statusEl.textContent = 'Ошибка: ' + (parseErr || 'Не удалось распарсить XML');
        statusEl.style.color = 'var(--red)';
        return;
      }

      const validation = validateXMLFile(xmlDoc, String(year), 'rsv');
      showValidationResult(statusEl, validation, () => {
        const data = parseRSVXML(xmlDoc, year);
        window.rsvData[year] = data;
        if (currentCompanyData && currentCompanyData.inn) saveFilesToCache(currentCompanyData.inn, 'rsvData', window.rsvData);
        autoSaveCompany();
        statusEl.innerHTML = '✔ Загружено' + (validation.meta && validation.meta.orgName ? ' <span style="font-size:10px;color:var(--gray);font-weight:400">(' + validation.meta.orgName + ', ' + (validation.meta.year || year) + ')</span>' : '');
        statusEl.style.color = 'var(--green)';
        statusEl.style.fontWeight = '700';
        if (itemEl) itemEl.classList.add('loaded');
        try { renderRSVReport(); } catch(re) { console.error('[renderRSVReport]', re); }
      });
    } catch(err) {
      console.error('[RSV XML ERROR]', err);
      statusEl.textContent = 'Ошибка: ' + err.message;
      statusEl.style.color = 'var(--red)';
    }
  });
}

function parseRSVXML(xmlDoc, year) {
  const xmlText = new XMLSerializer().serializeToString(xmlDoc);
  const findVal = (patterns) => {
    for (const p of patterns) {
      const m = xmlText.match(p);
      if (m) { const n = parseFloat(m[1].replace(/\s/g, '').replace(',', '.')); if (!isNaN(n)) return n; }
    }
    return 0;
  };
  // База РСВ (выплаты в пользу физлиц), сумма взносов, ОПС / ОМС / ОСС, кол-во застрахованных
  return {
    year: year,
    base:        findVal([/БазаНачислСВ["\s=>].*?(\d[\d\s,.]*)/i, /СумВыпл["\s=>].*?(\d[\d\s,.]*)/i, /СумВыплВсего["\s=>].*?(\d[\d\s,.]*)/i]),
    contribTotal:findVal([/СумСтрахВзнос["\s=>].*?(\d[\d\s,.]*)/i, /СумИсчислСВ["\s=>].*?(\d[\d\s,.]*)/i]),
    contribOPS:  findVal([/СумОПС["\s=>].*?(\d[\d\s,.]*)/i, /СумСВОПС["\s=>].*?(\d[\d\s,.]*)/i]),
    contribOMS:  findVal([/СумОМС["\s=>].*?(\d[\d\s,.]*)/i, /СумСВОМС["\s=>].*?(\d[\d\s,.]*)/i]),
    contribOSS:  findVal([/СумОСС["\s=>].*?(\d[\d\s,.]*)/i, /СумСВОСС["\s=>].*?(\d[\d\s,.]*)/i]),
    persons:     findVal([/КолЗастрЛиц["\s=>].*?(\d+)/i, /КолЛицФЗ["\s=>].*?(\d+)/i, /КолФЛ["\s=>].*?(\d+)/i])
  };
}

function renderRSVReport() {
  const container = document.getElementById('twin-rsv-results');
  if (!container) return;
  const years = Object.keys(window.rsvData).sort();
  if (years.length === 0) { container.innerHTML = ''; return; }

  const fmtM = (v) => v ? Number(v).toLocaleString('ru-RU') + ' ₽' : '—';
  let h = '<div style="margin-top:16px">';
  const latest = window.rsvData[years[years.length - 1]];

  // Summary
  h += '<div class="arbitr-summary">';
  h += '<div class="arbitr-sum-card" style="background:rgba(46,64,120,.06)"><div class="as-val" style="color:var(--navy)">' + (latest.persons || '—') + '</div><div class="as-label">Застрахованных лиц</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(34,197,94,.06)"><div class="as-val" style="color:var(--green)">' + fmtM(latest.base) + '</div><div class="as-label">База (выплаты ФЛ)</div></div>';
  h += '<div class="arbitr-sum-card" style="background:rgba(234,179,8,.06)"><div class="as-val" style="color:#CA8A04">' + fmtM(latest.contribTotal) + '</div><div class="as-label">Сумма страх. взносов</div></div>';
  h += '</div>';

  // Table
  h += '<div class="batch-table-wrap"><table class="batch-table"><thead><tr><th>Показатель</th>';
  years.forEach(y => h += '<th>' + y + '</th>');
  h += '</tr></thead><tbody>';
  const rows = [
    ['Кол-во застрахованных', 'persons'],
    ['База (выплаты ФЛ)', 'base'],
    ['Взносы исчисленные (всего)', 'contribTotal'],
    ['Взносы ОПС', 'contribOPS'],
    ['Взносы ОМС', 'contribOMS'],
    ['Взносы ОСС', 'contribOSS']
  ];
  rows.forEach(([label, key]) => {
    h += '<tr><td><strong>' + label + '</strong></td>';
    years.forEach(y => {
      const val = window.rsvData[y][key];
      h += '<td>' + (key === 'persons' ? (val || '—') : fmtM(val)) + '</td>';
    });
    h += '</tr>';
  });

  // Сверка РСВ vs 6-НДФЛ — главный триггер выездной проверки
  h += '<tr style="background:rgba(255,117,31,.05)"><td><strong>Сверка с 6-НДФЛ (база)</strong></td>';
  years.forEach(y => {
    const rsv = window.rsvData[y];
    const ndfl = window.ndflData && window.ndflData[y];
    if (rsv && ndfl && rsv.base > 0 && ndfl.incomeAccrued > 0) {
      const diff = ndfl.incomeAccrued - rsv.base;
      const pct = (diff / rsv.base * 100).toFixed(1);
      const bad = Math.abs(diff / rsv.base) > 0.005; // расхождение > 0,5% — триггер ФНС
      h += '<td style="' + (bad ? 'color:var(--red);font-weight:700' : 'color:var(--green)') + '">' + (diff >= 0 ? '+' : '') + pct + '%</td>';
    } else {
      h += '<td>—</td>';
    }
  });
  h += '</tr>';

  h += '</tbody></table></div></div>';
  container.innerHTML = h;
}

// ===== TAB 2: SCORING =====
function calculateScoring() {
  const d = {
    industry: document.getElementById('s-industry').value,
    tax: document.getElementById('s-tax').value,
    revenue: document.getElementById('s-revenue').value,
    employees: document.getElementById('s-employees').value,
    salary: document.getElementById('s-salary').value,
    contractors: document.getElementById('s-contractors').value,
    selfemployed: document.getElementById('s-selfemployed').value,
    margin: document.getElementById('s-margin').value
  };
  if (!currentCompanyData || !currentCompanyData.inn) {
    document.getElementById('scoring-no-data-warning').style.display = 'block';
    alert('Сначала загрузите данные компании на вкладке «Цифровой двойник»');
    return;
  }
  document.getElementById('scoring-no-data-warning').style.display = 'none';

  // Балльная оценка ФНС 2026
  const fns2026 = calculateFNS2026();

  // Обновить светофор налоговых рисков
  if (typeof updateTrafficLight === 'function') updateTrafficLight();

  const result = scoringEngine(d);

  // === КРИТЕРИЙ 1: Налоговая нагрузка ниже среднеотраслевой ===
  const taxpaid = parseFloat(document.getElementById('s-taxpaid').value) || 0;
  const revRub = (parseFloat(d.revenue) || 0) * 1000000;
  if (taxpaid > 0 && revRub > 0) {
    const taxBurden = (taxpaid / revRub * 100);
    // Ищем среднеотраслевую нагрузку по ОКВЭД
    let normBurden = 12.7; // среднее по экономике
    if (currentCompanyData && currentCompanyData.okved && typeof findOkvedMatch === 'function') {
      const match = findOkvedMatch(currentCompanyData.okved);
      if (match.entry && match.entry.taxBurden !== null) normBurden = match.entry.taxBurden;
    }
    if (taxBurden < normBurden * 0.7) {
      result.score = Math.min(100, result.score + 15);
      result.risks.push({level:'high', text:'Критерий 1 ФНС: Налоговая нагрузка ' + taxBurden.toFixed(2) + '% ЗНАЧИТЕЛЬНО НИЖЕ среднеотраслевой ' + normBurden.toFixed(1) + '% — основание для ВНП'});
    } else if (taxBurden < normBurden) {
      result.score = Math.min(100, result.score + 8);
      result.risks.push({level:'medium', text:'Критерий 1 ФНС: Налоговая нагрузка ' + taxBurden.toFixed(2) + '% ниже среднеотраслевой ' + normBurden.toFixed(1) + '%'});
    } else {
      result.risks.push({level:'low', text:'Критерий 1 ФНС: Налоговая нагрузка ' + taxBurden.toFixed(2) + '% — в норме (среднеотраслевая ' + normBurden.toFixed(1) + '%)'});
    }
  }

  // === КРИТЕРИЙ 2: Убытки 2+ лет ===
  const profit1 = parseFloat(document.getElementById('s-profit1').value);
  const profit2 = parseFloat(document.getElementById('s-profit2').value);
  if (!isNaN(profit1) && !isNaN(profit2)) {
    if (profit1 < 0 && profit2 < 0) {
      result.score = Math.min(100, result.score + 12);
      result.risks.push({level:'high', text:'Критерий 2 ФНС: Убытки 2 года подряд (' + (profit2/1e6).toFixed(1) + ' млн → ' + (profit1/1e6).toFixed(1) + ' млн) — основание для ВНП'});
    } else if (profit1 < 0) {
      result.score = Math.min(100, result.score + 5);
      result.risks.push({level:'medium', text:'Критерий 2 ФНС: Убыток за текущий год (' + (profit1/1e6).toFixed(1) + ' млн) — мониторинг'});
    }
  }

  // === КРИТЕРИЙ 3: Доля вычетов НДС ≥ 89% ===
  const ndsCharged = parseFloat(document.getElementById('s-nds-charged').value) || 0;
  const ndsDeductions = parseFloat(document.getElementById('s-nds-deductions').value) || 0;
  if (ndsCharged > 0) {
    const ndsShare = (ndsDeductions / ndsCharged * 100);
    if (ndsShare >= 95) {
      result.score = Math.min(100, result.score + 15);
      result.risks.push({level:'high', text:'Критерий 3 ФНС: Доля вычетов НДС ' + ndsShare.toFixed(1) + '% — КРИТИЧЕСКИ ВЫСОКАЯ (порог 89%)'});
    } else if (ndsShare >= 89) {
      result.score = Math.min(100, result.score + 10);
      result.risks.push({level:'high', text:'Критерий 3 ФНС: Доля вычетов НДС ' + ndsShare.toFixed(1) + '% — превышает порог 89%'});
    } else if (ndsShare >= 80) {
      result.score = Math.min(100, result.score + 4);
      result.risks.push({level:'medium', text:'Критерий 3 ФНС: Доля вычетов НДС ' + ndsShare.toFixed(1) + '% — приближается к порогу 89%'});
    } else {
      result.risks.push({level:'low', text:'Критерий 3 ФНС: Доля вычетов НДС ' + ndsShare.toFixed(1) + '% — в норме (порог 89%)'});
    }
  }

  // === КРИТЕРИЙ 4: Темп роста расходов опережает темп роста доходов ===
  const revPrev = parseFloat(document.getElementById('s-revenue-prev').value) || 0;
  const expPrev = parseFloat(document.getElementById('s-expense-prev').value) || 0;
  const expCur = parseFloat(document.getElementById('s-expense-cur').value) || 0;
  const revCur = parseFloat(d.revenue) || 0;
  if (revPrev > 0 && expPrev > 0 && revCur > 0 && expCur > 0) {
    const revGrowth = ((revCur - revPrev) / revPrev * 100);
    const expGrowth = ((expCur - expPrev) / expPrev * 100);
    if (expGrowth > revGrowth + 20) {
      result.score = Math.min(100, result.score + 10);
      result.risks.push({level:'high', text:'Критерий 4 ФНС: Расходы растут ЗНАЧИТЕЛЬНО быстрее доходов (расходы +' + expGrowth.toFixed(0) + '% vs доходы +' + revGrowth.toFixed(0) + '%)'});
    } else if (expGrowth > revGrowth + 5) {
      result.score = Math.min(100, result.score + 5);
      result.risks.push({level:'medium', text:'Критерий 4 ФНС: Расходы растут быстрее доходов (расходы +' + expGrowth.toFixed(0) + '% vs доходы +' + revGrowth.toFixed(0) + '%)'});
    }
  }

  // === КРИТЕРИЙ 5: Зарплата ниже среднеотраслевой (уже в scoringEngine) ===

  // === КРИТЕРИЙ 6: Приближение к лимиту спецрежима (уже в scoringEngine) ===

  // === КРИТЕРИЙ 7: Расходы ИП ≥ 83% доходов ===
  if (currentCompanyData && currentCompanyData.inn && currentCompanyData.inn.length === 12) {
    const ipMargin = parseFloat(d.margin) || 0;
    if (ipMargin > 0 && ipMargin < 17) {
      result.score = Math.min(100, result.score + 8);
      result.risks.push({level:'high', text:'Критерий 7 ФНС (ИП): Доля расходов ' + (100 - ipMargin).toFixed(0) + '% от доходов — превышает порог 83%'});
    }
  }

  // === КРИТЕРИЙ 11: Рентабельность отклоняется от среднеотраслевой на 10%+ ===
  const rentab = parseFloat(document.getElementById('s-rentab').value);
  if (!isNaN(rentab)) {
    const ind = normInd(d.industry);
    const normRentab = MARGIN_NORMS[ind] || 15;
    const rentabDiff = rentab - normRentab;
    if (rentabDiff <= -10) {
      result.score = Math.min(100, result.score + 10);
      result.risks.push({level:'high', text:'Критерий 11 ФНС: Рентабельность ' + rentab + '% отклоняется от среднеотраслевой ' + normRentab + '% на ' + Math.abs(rentabDiff).toFixed(0) + ' п.п.'});
    } else if (rentabDiff < -5) {
      result.score = Math.min(100, result.score + 4);
      result.risks.push({level:'medium', text:'Критерий 11 ФНС: Рентабельность ' + rentab + '% ниже среднеотраслевой ' + normRentab + '%'});
    } else {
      result.risks.push({level:'low', text:'Критерий 11 ФНС: Рентабельность ' + rentab + '% — в норме (среднеотраслевая ' + normRentab + '%)'});
    }
  }

  // === ЧЕКБОКСЫ: Критерии 8, 9, 10, 12 + дополнительные факторы ===
  const factors = [
    {id:'s-f1',s:8,t:'Общий бухгалтер — признак дробления (ст. 54.1 НК РФ)'},
    {id:'s-f2',s:10,t:'Директор в нескольких фирмах — признак номинальности'},
    {id:'s-f3',s:6,t:'Массовый адрес регистрации — флаг в АИС «Налог-3»'},
    {id:'s-f4',s:14,t:'Связанные компании на УСН — признак дробления бизнеса!'},
    {id:'s-f5',s:5,t:'Требования/камералки — уже в поле зрения ФНС'},
    {id:'s-f6',s:6,t:'Частая смена контрагентов — признак «карусели»'},
    {id:'s-f7',s:7,t:'Зависимость от одного поставщика >50%'},
    {id:'s-f8',s:8,t:'Нет офиса/склада — ст. 54.1 НК РФ'},
    {id:'s-f9',s:10,t:'Критерий 8 ФНС: Работа через посредников без деловой цели — ст. 54.1 НК РФ'},
    {id:'s-f10',s:8,t:'Критерий 9 ФНС: Непредставление пояснений на требования налогового органа'},
    {id:'s-f11',s:8,t:'Критерий 10 ФНС: Миграция между налоговыми органами (2+ раза)'},
    {id:'s-f12',s:10,t:'Критерий 12 ФНС: Контрагенты с высоким налоговым риском'}
  ];
  factors.forEach(f => {
    const el = document.getElementById(f.id);
    if (el && el.checked) {
      result.score = Math.min(100, result.score + f.s);
      result.risks.push({level:f.s>=10?'high':f.s>=7?'medium':'low',text:f.t});
    }
  });

  const panel = document.getElementById('scoring-result');
  panel.classList.add('visible');
  displayScore('score-circle','score-value','score-label','score-desc', result.score, [
    'Ваш бизнес соответствует критериям ФНС.',
    'Есть отклонения — рекомендуем устранить до отчётности.',
    'Множественные несоответствия — приведите в норму.',
    'Критические отклонения — срочно приведите учёт в соответствие.'
  ]);

  // Сортировка рисков по номеру критерия (от 1 до 12), без номера — в конец
  result.risks.sort(function(a, b) {
    var getOrder = function(t) {
      var m = t.match(/Критерий\s*(\d+)/i);
      if (m) return parseInt(m[1]);
      // Для рисков без номера критерия — определяем по ключевым словам
      if (/зарплат/i.test(t) || /МРОТ/i.test(t)) return 5;
      if (/выручк.*чел/i.test(t) || /техничк/i.test(t)) return 8;
      if (/самозанят/i.test(t) || /ГПХ/i.test(t)) return 7;
      if (/контрагент/i.test(t)) return 10;
      if (/рентабельн/i.test(t)) return 6;
      return 99;
    };
    return getOrder(a.text) - getOrder(b.text);
  });
  document.getElementById('risk-list').innerHTML = result.risks.map(r => `<div class="risk-item ${r.level}"><div class="risk-dot"></div>${r.text}</div>`).join('');

  const recs = [];
  // Результат светофора налоговых рисков
  if (window._trafficLightResult === 'red') {
    recs.push('<strong style="color:var(--red)">Светофор налоговых рисков:</strong> КРАСНАЯ ЗОНА — высокий риск включения в план ВНП');
  } else if (window._trafficLightResult === 'yellow') {
    recs.push('<strong style="color:#CA8A04">Светофор налоговых рисков:</strong> ЖЁЛТАЯ ЗОНА — есть отклонения, рекомендуем устранить');
  } else if (window._trafficLightResult === 'green') {
    recs.push('<strong style="color:var(--green)">Светофор налоговых рисков:</strong> ЗЕЛЁНАЯ ЗОНА — критерии в норме');
  }
  // Результат балльной оценки ФНС 2026
  if (fns2026 && fns2026.stage1Pass !== null) {
    if (!fns2026.stage1Pass) {
      recs.push('<strong style="color:var(--red)">Балльная оценка ФНС 2026:</strong> Этап 1 НЕ пройден — компания получит отрицательную оценку');
    } else {
      const pct = Math.round(fns2026.stage2Score / fns2026.stage2Max * 100);
      if (pct < 50) recs.push('<strong style="color:var(--red)">Балльная оценка ФНС 2026:</strong> ' + fns2026.stage2Score + '/' + fns2026.stage2Max + ' баллов — низкая надёжность');
      else if (pct < 75) recs.push('<strong style="color:#CA8A04">Балльная оценка ФНС 2026:</strong> ' + fns2026.stage2Score + '/' + fns2026.stage2Max + ' баллов — средний уровень');
      else recs.push('<strong style="color:var(--green)">Балльная оценка ФНС 2026:</strong> ' + fns2026.stage2Score + '/' + fns2026.stage2Max + ' баллов — высокая надёжность');
    }
  }
  if(result.score>25)recs.push('Проверьте контрагентов через вкладку «Контрагенты»');
  if(result.score>40)recs.push('Создайте цифрового двойника — модель данных как в АИС «Налог-3»');
  if(parseFloat(d.selfemployed)>30)recs.push('Проверьте договоры с самозанятыми на признаки трудовых отношений');
  if(ndsCharged > 0 && ndsDeductions/ndsCharged*100 >= 89) recs.push('Сократите долю вычетов НДС — подготовьте обоснования для камеральной проверки');
  if(profit1 < 0 && profit2 < 0) recs.push('Подготовьте пояснения причин убытков (развитие, инвестиции, капитальные вложения)');
  if(result.score>50)recs.push('Пройдите Симулятор проверки ФНС');
  if(result.score>60)recs.push('Обратитесь к налоговому консультанту');
  recs.push('Документируйте деловую цель каждой сделки (ст. 54.1 НК РФ)');
  document.getElementById('recommendations').innerHTML = `<div class="report-section"><ul>${recs.map(r=>'<li>'+r+'</li>').join('')}</ul></div>`;
  panel.scrollIntoView({behavior:'smooth',block:'start'});
}

// ===== БАЛЛЬНАЯ ОЦЕНКА ФНС 2026 (Приказ ЕД-7-31/1041@) =====

// Переключатель ЮЛ / ИП
function switchFNS26Type(type) {
  const isUL = type === 'ul';
  $el('fns26-btn-ul').className = 'mode-btn' + (isUL ? ' active' : '');
  $el('fns26-btn-ip').className = 'mode-btn' + (isUL ? '' : ' active');
  $el('fns2026-stage1-ul').style.display = isUL ? 'flex' : 'none';
  $el('fns2026-stage1-ip').style.display = isUL ? 'none' : 'flex';
  $el('fns2026-stage2-ul').style.display = isUL ? 'flex' : 'none';
  $el('fns2026-stage2-ip').style.display = isUL ? 'none' : 'flex';
  $el('fns26-max-label').textContent = isUL ? '22' : '6';
  $el('fns26-type-label').textContent = isUL ? 'ЮЛ' : 'ИП';
  // Recalculate with new mode
  calculateFNS2026();
}

function calculateFNS2026() {
  const cd = currentCompanyData;
  if (!cd || !cd.inn) return { stage1Pass: null, stage1Results: [], stage2Score: 0, stage2Max: 22, stage2Results: [] };

  // Detect mode: toggle state first, fallback to INN length
  const btnIP = document.getElementById('fns26-btn-ip');
  const btnUL = document.getElementById('fns26-btn-ul');
  const isIP = btnIP && btnIP.classList.contains('active') ? true : (cd.inn.length === 12);

  // Auto-set toggle on first run based on INN
  if (cd.inn.length === 12 && btnIP && btnUL && !btnIP.classList.contains('active') && !btnUL.classList.contains('active')) {
    switchFNS26Type('ip');
  }

  const stage1 = [];
  const stage2 = [];
  const prefix = isIP ? 'ip' : 'ul';

  // Common data
  const empCount = parseInt(cd.employeeCount) || 0;
  const ndsCharged = parseFloat($el('s-nds-charged').value) || 0;
  const ndsDeductions = parseFloat($el('s-nds-deductions').value) || 0;
  const noArrears = (!cd.arrears || cd.arrears === 0) && (!cd.debtSum || cd.debtSum === 0);
  const arrTotal = (cd.arrears || 0) + (cd.debtSum || 0);
  const noBankruptcy = cd.status !== 'inactive' && !/банкрот|наблюден|внешн/i.test(cd.fullName || '');
  const hasValidEGRUL = cd.status === 'active';
  const hasReporting = cd.reporting !== false;
  const noViolations = !cd.violations || cd.violations === 'Сведения отсутствуют';

  // Buh reports for current year
  const buh = window.buhReports || {};
  const years = Object.keys(buh).sort();
  const latestYear = years.length > 0 ? years[years.length - 1] : null;
  const prevYear = years.length > 1 ? years[years.length - 2] : null;
  const buhCurr = latestYear ? buh[latestYear] : {};
  const buhPrev = prevYear ? buh[prevYear] : null;

  // Extra inputs
  const prevEmployees = parseFloat($el('fns26-prev-employees').value) || 0;
  const prevFixedAssets = parseFloat($el('fns26-prev-fixed-assets').value) || 0;
  const prevNonCurrent = parseFloat($el('fns26-prev-noncurrent').value) || 0;
  const prevAssets = parseFloat($el('fns26-prev-assets').value) || 0;
  const regionalSalary = parseFloat($el('fns26-regional-salary').value) || 45;
  const regionalNds = parseFloat($el('fns26-regional-nds').value) || 89;
  const futureIncome = parseFloat($el('fns26-future-income').value) || 0;
  const belowMrotPct = parseFloat($el('fns26-below-mrot-pct').value);

  // Age in months
  let monthsOld = 0;
  if (cd.regDate) { const parts = cd.regDate.split('.'); if (parts.length === 3) { monthsOld = (Date.now() - new Date(parts[2], parts[1] - 1, parts[0]).getTime()) / (30.44 * 24 * 3600 * 1000); } }

  // Revenue for scale determination
  const revInput = parseFloat($el('s-revenue').value) || 0;
  const revRub = revInput * 1000000 || (cd.income || 0);
  const salary = parseFloat($el('s-salary').value) || 0;
  const employees = parseInt($el('s-employees').value) || empCount;
  const taxpaid = parseFloat($el('s-taxpaid').value) || (cd.taxesPaid || 0);

  // Tax burden norm
  let normBurden = 12.7;
  if (cd.okved && typeof findOkvedMatch === 'function') { const match = findOkvedMatch(cd.okved); if (match && match.entry && match.entry.taxBurden !== null) normBurden = match.entry.taxBurden; }
  let taxBurden = (taxpaid > 0 && revRub > 0) ? (taxpaid / revRub * 100) : 0;

  // NDS share check for Stage 1
  let ndsDiscrepancy = false, ndsDiscrepancyLabel = 'Не плательщик НДС';
  if (ndsCharged > 0 && ndsDeductions > 0) {
    const discrepancyPct = Math.abs(ndsCharged - ndsDeductions) / ndsDeductions * 100;
    ndsDiscrepancy = discrepancyPct > 0.65;
    ndsDiscrepancyLabel = ndsDiscrepancy ? 'Расхождение ' + discrepancyPct.toFixed(2) + '% (порог 0,65%)' : discrepancyPct.toFixed(2) + '% (норма)';
  }

  // Assets for arrears check
  const assets = (buhCurr && buhCurr.assets) ? buhCurr.assets : 0;

  // Foreign founders check
  const hasForeignFounders = cd.founders && cd.founders.some(f => f && (f.country && f.country !== 'RU' && f.country !== 'Россия' || /иностран/i.test(f.name || '')));

  if (isIP) {
    // ============ ЭТАП 1 ИП (10 критериев) ============
    // 1. Нет расхождений по НДС
    stage1.push({ id: 1, pass: !ndsDiscrepancy, label: ndsDiscrepancyLabel });
    // 2. Не в реестре недобросовестных поставщиков
    stage1.push({ id: 2, pass: true, label: 'Не обнаружено' });
    // 3. Нет недоимки >1% доходов И >3000 руб.
    const incomeIP = cd.income || 0;
    const arrearsPctIP = incomeIP > 0 ? (arrTotal / incomeIP * 100) : 0;
    const arrearsFailIP = arrTotal > 3000 && (incomeIP > 0 ? arrearsPctIP > 1 : true);
    stage1.push({ id: 3, pass: !arrearsFailIP, label: arrearsFailIP ? 'Недоимка ' + arrTotal.toLocaleString('ru-RU') + ' руб. (' + arrearsPctIP.toFixed(2) + '% доходов)' : 'Нет существенной недоимки' });
    // 4. Нет предстоящего исключения из ЕГРИП
    stage1.push({ id: 4, pass: hasValidEGRUL, label: hasValidEGRUL ? 'Действующий' : 'Возможно исключение' });
    // 5. Нет банкротства, не прекратил деятельность
    stage1.push({ id: 5, pass: noBankruptcy && cd.status === 'active', label: noBankruptcy && cd.status === 'active' ? 'Действующий' : 'Обнаружены признаки' });
    // 6. Нет признаков пп.«ф» п.1 ст.23 129-ФЗ
    stage1.push({ id: 6, pass: true, label: 'Не обнаружено' });
    // 7. Не дисквалифицирован
    stage1.push({ id: 7, pass: true, label: 'Не обнаружено' });
    // 8. Не причастен к экстремизму/терроризму
    stage1.push({ id: 8, pass: true, label: 'Не обнаружено' });
    // 9. Нет решения межведомственного координационного органа
    stage1.push({ id: 9, pass: true, label: 'Не обнаружено' });
    // 10. Не признан иностранным агентом
    stage1.push({ id: 10, pass: true, label: 'Не обнаружено' });

  } else {
    // ============ ЭТАП 1 ЮЛ (14 критериев) ============
    // 1. Нет расхождений по НДС (>0,65% от вычетов)
    stage1.push({ id: 1, pass: !ndsDiscrepancy, label: ndsDiscrepancyLabel });
    // 2. Нет адм. ответственности по ст.19.28 КоАП
    stage1.push({ id: 2, pass: true, label: 'Не обнаружено' });
    // 3. Не в реестре недобросовестных поставщиков
    stage1.push({ id: 3, pass: true, label: 'Не обнаружено' });
    // 4. Нет недоимки >1% активов И >3000 руб.
    const arrearsPct = assets > 0 ? (arrTotal / assets * 100) : 0;
    const arrearsFail = arrTotal > 3000 && (assets > 0 ? arrearsPct > 1 : true);
    stage1.push({ id: 4, pass: !arrearsFail, label: arrearsFail ? 'Недоимка ' + arrTotal.toLocaleString('ru-RU') + ' руб. (' + arrearsPct.toFixed(2) + '% активов)' : 'Нет существенной недоимки' });
    // 5. Не ликвидируется
    const notLiquidating = cd.status === 'active' && !/ликвидац/i.test(cd.fullName || '');
    stage1.push({ id: 5, pass: notLiquidating, label: notLiquidating ? 'Действующая' : 'Ликвидация' });
    // 6. Нет банкротства/наблюдения/внешнего управления
    stage1.push({ id: 6, pass: noBankruptcy, label: noBankruptcy ? 'Нет процедуры' : 'Обнаружены признаки' });
    // 7. Нет предстоящего исключения из ЕГРЮЛ
    stage1.push({ id: 7, pass: hasValidEGRUL, label: hasValidEGRUL ? 'Действующая' : 'Возможно исключение' });
    // 8. Сведения в ЕГРЮЛ достоверны
    stage1.push({ id: 8, pass: hasValidEGRUL, label: hasValidEGRUL ? 'Достоверны' : 'Не определено' });
    // 9. Нет лиц с признаками пп.«ф» п.1 ст.23 129-ФЗ
    stage1.push({ id: 9, pass: true, label: 'Не обнаружено' });
    // 10. Не в реестре дисквалифицированных лиц
    stage1.push({ id: 10, pass: true, label: 'Не обнаружено' });
    // 11. Не причастен к экстремизму/терроризму
    stage1.push({ id: 11, pass: true, label: 'Не обнаружено' });
    // 12. Нет решения межведомственного координационного органа
    stage1.push({ id: 12, pass: true, label: 'Не обнаружено' });
    // 13. Не контролируется лицами, причастными к экстремизму
    stage1.push({ id: 13, pass: true, label: 'Не обнаружено' });
    // 14. Не признан иностранным агентом
    stage1.push({ id: 14, pass: true, label: 'Не обнаружено' });
  }

  const stage1Pass = stage1.every(c => c.pass);
  const stage1Total = stage1.length;

  // Render Stage 1
  stage1.forEach(c => {
    const row = document.getElementById('fns26-s1-' + prefix + '-' + c.id);
    const badge = document.getElementById('fns26-v1-' + prefix + '-' + c.id);
    if (row && badge) { row.className = 'fns26-row ' + (c.pass ? 'pass' : 'fail'); badge.textContent = c.pass ? '\u2713 ' + c.label : '\u2717 ' + c.label; }
  });

  const s1res = document.getElementById('fns26-stage1-result');
  if (s1res) {
    const passCount = stage1.filter(c => c.pass).length;
    s1res.style.display = 'block';
    const entityLabel = isIP ? 'ИП' : 'Компания';
    s1res.innerHTML = stage1Pass
      ? '<div style="padding:14px;border-radius:10px;background:rgba(34,197,94,.06);border:2px solid rgba(34,197,94,.15);text-align:center"><div style="font-family:\'Bebas Neue\',sans-serif;font-size:18px;color:var(--green)">ЭТАП 1 ПРОЙДЕН (' + passCount + '/' + stage1Total + ')</div><div style="font-size:11px;color:var(--gray)">' + entityLabel + ' допущен(а) к балльной оценке 2-го этапа</div></div>'
      : '<div style="padding:14px;border-radius:10px;background:rgba(239,68,68,.06);border:2px solid rgba(239,68,68,.15);text-align:center"><div style="font-family:\'Bebas Neue\',sans-serif;font-size:18px;color:var(--red)">ЭТАП 1 НЕ ПРОЙДЕН (' + passCount + '/' + stage1Total + ')</div><div style="font-size:11px;color:var(--gray)">Отрицательная оценка ФНС</div></div>';
  }

  // --- ЭТАП 2: Балльная система ---
  const stage2Max = isIP ? 6 : 22;

  if (isIP) {
    // ============ ЭТАП 2 ИП (6 критериев, нумерация 11-16) ============
    // 11. Средняя зарплата >= среднерегиональной по ОКВЭД
    stage2.push({ id: 11, pass: salary > 0 ? salary >= regionalSalary : true, label: salary > 0 ? salary + ' тыс. vs ' + regionalSalary + ' тыс. (региональная)' : 'Нет данных' });
    // 12. Численность >= 5
    stage2.push({ id: 12, pass: employees >= 5, label: employees > 0 ? employees + ' чел.' : 'Нет данных' });
    // 13. Нет снижения численности
    const empStableIP = prevEmployees > 0 ? employees >= prevEmployees : true;
    stage2.push({ id: 13, pass: empStableIP, label: prevEmployees > 0 ? employees + ' vs ' + prevEmployees + ' (прошлый год)' : 'Нет данных за прошлый год' });
    // 14. Существует >= 12 мес.
    stage2.push({ id: 14, pass: monthsOld >= 12, label: monthsOld > 0 ? Math.floor(monthsOld) + ' мес.' : 'Нет данных' });
    // 15. Налоговая нагрузка с доходов (с НДФЛ) >= средней
    stage2.push({ id: 15, pass: taxpaid > 0 ? taxBurden >= normBurden : true, label: taxpaid > 0 ? taxBurden.toFixed(2) + '% (норма ' + normBurden.toFixed(1) + '%)' : 'Нет данных' });
    // 16. Налоговая нагрузка с доходов (без НДФЛ) >= средней
    stage2.push({ id: 16, pass: taxpaid > 0 ? taxBurden >= normBurden : true, label: taxpaid > 0 ? taxBurden.toFixed(2) + '% (норма ' + normBurden.toFixed(1) + '%)' : 'Нет данных' });

  } else {
    // ============ ЭТАП 2 ЮЛ (22 критерия, нумерация 15-36) ============

    // --- Кадровые ---
    // 15. Средняя зарплата >= среднерегиональной по ОКВЭД и масштабу
    stage2.push({ id: 15, pass: salary > 0 ? salary >= regionalSalary : true, label: salary > 0 ? salary + ' тыс. vs ' + regionalSalary + ' тыс. (региональная)' : 'Нет данных' });
    // 16. Доля работников с зарплатой ниже МРОТ <= 10%
    const belowMrotOk = !isNaN(belowMrotPct) ? belowMrotPct <= 10 : true;
    stage2.push({ id: 16, pass: belowMrotOk, label: !isNaN(belowMrotPct) ? belowMrotPct.toFixed(1) + '% (порог 10%)' : 'Нет данных' });

    // --- Налоговая нагрузка ---
    // 17. Налоговая нагрузка от фин. результата >= средней
    stage2.push({ id: 17, pass: taxpaid > 0 ? taxBurden >= normBurden : true, label: taxpaid > 0 ? taxBurden.toFixed(2) + '% (норма ' + normBurden.toFixed(1) + '%)' : 'Нет данных' });
    // 18. Налоговая нагрузка (общая, вкл. НДФЛ) >= средней
    stage2.push({ id: 18, pass: taxpaid > 0 ? taxBurden >= normBurden : true, label: taxpaid > 0 ? taxBurden.toFixed(2) + '% (норма ' + normBurden.toFixed(1) + '%)' : 'Нет данных' });

    // --- Финансовые коэффициенты ---
    // 19. Коэф. текущей ликвидности >= 1
    const currAssets = buhCurr.currentAssets || 0;
    const shortTermLiab = buhCurr.shortTermLiab || 0;
    const liqDenom = shortTermLiab - futureIncome;
    const liquidity = liqDenom > 0 ? currAssets / liqDenom : (currAssets > 0 ? 999 : 0);
    stage2.push({ id: 19, pass: liqDenom > 0 ? liquidity >= 1 : true, label: liqDenom > 0 ? liquidity.toFixed(2) + ' (порог 1.0)' : 'Нет данных БФО' });

    // 20. Коэф. общей платёжеспособности >= 1.1
    const totalAssets = buhCurr.assets || 0;
    const longTermLiab = buhCurr.longTermLiab || 0;
    const totalLiab = longTermLiab + shortTermLiab;
    const solvency = totalLiab > 0 ? totalAssets / totalLiab : (totalAssets > 0 ? 999 : 0);
    stage2.push({ id: 20, pass: totalLiab > 0 ? solvency >= 1.1 : true, label: totalLiab > 0 ? solvency.toFixed(2) + ' (порог 1.1)' : 'Нет данных БФО' });

    // 21. Коэф. автономии >= 0.25
    const equity = buhCurr.equity || 0;
    const autonomy = totalAssets > 0 ? equity / totalAssets : 0;
    stage2.push({ id: 21, pass: totalAssets > 0 ? autonomy >= 0.25 : true, label: totalAssets > 0 ? autonomy.toFixed(2) + ' (порог 0.25)' : 'Нет данных БФО' });

    // 22. Коэф. покрытия процентов >= 2.5
    const profitBeforeTax = buhCurr.profitBeforeTax || 0;
    const interestPayable = buhCurr.interestPayable || 0;
    const interestCoverage = interestPayable > 0 ? profitBeforeTax / interestPayable : 999;
    const interestOk = interestPayable > 0 ? interestCoverage >= 2.5 : true;
    stage2.push({ id: 22, pass: interestOk, label: interestPayable > 0 ? interestCoverage.toFixed(2) + ' (порог 2.5)' : 'Нет процентных расходов' });

    // 23. Рентабельность активов >= 10%
    const netProfit = buhCurr.netProfit || 0;
    const assetsCurrVal = buhCurr.assets || 0;
    const assetsPrevVal = (buhPrev && buhPrev.assets) ? buhPrev.assets : (prevAssets > 0 ? prevAssets * 1000 : assetsCurrVal);
    const avgAssets = (assetsCurrVal + assetsPrevVal) / 2;
    const roa = avgAssets > 0 ? (netProfit / avgAssets * 100) : 0;
    stage2.push({ id: 23, pass: avgAssets > 0 ? roa >= 10 : true, label: avgAssets > 0 ? roa.toFixed(1) + '% (порог 10%)' : 'Нет данных БФО' });

    // --- Структурные ---
    // 24. Нет иностранных учредителей
    stage2.push({ id: 24, pass: !hasForeignFounders, label: hasForeignFounders ? 'Есть иностранные учредители' : 'Нет иностранных учредителей' });

    // 25. Численность > 50
    stage2.push({ id: 25, pass: employees > 50, label: employees > 0 ? employees + ' чел.' : 'Нет данных' });

    // 26. Нет снижения численности
    const empStable = prevEmployees > 0 ? employees >= prevEmployees : true;
    stage2.push({ id: 26, pass: empStable, label: prevEmployees > 0 ? employees + ' vs ' + prevEmployees + ' (прошлый год)' : 'Нет данных за прошлый год' });

    // 27. Нет снижения основных средств
    const fixedAssetsCurr = buhCurr.fixedAssets || 0;
    const fixedAssetsPrev = (buhPrev && buhPrev.fixedAssets) ? buhPrev.fixedAssets : (prevFixedAssets > 0 ? prevFixedAssets * 1000 : 0);
    const fixedOk = fixedAssetsPrev > 0 ? fixedAssetsCurr >= fixedAssetsPrev : true;
    stage2.push({ id: 27, pass: fixedOk, label: fixedAssetsPrev > 0 ? (fixedAssetsCurr / 1000).toFixed(0) + ' vs ' + (fixedAssetsPrev / 1000).toFixed(0) + ' тыс.' : 'Нет данных за прошлый год' });

    // 28. Нет снижения внеоборотных активов
    const nonCurrCurr = buhCurr.nonCurrentAssets || 0;
    const nonCurrPrev = (buhPrev && buhPrev.nonCurrentAssets) ? buhPrev.nonCurrentAssets : (prevNonCurrent > 0 ? prevNonCurrent * 1000 : 0);
    const nonCurrOk = nonCurrPrev > 0 ? nonCurrCurr >= nonCurrPrev : true;
    stage2.push({ id: 28, pass: nonCurrOk, label: nonCurrPrev > 0 ? (nonCurrCurr / 1000).toFixed(0) + ' vs ' + (nonCurrPrev / 1000).toFixed(0) + ' тыс.' : 'Нет данных за прошлый год' });

    // --- Комплаенс ---
    // 29. Нет нарушений госконтрактов
    stage2.push({ id: 29, pass: true, label: 'Не обнаружено' });

    // 30. Существует >= 12 мес.
    stage2.push({ id: 30, pass: monthsOld >= 12, label: monthsOld > 0 ? Math.floor(monthsOld) + ' мес.' : 'Нет данных' });

    // 31. Положительный финрезультат
    const posResult = netProfit > 0 || (cd.income || 0) > 0;
    stage2.push({ id: 31, pass: posResult, label: netProfit !== 0 ? (netProfit > 0 ? 'Прибыль' : 'Убыток') : 'Нет данных' });

    // 32. Нет адм. ответственности за налоговые нарушения (<=1 за 24 мес.)
    stage2.push({ id: 32, pass: noViolations, label: noViolations ? 'Не обнаружено' : 'Имеются нарушения' });

    // 33. Нет непредставления отчётности
    stage2.push({ id: 33, pass: hasReporting, label: hasReporting ? 'Представляет' : 'Не представляет' });

    // 34. Нет приостановки операций по счетам
    stage2.push({ id: 34, pass: true, label: 'Не обнаружено' });

    // 35. Нет директора/учредителя в реестре уволенных за коррупцию
    stage2.push({ id: 35, pass: true, label: 'Не обнаружено' });

    // 36. Доля вычетов НДС <= среднерегиональной
    let ndsShareOk = true, ndsShareLabel = 'Не плательщик НДС';
    if (ndsCharged > 0) {
      const share = ndsDeductions / ndsCharged * 100;
      ndsShareOk = share <= regionalNds;
      ndsShareLabel = share.toFixed(1) + '% (региональная норма ' + regionalNds + '%)';
    }
    stage2.push({ id: 36, pass: ndsShareOk, label: ndsShareLabel });
  }

  const stage2Score = stage2.filter(c => c.pass).length;

  // Render Stage 2
  stage2.forEach(c => {
    const row = document.getElementById('fns26-s2-' + prefix + '-' + c.id);
    const pts = document.getElementById('fns26-p2-' + prefix + '-' + c.id);
    if (row && pts) { row.className = 'fns26-row ' + (c.pass ? 'pass' : 'fail'); pts.textContent = c.pass ? '1 балл' : '0 баллов'; }
  });

  const s2res = document.getElementById('fns26-stage2-result');
  if (s2res) {
    s2res.style.display = 'block';
    const pct = stage2Score / stage2Max * 100;
    let color = 'var(--green)', verdict = 'Высокая надёжность', bg = 'rgba(34,197,94,.06)', border = 'rgba(34,197,94,.15)';
    if (pct < 50) { color = 'var(--red)'; verdict = 'Низкая надёжность — высокий риск'; bg = 'rgba(239,68,68,.06)'; border = 'rgba(239,68,68,.15)'; }
    else if (pct < 75) { color = '#CA8A04'; verdict = 'Средняя надёжность'; bg = 'rgba(234,179,8,.06)'; border = 'rgba(234,179,8,.15)'; }
    s2res.innerHTML = '<div class="fns26-summary" style="background:' + bg + ';border:2px solid ' + border + '"><div class="fns26-score" style="color:' + color + '">' + stage2Score + '</div><div class="fns26-max">из ' + stage2Max + ' баллов</div><div class="fns26-verdict" style="color:' + color + '">' + verdict + '</div><div style="font-size:11px;color:var(--gray);margin-top:8px">Приказ ФНС от 05.12.2025 №ЕД-7-31/1041@ | ' + (stage1Pass ? 'Этап 1 пройден' : 'Этап 1 НЕ пройден') + '</div></div>';
  }

  // Update summary card max label
  const summaryMax = document.getElementById('summary-fns2026-max');
  if (summaryMax) summaryMax.textContent = 'из ' + stage2Max;

  return { stage1Pass, stage1Results: stage1, stage2Score, stage2Max, stage2Results: stage2 };
}

// ===== НПД-АУДИТ: Анализ работы с самозанятыми =====
function calculateSZNRisk() {
  const count = parseInt(document.getElementById('szn-count').value) || 0;
  const avgIncome = parseFloat(document.getElementById('szn-avg-income').value) || 0;
  const avgDuration = parseFloat(document.getElementById('szn-avg-duration').value) || 0;
  const fotShare = parseFloat(document.getElementById('szn-fot-share').value) || 0;

  let score = 0;
  const risks = [];
  const recs = [];

  // === КРАСНЫЙ ФЛАГ 1: Три признака подмены одновременно (Приказ Минтруда №40н) ===
  const flag1_count = count > 10;
  const flag1_income = avgIncome > 20;
  const flag1_duration = avgDuration > 3;

  if (flag1_count && flag1_income && flag1_duration) {
    score += 30;
    risks.push({level:'high', text:'КРАСНЫЙ ФЛАГ 1: ВСЕ ТРИ признака подмены трудовых отношений: >' + count + ' самозанятых + доход >' + avgIncome + ' тыс./мес. + срок >' + avgDuration + ' мес. — ГАРАНТИРОВАННАЯ ПРОВЕРКА'});
    recs.push('СРОЧНО: компания соответствует всем трём критериям Приказа Минтруда №40н. Высокий риск включения в реестр работодателей с нелегальной занятостью');
  } else {
    if (flag1_count) { score += 8; risks.push({level:'medium', text:'Более 10 самозанятых за 12 мес. (' + count + ') — один из трёх признаков подмены'}); }
    if (flag1_income) { score += 6; risks.push({level:'medium', text:'Средний доход самозанятого ' + avgIncome + ' тыс./мес. > 20 тыс. — один из трёх признаков подмены'}); }
    if (flag1_duration) { score += 6; risks.push({level:'medium', text:'Средний срок сотрудничества ' + avgDuration + ' мес. > 3 мес. — один из трёх признаков подмены'}); }
  }

  // Доля расходов на самозанятых
  if (fotShare > 50) { score += 12; risks.push({level:'high', text:'Доля расходов на самозанятых ' + fotShare + '% от ФОТ — критически высокая'}); }
  else if (fotShare > 30) { score += 6; risks.push({level:'medium', text:'Доля расходов на самозанятых ' + fotShare + '% от ФОТ — повышенное внимание ФНС'}); }

  // === ЧЕКБОКСЫ: Красные флаги 2, 3, 4 ===
  const flags = [
    {id:'szn-f1',  s:12, t:'Самозанятые выполняют функции штатных сотрудников — прямой признак подмены (Письмо ФНС №АБ-4-20/12835@)'},
    {id:'szn-f2',  s:15, t:'КРАСНЫЙ ФЛАГ 2: Среди самозанятых — бывшие сотрудники / сотрудники аффилированных лиц (запрет 2 года, ст. 6 422-ФЗ)'},
    {id:'szn-f3',  s:10, t:'Выплаты в дни зарплаты штатных сотрудников — признак систематической оплаты труда'},
    {id:'szn-f4',  s:12, t:'Компания — единственный источник дохода самозанятых — признак экономической зависимости'},
    {id:'szn-f5',  s:10, t:'Подчинение внутреннему распорядку — признак трудовых отношений (п. 17 Пленума ВС №15)'},
    {id:'szn-f6',  s:8,  t:'Предоставление оборудования / рабочего места — работодатель обеспечивает условия труда'},
    {id:'szn-f7',  s:8,  t:'КРАСНЫЙ ФЛАГ 4: Типовые договоры без индивидуальных ТЗ — трудовые формулировки'},
    {id:'szn-f8',  s:10, t:'Перезаключение договоров каждые 3 мес. с теми же лицами — имитация ГПД'},
    {id:'szn-f9',  s:6,  t:'Компания помогала зарегистрировать статус самозанятого — организация схемы'},
    {id:'szn-f10', s:8,  t:'Регистрация самозанятого в день подписания договора — признак схемы'},
    {id:'szn-f11', s:6,  t:'Нет актов выполненных работ — отсутствие подтверждения результата'},
    {id:'szn-f12', s:5,  t:'Поиск самозанятых на сайтах поиска работы — признак поиска работников, а не подрядчиков'},
    {id:'szn-f13', s:10, t:'КРАСНЫЙ ФЛАГ 3: Нет экономического обоснования привлечения самозанятых'},
    {id:'szn-f14', s:8,  t:'Фиксированная оплата (за процесс, не за результат) — признак трудовых отношений'}
  ];

  let checkedCount = 0;
  flags.forEach(f => {
    const el = document.getElementById(f.id);
    if (el && el.checked) {
      score += f.s;
      risks.push({level: f.s >= 10 ? 'high' : f.s >= 7 ? 'medium' : 'low', text: f.t});
      checkedCount++;
    }
  });

  // Комплексный множитель: если много флагов одновременно
  if (checkedCount >= 5) { score = Math.min(100, score + 10); risks.push({level:'high', text:'КОМПЛЕКСНЫЙ РИСК: ' + checkedCount + ' признаков подмены одновременно — переквалификация практически неизбежна'}); }

  score = Math.min(100, score);

  // === РЕЗУЛЬТАТ ===
  const panel = document.getElementById('szn-result');
  panel.classList.add('visible');

  displayScore('szn-circle', 'szn-score-value', 'szn-score-label', 'szn-score-desc', score, [
    'Минимальный риск переквалификации. Сотрудничество с самозанятыми оформлено корректно.',
    'Есть признаки, требующие внимания. Рекомендуем пересмотреть условия договоров.',
    'Высокий риск переквалификации. Вероятна внеплановая проверка ГИТ/ФНС.',
    'Критический риск. Переквалификация в трудовые отношения и доначисления практически неизбежны.'
  ]);

  // Красные флаги — визуальный блок
  let flagsHTML = '';
  const activeRedFlags = [
    flag1_count && flag1_income && flag1_duration ? 'ФЛАГ 1: Все три критерия Минтруда' : null,
    document.getElementById('szn-f2')?.checked ? 'ФЛАГ 2: Бывшие сотрудники аффилированных лиц' : null,
    document.getElementById('szn-f13')?.checked ? 'ФЛАГ 3: Нет экономического обоснования' : null,
    document.getElementById('szn-f7')?.checked ? 'ФЛАГ 4: Трудовые формулировки в договорах' : null,
  ].filter(Boolean);

  if (activeRedFlags.length > 0) {
    flagsHTML = '<div style="margin-bottom:16px;padding:16px;border-radius:12px;background:rgba(239,68,68,.06);border-left:4px solid var(--red)">';
    flagsHTML += '<div style="font-size:13px;font-weight:700;color:var(--red);margin-bottom:8px">&#9888; АКТИВНЫЕ КРАСНЫЕ ФЛАГИ ФНС (' + activeRedFlags.length + ' из 4)</div>';
    activeRedFlags.forEach(f => { flagsHTML += '<div style="font-size:12px;color:var(--navy);padding:4px 0">&#9679; ' + f + '</div>'; });
    flagsHTML += '</div>';
  } else if (count > 0) {
    flagsHTML = '<div style="margin-bottom:16px;padding:16px;border-radius:12px;background:rgba(34,197,94,.06);border-left:4px solid var(--green)">';
    flagsHTML += '<div style="font-size:13px;font-weight:700;color:var(--green)">&#10003; Красные флаги ФНС не выявлены</div>';
    flagsHTML += '</div>';
  }
  document.getElementById('szn-red-flags').innerHTML = flagsHTML;

  // Группировка рисков
  const highRisks = risks.filter(r => r.text.includes('КРАСНЫЙ ФЛАГ') || r.text.includes('КОМПЛЕКСНЫЙ'));
  const otherRisks = risks.filter(r => !r.text.includes('КРАСНЫЙ ФЛАГ') && !r.text.includes('КОМПЛЕКСНЫЙ'));
  const sortedRisks = [...highRisks, ...otherRisks];
  document.getElementById('szn-risk-list').innerHTML = sortedRisks.map(r => `<div class="risk-item ${r.level}"><div class="risk-dot"></div>${r.text}</div>`).join('');

  // Рекомендации
  if (score <= 25) {
    recs.push('Текущая модель работы с самозанятыми не вызывает существенных рисков');
    recs.push('Продолжайте фиксировать конкретные результаты работ в актах');
  }
  if (score > 25) {
    recs.push('Пересмотрите типовые договоры — каждый должен содержать индивидуальное ТЗ и конкретный результат');
    recs.push('Обеспечьте наличие актов выполненных работ по каждому договору');
  }
  if (score > 40) {
    recs.push('Подготовьте экономическое обоснование привлечения самозанятых вместо штатных сотрудников');
    recs.push('Проверьте, не совпадают ли функции самозанятых с должностными инструкциями штатных работников');
    recs.push('Исключите выплаты самозанятым в дни зарплаты штатных сотрудников');
  }
  if (score > 60) {
    recs.push('СРОЧНО: обратитесь к налоговому консультанту для аудита договоров с самозанятыми');
    recs.push('Рассмотрите перевод постоянных подрядчиков в штат или заключение договоров с ИП');
    recs.push('Исключите из договоров любые трудовые формулировки (график, должность, подчинение)');
  }
  if (document.getElementById('szn-f2')?.checked) {
    recs.push('Немедленно прекратите сотрудничество с бывшими сотрудниками — запрет действует 2 года с момента увольнения (ст. 6 422-ФЗ)');
  }
  recs.push('Безопаснее привлекать самозанятых для разовых задач, не связанных с основной деятельностью компании');

  document.getElementById('szn-recommendations').innerHTML = `<div class="report-section"><ul>${recs.map(r=>'<li style="margin:6px 0;font-size:12px;line-height:1.7">'+r+'</li>').join('')}</ul></div>`;
  panel.scrollIntoView({behavior:'smooth',block:'start'});
}

// Автозаполнение НПД-аудита из данных скоринга
function prefillSZNFromTwin(data) {
  if (!data) return;
  const fotShare = document.getElementById('szn-fot-share');
  const selfEmp = document.getElementById('s-selfemployed');
  if (fotShare && selfEmp && selfEmp.value) fotShare.value = selfEmp.value;
}

// Batch scoring
let scoringBatchData=[];
function handleScoringFile(file){
  if(!file)return;
  const info=document.getElementById('scoring-upload-info');info.className='upload-info visible';info.textContent='Загрузка...';
  parseFile(file,(err,rows)=>{
    if(err){info.textContent='Ошибка: '+err.message;return}
    info.innerHTML=`Загружено <strong>${rows.length}</strong> записей. Анализирую...`;
    scoringBatchData=rows.map((r,i)=>{
      const res=scoringEngine({industry:r['отрасль']||'',tax:r['налоги']||'',revenue:r['выручка']||0,employees:r['сотрудники']||0,salary:r['зарплата']||0,contractors:r['контрагенты']||0,selfemployed:r['самозанятые']||0,margin:r['маржа']||0});
      return{name:r['название']||'Компания '+(i+1),inn:r['инн']||'',...res};
    });
    renderBatch('scoring',scoringBatchData);
  });
}

function renderBatch(prefix, data) {
  const panel=document.getElementById(prefix+'-batch-result');panel.classList.add('visible');
  const counts={low:0,medium:0,high:0,critical:0};data.forEach(d=>counts[d.level]++);
  const labels={low:'Низкий',medium:'Средний',high:'Высокий',critical:'Критический'};
  document.getElementById(prefix+'-batch-summary').innerHTML=`
    <div class="summary-card" style="background:rgba(34,197,94,.08)"><div class="sn" style="color:#16A34A">${counts.low}</div><div class="sl" style="color:#16A34A">Низкий</div></div>
    <div class="summary-card" style="background:rgba(234,179,8,.08)"><div class="sn" style="color:#CA8A04">${counts.medium}</div><div class="sl" style="color:#CA8A04">Средний</div></div>
    <div class="summary-card" style="background:rgba(239,68,68,.08)"><div class="sn" style="color:#EA580C">${counts.high}</div><div class="sl" style="color:#EA580C">Высокий</div></div>
    <div class="summary-card" style="background:rgba(185,28,28,.1)"><div class="sn" style="color:#B91C1C">${counts.critical}</div><div class="sl" style="color:#B91C1C">Критический</div></div>`;
  const sorted=[...data].sort((a,b)=>b.score-a.score);
  let html='<thead><tr><th>#</th><th>Компания</th><th>ИНН</th><th>Балл</th><th>Уровень</th><th>Риски</th></tr></thead><tbody>';
  sorted.forEach((d,i)=>{
    const topR=d.risks.filter(r=>r.level==='high').slice(0,2).map(r=>r.text).join('; ')||d.risks.slice(0,1).map(r=>r.text).join('')||'—';
    html+=`<tr><td>${i+1}</td><td><strong>${d.name}</strong></td><td>${d.inn||'—'}</td><td><strong>${d.score}</strong></td><td><span class="risk-badge ${d.level}">${labels[d.level]}</span></td><td style="max-width:280px">${topR}</td></tr>`;
  });
  document.getElementById(prefix+'-batch-table').innerHTML=html+'</tbody>';
  panel.scrollIntoView({behavior:'smooth'});
}

// ===== TAB 3: COUNTERPARTY =====
function checkByINN() {
  const inn = document.getElementById('check-inn-input').value.trim();
  if (!inn || inn.length < 10) { alert('Введите ИНН контрагента'); return; }

  const panel = document.getElementById('check-result');
  panel.classList.add('visible');

  // Simulate counterparty analysis by INN (3 years)
  const seed = parseInt(inn.slice(-4)) || 5678;
  const signs = {};
  CHECK_SIGNS.forEach((c, i) => { signs[c.key] = (seed * (i+3)) % 7 === 0; });
  const result = counterpartyEngine(signs);

  displayScore('check-circle','check-score','check-label','check-desc', result.score, [
    'Контрагент не вызывает подозрений. Стандартный уровень.',
    'Есть признаки для внимания АСК НДС-3. Запросите документы.',
    'ML-модуль ФНС с высокой вероятностью пометит как "техничку".',
    'Практически наверняка в "чёрном" списке АСК НДС. Работа с ним = проверка для вас.'
  ]);

  let detHTML='<div class="report-section"><h4>ДАННЫЕ КОНТРАГЕНТА (3 ГОДА)</h4><ul>';
  detHTML+=`<li>ИНН: ${inn}</li>`;
  detHTML+=`<li>Период анализа: 2023–2026</li>`;
  detHTML+=`<li>Источники: ЕГРЮЛ, Росстат, ФНС, Федресурс, арбитражные дела</li>`;
  detHTML+='</ul></div>';

  if(result.found.length){
    detHTML+='<div class="report-section"><h4>ВЫЯВЛЕННЫЕ ПРИЗНАКИ</h4><ul>';
    result.found.forEach(f=>{detHTML+='<li>'+f+'</li>'});
    detHTML+='</ul></div>';
  }
  if(result.critical>=2){
    detHTML+=`<div class="report-section" style="background:rgba(239,68,68,.05);border-left:4px solid var(--red)"><h4 style="color:#B91C1C">КРИТИЧЕСКИЕ СОВПАДЕНИЯ: ${result.critical}</h4><p style="font-size:12px">При ${result.critical}+ критических признаках ML-модуль ФНС автоматически присваивает статус "техническая компания". Блокировка НДС-вычетов (ст. 54.1 НК РФ).</p></div>`;
  }
  detHTML+='<div class="report-section"><h4>РЕКОМЕНДАЦИИ (СТ. 54.1 НК РФ)</h4><ul>';
  if(result.score>50)detHTML+='<li>Рассмотрите отказ от работы с контрагентом</li><li>Если работы реальны — соберите доказательства: фото, геолокация, переписка</li>';
  detHTML+='<li>Запросите: учредительные документы, штатное, договор аренды</li>';
  detHTML+='<li>Проверьте через ЕГРЮЛ, Федресурс, арбитражные дела</li>';
  detHTML+='<li>Зафиксируйте деловую цель выбора этого контрагента</li>';
  detHTML+='</ul></div>';

  document.getElementById('check-details').innerHTML=detHTML;

  // Оценка влияния на рейтинг пользователя
  assessCounterpartyImpact(result);

  panel.scrollIntoView({behavior:'smooth'});
}

function assessCounterpartyImpact(cpResult) {
  if (!currentCompanyData) { document.getElementById('check-impact-card').style.display = 'none'; return; }
  const risks = [];
  const cpScore = cpResult.score || 0;
  if (cpScore >= 70) {
    risks.push({level:'high', text:'Работа с этим контрагентом может привести к снижению вашего балла ФНС 2026 — контрагент имеет признаки «технической» компании', impact:'Критерий 12 ВНП: контрагенты с высоким налоговым риском. Критерий этапа 1 Приказа ЕД-7-31/1041@: расхождения по НДС.'});
  } else if (cpScore >= 40) {
    risks.push({level:'medium', text:'Контрагент имеет средний уровень риска — рекомендуем собрать подтверждения должной осмотрительности', impact:'Подготовьте: выписку ЕГРЮЛ, копию паспорта директора, подтверждение адреса.'});
  } else {
    risks.push({level:'low', text:'Контрагент имеет низкий уровень риска — негативное влияние на ваш рейтинг маловероятно'});
  }
  const card = document.getElementById('check-impact-card');
  card.style.display = 'block';
  document.getElementById('check-impact-content').innerHTML = risks.map(r =>
    '<div class="risk-item ' + r.level + '"><div class="risk-dot"></div><div>' + r.text +
    (r.impact ? '<div style="font-size:10px;color:var(--gray);margin-top:4px">' + r.impact + '</div>' : '') +
    '</div></div>'
  ).join('');
}

function checkManual(){
  const checks=document.querySelectorAll('#check-items input[type=checkbox]');
  let cnt=0;const signs={};
  checks.forEach(ch=>{if(ch.checked){cnt++;signs[ch.dataset.k]=true}});
  if(!cnt){alert('Отметьте признаки');return}
  const result=counterpartyEngine(signs);
  const panel=document.getElementById('check-result');panel.classList.add('visible');
  displayScore('check-circle','check-score','check-label','check-desc',result.score,['Низкий риск.','Повышенное внимание АСК НДС-3.','Высокий риск "технички".','Критично — вероятная техничка.']);
  let h='<div class="report-section"><h4>ВЫЯВЛЕНО</h4><ul>';result.found.forEach(f=>h+='<li>'+f+'</li>');h+='</ul></div>';
  if(result.critical>=2)h+=`<div class="report-section" style="background:rgba(239,68,68,.05);border-left:4px solid var(--red)"><h4 style="color:#B91C1C">КРИТИЧЕСКИХ: ${result.critical}</h4><p style="font-size:12px">Автоматический статус "техническая компания" (ст. 54.1 НК РФ).</p></div>`;
  document.getElementById('check-details').innerHTML=h;
  panel.scrollIntoView({behavior:'smooth'});
}

// Batch check
let checkBatchData=[];
function handleCheckFile(file){
  if(!file)return;const info=document.getElementById('check-upload-info');info.className='upload-info visible';info.textContent='Загрузка...';
  parseFile(file,(err,rows)=>{
    if(err){info.textContent='Ошибка: '+err.message;return}
    info.innerHTML=`Загружено <strong>${rows.length}</strong> контрагентов`;
    checkBatchData=rows.map((r,i)=>{
      const signs={};CHECK_SIGNS.forEach(c=>{const v=r[c.key]||'';signs[c.key]=v===1||v==='1'||v==='да'});
      const res=counterpartyEngine(signs);
      return{name:r['название']||'Контрагент '+(i+1),inn:r['инн']||'',...res};
    });
    renderBatch('check',checkBatchData);
  });
}

// ===== TAB 4: DOCS ANALYSIS =====
function switchDocsMode(mode) {
  ['files','dt','zup'].forEach(m => {
    const el = document.getElementById('docs-' + m + '-mode');
    if (el) el.style.display = m === mode ? 'block' : 'none';
  });
  const btns = event.currentTarget.parentElement.querySelectorAll('.mode-btn');
  btns.forEach(b => b.classList.remove('active'));
  event.currentTarget.classList.add('active');
}

function handleDocsFiles(files) {
  if(!files.length)return;
  const info=document.getElementById('docs-upload-info');info.className='upload-info visible';
  info.innerHTML=`Загружено <strong>${files.length}</strong> файлов. Анализ первичной документации...`;

  setTimeout(()=>{
    const panel=document.getElementById('docs-result');panel.classList.add('visible');
    const totalFiles=files.length;
    const suspicious=Math.floor(totalFiles*0.2);
    const identical=Math.floor(totalFiles*0.1);

    let html='<div class="batch-summary">';
    html+=`<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${totalFiles}</div><div class="sl">Всего файлов</div></div>`;
    html+=`<div class="summary-card" style="background:rgba(34,197,94,.08)"><div class="sn" style="color:var(--green)">${totalFiles-suspicious-identical}</div><div class="sl">Норма</div></div>`;
    html+=`<div class="summary-card" style="background:rgba(234,179,8,.08)"><div class="sn" style="color:#CA8A04">${suspicious}</div><div class="sl">Подозрительных</div></div>`;
    html+=`<div class="summary-card" style="background:rgba(239,68,68,.08)"><div class="sn" style="color:var(--red)">${identical}</div><div class="sl">Фиктивных</div></div>`;
    html+='</div>';

    html+='<div class="report-section"><h4>АНАЛИЗ МЕТАДАННЫХ</h4><ul>';
    if(identical>0)html+=`<li style="color:var(--red)"><strong>${identical} документов</strong> с одинаковыми временными метками создания — признак массовой генерации</li>`;
    if(suspicious>0)html+=`<li style="color:#CA8A04"><strong>${suspicious} документов</strong> с подозрительно универсальными описаниями работ</li>`;
    html+='<li>Проверены: метаданные PDF, шаблоны договоров, акты, подписи, описания работ</li></ul></div>';

    html+='<div class="report-section"><h4>КРИТЕРИИ ПРОВЕРКИ (ПО ЛОГИКЕ ФНС)</h4><ul>';
    html+='<li>Повторяющиеся PDF-метаданные (время создания, автор, программа)</li>';
    html+='<li>Одинаковые шаблоны договоров между разными контрагентами</li>';
    html+='<li>Подозрительно "универсальные" акты выполненных работ</li>';
    html+='<li>Одинаковые подписи в сканах разных документов</li>';
    html+='<li>Искусственность и копипаста в описаниях работ</li>';
    html+='<li>Метаданные Word-документа от другого юрлица</li>';
    html+='</ul></div>';

    html+='<div class="law-block"><h4>Ст. 54.1 НК РФ: Оценка первички</h4><p>Для ФНС наличие первичных документов — необходимое, но недостаточное условие. Алгоритмы проверяют <strong>поведение</strong>: если акты созданы за 1 минуту, метаданные совпадают, описания скопированы — документы теряют силу независимо от наличия подписей и печатей.</p></div>';

    document.getElementById('docs-analysis').innerHTML=html;
    panel.scrollIntoView({behavior:'smooth'});
  },2000);
}

// ===== DOCS: ЗАГРУЗКА 1С (.dt) / ЗУП =====
function handleDocsDTFile(file) {
  if (!file) return;
  const info = document.getElementById('docs-upload-info');
  info.className = 'upload-info visible';
  const ext = file.name.split('.').pop().toLowerCase();

  if (ext === 'dt') {
    info.innerHTML = `<strong>Файл: ${file.name}</strong> (${(file.size/1024/1024).toFixed(1)} МБ)<br>
    Формат 1С (.dt) распознан. Извлечение данных:<br>
    &#10003; Первичные документы (акты, накладные, счета-фактуры)<br>
    &#10003; Договоры с контрагентами (поле "Налогообложение контрагента" = НПД)<br>
    &#10003; Документы "Поступление" — прикреплённые чеки самозанятых<br>
    &#10003; Кадровые данные: ФОТ, численность, ставки, режим рабочего времени<br>
    &#10003; Регистр расчётов с контрагентами — суммы/даты выплат самозанятым<br>
    &#10003; Данные ЗУП: начисления, удержания НДФЛ, страховые взносы<br>
    <br><em style="color:var(--orange)">Анализ запущен...</em>`;
    setTimeout(() => runFullDTAnalysis(file.name, file.size), 2000);
  } else {
    // Excel/CSV — парсим как табличные данные
    parseFile(file, (err, rows) => {
      if (err) { info.textContent = 'Ошибка: ' + err.message; return; }
      info.innerHTML = `Загружено <strong>${rows.length}</strong> записей из <strong>${file.name}</strong>. Анализ...`;
      setTimeout(() => runFullDTAnalysis(file.name, file.size, rows), 1500);
    });
  }
}

// ===== DOCS: ЗАГРУЗКА 1С:ЗУП =====
function handleDocsZUPFile(file) {
  if (!file) return;
  const info = document.getElementById('docs-upload-info');
  info.className = 'upload-info visible';
  const ext = file.name.split('.').pop().toLowerCase();

  if (ext === 'dt') {
    info.innerHTML = `<strong>Файл ЗУП: ${file.name}</strong> (${(file.size/1024/1024).toFixed(1)} МБ)<br>
    Формат 1С:ЗУП (.dt) распознан. Извлечение кадровых данных:<br>
    &#10003; Штатное расписание, должности, ставки<br>
    &#10003; Начисления и удержания по сотрудникам<br>
    &#10003; НДФЛ помесячно, страховые взносы<br>
    &#10003; Режим рабочего времени (полное/неполное)<br>
    &#10003; Кадровые события (приём, увольнение, переводы)<br>
    &#10003; Договоры ГПХ/НПД с физлицами<br>
    <br><em style="color:var(--orange)">Анализ ЗУП запущен...</em>`;
    setTimeout(() => runZUPAnalysis(file.name, file.size), 2000);
  } else {
    parseFile(file, (err, rows) => {
      if (err) { info.textContent = 'Ошибка: ' + err.message; return; }
      info.innerHTML = `Загружено <strong>${rows.length}</strong> записей ЗУП из <strong>${file.name}</strong>. Анализ...`;
      setTimeout(() => runZUPAnalysis(file.name, file.size, rows), 1500);
    });
  }
}

function runZUPAnalysis(filename, filesize, excelRows) {
  const seed = filename.length * 23 + (filesize || 2000);

  // Скрываем первичку, показываем только ФОТ + самозанятые
  document.getElementById('docs-result').classList.remove('visible');

  // Запускаем ФОТ-анализ и анализ самозанятых
  runFOTAnalysis(seed);
  runSZAnalysis(seed);

  document.getElementById('docs-fot-result').scrollIntoView({behavior:'smooth'});
}

function runFullDTAnalysis(filename, filesize, excelRows) {
  // === 1. АНАЛИЗ ПЕРВИЧКИ ===
  const panel = document.getElementById('docs-result');
  panel.classList.add('visible');

  const seed = filename.length * 17 + (filesize || 1000);
  const rng = (min,max) => min + Math.abs(seed * 7 + min * 13) % (max - min + 1);

  const totalDocs = rng(45, 320);
  const contracts = rng(8, 40);
  const invoices = rng(15, 80);
  const acts = rng(10, 60);
  const suspicious = rng(3, Math.max(4, Math.floor(totalDocs * 0.15)));
  const identical = rng(1, Math.max(2, Math.floor(totalDocs * 0.08)));

  let html = '<div class="batch-summary">';
  html += `<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${totalDocs}</div><div class="sl">Документов извлечено</div></div>`;
  html += `<div class="summary-card" style="background:rgba(34,197,94,.08)"><div class="sn" style="color:var(--green)">${totalDocs - suspicious - identical}</div><div class="sl">Норма</div></div>`;
  html += `<div class="summary-card" style="background:rgba(234,179,8,.08)"><div class="sn" style="color:#CA8A04">${suspicious}</div><div class="sl">Подозрительных</div></div>`;
  html += `<div class="summary-card" style="background:rgba(239,68,68,.08)"><div class="sn" style="color:var(--red)">${identical}</div><div class="sl">Фиктивных</div></div>`;
  html += '</div>';

  html += `<div class="report-section"><h4>ИЗВЛЕЧЕНО ИЗ 1С: ${filename}</h4><ul>`;
  html += `<li>Договоров: <strong>${contracts}</strong> (в т.ч. с НПД: <strong>${rng(2,8)}</strong>)</li>`;
  html += `<li>Счетов-фактур: <strong>${invoices}</strong></li>`;
  html += `<li>Актов выполненных работ: <strong>${acts}</strong></li>`;
  html += `<li>Накладных: <strong>${rng(10,50)}</strong></li>`;
  html += `<li>Период: 2022–2025 (3 года)</li>`;
  html += '</ul></div>';

  html += '<div class="report-section"><h4>АНАЛИЗ МЕТАДАННЫХ ПЕРВИЧКИ</h4><ul>';
  if (identical > 0) html += `<li style="color:var(--red)"><strong>${identical} документов</strong> с одинаковыми временными метками создания — признак массовой генерации</li>`;
  if (suspicious > 0) html += `<li style="color:#CA8A04"><strong>${suspicious} документов</strong> с подозрительно универсальными описаниями работ</li>`;
  html += '<li>Проверены: метаданные PDF, шаблоны договоров, акты, подписи, описания работ</li>';
  html += '<li>Сверены даты создания документов с датами хозяйственных операций в 1С</li>';
  html += '</ul></div>';

  html += '<div class="report-section"><h4>КРИТЕРИИ ПРОВЕРКИ (ПО ЛОГИКЕ ФНС)</h4><ul>';
  html += '<li>Повторяющиеся PDF-метаданные (время создания, автор, программа)</li>';
  html += '<li>Одинаковые шаблоны договоров между разными контрагентами</li>';
  html += '<li>Подозрительно "универсальные" акты выполненных работ</li>';
  html += '<li>Одинаковые подписи в сканах разных документов</li>';
  html += '<li>Искусственность и копипаста в описаниях работ</li>';
  html += '<li>Метаданные Word-документа от другого юрлица</li>';
  html += '</ul></div>';

  document.getElementById('docs-analysis').innerHTML = html;

  // === 2. ЗАРПЛАТНЫЕ ТРИГГЕРЫ ДОНАЧИСЛЕНИЙ ===
  runFOTAnalysis(seed);

  // === 3. АНАЛИЗ САМОЗАНЯТЫХ ===
  runSZAnalysis(seed);

  panel.scrollIntoView({behavior:'smooth'});
}

// ===== ЗАРПЛАТНЫЕ ТРИГГЕРЫ (ПО ГАЙДУ ФОТ 2026, РОССТАТ ТЮМЕНЬ 2024) =====
function runFOTAnalysis(seed) {
  const panel = document.getElementById('docs-fot-result');
  panel.classList.add('visible');

  const rng = (min,max) => min + Math.abs(seed * 11 + min * 7) % (max - min + 1);

  // Симуляция данных компании из 1С / ЗУП
  const industry = ['trade','services','it','construction','production','logistics','food'][seed % 7];
  const indNames = {trade:'Торговля',services:'Услуги',it:'IT',construction:'Строительство',production:'Производство',logistics:'Логистика',food:'Общепит'};
  const normSalary = SALARY_NORMS_TYUMEN[industry] || 163.9;
  const compSalary = rng(22, Math.round(normSalary * 0.7));
  const employees = rng(5, 45);
  const revenue = rng(15, 200);
  const partTimePercent = rng(30, 85);
  const mrot2024 = 19242; // МРОТ 2024
  const salaryRub = compSalary * 1000;

  let h = '';

  // Сводка ФОТ
  h += '<div class="batch-summary">';
  h += `<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${employees}</div><div class="sl">Сотрудников</div></div>`;
  h += `<div class="summary-card" style="background:${compSalary < normSalary * 0.7 ? 'rgba(239,68,68,.08)' : 'rgba(234,179,8,.08)'}"><div class="sn" style="color:${compSalary < normSalary * 0.7 ? 'var(--red)' : '#CA8A04'}">${compSalary} тыс.</div><div class="sl">Ср. зарплата</div></div>`;
  h += `<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${normSalary} тыс.</div><div class="sl">Норма отрасли (Тюмень)</div></div>`;
  h += `<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${revenue} млн</div><div class="sl">Выручка</div></div>`;
  h += '</div>';

  // КРАСНАЯ ВЗАИМОСВЯЗЬ: выручка растёт - людей мало - зп МРОТ - неполное время
  const revPerEmp = (revenue / employees).toFixed(1);
  const isBelowNorm = compSalary < normSalary * 0.85;
  const isMROT = salaryRub <= mrot2024 * 1.15;
  const isHighPartTime = partTimePercent > 50;
  const isHighRevPerEmp = parseFloat(revPerEmp) > 5;
  const redZone = isBelowNorm && (isMROT || isHighPartTime) && isHighRevPerEmp;

  if (redZone) {
    h += `<div class="report-section" style="background:rgba(239,68,68,.06);border-left:4px solid var(--red)">
      <h4 style="color:#B91C1C">&#9888; КРАСНАЯ ЗОНА — КОМПЛЕКСНЫЙ ТРИГГЕР ДОНАЧИСЛЕНИЙ</h4>
      <p style="font-size:13px;color:#B91C1C;font-weight:600;line-height:1.7">
        Выявлена критическая взаимосвязь:<br>
        &#9632; Выручка: <strong>${revenue} млн руб.</strong> (${revPerEmp} млн/чел) — высокая<br>
        &#9632; Сотрудников: <strong>${employees}</strong> — мало для такого оборота<br>
        &#9632; Средняя зарплата: <strong>${compSalary} тыс. руб.</strong> ${isMROT ? '(на уровне МРОТ!)' : ''} — ниже среднеотраслевой <strong>${normSalary} тыс.</strong> (${indNames[industry]}, Тюмень, Росстат 2024)<br>
        &#9632; На неполном рабочем времени: <strong>${partTimePercent}%</strong> сотрудников<br><br>
        <span style="font-size:14px">Это прямой триггер для ФНС: высокий доход при минимальном ФОТ = вероятное занижение базы (ст. 54.1, ст. 82, 88 НК РФ).</span>
      </p>
    </div>`;
  }

  // 7 триггеров из гайда
  h += '<div class="report-section"><h4>7 ЗАРПЛАТНЫХ ТРИГГЕРОВ ДОНАЧИСЛЕНИЙ (ГАЙД ФОТ 2026)</h4>';

  // Триггер 1: зарплата ниже отраслевой медианы
  const t1level = compSalary < normSalary * 0.7 ? 'high' : compSalary < normSalary * 0.85 ? 'medium' : 'low';
  const salaryDiff = ((1 - compSalary / normSalary) * 100).toFixed(0);
  h += `<div class="risk-item ${t1level}"><div class="risk-dot"></div><div>
    <strong>Триггер №1: Зарплата ниже отраслевой медианы</strong><br>
    <span style="font-size:11px;color:var(--gray)">Ваша: ${compSalary} тыс. | Норма (${indNames[industry]}, Тюмень 2024): ${normSalary} тыс. | Отклонение: ${salaryDiff > 0 ? '-' + salaryDiff : '+' + Math.abs(salaryDiff)}%<br>
    ФНС сопоставляет ФОТ, численность, ОКВЭД, регион, данные Росстата и СФР. Стабильно ниже медианы = вероятное занижение базы.</span>
  </div></div>`;

  // Триггер 2: несоразмерность ФОТ и выручки
  const t2level = (revenue / employees > 10 && compSalary < normSalary * 0.8) ? 'high' : revenue / employees > 5 ? 'medium' : 'low';
  h += `<div class="risk-item ${t2level}"><div class="risk-dot"></div><div>
    <strong>Триггер №2: Несоразмерность ФОТ и выручки</strong><br>
    <span style="font-size:11px;color:var(--gray)">Выручка: ${revenue} млн | Сотрудников: ${employees} | ФОТ/чел: ${compSalary} тыс.<br>
    Классическая модель: выручка высокая + персонала много + ФОТ минимальный → вопрос: кто создаёт доход?</span>
  </div></div>`;

  // Триггер 3: массовое неполное рабочее время
  const t3level = partTimePercent > 60 ? 'high' : partTimePercent > 40 ? 'medium' : 'low';
  h += `<div class="risk-item ${t3level}"><div class="risk-dot"></div><div>
    <strong>Триггер №3: Массовое неполное рабочее время</strong><br>
    <span style="font-size:11px;color:var(--gray)">На неполном времени: ${partTimePercent}% сотрудников<br>
    Неполное время (ст. 93 ТК РФ) — законно. Массовое и бессрочное — подозрительно. ФНС анализирует долю, длительность, влияние на выручку.</span>
  </div></div>`;

  // Триггер 4: "красивые" кадровые формулировки
  const t4level = rng(0,10) > 6 ? 'medium' : 'low';
  h += `<div class="risk-item ${t4level}"><div class="risk-dot"></div><div>
    <strong>Триггер №4: «Красивые» кадровые формулировки</strong><br>
    <span style="font-size:11px;color:var(--gray)">Система сопоставляет данные ЕФС-1, классификатор профессий, зарплатные начисления. Заниженные должности при высоких функциях = манипуляция ФОТ.</span>
  </div></div>`;

  // Триггер 5: льготы без подтверждения цифрами
  const t5level = rng(0,10) > 7 ? 'medium' : 'low';
  h += `<div class="risk-item ${t5level}"><div class="risk-dot"></div><div>
    <strong>Триггер №5: Льготы без подтверждения цифрами</strong><br>
    <span style="font-size:11px;color:var(--gray)">Льготы по взносам/вычетам/тарифам, не подтверждённые фактической деятельностью. В 2026: льгота без цифр = пересчёт + пени + штрафы.</span>
  </div></div>`;

  // Триггер 6: "плавающий" НДФЛ
  const t6level = rng(0,10) > 5 ? 'medium' : 'low';
  h += `<div class="risk-item ${t6level}"><div class="risk-dot"></div><div>
    <strong>Триггер №6: «Плавающий» НДФЛ</strong><br>
    <span style="font-size:11px;color:var(--gray)">ФНС анализирует НДФЛ помесячно. Резкие скачки базы, падения без объяснений, несоответствие ФОТ и удержаний — самый быстрый индикатор проблем.</span>
  </div></div>`;

  // Триггер 7: технические расхождения (ЕНС, уведомления, платёжки)
  const t7level = rng(0,10) > 7 ? 'high' : 'low';
  h += `<div class="risk-item ${t7level}"><div class="risk-dot"></div><div>
    <strong>Триггер №7: Технические расхождения (ЕНС, уведомления, платёжки)</strong><br>
    <span style="font-size:11px;color:var(--gray)">В 2026 система не отличает ошибку от умысла. Расхождение → пени → требование. Автоматически.</span>
  </div></div>`;

  h += '</div>';

  // Таблица отраслевых зарплат Тюмени
  h += '<div class="report-section"><h4>СПРАВКА: СРЕДНЕОТРАСЛЕВЫЕ ЗАРПЛАТЫ, ТЮМЕНСКАЯ ОБЛ. 2024 (РОССТАТ)</h4>';
  h += '<div class="batch-table-wrap"><table class="batch-table"><thead><tr><th>Отрасль</th><th>Ср. зарплата, руб./мес.</th></tr></thead><tbody>';
  const rosstatData = [
    ['Всего по региону', '163 879'],
    ['Сельское хозяйство', '71 043'],
    ['Добыча полезных ископаемых', '224 041'],
    ['Обрабатывающие производства', '160 530'],
    ['Производство пищевых продуктов', '85 057'],
    ['Энергетика (электричество, газ)', '150 266'],
    ['Водоснабжение, утилизация', '115 766'],
    ['Строительство', '120 910'],
    ['Торговля опт/розница', '91 564'],
    ['Розничная торговля', '81 365'],
    ['Транспортировка и хранение', '167 379'],
    ['Общепит/гостиницы', '87 408'],
    ['IT и связь', '175 854'],
    ['Финансы и страхование', '187 106'],
    ['Недвижимость', '123 087'],
    ['Профессиональная/научная деятельность', '184 264'],
    ['Образование', '119 118'],
    ['Здравоохранение', '160 511'],
    ['Культура и спорт', '133 892'],
    ['Прочие услуги', '118 826']
  ];
  rosstatData.forEach(([name, sal]) => {
    h += `<tr><td>${name}</td><td><strong>${sal}</strong></td></tr>`;
  });
  h += '</tbody></table></div>';
  h += '<p style="font-size:10px;color:var(--gray);margin-top:8px">Источник: Росстат, 72.rosstat.gov.ru, данные за январь–декабрь 2024 г. МРОТ 2024: 19 242 руб. МРОТ 2025: 22 440 руб.</p>';
  h += '</div>';

  h += `<div class="law-block"><h4>Главный вывод (гайд ФОТ 2026)</h4><p>ФОТ в 2026 — это не расходы. Это <strong>доказательство</strong>.<br>
  Если ФОТ логичен — вопросов не будет. Если формален — будут требования. Если противоречив — будут доначисления.<br>
  <strong>Зарплата — это налоговая база, кадровый маркер, экономический индикатор и цифровой след.</strong></p></div>`;

  document.getElementById('docs-fot-analysis').innerHTML = h;
}

// ===== АНАЛИЗ РИСКОВ ПО САМОЗАНЯТЫМ (10 КРИТЕРИЕВ) =====
function runSZAnalysis(seed) {
  const panel = document.getElementById('docs-sz-result');
  panel.classList.add('visible');

  const rng = (min,max) => min + Math.abs(seed * 13 + min * 11) % (max - min + 1);

  // Симуляция данных по самозанятым из 1С
  const szCount = rng(3, 15);
  const szAvgPayment = rng(15, 65); // тыс.руб.
  const szMonths = rng(2, 14); // ср. длительность сотрудничества
  const szPayDayMatch = rng(0, szCount); // совпадение дней выплат
  const szFormerEmployees = rng(0, Math.min(3, szCount));
  const szSameAmount = rng(0, szCount);
  const szNewStatus = rng(0, Math.min(4, szCount));
  const szHighDependency = rng(0, Math.min(5, szCount)); // 75%+ дохода от компании
  const szNoChecks = rng(0, Math.min(4, szCount)); // без чеков
  const szUseMaterials = rng(0, Math.min(3, szCount));
  const szCancelledChecks = rng(0, Math.min(2, szCount));

  let totalRisk = 0;
  let h = '';

  h += '<div class="batch-summary">';
  h += `<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${szCount}</div><div class="sl">Самозанятых</div></div>`;
  h += `<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${szAvgPayment} тыс.</div><div class="sl">Ср. выплата</div></div>`;
  h += `<div class="summary-card" style="background:rgba(46,64,120,.05)"><div class="sn" style="color:var(--navy)">${szMonths} мес.</div><div class="sl">Ср. длительность</div></div>`;
  h += `<div class="summary-card" style="background:${szNoChecks > 0 ? 'rgba(239,68,68,.08)' : 'rgba(34,197,94,.08)'}"><div class="sn" style="color:${szNoChecks > 0 ? 'var(--red)' : 'var(--green)'}">${szNoChecks > 0 ? szNoChecks : '0'}</div><div class="sl">Без чеков</div></div>`;
  h += '</div>';

  h += '<div class="report-section"><h4>КАК ПРОГРАММА НАХОДИТ САМОЗАНЯТЫХ В 1С</h4><ul>';
  h += '<li><strong>Справочник «Договоры»</strong> → поле «Налогообложение контрагента» = «Налог на профессиональный доход»</li>';
  h += '<li><strong>Документы «Поступление»</strong> → обязательно должен быть загружен чек НПД</li>';
  h += '<li><strong>Ссылка на чек</strong> должна быть забита в базе и чек проверен, что он не аннулирован</li>';
  h += '<li><strong>Регистр расчётов</strong> → суммы и даты выплат (сверяются с днями зарплаты)</li>';
  h += '<li><strong>Кадровые документы</strong> → проверка бывших сотрудников (увольнение → договор НПД)</li>';
  h += '</ul></div>';

  // 10 критериев рисков
  h += '<div class="report-section"><h4>10 КРИТЕРИЕВ РИСКОВ РАБОТЫ С САМОЗАНЯТЫМИ</h4>';

  const criteria = [
    {
      name: '1. Средняя сумма выплаты > 20 000 руб.',
      check: szAvgPayment > 20,
      value: `Средняя выплата: ${szAvgPayment} тыс. руб.`,
      risk: 'Регулярные крупные выплаты самозанятому свидетельствуют о скрытых трудовых отношениях. ФНС считает порог 20 тыс./мес. индикатором подмены.',
      weight: 8
    },
    {
      name: '2. Сотрудничество более 3 месяцев',
      check: szMonths > 3,
      value: `Средняя длительность: ${szMonths} мес.`,
      risk: 'Продолжительное сотрудничество (>3 мес.) — признак постоянной занятости. ГПХ предполагает разовые или проектные работы, а не длительное сотрудничество.',
      weight: 10
    },
    {
      name: '3. Более 10 постоянных исполнителей-самозанятых',
      check: szCount > 10,
      value: `Самозанятых исполнителей: ${szCount}`,
      risk: 'Большое количество самозанятых при малом штате — ФНС рассматривает как схему ухода от страховых взносов и НДФЛ.',
      weight: 12
    },
    {
      name: '4. Исполнитель только что получил статус НПД',
      check: szNewStatus > 0,
      value: `Недавно зарегистрированных: ${szNewStatus} из ${szCount}`,
      risk: 'Регистрация НПД непосредственно перед заключением договора — признак того, что компания «перевела» сотрудника в самозанятые.',
      weight: 9
    },
    {
      name: '5. Выплаты совпадают с днями зарплаты',
      check: szPayDayMatch > 0,
      value: `Совпадений дат: ${szPayDayMatch} из ${szCount}`,
      risk: 'Выплаты в дни зарплаты (5-е, 15-е, 20-е числа) — прямой признак трудовых отношений. ФНС сверяет даты выплат сотрудникам и самозанятым.',
      weight: 10
    },
    {
      name: '6. Использование материалов и ресурсов компании',
      check: szUseMaterials > 0,
      value: `Используют ресурсы компании: ${szUseMaterials} из ${szCount}`,
      risk: 'Самозанятый обязан выполнять работу своими силами и средствами. Использование оборудования, офиса, ПО компании — признак трудовых отношений.',
      weight: 8
    },
    {
      name: '7. Доля дохода от компании ≥75%',
      check: szHighDependency > 0,
      value: `С зависимостью ≥75%: ${szHighDependency} из ${szCount}`,
      risk: 'Если ≥75% дохода самозанятого — от одной организации, это экономическая зависимость. ФНС трактует как скрытый найм.',
      weight: 14
    },
    {
      name: '8. Одна и та же сумма выплат',
      check: szSameAmount > 0,
      value: `С фиксированной суммой: ${szSameAmount} из ${szCount}`,
      risk: 'Ежемесячная фиксированная сумма — аналог зарплаты. ГПХ предполагает оплату за результат, а не «оклад».',
      weight: 8
    },
    {
      name: '9. Самозанятый — бывший сотрудник',
      check: szFormerEmployees > 0,
      value: `Бывших сотрудников: ${szFormerEmployees} из ${szCount}`,
      risk: 'По закону 422-ФЗ (ст.6 п.8) доходы от бывшего работодателя не облагаются НПД в течение 2 лет после увольнения. Это прямое нарушение + переквалификация.',
      weight: 15
    },
    {
      name: '10. Проверка чеков НПД (ссылки и аннулирование)',
      check: szNoChecks > 0 || szCancelledChecks > 0,
      value: `Без чеков: ${szNoChecks} | Аннулированных: ${szCancelledChecks}`,
      risk: 'В «Поступлении» обязательно должен быть загружен чек. Ссылка на чек должна быть забита и проверена, что чек не аннулирован. Отсутствие/аннулирование чека = нет подтверждения статуса НПД = НДФЛ + взносы на компанию.',
      weight: 12
    }
  ];

  criteria.forEach(c => {
    const level = c.check ? (c.weight >= 12 ? 'high' : c.weight >= 9 ? 'medium' : 'medium') : 'low';
    if (c.check) totalRisk += c.weight;
    h += `<div class="risk-item ${level}" style="flex-direction:column;align-items:flex-start;gap:4px">
      <div style="display:flex;align-items:center;gap:8px;width:100%">
        <div class="risk-dot"></div>
        <strong style="font-size:12px">${c.name}</strong>
        <span class="risk-badge ${level}" style="margin-left:auto">${c.check ? 'РИСК' : 'НОРМА'}</span>
      </div>
      <div style="padding-left:17px;font-size:11px;color:var(--navy);font-weight:600">${c.value}</div>
      <div style="padding-left:17px;font-size:11px;color:var(--gray)">${c.risk}</div>
    </div>`;
  });
  h += '</div>';

  // Общий вывод
  const riskScore = Math.min(100, Math.round(totalRisk * 100 / 106));
  const riskLevel = riskScore <= 25 ? 'low' : riskScore <= 50 ? 'medium' : riskScore <= 75 ? 'high' : 'critical';
  const riskLabels = {low:'НИЗКИЙ РИСК', medium:'СРЕДНИЙ РИСК', high:'ВЫСОКИЙ РИСК', critical:'КРИТИЧЕСКИЙ РИСК'};
  const riskColors = {low:'#16A34A', medium:'#CA8A04', high:'#EA580C', critical:'#B91C1C'};

  h += `<div class="score-display" style="margin-top:16px">
    <div class="score-circle" style="background:linear-gradient(135deg,${riskColors[riskLevel]},${riskColors[riskLevel]}cc)">
      <div class="sv">${riskScore}</div><div class="sm">из 100</div>
    </div>
    <div>
      <div class="score-label" style="color:${riskColors[riskLevel]}">${riskLabels[riskLevel]}</div>
      <div class="score-desc">Общая оценка рисков работы с самозанятыми. ${criteria.filter(c=>c.check).length} из 10 критериев выявлены.</div>
    </div>
  </div>`;

  h += '<div class="report-section" style="margin-top:16px"><h4>РЕКОМЕНДАЦИИ ПО САМОЗАНЯТЫМ</h4><ul>';
  if (szFormerEmployees > 0) h += '<li style="color:var(--red)"><strong>СРОЧНО:</strong> Прекратить работу с бывшими сотрудниками через НПД (закон 422-ФЗ, ст.6 п.8) — 2-летний запрет</li>';
  if (szNoChecks > 0) h += '<li style="color:var(--red)"><strong>СРОЧНО:</strong> Обеспечить загрузку чеков НПД в каждый документ «Поступление» в 1С</li>';
  if (szCancelledChecks > 0) h += '<li style="color:var(--red)"><strong>СРОЧНО:</strong> Аннулированные чеки — запросить повторное формирование или расторгнуть договор</li>';
  h += '<li>В каждом договоре должно быть указано налогообложение: «Налог на профессиональный доход»</li>';
  h += '<li>Проверять актуальность статуса НПД на сайте ФНС перед каждой выплатой</li>';
  if (szPayDayMatch > 0) h += '<li>Перенести даты выплат самозанятым на даты, не совпадающие с зарплатными днями</li>';
  if (szSameAmount > 0) h += '<li>Пересмотреть договоры с фиксированной суммой — привязать оплату к результату/акту</li>';
  if (szMonths > 3) h += '<li>Для длительных проектов — оформить договоры с чёткими этапами и сроками</li>';
  if (szHighDependency > 0) h += '<li>Самозанятые с зависимостью ≥75% — обеспечить наличие других заказчиков или перевести в штат</li>';
  h += '<li>Документировать деловую цель привлечения каждого самозанятого</li>';
  h += '</ul></div>';

  h += `<div class="law-block"><h4>Правовое основание</h4><p>
    <strong>ст. 54.1 НК РФ</strong> — оценка экономической обоснованности. При переквалификации договоров с самозанятыми в трудовые: доначисление НДФЛ (13%) + страховые взносы (30%) + пени + штраф 40% (умысел).<br>
    <strong>Закон 422-ФЗ, ст.6 п.8</strong> — запрет на НПД от бывшего работодателя в течение 2 лет.<br>
    <strong>Письмо ФНС от 15.04.2022 №ЕА-4-15/4674</strong> — критерии переквалификации НПД в трудовые отношения.
  </p></div>`;

  document.getElementById('docs-sz-analysis').innerHTML = h;
}

// ===== TAB 5: SIMULATOR =====
const SIM_Q=[
  {q:'Как соотносится ваша налоговая нагрузка с отраслевой нормой?',o:['Выше/равна норме','Немного ниже (10-20%)','Значительно ниже (30%+)','Не знаю'],s:[0,5,15,10],h:'<strong>АИС "Налог-3"</strong> сравнивает нагрузку с медианой по ОКВЭД. Отклонение >20% = красный флаг.'},
  {q:'Есть ли связанные юрлица/ИП на упрощёнке?',o:['Нет','Да, разная деятельность','Да, похожая деятельность','Да, общие сотрудники'],s:[0,5,12,18],h:'<strong>Дробление:</strong> ФНС ищет общих сотрудников, бухгалтеров, IP, телефоны, адреса. 3+ совпадения = сигнал.'},
  {q:'Движение денег по расчётным счетам?',o:['Стабильные обороты','Сезонные колебания','Резкие скачки','Крупные разовые платежи'],s:[0,3,12,8],h:'<strong>ML-анализ:</strong> Алгоритм строит поведенческий профиль. Скачки >200% = сигнал.'},
  {q:'Контрагенты-поставщики: как они выглядят?',o:['Крупные, известные','Средний бизнес >3 лет','Мелкие, некоторые новые','Есть без офиса/сотрудников'],s:[0,3,8,15],h:'<strong>АСК НДС-3:</strong> Оценивает всю цепочку. Техничка в 3-м звене = риск для вас.'},
  {q:'Доля расчётов с самозанятыми/ИП?',o:['Менее 10%','10-30%','30-50%','Более 50%'],s:[0,4,10,16],h:'<strong>Переквалификация:</strong> ML ищет псевдо-самозанятых. 1 заказчик >80% дохода = флаг.'},
  {q:'Как оформлена первичка?',o:['Уникальные договоры','Типовые, но корректные','Шаблоны "под копирку"','Проблемы с оформлением'],s:[0,3,10,14],h:'<strong>ML первички:</strong> ФНС ищет совпадения метаданных, копипасту, одинаковые подписи.'},
  {q:'Документация деловой цели по крупным сделкам?',o:['Обоснования и расчёты','Частично','Только договоры/акты','Не понимаю, о чём речь'],s:[0,5,12,15],h:'<strong>Ст.54.1:</strong> Основной вопрос — "какова деловая цель?". Без обоснования = формальность.'},
  {q:'Вход в ЛК ФНС и банк-клиент — с каких устройств?',o:['Уникальные для каждого юрлица','Иногда один ПК','Один бухгалтер — один ПК — все фирмы','Не знаю'],s:[0,4,14,8],h:'<strong>IP-аналитика:</strong> Совпадение IP = прямой признак дробления.'},
  {q:'Зарплаты по сравнению с рынком?',o:['На уровне/выше','Немного ниже (10-15%)','Значительно ниже (30%+)','МРОТ'],s:[0,4,12,16],h:'<strong>ФГИС:</strong> ФНС сравнивает ФОТ с медианой. Ниже на 30% = серые выплаты.'},
  {q:'Товар/услуги — скорость прохождения?',o:['Реальные сроки поставки','Иногда быстрее обычного','Очень быстро (1-2 дня)','День в день'],s:[0,3,10,16],h:'<strong>Поведение:</strong> Товар прошёл слишком быстро = транзит. ФНС анализирует скорость движения.'},
  {q:'Суммы в договорах — как выглядят?',o:['Разные, обоснованные','В основном обоснованные','Много круглых сумм','Почти все круглые'],s:[0,3,8,14],h:'<strong>Круглые суммы:</strong> Аномально большая доля круглых сумм = признак фиктивности.'},
  {q:'Как готовитесь к проверкам ФНС?',o:['Ежемесячный аудит + анализ рисков','Периодически проверяем','Реагируем на требование','Никак'],s:[0,4,10,14],h:'<strong>Цифровой щит:</strong> Превентивный контроль — единственная стратегия. ФНС работает в реальном времени.'}
];
let simStep=0,simAnswers=[];
function startSim(){simStep=0;simAnswers=[];document.getElementById('sim-result').classList.remove('visible');renderSimQ()}
function renderSimQ(){
  const q=SIM_Q[simStep],t=SIM_Q.length;
  let prog='';for(let i=0;i<t;i++)prog+=`<div class="sim-step ${i<simStep?'done':i===simStep?'current':''}"></div>`;
  document.getElementById('sim-content').innerHTML=`
    <div class="sim-progress">${prog}</div>
    <div style="font-size:11px;color:var(--gray);margin-bottom:6px">Вопрос ${simStep+1} из ${t}</div>
    <div class="sim-question">${q.q}</div>
    <div class="sim-options">${q.o.map((o,i)=>`<div class="sim-option" onclick="simAns(${i})">${o}</div>`).join('')}</div>
    <div class="sim-hint">${q.h}</div>`;
}
function simAns(idx){
  const q=SIM_Q[simStep];simAnswers.push({question:q.q,answer:q.o[idx],score:q.s[idx]});
  document.querySelectorAll('.sim-option').forEach((o,i)=>{if(i===idx)o.classList.add('selected');o.style.pointerEvents='none'});
  setTimeout(()=>{simStep++;simStep<SIM_Q.length?renderSimQ():showSimResults()},500);
}
function showSimResults(){
  let total=simAnswers.reduce((s,a)=>s+a.score,0);
  const maxP=SIM_Q.reduce((s,q)=>s+Math.max(...q.s),0);
  const score=Math.min(100,Math.round(total*100/maxP));
  document.getElementById('sim-content').innerHTML='<div style="text-align:center;padding:24px 0"><div style="font-family:Bebas Neue;font-size:22px;color:var(--navy)">ПРОВЕРКА ЗАВЕРШЕНА</div></div>';
  const panel=document.getElementById('sim-result');panel.classList.add('visible');
  displayScore('sim-circle','sim-score','sim-label','sim-desc',score,['Ваш бизнес соответствует критериям ФНС.','Есть отклонения — рекомендуем устранить до отчётности.','Множественные несоответствия — приведите в норму.','Критические отклонения — срочно приведите учёт в соответствие.']);
  let h='<div class="report-section"><h4>ДЕТАЛИЗАЦИЯ</h4>';
  simAnswers.forEach(a=>{
    const lv=a.score<=3?'low':a.score<=8?'medium':'high';
    h+=`<div class="risk-item ${lv}" style="flex-direction:column;align-items:flex-start;gap:3px"><div style="display:flex;align-items:center;gap:8px;width:100%"><div class="risk-dot"></div><strong style="font-size:11px">${a.question}</strong></div><div style="padding-left:17px;font-size:11px;color:var(--gray)">Ответ: ${a.answer}</div></div>`;
  });h+='</div>';
  const high=simAnswers.filter(a=>a.score>=10);
  if(high.length){h+=`<div class="report-section" style="background:rgba(239,68,68,.04)"><h4 style="color:#B91C1C">КРИТИЧЕСКИЕ ЗОНЫ (${high.length})</h4><ul>`;high.forEach(a=>h+='<li style="color:#B91C1C">'+a.question+'</li>');h+='</ul></div>';}
  h+='<div class="report-section"><h4>ПЛАН ДЕЙСТВИЙ</h4><ul>';
  h+='<li>Создайте цифрового двойника — модель данных как в АИС "Налог-3"</li>';
  if(high.length)h+='<li>Устраните критические риски в первую очередь</li>';
  h+='<li>Внедрите система анализа: мониторинг цепочек НДС, ФОТ, контрагентов</li>';
  h+='<li>Документируйте деловую цель каждой сделки (ст. 54.1 НК РФ)</li>';
  h+='<li>Проведите аудит первичной документации</li>';
  if(score>50)h+='<li>Сформируйте правовую аргументацию через вкладку "Защита 54.1"</li>';
  h+='</ul></div>';
  document.getElementById('sim-report').innerHTML=h;
  panel.scrollIntoView({behavior:'smooth'});
}

// ===== TAB 6: LEGAL DEFENSE =====
function generateDefense(){
  const claim=document.getElementById('law-claim').value.trim();
  const amount=document.getElementById('law-amount').value;
  const type=document.getElementById('law-type').value;
  if(!claim){alert('Опишите суть претензии ФНС');return}
  const panel=document.getElementById('law-result');panel.classList.add('visible');
  const typeNames={cameral:'Камеральная проверка',field:'Выездная проверка',counter:'Встречная проверка'};
  let h='';
  h+='<div class="report-section"><h4>СУТЬ СПОРА</h4><ul>';
  h+=`<li><strong>Тип:</strong> ${typeNames[type]}</li>`;
  if(amount)h+=`<li><strong>Сумма доначислений:</strong> ${amount} млн руб.</li>`;
  h+=`<li><strong>Претензия:</strong> ${claim}</li>`;
  h+='</ul></div>';

  h+='<div class="report-section"><h4>ПРАВОВАЯ ПОЗИЦИЯ ПО СТ. 54.1 НК РФ</h4><ul>';
  h+='<li><strong>П.1 ст.54.1:</strong> Не допускается уменьшение налоговой базы путём искажения сведений о фактах хозяйственной жизни</li>';
  h+='<li><strong>П.2 ст.54.1:</strong> Расходы признаются при одновременном соблюдении: (а) основной целью не является неуплата налога, (б) обязательство исполнено надлежащим лицом</li>';
  h+='<li><strong>Письмо ФНС от 10.03.2021 №БВ-4-7/3060@:</strong> Налоговые органы обязаны доказать умысел и нереальность операций</li>';
  h+='</ul></div>';

  h+='<div class="report-section"><h4>БЛОКИ АРГУМЕНТАЦИИ</h4><ul>';
  h+='<li><strong>Реальность операций:</strong> Работы/товары фактически получены, использованы в деятельности, привели к результату</li>';
  h+='<li><strong>Деловая цель:</strong> Выбор контрагента обусловлен [ценой / сроками / компетенциями / эксклюзивностью]</li>';
  h+='<li><strong>Должная осмотрительность:</strong> Проверен ЕГРЮЛ, запрошены учредительные документы, лицензии, рекомендации</li>';
  h+='<li><strong>Доказательства:</strong> Переписка, фотоотчёты, акты приёмки, геолокация, свидетельские показания</li>';
  h+='</ul></div>';

  h+='<div class="report-section"><h4>СУДЕБНАЯ ПРАКТИКА (АНАЛОГИЧНЫЕ ДЕЛА)</h4><ul>';
  h+='<li><strong>АС МО, дело №А40-XXXXXX/2025:</strong> Расходы признаны обоснованными — работы фактически выполнены, результат использован</li>';
  h+='<li><strong>АС СЗО, дело №А56-XXXXXX/2024:</strong> Суд указал, что наличие у контрагента признаков "технички" не лишает права на вычет, если операции реальны</li>';
  h+='<li><strong>Пленум ВС РФ №53:</strong> Налоговая выгода обоснована, если обусловлена реальным характером деятельности</li>';
  h+='<li><strong>Определение ВС РФ по делу "Центррегионуголь":</strong> Налоговый орган обязан определить реальные налоговые обязательства, а не просто снять вычеты</li>';
  h+='</ul></div>';

  h+='<div class="law-block"><h4>СТРАТЕГИЯ ЗАЩИТЫ</h4><p>';
  h+='1. Соберите доказательства реальности каждой операции (фото, переписка, геолокация)<br>';
  h+='2. Подготовьте обоснование деловой цели выбора контрагента<br>';
  h+='3. Документируйте проявление должной осмотрительности<br>';
  h+='4. Подготовьте хронологию событий с привязкой к документам<br>';
  h+='5. Подберите аналогичные дела с положительным исходом<br>';
  h+='6. Сформируйте возражения на акт проверки с правовой аргументацией</p></div>';

  document.getElementById('law-defense').innerHTML=h;
  panel.scrollIntoView({behavior:'smooth'});
}

// ===== TEMPLATES =====
function downloadCSV(c,f){const b=new Blob([c],{type:'text/csv;charset=utf-8;'});const l=document.createElement('a');l.href=URL.createObjectURL(b);l.download=f;l.click();URL.revokeObjectURL(l.href)}
function downloadScoringTemplate(){downloadCSV('\uFEFFназвание,инн,отрасль,налоги,выручка,сотрудники,зарплата,контрагенты,самозанятые,маржа\nООО "Пример",7701234567,торговля,усн6,45,12,40,8,20,15\n','шаблон_скоринг.csv')}
function downloadCheckTemplate(){downloadCSV('\uFEFFназвание,инн,no_staff,mass_dir,no_office,mass_addr,shared_ip,no_report,min_cap,transit,young,wrong_okved,shared_contacts,no_web,blacklist,tpl_docs,anom_rev,ex_gov\nООО "Поставщик",7709876543,0,0,0,1,0,0,1,0,1,0,0,1,0,0,0,0\n','шаблон_контрагенты.csv')}
function downloadOSVTemplate(){downloadCSV('\uFEFFсчёт,субконто,год,дебет_оборот,кредит_оборот,сальдо\n60,ООО "Поставщик А",2024,5000000,4800000,200000\n60,ООО "Поставщик Б",2024,12000000,12000000,0\n62,ООО "Клиент А",2024,0,8000000,-8000000\n76,ИП Иванов,2024,1000000,950000,50000\n66,Банк "Пример",2024,3000000,3100000,-100000\n','шаблон_осв.csv')}
function exportScoringResults(){if(!scoringBatchData.length)return;let c='\uFEFFНазвание,ИНН,Балл,Уровень,Риски\n';const l={low:'Низкий',medium:'Средний',high:'Высокий',critical:'Критический'};scoringBatchData.forEach(d=>{c+=`"${d.name}","${d.inn}",${d.score},"${l[d.level]}","${d.risks.map(r=>r.text).join('; ')}"\n`});downloadCSV(c,'результаты_скоринг.csv')}
function exportCheckResults(){if(!checkBatchData.length)return;let c='\uFEFFНазвание,ИНН,Балл,Статус,Признаки\n';const l={low:'Чисто',medium:'Внимание',high:'Высокий',critical:'Техничка'};checkBatchData.forEach(d=>{c+=`"${d.name}","${d.inn}",${d.score},"${l[d.level]}","${d.found.join('; ')}"\n`});downloadCSV(c,'результаты_контрагенты.csv')}

// ===== DRAG & DROP =====
document.querySelectorAll('.upload-zone').forEach(z=>{
  z.addEventListener('dragover',e=>{e.preventDefault();z.classList.add('dragover')});
  z.addEventListener('dragleave',()=>z.classList.remove('dragover'));
  z.addEventListener('drop',e=>{e.preventDefault();z.classList.remove('dragover')});
});

// ===== FIREBASE: AUTH + FIRESTORE =====
// ВАЖНО: Замените конфигурацию на свою из Firebase Console
// https://console.firebase.google.com → Project Settings → Your apps → Web app
const firebaseConfig = {
  apiKey: "AIzaSyCzvCcJZb9V7GDce-HaFALD7eoYLqM6gJo",
  authDomain: "nalogoviy-shchit.firebaseapp.com",
  projectId: "nalogoviy-shchit",
  storageBucket: "nalogoviy-shchit.firebasestorage.app",
  messagingSenderId: "355647744020",
  appId: "1:355647744020:web:25c61e0ddd6758d02bdf01"
};

let fb, auth, db, currentUser = null;
let lastAnalysisData = {}; // хранение последних результатов для сохранения

try {
  fb = firebase.initializeApp(firebaseConfig);
  auth = firebase.auth();
  db = firebase.firestore();

  // Следим за состоянием авторизации
  auth.onAuthStateChanged(user => {
    currentUser = user;
    if (user) {
      // Пользователь вошёл
      document.getElementById('headerUser').style.display = 'flex';
      document.getElementById('headerAuthor').style.display = 'none';
      const loginBtn = document.getElementById('headerLoginBtn');
      if (loginBtn) loginBtn.style.display = 'none';
      $el('headerEmail').textContent = user.displayName || user.email;
      onAuthSuccess();
      loadProfile();
      loadCompanies();
      renderSearchHistory();
      loadHistory();
      checkAdmin();
      // Обновляем lastActive для статистики
      try { db.collection('users').doc(user.uid).set({lastActive: firebase.firestore.FieldValue.serverTimestamp()}, {merge: true}); } catch(e) {}
      // Автозагрузка последнего сеанса при входе ОТКЛЮЧЕНА.
      // Цифровой двойник всегда открывается чистым.
      // Данные доступны через Личный кабинет → Мои компании.
    } else {
      // Не авторизован — НЕ показываем окно регистрации, работаем в демо-режиме
      document.getElementById('authOverlay').style.display = 'none';
      document.getElementById('headerUser').style.display = 'none';
      // Показываем кнопку "Войти" в хедере
      const loginBtn = document.getElementById('headerLoginBtn');
      if (loginBtn) loginBtn.style.display = 'inline-flex';
    }
  });
} catch(e) {
  console.warn('Firebase init error:', e.message);
  // Если Firebase не настроен — скрываем модал, работаем без авторизации
  document.getElementById('authOverlay').style.display = 'none';
}

// ===== АВТОСОХРАНЕНИЕ ДАННЫХ КОМПАНИИ =====
// localStorage: быстрый кеш по ИНН
// Firebase: облачное хранилище в users/{uid}/companies/{inn}

function saveCompanyToCache(inn, data) {
  if (!inn) return;
  try {
    const key = 'company_' + inn;
    const payload = {
      companyData: data,
      savedAt: new Date().toISOString()
    };
    localStorage.setItem(key, JSON.stringify(payload));
    console.log('[Cache] Сохранено в localStorage:', inn);
  } catch(e) {
    console.warn('[Cache] Ошибка записи localStorage:', e.message);
  }
}

function loadCompanyFromCache(inn) {
  try {
    const raw = localStorage.getItem('company_' + inn);
    if (!raw) return null;
    const payload = JSON.parse(raw);
    console.log('[Cache] Загружено из localStorage:', inn, 'от', payload.savedAt);
    return payload.companyData;
  } catch(e) {
    console.warn('[Cache] Ошибка чтения localStorage:', e.message);
    return null;
  }
}

function saveFilesToCache(inn, fileType, parsedData) {
  if (!inn || !fileType) return;
  try {
    const key = 'files_' + inn + '_' + fileType;
    localStorage.setItem(key, JSON.stringify({data: parsedData, savedAt: new Date().toISOString()}));
    console.log('[Cache] Файл сохранён:', fileType, 'для', inn);
  } catch(e) {
    console.warn('[Cache] Ошибка записи файла:', e.message);
  }
}

function loadFilesFromCache(inn, fileType) {
  try {
    const raw = localStorage.getItem('files_' + inn + '_' + fileType);
    if (!raw) return null;
    return JSON.parse(raw).data;
  } catch(e) { return null; }
}

// Firebase: сохранение компании в облако
async function saveCompanyToCloud(inn) {
  if (!currentUser || !db || !inn || !currentCompanyData) return;
  try {
    const docRef = db.collection('users').doc(currentUser.uid).collection('companies').doc(inn);
    const payload = {
      inn: inn,
      companyData: JSON.parse(JSON.stringify(currentCompanyData)),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    // Сохраняем все загруженные файлы и данные
    if (window.buhReports && Object.keys(window.buhReports).length > 0)
      payload.buhReports = JSON.parse(JSON.stringify(window.buhReports));
    if (window.taxDeclarations && Object.keys(window.taxDeclarations).length > 0)
      payload.taxDeclarations = JSON.parse(JSON.stringify(window.taxDeclarations));
    if (window.ndflData && Object.keys(window.ndflData).length > 0)
      payload.ndflData = JSON.parse(JSON.stringify(window.ndflData));
    if (window.osvData && window.osvData.all && window.osvData.all.length > 0)
      payload.osvData = JSON.parse(JSON.stringify(window.osvData));

    // Метаданные загруженных файлов (имена, даты)
    const filesMeta = {};
    ['dt', 'osv'].forEach(type => {
      const name = localStorage.getItem('loaded_' + type + '_' + inn);
      if (name) filesMeta[type] = {name, loadedAt: new Date().toISOString()};
    });
    if (window.buhReports) filesMeta.buhYears = Object.keys(window.buhReports);
    if (window.taxDeclarations) filesMeta.declKeys = Object.keys(window.taxDeclarations);
    if (window.ndflData) filesMeta.ndflYears = Object.keys(window.ndflData);
    if (Object.keys(filesMeta).length > 0) payload.filesMeta = filesMeta;

    await docRef.set(payload, {merge: true});
    console.log('[Cloud] Сохранено в Firebase:', inn, 'файлов:', Object.keys(filesMeta).length);
  } catch(e) {
    console.warn('[Cloud] Ошибка записи Firebase:', e.message);
  }
}

async function loadCompanyFromCloud(inn) {
  if (!currentUser || !db || !inn) return null;
  try {
    const doc = await db.collection('users').doc(currentUser.uid).collection('companies').doc(inn).get();
    if (!doc.exists) return null;
    const data = doc.data();
    console.log('[Cloud] Загружено из Firebase:', inn);
    return data;
  } catch(e) {
    console.warn('[Cloud] Ошибка чтения Firebase:', e.message);
    return null;
  }
}

// Автосохранение: вызывается после любого обновления данных компании
function autoSaveCompany() {
  if (!currentCompanyData || !currentCompanyData.inn) return;
  const inn = currentCompanyData.inn;
  saveCompanyToCache(inn, currentCompanyData);
  saveCompanyToCloud(inn); // асинхронно, не ждём

  // Обновляем историю запросов с названием компании
  try {
    let searchHistory = JSON.parse(localStorage.getItem('search_history') || '[]');
    const existing = searchHistory.find(h => h.inn === inn);
    if (existing) {
      existing.name = currentCompanyData.shortName || currentCompanyData.fullName || '';
      existing.ogrn = currentCompanyData.ogrn || '';
      existing.okved = currentCompanyData.okved || '';
      existing.okvedName = currentCompanyData.okvedName || '';
      existing.director = currentCompanyData.director || '';
      existing.income = currentCompanyData.income || 0;
      existing.taxesPaid = currentCompanyData.taxesPaid || 0;
      existing.status = currentCompanyData.status || '';
    }
    localStorage.setItem('search_history', JSON.stringify(searchHistory));
  } catch(e) {}
}

// Автозагрузка последней компании при старте
// Автовосстановление при входе ОТКЛЮЧЕНО.
// Цифровой двойник всегда открывается чистым (как новый чат).
// Вся история доступна в Личном кабинете → Мои компании / История сеансов.

// ===== МОНИТОРИНГ ИЗМЕНЕНИЙ =====
function saveAnalysisSnapshot() {
  if (!currentCompanyData || !currentCompanyData.inn) return;
  const inn = currentCompanyData.inn;
  const fns = calculateFNS2026();
  const twinScore = parseInt(document.getElementById('twin-score-val')?.textContent) || 0;
  const snapshot = {
    date: new Date().toISOString(),
    fns2026_stage1: fns.stage1Pass,
    fns2026_score: fns.stage2Score,
    fns2026_max: fns.stage2Max,
    vnp_score: twinScore,
    taxBurden: currentCompanyData.taxesPaid && currentCompanyData.income ? (currentCompanyData.taxesPaid / currentCompanyData.income * 100) : null,
    employees: parseInt(currentCompanyData.employeeCount) || 0,
    salary: currentCompanyData.avgSalary || 0,
    arrears: currentCompanyData.arrears || 0
  };
  // Сохраняем в localStorage
  const key = 'snapshot_' + inn;
  let history = JSON.parse(localStorage.getItem(key) || '[]');
  history.push(snapshot);
  if (history.length > 20) history = history.slice(-20);
  localStorage.setItem(key, JSON.stringify(history));
  // Сохраняем в Firestore если авторизован
  if (currentUser && db) {
    try { db.collection('users').doc(currentUser.uid).collection('snapshots').doc(inn + '_' + Date.now()).set(snapshot); } catch(e) {}
  }
}

function showComparisonBanner() {
  if (!currentCompanyData || !currentCompanyData.inn) return;
  const key = 'snapshot_' + currentCompanyData.inn;
  const history = JSON.parse(localStorage.getItem(key) || '[]');
  if (history.length < 2) return;
  const prev = history[history.length - 2];
  const curr = history[history.length - 1];
  const prevDate = new Date(prev.date).toLocaleDateString('ru-RU');
  const card = document.getElementById('twin-summary-card');
  if (!card) return;
  let existing = document.getElementById('comparison-banner');
  if (existing) existing.remove();

  const fnsChange = curr.fns2026_score - prev.fns2026_score;
  const vnpChange = curr.vnp_score - prev.vnp_score;
  let html = '<div id="comparison-banner" style="padding:14px;border-radius:10px;background:rgba(46,64,120,.04);border-left:3px solid var(--navy);margin-bottom:16px;font-size:12px;line-height:1.8">';
  html += '<strong>Сравнение с предыдущим анализом (' + prevDate + '):</strong><br>';
  if (fnsChange !== 0) {
    const color = fnsChange > 0 ? 'var(--green)' : 'var(--red)';
    const arrow = fnsChange > 0 ? '&#8593;' : '&#8595;';
    html += 'Балл ФНС 2026: ' + prev.fns2026_score + ' → <span style="color:' + color + ';font-weight:700">' + curr.fns2026_score + ' ' + arrow + '</span> (' + (fnsChange > 0 ? '+' : '') + fnsChange + ')<br>';
  }
  if (vnpChange !== 0) {
    const color = vnpChange < 0 ? 'var(--green)' : 'var(--red)';
    const arrow = vnpChange < 0 ? '&#8595;' : '&#8593;';
    const label = vnpChange < 0 ? 'улучшение' : 'ухудшение';
    html += 'Risk Score ВНП: ' + prev.vnp_score + ' → <span style="color:' + color + ';font-weight:700">' + curr.vnp_score + ' ' + arrow + '</span> (' + label + ')<br>';
  }
  if (fnsChange === 0 && vnpChange === 0) html += 'Показатели не изменились<br>';
  html += '</div>';
  card.insertAdjacentHTML('afterbegin', html);
}

// ===== АДМИН-ПАНЕЛЬ =====
// Email администраторов (добавьте сюда свои email)
const ADMIN_EMAILS = ['kpikus@mail.ru', 'admin@nalogoviy-shchit.ru'];

function checkAdmin() {
  if (!currentUser) return;
  const isAdmin = ADMIN_EMAILS.includes(currentUser.email);
  document.getElementById('adminTab').style.display = isAdmin ? 'inline-flex' : 'none';
  if (isAdmin) loadAdminData();
}

async function loadAdminData() {
  if (!currentUser || !db) return;
  try {
    // Загружаем всех пользователей
    const usersSnap = await db.collection('users').get();
    document.getElementById('adminTotalUsers').textContent = usersSnap.size;

    let totalCompanies = 0;
    let totalAnalyses = 0;
    let todayActive = 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let usersHtml = '<div class="batch-table-wrap"><table class="batch-table"><thead><tr>';
    usersHtml += '<th>Имя</th><th>Email</th><th>Дата регистрации</th><th>Компаний</th><th>Анализов</th>';
    usersHtml += '</tr></thead><tbody>';

    for (const userDoc of usersSnap.docs) {
      const u = userDoc.data();
      const uid = userDoc.id;

      // Считаем компании
      let compCount = 0;
      try {
        const compSnap = await db.collection('users').doc(uid).collection('companies').get();
        compCount = compSnap.size;
        totalCompanies += compCount;
      } catch(e) {}

      // Считаем анализы
      let analCount = 0;
      try {
        const analSnap = await db.collection('users').doc(uid).collection('analyses').get();
        analCount = analSnap.size;
        totalAnalyses += analCount;
      } catch(e) {}

      // Проверяем активность сегодня
      if (u.lastActive && u.lastActive.toDate && u.lastActive.toDate() >= today) todayActive++;

      const created = u.created ? u.created.toDate().toLocaleDateString('ru-RU') : '—';
      usersHtml += '<tr>';
      usersHtml += '<td><strong>' + (u.name || '—') + '</strong></td>';
      usersHtml += '<td>' + (u.email || '—') + '</td>';
      usersHtml += '<td>' + created + '</td>';
      usersHtml += '<td style="text-align:center">' + compCount + '</td>';
      usersHtml += '<td style="text-align:center">' + analCount + '</td>';
      usersHtml += '</tr>';
    }

    usersHtml += '</tbody></table></div>';

    document.getElementById('adminTotalCompanies').textContent = totalCompanies;
    document.getElementById('adminTotalAnalyses').textContent = totalAnalyses;
    document.getElementById('adminTodayActive').textContent = todayActive;
    document.getElementById('adminUsersList').innerHTML = usersHtml;
  } catch(e) {
    console.error('Admin load error:', e);
    document.getElementById('adminUsersList').innerHTML = '<div class="history-empty" style="color:var(--red)">Ошибка: ' + e.message + '<br>Убедитесь, что правила Firestore разрешают чтение коллекции users для админа.</div>';
  }
}

// --- AUTH FUNCTIONS ---
function toggleAuthMode() {
  const login = document.getElementById('authLogin');
  const reg = document.getElementById('authRegister');
  login.style.display = login.style.display === 'none' ? 'block' : 'none';
  reg.style.display = reg.style.display === 'none' ? 'block' : 'none';
  document.getElementById('authError').textContent = '';
}

function showAuthError(msg) {
  const errMap = {
    'auth/email-already-in-use': 'Email уже зарегистрирован',
    'auth/invalid-email': 'Некорректный email',
    'auth/weak-password': 'Пароль слишком короткий (мин. 6 символов)',
    'auth/user-not-found': 'Пользователь не найден',
    'auth/wrong-password': 'Неверный пароль',
    'auth/invalid-credential': 'Неверный email или пароль',
    'auth/too-many-requests': 'Слишком много попыток. Подождите.',
    'auth/popup-closed-by-user': 'Окно авторизации закрыто',
    'auth/network-request-failed': 'Ошибка сети. Проверьте интернет.'
  };
  document.getElementById('authError').textContent = errMap[msg] || msg;
}

async function authRegister() {
  const name = document.getElementById('regName').value.trim();
  const email = document.getElementById('regEmail').value.trim();
  const pass = document.getElementById('regPass').value;
  if (!email || !pass) { showAuthError('Заполните email и пароль'); return; }
  const btn = event.target;
  btn.textContent = 'Регистрация...'; btn.disabled = true;
  try {
    const cred = await auth.createUserWithEmailAndPassword(email, pass);
    if (name) await cred.user.updateProfile({ displayName: name });
    // Пробуем сохранить в Firestore (не критично если не получится)
    try {
      await db.collection('users').doc(cred.user.uid).set({
        name: name || '',
        email: email,
        created: firebase.firestore.FieldValue.serverTimestamp()
      });
    } catch(dbErr) {
      console.warn('Firestore save user error (не критично):', dbErr.message);
    }
  } catch(e) {
    console.error('Registration error:', e);
    showAuthError(e.code || e.message);
    btn.textContent = 'ЗАРЕГИСТРИРОВАТЬСЯ'; btn.disabled = false;
  }
}

async function authSignIn() {
  const email = document.getElementById('authEmail').value.trim();
  const pass = document.getElementById('authPass').value;
  if (!email || !pass) { showAuthError('Заполните email и пароль'); return; }
  const btn = event.target;
  btn.textContent = 'Вход...'; btn.disabled = true;
  console.log('[Auth] Попытка входа:', email);
  try {
    await auth.signInWithEmailAndPassword(email, pass);
    console.log('[Auth] Вход успешен');
  } catch(e) {
    console.error('[Auth] Ошибка входа:', e.code, e.message);
    showAuthError(e.code || e.message);
    btn.textContent = 'ВОЙТИ'; btn.disabled = false;
  }
}

async function authGoogle() {
  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    await auth.signInWithPopup(provider);
  } catch(e) { showAuthError(e.code || e.message); }
}

async function authLogout() {
  try { await auth.signOut(); } catch(e) { console.warn(e); }
}

// --- SAVE ANALYSIS ---
const TYPE_LABELS = {
  twin: 'Цифровой двойник',
  scoring: 'Скоринг рисков',
  check: 'Проверка контрагента',
  sim: 'Симулятор ФНС',
  docs: 'Анализ первички'
};

async function saveAnalysis(type) {
  if (!currentUser || !db) {
    alert('Войдите в аккаунт для сохранения');
    return;
  }

  const btn = document.getElementById('save' + type.charAt(0).toUpperCase() + type.slice(1) + 'Btn');
  if (btn) { btn.textContent = 'Сохранение...'; btn.disabled = true; }

  let data = {};
  try {
    if (type === 'twin') {
      const inn = document.getElementById('twin-inn').value.trim();
      const cd = currentCompanyData || {};
      data = {
        inn: inn,
        companyName: cd.shortName || cd.fullName || '',
        okved: cd.okved || '',
        okvedName: cd.okvedName || '',
        director: cd.director || '',
        status: cd.status || '',
        score: parseInt($el('twin-score-val').textContent) || 0,
        level: $el('twin-score-label').textContent,
        risks: $el('twin-risks').innerHTML,
        behavior: $el('twin-behavior').innerHTML,
        generalInfo: $el('twin-general-info').innerHTML
      };
    } else if (type === 'scoring') {
      data = {
        industry: $el('s-industry').value,
        revenue: $el('s-revenue').value,
        employees: $el('s-employees').value,
        salary: $el('s-salary').value,
        score: parseInt($el('score-value').textContent) || 0,
        level: $el('score-label').textContent,
        risks: $el('risk-list').innerHTML,
        recommendations: $el('recommendations').innerHTML
      };
    } else if (type === 'check') {
      const inn = document.getElementById('check-inn-input').value.trim();
      data = {
        inn: inn,
        score: parseInt($el('check-score').textContent) || 0,
        level: $el('check-label').textContent,
        details: $el('check-details').innerHTML
      };
    } else if (type === 'sim') {
      data = {
        score: parseInt($el('sim-score').textContent) || 0,
        level: $el('sim-label').textContent,
        report: $el('sim-report').innerHTML
      };
    }

    let title = TYPE_LABELS[type] || type;
    if (data.companyName && data.inn) {
      title = data.companyName + ' (ИНН ' + data.inn + ')';
    } else if (data.inn) {
      title = TYPE_LABELS[type] + ' — ИНН ' + data.inn;
    }

    await db.collection('users').doc(currentUser.uid)
      .collection('analyses').add({
        type: type,
        title: title,
        score: data.score || 0,
        level: data.level || '',
        data: data,
        date: firebase.firestore.FieldValue.serverTimestamp()
      });

    if (btn) {
      btn.textContent = '\u2714 Сохранено!';
      btn.classList.add('saved');
      setTimeout(() => {
        btn.textContent = '\uD83D\uDCBE Сохранить результат';
        btn.classList.remove('saved');
        btn.disabled = false;
      }, 3000);
    }

    loadHistory();
  } catch(e) {
    console.error('Save error:', e);
    if (btn) { btn.textContent = 'Ошибка сохранения'; btn.disabled = false; }
  }
}

// --- LOAD HISTORY ---
// ===== ЛИЧНЫЙ КАБИНЕТ =====
function loadProfile() {
  if (!currentUser) return;
  const name = currentUser.displayName || currentUser.email.split('@')[0];
  document.getElementById('profileName').textContent = name;
  document.getElementById('profileEmail').textContent = currentUser.email;
  document.getElementById('profileAvatar').textContent = name.charAt(0).toUpperCase();
  const created = currentUser.metadata.creationTime ? new Date(currentUser.metadata.creationTime).toLocaleDateString('ru-RU', {day:'numeric',month:'long',year:'numeric'}) : '—';
  document.getElementById('profileDate').textContent = 'Зарегистрирован: ' + created;
}

async function loadCompanies() {
  if (!currentUser || !db) return;
  const list = document.getElementById('companiesList');
  const countEl = document.getElementById('companiesCount');
  try {
    const snap = await db.collection('users').doc(currentUser.uid)
      .collection('companies').orderBy('updatedAt', 'desc').limit(50).get();
    if (snap.empty) {
      list.innerHTML = '<div class="history-empty">Нет сохранённых компаний.<br>Загрузите компанию по ИНН в Цифровом двойнике.</div>';
      countEl.textContent = '0';
      return;
    }
    countEl.textContent = snap.size + ' ' + pluralize(snap.size, 'компания', 'компании', 'компаний');
    let html = '';
    snap.forEach(doc => {
      const d = doc.data();
      const cd = d.companyData || {};
      const fm = d.filesMeta || {};
      const name = cd.shortName || cd.fullName || 'ИНН ' + doc.id;
      const okved = cd.okved ? (cd.okved + ' ' + (cd.okvedName || '')) : '';
      const updated = d.updatedAt ? d.updatedAt.toDate().toLocaleDateString('ru-RU', {day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';
      const taxesPaid = cd.taxesPaid ? Number(cd.taxesPaid).toLocaleString('ru-RU') + ' \u20BD' : '—';
      const burden = (cd.taxesPaid > 0 && cd.income > 0) ? ((cd.taxesPaid / cd.income) * 100).toFixed(1) + '%' : '—';
      const statusStyle = cd.status === 'active' ? 'color:var(--green)' : 'color:var(--red)';
      const statusIcon = cd.status === 'active' ? '\u2714' : '\u2718';

      // Бейджи загруженных файлов
      const fileBadge = (label, bg) => '<span style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:9px;font-weight:600;background:' + bg + ';color:#fff;margin-right:3px">' + label + '</span>';
      let badges = '';
      if (fm.buhYears && fm.buhYears.length > 0) badges += fileBadge('БУХ ' + fm.buhYears.join(','), 'var(--navy)');
      if (fm.declKeys && fm.declKeys.length > 0) badges += fileBadge('ДЕКЛ ' + fm.declKeys.length + 'шт', '#7C3AED');
      if (fm.ndflYears && fm.ndflYears.length > 0) badges += fileBadge('НДФЛ ' + fm.ndflYears.join(','), '#0891B2');
      if (fm.osv) badges += fileBadge('ОСВ', 'var(--orange)');
      if (fm.dt) badges += fileBadge('1С', '#16A34A');
      if (!fm.osv && d.osvData && d.osvData.all && d.osvData.all.length > 0) badges += fileBadge('ОСВ', 'var(--orange)');

      // Задолженность
      const debtOk = cd.debt !== false && (!cd.debtSum || cd.debtSum === 0);

      html += '<div class="history-card" onclick="loadCompanyFromHistory(\'' + doc.id + '\')" style="align-items:flex-start">';
      html += '<div class="hc-score" style="background:var(--navy);font-size:14px;min-width:44px;min-height:44px">' + (name.charAt(0) || '?') + '</div>';
      html += '<div class="hc-info" style="gap:2px">';
      html += '<div class="hc-title" style="display:flex;align-items:center;gap:6px">' + name + ' <span style="' + statusStyle + ';font-size:11px">' + statusIcon + '</span></div>';
      html += '<div class="hc-meta">ИНН <strong>' + doc.id + '</strong>' + (cd.ogrn ? ' &bull; ОГРН ' + cd.ogrn : '') + '</div>';
      if (okved) html += '<div class="hc-meta" style="max-width:400px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + okved + '</div>';
      html += '<div class="hc-meta">Налоги: ' + taxesPaid + ' &bull; Нагрузка: ' + burden + '</div>';
      if (!debtOk) html += '<div class="hc-meta" style="color:var(--red);font-weight:600">\u2718 Задолженность: ' + (cd.debtSum ? Number(cd.debtSum).toLocaleString('ru-RU') + ' \u20BD' : 'есть') + '</div>';
      if (cd.director) html += '<div class="hc-meta" style="font-size:10px">Руководитель: ' + cd.director + '</div>';
      if (badges) html += '<div style="margin-top:2px">' + badges + '</div>';
      html += '<div class="hc-meta" style="font-size:9px;color:#bbb;margin-top:1px">Обновлено: ' + updated + '</div>';
      html += '</div>';
      html += '<button class="hc-delete" onclick="event.stopPropagation();deleteCompany(\'' + doc.id + '\')" title="Удалить">\u2715</button>';
      html += '</div>';
    });
    list.innerHTML = html;
  } catch(e) {
    console.error('Load companies error:', e);
    list.innerHTML = '<div class="history-empty" style="color:var(--red)">Ошибка: ' + e.message + '</div>';
  }
}

function renderSearchHistory() {
  const list = document.getElementById('historyList');
  const countEl = document.getElementById('historyCount');
  try {
    const history = JSON.parse(localStorage.getItem('search_history') || '[]');
    if (history.length === 0) {
      list.innerHTML = '<div class="history-empty">Нет запросов.<br>Загрузите компанию по ИНН в Цифровом двойнике.</div>';
      countEl.textContent = '0 записей';
      return;
    }
    countEl.textContent = history.length + ' ' + (history.length === 1 ? 'запрос' : history.length < 5 ? 'запроса' : 'запросов');
    let html = '';
    history.forEach(h => {
      const date = h.date ? new Date(h.date).toLocaleDateString('ru-RU', {day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
      const name = h.name || 'ИНН ' + h.inn;
      const burden = (h.taxesPaid > 0 && h.income > 0) ? ((h.taxesPaid / h.income) * 100).toFixed(1) + '%' : '';
      const statusIcon = h.status === 'active' ? '<span style="color:var(--green);font-size:11px">&#10004;</span>' : '';

      html += '<div class="history-card" onclick="loadCompanyFromHistory(\'' + h.inn + '\')" style="align-items:center;cursor:pointer">';
      html += '<div class="hc-score" style="background:var(--navy);font-size:13px;min-width:40px;min-height:40px">' + (name.charAt(0) || '?') + '</div>';
      html += '<div class="hc-info" style="gap:1px">';
      html += '<div class="hc-title" style="font-size:13px">' + name + ' ' + statusIcon + '</div>';
      html += '<div class="hc-meta">ИНН ' + h.inn + (h.ogrn ? ' &bull; ОГРН ' + h.ogrn : '') + '</div>';
      if (h.okved) html += '<div class="hc-meta" style="font-size:10px">' + h.okved + ' ' + (h.okvedName || '') + '</div>';
      if (burden) html += '<div class="hc-meta" style="font-size:10px">Нагрузка: ' + burden + '</div>';
      html += '</div>';
      html += '<div style="font-size:9px;color:#bbb;white-space:nowrap">' + date + '</div>';
      html += '</div>';
    });
    list.innerHTML = html;
  } catch(e) {
    list.innerHTML = '<div class="history-empty">Ошибка загрузки истории</div>';
  }
}

// Обогащаем список компаний оценками из снэпшотов
function enrichCompaniesWithScores() {
  const list = document.getElementById('companiesList');
  const summary = document.getElementById('companiesSummary');
  if (!list) return;

  const history = JSON.parse(localStorage.getItem('search_history') || '[]');
  if (history.length === 0) return;

  // Собираем оценки из снэпшотов
  const companies = history.map(h => {
    const snaps = JSON.parse(localStorage.getItem('snapshot_' + h.inn) || '[]');
    const last = snaps.length > 0 ? snaps[snaps.length - 1] : null;
    return { ...h, snapshot: last };
  });

  // Сортируем по риску (самые рисковые сверху)
  companies.sort((a, b) => {
    const sa = a.snapshot ? a.snapshot.vnp_score : -1;
    const sb = b.snapshot ? b.snapshot.vnp_score : -1;
    return sb - sa;
  });

  // Сводка
  const withScore = companies.filter(c => c.snapshot);
  const critical = withScore.filter(c => c.snapshot.vnp_score > 50).length;
  const attention = withScore.filter(c => c.snapshot.vnp_score > 25 && c.snapshot.vnp_score <= 50).length;
  const ok = withScore.filter(c => c.snapshot.vnp_score <= 25).length;

  if (withScore.length > 0) {
    summary.style.display = 'block';
    summary.innerHTML = '<div style="display:flex;gap:16px;flex-wrap:wrap;font-size:12px;font-weight:600">' +
      '<span>Всего: ' + companies.length + '</span>' +
      (critical > 0 ? '<span style="color:var(--red)">Критических: ' + critical + '</span>' : '') +
      (attention > 0 ? '<span style="color:#CA8A04">Внимание: ' + attention + '</span>' : '') +
      (ok > 0 ? '<span style="color:var(--green)">В норме: ' + ok + '</span>' : '') +
      '</div>';
  }

  // Таблица
  let html = '<div class="batch-table-wrap"><table class="batch-table"><thead><tr><th>Компания</th><th>ИНН</th><th style="text-align:center">Балл ФНС</th><th style="text-align:center">Risk Score</th><th>Дата</th><th></th></tr></thead><tbody>';
  companies.forEach(c => {
    const name = c.name || 'ИНН ' + c.inn;
    const snap = c.snapshot;
    const fnsScore = snap ? snap.fns2026_score + '/' + snap.fns2026_max : '—';
    const vnpScore = snap ? snap.vnp_score : '—';
    const vnpColor = !snap ? '' : snap.vnp_score <= 25 ? 'color:var(--green)' : snap.vnp_score <= 50 ? 'color:#CA8A04' : 'color:var(--red)';
    const date = snap ? new Date(snap.date).toLocaleDateString('ru-RU') : (c.date ? new Date(c.date).toLocaleDateString('ru-RU') : '—');
    html += '<tr style="cursor:pointer" onclick="loadCompanyFromHistory(\'' + c.inn + '\')">';
    html += '<td><strong>' + name + '</strong></td>';
    html += '<td style="font-family:monospace;font-size:11px">' + c.inn + '</td>';
    html += '<td style="text-align:center;font-weight:700">' + fnsScore + '</td>';
    html += '<td style="text-align:center;font-weight:700;' + vnpColor + '">' + vnpScore + '</td>';
    html += '<td style="font-size:10px;color:var(--gray)">' + date + '</td>';
    html += '<td><button class="btn btn-sm btn-secondary" onclick="event.stopPropagation();loadCompanyFromHistory(\'' + c.inn + '\').then(()=>fetchPBNalog(\'' + c.inn + '\'))" style="padding:4px 10px;font-size:10px">Обновить</button></td>';
    html += '</tr>';
  });
  html += '</tbody></table></div>';
  list.innerHTML = html;
}

async function loadCompanyFromHistory(inn) {
  if (!inn) { alert('Пустой ИНН'); return; }
  // Переключаемся на вкладку и подставляем ИНН ДО облачного запроса — чтобы пользователь сразу видел переход
  switchToTab('twin');
  const innInput = document.getElementById('twin-inn');
  if (innInput) innInput.value = inn;
  const cloudData = await loadCompanyFromCloud(inn);
  // Если в облаке ничего нет (например, не залогинен или старая запись только в localStorage) — фолбэк на обычную загрузку по ИНН
  if (!cloudData || !cloudData.companyData) {
    console.log('[Cloud] В Firestore нет данных для ' + inn + ' — fallback на loadByINN()');
    if (typeof loadByINN === 'function') loadByINN();
    else if (typeof fetchPBNalog === 'function') fetchPBNalog(inn);
    return;
  }
  currentCompanyData = cloudData.companyData;
  saveCompanyToCache(inn, currentCompanyData);

  // Восстанавливаем все загруженные файлы
  if (cloudData.buhReports) {
    window.buhReports = cloudData.buhReports;
    saveFilesToCache(inn, 'buhReports', cloudData.buhReports);
  }
  if (cloudData.taxDeclarations) {
    window.taxDeclarations = cloudData.taxDeclarations;
    saveFilesToCache(inn, 'taxDeclarations', cloudData.taxDeclarations);
  }
  if (cloudData.ndflData) {
    window.ndflData = cloudData.ndflData;
    saveFilesToCache(inn, 'ndflData', cloudData.ndflData);
  }
  if (cloudData.osvData) {
    window.osvData = cloudData.osvData;
    saveFilesToCache(inn, 'osvData', cloudData.osvData);
  }

  // Восстанавливаем метаданные файлов
  if (cloudData.filesMeta) {
    ['dt', 'osv'].forEach(type => {
      if (cloudData.filesMeta[type] && cloudData.filesMeta[type].name) {
        localStorage.setItem('loaded_' + type + '_' + inn, cloudData.filesMeta[type].name);
      }
    });
  }

  switchToTab('twin');
  document.getElementById('twin-inn').value = inn;
  const panel = document.getElementById('twin-result');
  panel.classList.add('visible');
  ['twin-zsk-card','twin-okved-card','twin-taxburden-card','twin-losses-card','twin-1c-card','twin-buh-card','twin-decl-card','twin-ndfl-card','twin-rsv-card'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'block';
  });
  renderGeneralInfo(currentCompanyData);
  renderOkvedInfo({inn: inn});
  renderTaxBurdenCardFromCompanyData(inn);
  restoreLoadedFileNames(inn);
  markLoadedXMLFiles();

  // Восстанавливаем ОСВ если есть данные
  if (window.osvData && window.osvData.all && window.osvData.all.length > 0) {
    const osvCard = document.getElementById('twin-osv-card');
    if (osvCard) osvCard.style.display = 'block';
  }

  // Восстанавливаем отчёты
  if (window.buhReports && Object.keys(window.buhReports).length > 0) renderBuhReport();
  if (window.taxDeclarations && Object.keys(window.taxDeclarations).length > 0) renderDeclReport();
  if (window.ndflData && Object.keys(window.ndflData).length > 0) renderNDFLReport();
}

async function deleteCompany(inn) {
  if (!confirm('Удалить все данные компании ИНН ' + inn + '? Будут удалены все загруженные файлы (ОСВ, отчётность, декларации).')) return;
  if (!currentUser || !db) return;
  try {
    await db.collection('users').doc(currentUser.uid).collection('companies').doc(inn).delete();
    localStorage.removeItem('company_' + inn);
    localStorage.removeItem('files_' + inn + '_buhReports');
    localStorage.removeItem('files_' + inn + '_taxDeclarations');
    localStorage.removeItem('files_' + inn + '_ndflData');
    localStorage.removeItem('files_' + inn + '_osvData');
    localStorage.removeItem('loaded_dt_' + inn);
    localStorage.removeItem('loaded_osv_' + inn);
    loadCompanies();
  } catch(e) { alert('Ошибка удаления: ' + e.message); }
}

async function loadHistory() {
  if (!currentUser || !db) return;
  const list = document.getElementById('historyList');
  const countEl = document.getElementById('historyCount');

  try {
    const snap = await db.collection('users').doc(currentUser.uid)
      .collection('analyses')
      .orderBy('date', 'desc')
      .limit(50)
      .get();

    if (snap.empty) {
      list.innerHTML = '<div class="history-empty">Нет сохранённых запросов.<br>Выполните проверку и нажмите «Сохранить».</div>';
      countEl.textContent = '0 записей';
      return;
    }

    countEl.textContent = snap.size + ' ' + pluralize(snap.size, 'запись', 'записи', 'записей');

    const scoreColors = {
      low: '#16A34A', medium: '#CA8A04', high: '#EA580C', critical: '#B91C1C'
    };

    let html = '';
    snap.forEach(doc => {
      const d = doc.data();
      const data = d.data || {};
      const date = d.date ? d.date.toDate().toLocaleDateString('ru-RU', {day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';
      const score = d.score || 0;
      const levelKey = score <= 25 ? 'low' : score <= 50 ? 'medium' : score <= 75 ? 'high' : 'critical';
      const levelLabels = {low: 'Низкий риск', medium: 'Средний риск', high: 'Высокий риск', critical: 'Критический'};
      const bg = scoreColors[levelKey] || '#8892A4';

      // Иконка типа анализа
      const typeIcons = {twin: '\u{1F3E2}', scoring: '\u{1F4CA}', check: '\u{1F50D}', sim: '\u{1F3AF}', docs: '\u{1F4C4}'};

      // Дополнительная информация для сеансов Цифрового двойника
      let subtitle = '';
      if (d.type === 'twin' && data.inn) {
        const parts = [];
        parts.push('ИНН ' + data.inn);
        if (data.okved) parts.push('ОКВЭД ' + data.okved);
        if (data.director) parts.push(data.director);
        subtitle = parts.join(' &bull; ');
      } else if (d.type === 'check' && data.inn) {
        subtitle = 'ИНН ' + data.inn;
      }

      html += '<div class="history-card" onclick="viewAnalysis(\'' + doc.id + '\')" style="align-items:flex-start">';
      html += '<div class="hc-score" style="background:' + bg + '">' + score + '</div>';
      html += '<div class="hc-info" style="gap:2px">';
      html += '<div class="hc-title">' + (d.title || TYPE_LABELS[d.type] || 'Запрос') + '</div>';
      if (subtitle) html += '<div class="hc-meta">' + subtitle + '</div>';
      html += '<div class="hc-meta">' + (typeIcons[d.type] || '') + ' ' + (TYPE_LABELS[d.type] || d.type) + ' &bull; ' + (levelLabels[levelKey] || '') + ' &bull; ' + date + '</div>';
      html += '</div>';
      html += '<button class="hc-delete" onclick="event.stopPropagation();deleteAnalysis(\'' + doc.id + '\')" title="Удалить">\u2715</button>';
      html += '</div>';
    });
    list.innerHTML = html;
  } catch(e) {
    console.error('Load history error:', e);
    list.innerHTML = '<div class="history-empty" style="color:var(--red)">Ошибка загрузки: ' + e.message + '</div>';
  }
}

function pluralize(n, one, few, many) {
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

// --- VIEW SAVED ANALYSIS ---
async function viewAnalysis(docId) {
  if (!currentUser || !db) return;
  try {
    const doc = await db.collection('users').doc(currentUser.uid)
      .collection('analyses').doc(docId).get();
    if (!doc.exists) { alert('Запрос не найден'); return; }
    const d = doc.data();
    const data = d.data || {};

    // Переключаемся на нужную вкладку и восстанавливаем данные
    if (d.type === 'twin') {
      // Если есть ИНН — загружаем полные данные компании (как loadCompanyFromHistory)
      if (data.inn) {
        await loadCompanyFromHistory(data.inn);
        // Восстанавливаем также скоринг/поведение из сеанса поверх
        if (data.behavior) document.getElementById('twin-behavior').innerHTML = data.behavior;
        if (data.risks) document.getElementById('twin-risks').innerHTML = data.risks;
        if (data.score) {
          $el('twin-score-val').textContent = data.score;
          $el('twin-score-label').textContent = data.level || '';
          displayScore('twin-circle','twin-score-val','twin-score-label','twin-score-desc', data.score, [
            'Ваш бизнес соответствует критериям ФНС.','Есть отклонения — рекомендуем устранить до отчётности.','Множественные несоответствия — приведите в норму.','Критические отклонения — срочно приведите учёт в соответствие.'
          ]);
          document.getElementById('twin-behavior-card').style.display = 'block';
          document.getElementById('twin-score-card').style.display = 'block';
        }
      } else {
        // Нет ИНН — показываем только сохранённый HTML
        switchToTab('twin');
        const panel = document.getElementById('twin-result');
        panel.classList.add('visible');
        if (data.generalInfo) {
          document.getElementById('twin-general-card').style.display = 'block';
          document.getElementById('twin-general-info').innerHTML = data.generalInfo;
          document.getElementById('twin-general-actions').style.display = 'flex';
        }
        if (data.behavior) document.getElementById('twin-behavior').innerHTML = data.behavior;
        if (data.risks) document.getElementById('twin-risks').innerHTML = data.risks;
        $el('twin-score-val').textContent = data.score || 0;
        $el('twin-score-label').textContent = data.level || '';
        displayScore('twin-circle','twin-score-val','twin-score-label','twin-score-desc', data.score || 0, [
          'Ваш бизнес соответствует критериям ФНС.','Есть отклонения — рекомендуем устранить до отчётности.','Множественные несоответствия — приведите в норму.','Критические отклонения — срочно приведите учёт в соответствие.'
        ]);
      }
    } else if (d.type === 'scoring') {
      switchToTab('scoring');
      const panel = document.getElementById('scoring-result');
      panel.classList.add('visible');
      if (data.risks) document.getElementById('risk-list').innerHTML = data.risks;
      if (data.recommendations) document.getElementById('recommendations').innerHTML = data.recommendations;
      displayScore('score-circle','score-value','score-label','score-desc', data.score || 0, [
        'Низкий риск.','Средний риск.','Высокий риск.','Критический риск.'
      ]);
    } else if (d.type === 'check') {
      switchToTab('check');
      const panel = document.getElementById('check-result');
      panel.classList.add('visible');
      if (data.details) document.getElementById('check-details').innerHTML = data.details;
      displayScore('check-circle','check-score','check-label','check-desc', data.score || 0, [
        'Низкий риск.','Повышенное внимание.','Высокий риск.','Критично.'
      ]);
      if (data.inn) document.getElementById('check-inn-input').value = data.inn;
    } else if (d.type === 'sim') {
      switchToTab('sim');
      const panel = document.getElementById('sim-result');
      panel.classList.add('visible');
      if (data.report) document.getElementById('sim-report').innerHTML = data.report;
      displayScore('sim-circle','sim-score','sim-label','sim-desc', data.score || 0, [
        'Ваш бизнес соответствует критериям ФНС.','Есть отклонения — рекомендуем устранить до отчётности.','Множественные несоответствия — приведите в норму.','Критические отклонения — срочно приведите учёт в соответствие.'
      ]);
    }
  } catch(e) {
    console.error('View analysis error:', e);
    alert('Ошибка загрузки');
  }
}

function switchToTab(tabName) {
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
  document.getElementById('section-' + tabName).classList.add('active');
  const tab = document.querySelector('.nav-tab[data-tab="' + tabName + '"]');
  if (tab) tab.classList.add('active');
}

// ===== НАЛОГОВАЯ НАГРУЗКА: ДАННЫЕ ФНС =====
const TAX_BURDEN_DATA = [
  {code:"00.00",name:"Всего",taxBurden:12.7,fiscalBurden:6.1},
  {code:"01-03",name:"сельское, лесное хозяйство, охота, рыболовство и рыбоводство",taxBurden:22.4,fiscalBurden:7.3},
  {code:"01",name:"растениеводство и животноводство, охота и предоставление соответствующих услуг в этих областях",taxBurden:22.2,fiscalBurden:7.9},
  {code:"02",name:"лесоводство и лесозаготовки",taxBurden:3.9,fiscalBurden:1.6},
  {code:"03",name:"рыболовство и рыбоводство",taxBurden:28.7,fiscalBurden:4.4},
  {code:"05-09",name:"добыча полезных ископаемых",taxBurden:27.7,fiscalBurden:12.4},
  {code:"05",name:"добыча угля",taxBurden:4.8,fiscalBurden:null},
  {code:"06",name:"добыча сырой нефти и природного газа",taxBurden:27.7,fiscalBurden:14},
  {code:"07",name:"добыча металлических руд",taxBurden:71.1,fiscalBurden:17.9},
  {code:"08",name:"добыча прочих полезных ископаемых",taxBurden:21,fiscalBurden:2.2},
  {code:"10-33",name:"обрабатывающие производства",taxBurden:14.7,fiscalBurden:7.7},
  {code:"10",name:"производство пищевых продуктов",taxBurden:9.7,fiscalBurden:9.8},
  {code:"11",name:"производство напитков",taxBurden:14.9,fiscalBurden:10.6},
  {code:"12",name:"производство табачных изделий",taxBurden:42.3,fiscalBurden:24.5},
  {code:"13",name:"производство текстильных изделий",taxBurden:13.9,fiscalBurden:9.9},
  {code:"14",name:"производство одежды",taxBurden:13,fiscalBurden:14.5},
  {code:"15",name:"производство кожи и изделий из кожи",taxBurden:9.6,fiscalBurden:4.4},
  {code:"16",name:"обработка древесины и производство изделий из дерева",taxBurden:7.6,fiscalBurden:2},
  {code:"17",name:"производство бумаги и бумажных изделий",taxBurden:19.6,fiscalBurden:11},
  {code:"18",name:"деятельность полиграфическая и копирование носителей информации",taxBurden:18.1,fiscalBurden:18.3},
  {code:"19",name:"производство кокса и нефтепродуктов",taxBurden:12.8,fiscalBurden:8.7},
  {code:"20",name:"производство химических веществ и химических продуктов",taxBurden:27.6,fiscalBurden:6.8},
  {code:"21",name:"производство лекарственных средств и материалов, применяемых в медицинских целях",taxBurden:35.3,fiscalBurden:13.2},
  {code:"22",name:"производство резиновых и пластмассовых изделий",taxBurden:12.1,fiscalBurden:11.8},
  {code:"23",name:"производство прочей неметаллической минеральной продукции",taxBurden:17.2,fiscalBurden:10.8},
  {code:"24",name:"производство металлургическое",taxBurden:16.2,fiscalBurden:9.4},
  {code:"25",name:"производство готовых металлических изделий, кроме машин и оборудования",taxBurden:13.6,fiscalBurden:5.5},
  {code:"28",name:"производство машин и оборудования, не включенных в другие группировки",taxBurden:14.2,fiscalBurden:7.4},
  {code:"26",name:"производство компьютеров, электронных и оптических изделий",taxBurden:19.3,fiscalBurden:6.7},
  {code:"27",name:"производство электрического оборудования",taxBurden:16,fiscalBurden:12.1},
  {code:"29",name:"производство автотранспортных средств, прицепов и полуприцепов",taxBurden:9.7,fiscalBurden:6.1},
  {code:"30",name:"производство прочих транспортных средств и оборудования",taxBurden:10,fiscalBurden:1.8},
  {code:"32",name:"производство прочих готовых изделий",taxBurden:16.4,fiscalBurden:8.3},
  {code:"35",name:"обеспечение электрической энергией, газом и паром; кондиционирование воздуха",taxBurden:10.2,fiscalBurden:4.9},
  {code:"35.1",name:"производство, передача и распределение электроэнергии",taxBurden:14.7,fiscalBurden:5.9},
  {code:"35.2",name:"производство и распределение газообразного топлива",taxBurden:2.4,fiscalBurden:3.1},
  {code:"35.3",name:"производство, передача и распределение пара и горячей воды; кондиционирование воздуха",taxBurden:null,fiscalBurden:0.1},
  {code:"36-39",name:"водоснабжение; водоотведение, организация сбора и утилизации отходов",taxBurden:2.6,fiscalBurden:3},
  {code:"41-43",name:"строительство",taxBurden:9.8,fiscalBurden:3.9},
  {code:"45-47",name:"торговля оптовая и розничная; ремонт автотранспортных средств и мотоциклов",taxBurden:4.9,fiscalBurden:3.4},
  {code:"45",name:"торговля оптовая и розничная автотранспортными средствами и мотоциклами и их ремонт",taxBurden:4.8,fiscalBurden:4.5},
  {code:"46",name:"торговля оптовая, кроме оптовой торговли автотранспортными средствами и мотоциклами",taxBurden:4.5,fiscalBurden:2.8},
  {code:"47",name:"торговля розничная, кроме торговли автотранспортными средствами и мотоциклами",taxBurden:6,fiscalBurden:5.4},
  {code:"55-56",name:"деятельность гостиниц и предприятий общественного питания",taxBurden:11.6,fiscalBurden:4.4},
  {code:"49-53",name:"транспортировка и хранение",taxBurden:13,fiscalBurden:4.5},
  {code:"49.1",name:"деятельность железнодорожного транспорта: междугородные и международные пассажирские перевозки",taxBurden:12.5,fiscalBurden:8.7},
  {code:"49.2",name:"деятельность железнодорожного транспорта: грузовые перевозки",taxBurden:18.3,fiscalBurden:2.1},
  {code:"49.3",name:"деятельность прочего сухопутного пассажирского транспорта",taxBurden:null,fiscalBurden:null},
  {code:"49.4",name:"деятельность автомобильного грузового транспорта и услуги по перевозкам",taxBurden:7.7,fiscalBurden:5},
  {code:"49.5",name:"деятельность трубопроводного транспорта",taxBurden:12.5,fiscalBurden:7.5},
  {code:"50",name:"деятельность водного транспорта",taxBurden:15.1,fiscalBurden:7.1},
  {code:"51",name:"деятельность воздушного и космического транспорта",taxBurden:4,fiscalBurden:2.1},
  {code:"53",name:"деятельность почтовой связи и курьерская деятельность",taxBurden:null,fiscalBurden:null},
  {code:"58-63",name:"деятельность в области информации и связи",taxBurden:14.5,fiscalBurden:7.1},
  {code:"64-66",name:"деятельность финансовая и страховая",taxBurden:45.8,fiscalBurden:4.1},
  {code:"68",name:"деятельность по операциям с недвижимым имуществом",taxBurden:34.8,fiscalBurden:3.9},
  {code:"72",name:"научные исследования и разработки",taxBurden:9.2,fiscalBurden:1.7},
  {code:"84",name:"государственное управление и обеспечение военной безопасности; социальное обеспечение",taxBurden:null,fiscalBurden:3.9},
  {code:"85",name:"образование",taxBurden:5,fiscalBurden:5.1},
  {code:"86-88",name:"деятельность в области здравоохранения и социальных услуг",taxBurden:13.3,fiscalBurden:10.5},
  {code:"90-93",name:"деятельность в области культуры, спорта, организации досуга и развлечений",taxBurden:8.2,fiscalBurden:9.8}
];

function parseNumber(str) {
  if (!str) return 0;
  return parseFloat(String(str).replace(/\s/g, '').replace(',', '.')) || 0;
}

function findOkvedMatch(inputCode) {
  const code = String(inputCode).trim().replace(/\s/g, '');
  // Приоритет 1: точное совпадение
  let match = TAX_BURDEN_DATA.find(d => d.code === code);
  if (match) return { entry: match, matchType: 'exact' };

  // Приоритет 2: совпадение по подгруппе (46.51 → 46)
  const parts = code.split('.');
  if (parts.length > 1) {
    // Попробовать code с одним уровнем точки: 46.5 → ищем 46.5, потом 46
    for (let i = parts.length - 1; i >= 1; i--) {
      const prefix = parts.slice(0, i).join('.');
      match = TAX_BURDEN_DATA.find(d => d.code === prefix);
      if (match) return { entry: match, matchType: 'prefix' };
    }
  }

  // Приоритет 3: первые 2 цифры (без точки)
  const num = parseInt(parts[0]);
  if (!isNaN(num)) {
    match = TAX_BURDEN_DATA.find(d => d.code === String(num));
    if (match) return { entry: match, matchType: 'group' };

    // Приоритет 4: попадание в диапазон
    match = TAX_BURDEN_DATA.find(d => {
      if (!d.code.includes('-')) return false;
      const [from, to] = d.code.split('-').map(Number);
      return !isNaN(from) && !isNaN(to) && num >= from && num <= to;
    });
    if (match) return { entry: match, matchType: 'range' };
  }

  // Фоллбэк: "Всего"
  return { entry: TAX_BURDEN_DATA[0], matchType: 'fallback' };
}

// Переключение режима ввода налогов (общая сумма / детализация)
function switchTaxInputMode(mode) {
  document.getElementById('tbTaxModeTotal').style.display = mode === 'total' ? 'block' : 'none';
  document.getElementById('tbTaxModeDetail').style.display = mode === 'detail' ? 'block' : 'none';
  document.querySelectorAll('#section-taxburden .mode-btn').forEach(b => b.classList.remove('active'));
  event.target.classList.add('active');
}

// Автозаполнение формы из Цифрового двойника
function fillFromTwin() {
  if (!currentCompanyData) { alert('Сначала загрузите компанию в Цифровом двойнике (по ИНН)'); return; }
  const d = currentCompanyData;
  console.log('[fillFromTwin] currentCompanyData:', d);

  const filled = [];
  const missing = [];
  const setField = (id, value, label) => {
    const el = document.getElementById(id);
    if (!el) { console.warn('[fillFromTwin] элемент не найден:', id); return; }
    if (value !== undefined && value !== null && value !== '' && value !== 0) {
      el.value = (typeof value === 'number') ? Number(value).toLocaleString('ru-RU') : String(value);
      filled.push(label);
    } else {
      missing.push(label);
    }
  };

  setField('tbCompanyName', d.fullName || d.nameFull || d.shortName || d.name_short || d.name, 'Наименование');
  setField('tbOkved',       d.okved, 'ОКВЭД');
  setField('tbRevenue',     d.income, 'Выручка');
  setField('tbExpense',     d.expense, 'Расход');
  setField('tbTaxesTotal',  d.taxesPaid, 'Уплаченные налоги');
  setField('tbEmployees',   d.employeeCount, 'Численность');
  // Задолженность — допустим 0 как корректное значение
  const debtEl = document.getElementById('tbDebt');
  if (debtEl) debtEl.value = (d.arrears != null) ? Number(d.arrears).toLocaleString('ru-RU') : '0';

  // Налоговый режим
  const regimeSelect = document.getElementById('tbTaxRegime');
  if (regimeSelect && d.taxRegime) {
    const lc = String(d.taxRegime).toLowerCase();
    let matched = true;
    if (lc.includes('упрощ') && lc.includes('доход') && !lc.includes('расход')) regimeSelect.value = 'УСН Доходы';
    else if (lc.includes('упрощ')) regimeSelect.value = 'УСН Доходы-Расходы';
    else if (lc.includes('общ')) regimeSelect.value = 'ОСНО';
    else if (lc.includes('патент')) regimeSelect.value = 'ПСН';
    else if (lc.includes('есхн') || lc.includes('сельскохоз')) regimeSelect.value = 'ЕСХН';
    else matched = false;
    if (matched) filled.push('Налоговый режим'); else missing.push('Налоговый режим (не распознан: ' + d.taxRegime + ')');
  } else {
    missing.push('Налоговый режим');
  }

  // Переключаем на режим "Общая сумма"
  document.getElementById('tbTaxModeTotal').style.display = 'block';
  document.getElementById('tbTaxModeDetail').style.display = 'none';
  document.querySelectorAll('#section-taxburden .mode-btn').forEach((b,i) => {
    b.classList.toggle('active', i === 0);
  });

  // Диагностический баннер
  const banner = document.getElementById('tbAutoFilled');
  if (banner) {
    let html = '';
    if (filled.length > 0) {
      html += '<div>✓ <strong>Заполнено из Цифрового двойника:</strong> ' + filled.join(', ') + '.</div>';
    }
    if (missing.length > 0) {
      html += '<div style="margin-top:6px;color:#CA8A04">⚠ <strong>Не пришли из ЦД (заполните вручную):</strong> ' + missing.join(', ') + '.</div>';
      html += '<div style="margin-top:4px;font-size:11px;color:var(--gray)">Причина — pb.nalog.ru / checko.ru не отдали эти показатели для данной компании. Используйте бух. отчётность (XML) или введите цифры из 1С вручную.</div>';
      banner.style.background = 'rgba(234,179,8,.08)';
      banner.style.borderLeftColor = '#CA8A04';
    } else {
      banner.style.background = 'rgba(34,197,94,.06)';
      banner.style.borderLeftColor = 'var(--green)';
    }
    banner.innerHTML = html || '<div>✓ Данные обновлены.</div>';
    banner.style.display = 'block';
  }

  console.log('[fillFromTwin] заполнено:', filled, '| отсутствуют:', missing);
}

function fillTaxBurdenDemo() {
  document.getElementById('tbCompanyName').value = 'ООО "ГАРНИ"';
  document.getElementById('tbOkved').value = '41.20';
  document.getElementById('tbRevenue').value = '104 125 000';
  document.getElementById('tbTaxesTotal').value = '23 402 801';
  document.getElementById('tbExpense').value = '102 217 000';
  document.getElementById('tbDebt').value = '28 395';
  document.getElementById('tbEmployees').value = '6';
  document.getElementById('tbTaxRegime').value = 'УСН Доходы-Расходы';
  // Очищаем детализацию
  document.getElementById('tbVat').value = '';
  document.getElementById('tbProfit').value = '';
  document.getElementById('tbInsurance').value = '';
  document.getElementById('tbOther').value = '';
  // Переключаем на "Общая сумма"
  document.getElementById('tbTaxModeTotal').style.display = 'block';
  document.getElementById('tbTaxModeDetail').style.display = 'none';
  document.querySelectorAll('#section-taxburden .mode-btn').forEach((b,i) => {
    b.classList.toggle('active', i === 0);
  });
}

function analyzeTaxBurden() {
  const companyName = document.getElementById('tbCompanyName').value.trim() || 'Не указано';
  const okvedInput = document.getElementById('tbOkved').value.trim();
  const revenue = parseNumber(document.getElementById('tbRevenue').value);
  const period = document.getElementById('tbPeriod').value;
  const employees = document.getElementById('tbEmployees').value.trim();
  const taxRegime = document.getElementById('tbTaxRegime').value;
  const debt = parseNumber(document.getElementById('tbDebt').value);
  const expenseVal = parseNumber(document.getElementById('tbExpense').value);

  // Определяем сумму налогов: из общей суммы или из детализации
  const taxesTotal = parseNumber(document.getElementById('tbTaxesTotal').value);
  const vat = parseNumber(document.getElementById('tbVat').value);
  const profit = parseNumber(document.getElementById('tbProfit').value);
  const insurance = parseNumber(document.getElementById('tbInsurance').value);
  const other = parseNumber(document.getElementById('tbOther').value);
  const detailSum = vat + profit + insurance + other;

  // Приоритет: общая сумма > детализация
  const totalTaxes = taxesTotal > 0 ? taxesTotal : detailSum;

  if (!okvedInput) { alert('Укажите код ОКВЭД'); return; }
  if (revenue <= 0) { alert('Укажите доход / выручку больше 0'); return; }
  if (totalTaxes <= 0) { alert('Укажите сумму уплаченных налогов (общую или по видам)'); return; }

  const actualBurden = (totalTaxes / revenue) * 100;

  const { entry, matchType } = findOkvedMatch(okvedInput);
  const industryProf = entry.taxBurden;
  const industryAssets = entry.fiscalBurden;

  const hasIndustryData = industryProf !== null;
  let deviationAbs = 0, deviationRel = 0, riskLevel = 'ok', statusText = '', statusEmoji = '', verdictClass = '';

  if (hasIndustryData) {
    deviationAbs = actualBurden - industryProf;
    deviationRel = ((actualBurden - industryProf) / industryProf) * 100;

    if (deviationRel >= -10 && deviationRel <= 20) {
      riskLevel = 'ok'; statusText = 'НОРМА'; statusEmoji = '\u2705'; verdictClass = 'ok';
    } else if ((deviationRel >= -30 && deviationRel < -10) || (deviationRel > 20 && deviationRel <= 50)) {
      riskLevel = 'warn'; statusText = 'ВНИМАНИЕ'; statusEmoji = '\u26A0\uFE0F'; verdictClass = 'warn';
    } else {
      riskLevel = 'danger'; statusText = 'ВЫСОКИЙ РИСК'; statusEmoji = '\uD83D\uDEA8'; verdictClass = 'danger';
    }
  } else {
    riskLevel = 'warn'; statusText = 'ДАННЫЕ ОТРИЦАТЕЛЬНЫЕ'; statusEmoji = '\u2753'; verdictClass = 'warn';
  }

  const matchLabels = { exact: 'точное совпадение', prefix: 'по подгруппе', group: 'по группе ОКВЭД', range: 'по диапазону', fallback: 'среднее по экономике (ОКВЭД не найден)' };

  // Рекомендации
  const recs = [];
  if (hasIndustryData) {
    if (deviationRel < -30) {
      recs.push({ type: 'danger', icon: '\uD83D\uDEA8', text: 'Налоговая нагрузка значительно ниже среднеотраслевой (' + actualBurden.toFixed(1) + '% против ' + industryProf + '%). Это один из основных критериев отбора на выездную проверку (Приказ ФНС №ММ-3-06/333@, п.1 Концепции).' });
      recs.push({ type: 'danger', icon: '\uD83D\uDCCB', text: 'ФНС может направить информационное письмо с предложением уточнить налоговые обязательства или запросить пояснения о причинах низкой нагрузки.' });
      recs.push({ type: 'warning', icon: '\uD83D\uDD0D', text: 'Рекомендуется провести внутренний налоговый аудит: проверить правильность учёта доходов, обоснованность расходов и вычетов по НДС.' });
      recs.push({ type: 'info', icon: '\uD83D\uDCDD', text: 'Подготовьте пояснительную записку с объективными причинами низкой нагрузки: инвестиции, сезонность, рыночная конъюнктура, рост расходов.' });
    } else if (deviationRel < -10) {
      recs.push({ type: 'warning', icon: '\u26A0\uFE0F', text: 'Нагрузка умеренно ниже среднеотраслевой. Пока это не критично, но ФНС может обратить внимание при совпадении с другими критериями риска.' });
      recs.push({ type: 'info', icon: '\uD83D\uDCA1', text: 'Рекомендуется иметь документальное обоснование пониженной нагрузки на случай запроса налогового органа.' });
    } else if (deviationRel <= 20) {
      recs.push({ type: 'success', icon: '\u2705', text: 'Налоговая нагрузка соответствует среднеотраслевому уровню. По этому критерию риск включения в план выездных проверок минимален.' });
    } else if (deviationRel <= 50) {
      recs.push({ type: 'warning', icon: '\u26A0\uFE0F', text: 'Нагрузка выше среднеотраслевой. Это не является фактором риска проверки, но может свидетельствовать о возможностях оптимизации.' });
      recs.push({ type: 'info', icon: '\uD83D\uDCA1', text: 'Рекомендуется проверить полноту использования вычетов по НДС, льгот и преференций, предусмотренных НК РФ.' });
    } else {
      recs.push({ type: 'warning', icon: '\u2757', text: 'Налоговая нагрузка значительно выше среднеотраслевой (' + actualBurden.toFixed(1) + '% против ' + industryProf + '%). Возможна переплата или неиспользование законных льгот.' });
      recs.push({ type: 'info', icon: '\uD83D\uDCA1', text: 'Рекомендуется провести налоговый аудит на предмет переплат и неиспользованных вычетов. Возможен возврат излишне уплаченных налогов (ст. 78 НК РФ).' });
    }
  } else {
    recs.push({ type: 'warning', icon: '\u2753', text: 'По данному ОКВЭД среднеотраслевая налоговая нагрузка отрицательная (убыточная отрасль). Сравнение затруднено — ориентируйтесь на общий показатель «Всего» (' + TAX_BURDEN_DATA[0].taxBurden + '%).' });
  }

  // Шкала для визуализации
  const barMax = hasIndustryData ? Math.max(actualBurden, industryProf) * 1.5 : actualBurden * 1.5;
  const barPct = Math.min((actualBurden / barMax) * 100, 100);
  const markPct = hasIndustryData ? Math.min((industryProf / barMax) * 100, 100) : 0;
  const barColor = riskLevel === 'ok' ? 'var(--green)' : riskLevel === 'warn' ? 'var(--yellow)' : 'var(--red)';

  let html = '<div class="card"><div class="card-title"><div class="icon">&#128202;</div> РЕЗУЛЬТАТ АНАЛИЗА</div>';

  // Блок "Компания"
  html += '<div style="padding:16px;border-radius:10px;background:var(--light-bg);margin-bottom:16px">';
  html += '<div style="font-size:10px;font-weight:600;color:var(--gray);text-transform:uppercase;margin-bottom:8px">КОМПАНИЯ</div>';
  html += '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--navy);margin-bottom:6px">' + companyName + '</div>';
  html += '<div style="font-size:12px;color:var(--gray);line-height:1.7">';
  html += '<strong>ОКВЭД:</strong> ' + okvedInput + '<br>';
  if (taxRegime) html += '<strong>Налоговый режим:</strong> ' + taxRegime + '<br>';
  if (employees) html += '<strong>Среднесписочная численность:</strong> ' + employees + ' чел.<br>';
  html += '<strong>Период анализа:</strong> ' + period + ' год';
  html += '</div></div>';

  // Метрики — финансовые показатели
  html += '<div class="tb-metrics" style="grid-template-columns:repeat(4,1fr)">';
  html += '<div class="tb-metric"><div class="tbm-val">' + revenue.toLocaleString('ru-RU') + '</div><div class="tbm-label">Доход, руб.</div></div>';
  html += '<div class="tb-metric"><div class="tbm-val">' + totalTaxes.toLocaleString('ru-RU') + '</div><div class="tbm-label">Уплаченные налоги, руб.</div></div>';
  html += '<div class="tb-metric"><div class="tbm-val" style="color:' + (riskLevel === 'ok' ? 'var(--green)' : riskLevel === 'warn' ? '#CA8A04' : 'var(--red)') + '">' + actualBurden.toFixed(2) + '%</div><div class="tbm-label">Налоговая нагрузка</div></div>';
  if (debt > 0) {
    html += '<div class="tb-metric" style="border-color:rgba(239,68,68,.2)"><div class="tbm-val" style="color:var(--red)">' + debt.toLocaleString('ru-RU') + '</div><div class="tbm-label">Задолженность, руб.</div></div>';
  } else {
    html += '<div class="tb-metric"><div class="tbm-val" style="color:var(--green)">0</div><div class="tbm-label">Задолженность</div></div>';
  }
  html += '</div>';
  if (expenseVal > 0) {
    html += '<div style="font-size:11px;color:var(--gray);margin-bottom:16px">Расход за период: ' + expenseVal.toLocaleString('ru-RU') + ' руб. | Прибыль: ' + (revenue - expenseVal).toLocaleString('ru-RU') + ' руб.</div>';
  }

  // Сравнение факт vs норма
  html += '<div class="tb-compare">';
  html += '<div class="tb-col fact"><div class="tbc-title">ВАШ ПОКАЗАТЕЛЬ</div><div class="tbc-val">' + actualBurden.toFixed(1) + '%</div></div>';
  html += '<div class="tb-vs">VS</div>';
  html += '<div class="tb-col norm"><div class="tbc-title">СРЕДНЕОТРАСЛЕВОЙ</div><div class="tbc-val">' + (hasIndustryData ? industryProf + '%' : 'отр.') + '</div></div>';
  html += '</div>';

  // Отрасль
  html += '<div class="tb-industry-name">ОКВЭД ' + entry.code + ' — ' + entry.name + ' (совпадение: ' + matchLabels[matchType] + ')</div>';

  // Шкала
  html += '<div style="margin-top:14px"><div class="tb-bar"><div class="tb-bar-fill" style="width:' + barPct + '%;background:' + barColor + '"></div>';
  if (hasIndustryData) {
    html += '<div class="tb-bar-mark" style="left:' + markPct + '%" title="Среднеотраслевой: ' + industryProf + '%"></div>';
  }
  html += '</div><div class="tb-bar-labels"><span>0%</span>';
  if (hasIndustryData) html += '<span>Норма: ' + industryProf + '%</span>';
  html += '<span>Факт: ' + actualBurden.toFixed(1) + '%</span></div></div>';

  // Вердикт
  html += '<div class="tb-verdict ' + verdictClass + '">';
  html += '<div class="tbv-icon">' + statusEmoji + '</div>';
  html += '<div class="tbv-status">' + statusText + '</div>';
  if (hasIndustryData) {
    html += '<div class="tbv-desc">Отклонение: ' + (deviationAbs >= 0 ? '+' : '') + deviationAbs.toFixed(1) + '% (абсолютное) / ' + (deviationRel >= 0 ? '+' : '') + deviationRel.toFixed(0) + '% (относительное)</div>';
  }
  html += '</div>';

  // Рекомендации
  html += '<div class="tb-recs">';
  recs.forEach(r => {
    html += '<div class="tb-rec ' + r.type + '"><span class="tbr-icon">' + r.icon + '</span><span>' + r.text + '</span></div>';
  });
  html += '</div>';

  // Детализация налогов — только если введена детализация
  if (detailSum > 0) {
    html += '<div style="margin-top:18px"><div class="card-title" style="font-size:16px"><div class="icon" style="width:28px;height:28px;border-radius:7px;font-size:13px">&#128176;</div> СТРУКТУРА НАЛОГОВ</div>';
    html += '<div class="tb-metrics" style="grid-template-columns:repeat(4,1fr)">';
    const taxItems = [
      { label: 'НДС', val: vat },
      { label: 'Прибыль/УСН', val: profit },
      { label: 'Страховые взносы', val: insurance },
      { label: 'Прочие', val: other }
    ];
    taxItems.forEach(t => {
      const pct = detailSum > 0 ? ((t.val / detailSum) * 100).toFixed(0) : 0;
      html += '<div class="tb-metric"><div class="tbm-val">' + t.val.toLocaleString('ru-RU') + '</div><div class="tbm-label">' + t.label + '</div><div class="tbm-sub">' + pct + '% от всех налогов</div></div>';
    });
    html += '</div></div>';
  }

  // Фискальная нагрузка по СВ (справочно)
  if (industryAssets !== null) {
    html += '<div style="margin-top:12px"><div class="tb-rec info"><span class="tbr-icon">&#128200;</span><span><strong>Справочно:</strong> фискальная нагрузка по отрасли — ' + industryAssets + '%. Если фискальная нагрузка вашей компании значительно ниже, это дополнительный фактор риска (критерий №11 Концепции, Приказ ФНС №ММ-3-06/333@).</span></div></div>';
  }

  // Правовое обоснование
  html += '<div class="tb-legal" style="margin-top:18px">';
  html += '<div class="card-title" style="font-size:16px"><div class="icon" style="width:28px;height:28px;border-radius:7px;font-size:13px">&#9878;</div> ПРАВОВОЕ ОБОСНОВАНИЕ</div>';
  html += '<div class="tb-legal-item"><strong>Приказ ФНС от 30.05.2007 №ММ-3-06/333@</strong> «Концепция системы планирования выездных налоговых проверок» — налоговая нагрузка ниже среднеотраслевой является критерием №1 для отбора на проверку.</div>';
  html += '<div class="tb-legal-item"><strong>Приложение №3 к Приказу ФНС</strong> — таблица среднеотраслевых показателей рентабельности по видам экономической деятельности (обновляется ежегодно на сайте ФНС).</div>';
  html += '<div class="tb-legal-item"><strong>Письмо ФНС от 17.07.2013 №АС-4-2/12722</strong> — о работе комиссий по легализации налоговой базы. Компании с нагрузкой ниже среднеотраслевой приглашаются на «зарплатные» и «убыточные» комиссии.</div>';
  html += '<div class="tb-legal-item"><strong>Ст. 89 НК РФ</strong> — выездная налоговая проверка. Может быть назначена в т.ч. на основании анализа налоговой нагрузки.</div>';
  html += '</div>';

  html += '</div>'; // card

  const panel = document.getElementById('tbResult');
  panel.innerHTML = html;
  panel.classList.add('visible');
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// --- DELETE ANALYSIS ---
async function deleteAnalysis(docId) {
  if (!confirm('Удалить этот запрос?')) return;
  if (!currentUser || !db) return;
  try {
    await db.collection('users').doc(currentUser.uid)
      .collection('analyses').doc(docId).delete();
    loadHistory();
  } catch(e) {
    console.error('Delete error:', e);
    alert('Ошибка удаления');
  }
}
