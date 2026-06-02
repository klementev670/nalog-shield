// Локальный сервер для "Налоговый Щит"
// Запуск: node proxy.js → откройте http://localhost:3000
//
// Функции:
// 1. Раздаёт статические файлы (index.html и др.)
// 2. Проксирует запросы к parser-api.com (CORS)
// 3. Проксирует запросы к pb.nalog.ru (полные данные компании)
// 4. Эндпоинт /api/company?inn=... — собирает ВСЕ данные из pb.nalog.ru

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');

// Загрузка переменных окружения из .env файла
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach(line => {
      const match = line.match(/^(\w+)=(.*)$/);
      if (match) {
        process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
      }
    });
  }
} catch (e) {
  console.warn('Warning: could not load .env file:', e.message);
}

const PORT = process.env.PORT || 3000;
const PARSER_API = 'https://parser-api.com';
const PB_NALOG = 'https://pb.nalog.ru';

// API ключи из переменных окружения (НЕ хардкод!)
// .trim() — защита от случайных пробелов / переносов строк при копипасте в env vars
const PARSER_API_KEY = (process.env.PARSER_API_KEY || '').trim();
const OPENAI_API_KEY = (process.env.OPENAI_API_KEY || '').trim();
const PERPLEXITY_API_KEY = (process.env.PERPLEXITY_API_KEY || '').trim();
const ANTHROPIC_API_KEY = (process.env.ANTHROPIC_API_KEY || '').trim();

if (!OPENAI_API_KEY) console.warn('WARNING: OPENAI_API_KEY is not set in .env');
if (!PERPLEXITY_API_KEY) console.warn('WARNING: PERPLEXITY_API_KEY is not set in .env');
if (!ANTHROPIC_API_KEY) console.warn('WARNING: ANTHROPIC_API_KEY is not set in .env — кнопки ИИ-агента (Claude) не работают');

// ===== CONSTANTS =====
const MONTHS = {'января':'01','февраля':'02','марта':'03','апреля':'04','мая':'05','июня':'06',
  'июля':'07','августа':'08','сентября':'09','октября':'10','ноября':'11','декабря':'12'};
const MAX_REDIRECTS = 10;
const MAX_POST_BODY = 1024 * 1024; // 1MB лимит POST body

// ===== RATE LIMITING =====
const rateLimit = {
  _store: {},
  _max: 30,           // макс запросов
  _window: 60000,     // за 1 минуту
  check(ip) {
    const now = Date.now();
    if (!this._store[ip]) this._store[ip] = [];
    this._store[ip] = this._store[ip].filter(t => now - t < this._window);
    if (this._store[ip].length >= this._max) return false;
    this._store[ip].push(now);
    return true;
  }
};

// ===== GLOBAL ERROR HANDLERS =====
process.on('unhandledRejection', (reason, promise) => {
  console.error('[FATAL] Unhandled Promise Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught Exception:', err);
});

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.webp': 'image/webp', '.xml': 'application/xml', '.map': 'application/json',
  '.pdf': 'application/pdf'
};

// POST-запрос к pb.nalog.ru
function pbPost(endpoint, postData) {
  return new Promise((resolve, reject) => {
    const data = typeof postData === 'string' ? postData : new url.URLSearchParams(postData).toString();
    const options = {
      hostname: 'pb.nalog.ru', port: 443, path: endpoint, method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(data),
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://pb.nalog.ru/search.html',
        'Origin': 'https://pb.nalog.ru'
      }
    };
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch(e) { resolve(null); }
      });
    });
    req.on('error', e => reject(e));
    req.setTimeout(8000, () => { req.destroy(); reject(new Error('timeout')); });
    req.write(data);
    req.end();
  });
}

// GET-запрос с получением HTML
function httpGet(targetUrl, maxRedirects = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const mod = targetUrl.startsWith('https') ? https : http;
    mod.get(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7'
      },
      timeout: 20000
    }, (res) => {
      // Обработка редиректов с лимитом
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (maxRedirects <= 0) {
          reject(new Error('Too many redirects'));
          return;
        }
        const redirectUrl = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, targetUrl).href;
        httpGet(redirectUrl, maxRedirects - 1).then(resolve).catch(reject);
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject).on('timeout', function() { this.destroy(); reject(new Error('timeout')); });
  });
}

// Декодирование HTML-сущностей
function decodeHTML(s) {
  return s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, c) => String.fromCharCode(c));
}

// Парсинг данных компании из HTML rusprofile.ru
function parseRusprofileHTML(html, inn) {
  const result = { inn, success: true, source: 'rusprofile.ru' };

  // Название из <h1>
  const nameMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  if (nameMatch) result.name = decodeHTML(nameMatch[1].replace(/<[^>]+>/g, '')).trim();

  // ОГРН (ЮЛ 13 знаков) или ОГРНИП (ИП 15 знаков)
  const ogrnMeta = html.match(/ОГРНИП\s+(3\d{14})/) || html.match(/ОГРН\s+(1\d{12})/);
  if (ogrnMeta) result.ogrn = ogrnMeta[1];

  // КПП — <span id="clip_kpp">720301001</span>
  const kppBlock = html.match(/clip_kpp[\s\S]{0,200}>(\d{9})/);
  if (kppBlock) result.kpp = kppBlock[1];

  // Дата регистрации
  const regDateMatch = html.match(/Дата регистрации<\/dt>\s*<dd[^>]*>(\d{2}\.\d{2}\.\d{4})/);
  if (regDateMatch) result.dateReg = regDateMatch[1];

  // Налоговый орган
  const ifnsMatch = html.match(/Налоговый орган<\/span>\s*<span[^>]*>([^<]+)/);
  if (ifnsMatch) result.nalogName = ifnsMatch[1].trim();

  // Дата постановки на учёт (из блока налогового органа: "с 1 августа 2014 г.")
  const taxDateMatch = html.match(/Налоговый орган[\s\S]{0,300}с\s+(\d{1,2}\s+\S+\s+\d{4})\s*г\./);
  if (taxDateMatch) {
    // Конвертируем "1 августа 2014" в "01.08.2014"
    // uses global MONTHS constant
    const parts = taxDateMatch[1].split(/\s+/);
    if (parts.length === 3 && MONTHS[parts[1]]) {
      result.dateRegNO = parts[0].padStart(2, '0') + '.' + MONTHS[parts[1]] + '.' + parts[2];
    }
  }

  // Регистрирующий орган — из текста "зарегистрирована ... регистратором ..."
  const regOrgMatch = html.match(/зарегистрирована?\s+[\d.]+\s+регистратором\s+([^.]+)\./);
  if (regOrgMatch) result.noReg = decodeHTML(regOrgMatch[1]).trim();

  // Уставный капитал
  const capitalMatch = html.match(/[Уу]ставн[а-яА-Я]*\s+капитал[\s\S]{0,300}?>([\d\s]+)\s*(?:₽|руб)/);
  if (capitalMatch) result.capital = parseInt(capitalMatch[1].replace(/\s/g, ''), 10) || 0;

  // Руководитель — полный блок: Должность, ФИО, ИНН
  // Структура: <span class="chief-title">Директор</span> ... href="/person/chomoyan-av-720313814810" ... >Чомоян Артур Вачаганович</span>
  const dirBlock = html.match(/Руководитель[\s\S]{0,1500}/);
  if (dirBlock) {
    const block = dirBlock[0];
    const posMatch = block.match(/chief-title">(\w[^<]{2,30})<\/span>\s*<span class="company-info/);
    const position = posMatch ? posMatch[1].trim() : '';
    const personMatch = block.match(/\/person\/[^"]*?(\d{12})"[\s\S]{0,300}?margin-right[^>]*>([^<]+)/);
    if (personMatch) {
      result.masruk = [{
        name: decodeHTML(personMatch[2]).trim(),
        inn: personMatch[1],
        position: position || 'Директор'
      }];
    }
  }

  // Для ИП: если нет блока Руководитель — берём ФИО из заголовка h1 (формат "ИП Фамилия Имя Отчество")
  if (!result.masruk) {
    const ipNameMatch = result.name && result.name.match(/^ИП\s+(.+)/i);
    if (ipNameMatch) {
      result.masruk = [{ name: ipNameMatch[1].trim(), inn: inn, position: 'Индивидуальный предприниматель' }];
      result.masuchr = [];
    }
  }

  // Учредители — из блоков founder-item__title с ссылкой на /person/ (физлица с ИНН)
  const founderRegex = /founder-item__title">\s*<a href="\/person\/[^"]*?(\d{12})"[^>]*>[\s\S]{0,300}?<span>([^<]+)<\/span>/g;
  const founders = [];
  let fm;
  while ((fm = founderRegex.exec(html)) !== null) {
    const name = decodeHTML(fm[2]).trim();
    if (!founders.find(f => f.inn === fm[1])) {
      founders.push({ name, inn: fm[1] });
    }
  }
  if (founders.length > 0) result.masuchr = founders;

  // МСП
  const mspMatch = html.match(/(микропредприятие|малое предприятие|среднее предприятие)/i);
  if (mspMatch) {
    result.msp = mspMatch[1].charAt(0).toUpperCase() + mspMatch[1].slice(1);
    // Дата МСП
    const mspDate = html.match(/присвоен\s+(\d{1,2}\s+\S+\s+\d{4})\s*г\./);
    if (mspDate) {
      // uses global MONTHS constant
      const parts = mspDate[1].split(/\s+/);
      if (parts.length === 3 && MONTHS[parts[1]]) {
        result.mspDate = parts[0].padStart(2, '0') + '.' + MONTHS[parts[1]] + '.' + parts[2];
      }
    }
  }

  // ОКВЭД
  const okvedMatch = html.match(/(\d{2}\.\d{2}(?:\.\d+)?)\s*[-–—]\s*([^<\n]+)/);
  if (okvedMatch) {
    result.okved = okvedMatch[1];
    result.okved_name = okvedMatch[2].trim();
  }

  // Адрес — из clip_address
  const addrBlock = html.match(/id="clip_address">([\s\S]{0,800})<\/address>/);
  if (addrBlock) {
    result.adress = decodeHTML(addrBlock[1].replace(/<[^>]+>/g, ''))
      .replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim();
  }

  // Кол-во ЮЛ у директора — из ссылки на персону, парсим позже
  // (данные берём из страницы персоны в fetchFullCompanyData)

  // ЭДО
  if (html.includes('Участник ЭДО') || html.includes('участник ЭДО')) {
    result.edo = [{ name: 'ЭДО' }];
  }

  // Статус
  if (html.includes('Действующая') || html.includes('действующая')) {
    result.statusORG = 1;
    result.statusORGDesc = 'Действующее';
  }

  // Способ образования (по умолчанию для ООО)
  result.formationMethod = 'Создание юридического лица';

  console.log(`  [rusprofile.ru] ${result.name || inn}`);
  console.log(`    ОГРН: ${result.ogrn || '—'}, КПП: ${result.kpp || '—'}, Дата рег: ${result.dateReg || '—'}`);
  console.log(`    Нал.орган: ${result.nalogName || '—'}, Рег.орган: ${result.noReg || '—'}`);
  console.log(`    Директор: ${result.masruk ? result.masruk[0].name : '—'}, МСП: ${result.msp || '—'}`);
  console.log(`    Учредители: ${result.masuchr ? result.masuchr.length : 0}, ЭДО: ${result.edo ? 'да' : '—'}`);

  return result;
}

// Поиск компании на rusprofile.ru по ИНН — сначала поиск, потом страница
async function fetchFromRusprofile(inn) {
  console.log(`  [rusprofile] Поиск ИНН ${inn}...`);

  // Шаг 1: Поиск — 12-значный ИНН = ИП (type=ip), 10-значный = ЮЛ (type=ul)
  // Для надёжности пробуем оба если первый не нашёл
  const searchType = inn.length === 12 ? 'ip' : 'ul';
  const searchResult = await httpGet(`https://www.rusprofile.ru/search?query=${inn}&type=${searchType}`);
  if (searchResult.status !== 200) throw new Error('rusprofile search failed: ' + searchResult.status);

  // Ищем ВСЕ ссылки на карточки и находим ту, где ИНН совпадает
  const allLinks = searchResult.body.match(/href="(\/id\/\d+)"/g) || [];
  let bestLink = null;

  // Сначала ищем ссылку рядом с точным ИНН
  const innIdx = searchResult.body.indexOf(inn);
  if (innIdx > 0) {
    // Ищем ближайшую ссылку /id/ до или после позиции ИНН (в пределах 2000 символов)
    const vicinity = searchResult.body.substring(Math.max(0, innIdx - 2000), innIdx + 2000);
    const nearLink = vicinity.match(/href="(\/id\/\d+)"/);
    if (nearLink) bestLink = nearLink[1];
  }

  // Фоллбэк — первая ссылка
  if (!bestLink && allLinks.length > 0) {
    const m = allLinks[0].match(/href="(\/id\/\d+)"/);
    if (m) bestLink = m[1];
  }

  if (!bestLink) throw new Error('Компания не найдена на rusprofile.ru');

  // Шаг 2: Загружаем и валидируем карточку
  // Вспомогательная функция: проверяет что карточка соответствует запросу
  const isCardValid = (body, targetInn) => {
    const pageInn = body.match(/clip_inn[^>]*>(\d{10,12})/);
    if (pageInn && pageInn[1] !== targetInn) return false;
    // ЮЛ (10-значный ИНН): карточка не должна быть ИП (ОГРНИП = 15 знаков)
    if (targetInn.length === 10) {
      const pageOgrn = body.match(/ОГРНИП\s+(3\d{14})/);
      if (pageOgrn) {
        console.log(`  [rusprofile] Карточка — это ИП (ОГРНИП), а нужно ЮЛ. Пропускаем.`);
        return false;
      }
    }
    return true;
  };

  // Пробуем bestLink, потом остальные если не подошёл
  const linksToTry = [bestLink, ...allLinks.map(l => { const m = l.match(/href="(\/id\/\d+)"/); return m ? m[1] : null; }).filter(l => l && l !== bestLink)];

  for (const link of linksToTry) {
    const cardUrl = `https://www.rusprofile.ru${link}`;
    console.log(`  [rusprofile] Карточка: ${cardUrl}`);
    const cardResult = await httpGet(cardUrl);
    if (cardResult.status !== 200) continue;

    if (!isCardValid(cardResult.body, inn)) continue;

    const rpResult = parseRusprofileHTML(cardResult.body, inn);
    rpResult._rpUrl = link;
    rpResult._rpBody = cardResult.body;
    return rpResult;
  }

  throw new Error('Компания с ИНН ' + inn + ' не найдена на rusprofile.ru');
}

// Конвертация "101,3 млн руб." в число (глобальная для переиспользования)
function parseCheckoAmount(str) {
  if (!str) return 0;
  const m = str.match(/([\d,.\s]+)\s*(млн|тыс|млрд)?/i);
  if (!m) return 0;
  let num = parseFloat(m[1].replace(/\s/g, '').replace(',', '.'));
  if (m[2]) {
    const mult = m[2].toLowerCase();
    if (mult === 'млрд') num *= 1000000000;
    else if (mult === 'млн') num *= 1000000;
    else if (mult === 'тыс') num *= 1000;
  }
  return Math.round(num);
}

// Парсинг финансовых данных с checko.ru
function parseCheckoHTML(html) {
  const fin = {};

  // Конвертация "101,3 млн руб." / "28,2 тыс. руб." / "565,4 тыс. руб." в число
  function parseAmount(str) {
    if (!str) return 0;
    const m = str.match(/([\d,.\s]+)\s*(млн|тыс|млрд)?/i);
    if (!m) return 0;
    let num = parseFloat(m[1].replace(/\s/g, '').replace(',', '.'));
    if (m[2]) {
      const mult = m[2].toLowerCase();
      if (mult === 'млрд') num *= 1000000000;
      else if (mult === 'млн') num *= 1000000;
      else if (mult === 'тыс') num *= 1000;
    }
    return Math.round(num);
  }

  // Название компании из <h1> или <title>
  const h1Match = html.match(/<h1[^>]*>([^<]+)/);
  if (h1Match) fin.name = decodeHTML(h1Match[1]).trim();
  // Полное наименование
  const fullNameMatch = html.match(/(ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ[^<"]*)/i) ||
                         html.match(/(АКЦИОНЕРНОЕ ОБЩЕСТВО[^<"]*)/i) ||
                         html.match(/(ИНДИВИДУАЛЬНЫЙ ПРЕДПРИНИМАТЕЛЬ[^<"]*)/i);
  if (fullNameMatch) fin.fullName = decodeHTML(fullNameMatch[1]).trim();
  // Адрес: "625046, Тюменская область, г. Тюмень, ул. ..."
  // Ищем все кандидатов с индексом, берём первый похожий на реальный адрес (не SEO-мусор)
  const addrCandidates = html.match(/\d{6},\s*[^<"]{10,200}/g) || [];
  const addrMatch = addrCandidates.find(a =>
    /обл(?:асть)?|край|респ|округ|г[.\s]+\w|ул[.\s]+\w|пр[.\s]+\w|ш[.\s]+\w|пер[.\s]+\w/i.test(a) &&
    !/огрн|реквизиты|контакты|регистрация|связи|скачать|карточка/i.test(a)
  );
  if (addrMatch) fin.address = decodeHTML(addrMatch).replace(/\s*-\s*Директор.*$/, '').replace(/\s*-\s*Реквизиты.*$/, '').trim();

  // Выручка (доход)
  const revMatch = html.match(/[Вв]ыручка[\s\S]{0,200}?([\d,.\s]+\s*(?:млн|тыс|млрд)\s*руб)/i);
  if (revMatch) fin.income = parseAmount(revMatch[1]);

  // Чистая прибыль
  const profitMatch = html.match(/прибыль[\s\S]{0,200}?([\d,.\s]+\s*(?:млн|тыс|млрд)\s*руб)/i);
  if (profitMatch) fin.profit = parseAmount(profitMatch[1]);

  // Уплаченные налоги
  const taxMatch = html.match(/[Уу]плачены?\s+налоги?\s+на\s+сумму\s+([\d,.\s]+\s*(?:млн|тыс|млрд)\s*руб)/i);
  if (taxMatch) fin.taxesPaid = parseAmount(taxMatch[1]);

  // Среднесписочная численность
  const empMatch = html.match(/численность[\s\S]{0,200}?(\d+)\s*человек/i);
  if (empMatch) fin.employeeCount = empMatch[1];

  // Задолженность (недоимка)
  const debtMatch = html.match(/задолженност[\s\S]{0,400}?на\s+сумму\s+<mark>([\d,.\s]+\s*(?:млн|тыс|млрд)?\s*руб)/i);
  if (debtMatch) fin.arrears = parseAmount(debtMatch[1]);

  // Не имеет задолженности
  if (html.match(/не\s+имеет\s+задолженност/i)) fin.arrears = 0;

  // Налоговый режим
  if (html.match(/УСН/i)) fin.taxRegime = 'Упрощенная система налогообложения';
  else if (html.match(/ОСНО|общая система/i)) fin.taxRegime = 'Общая система налогообложения';
  else if (html.match(/ЕСХН/i)) fin.taxRegime = 'ЕСХН';
  else if (html.match(/ПСН/i)) fin.taxRegime = 'Патентная система';

  // КПП из checko
  const kppMatch = html.match(/КПП[\s\S]{0,100}?(\d{9})/);
  if (kppMatch) fin.kpp = kppMatch[1];

  // Дата регистрации из checko
  const regDateCk = html.match(/(\d{2}\.\d{2}\.\d{4})\s*г?\.\s*(?:зарегистрирован|регистрац)/i);
  if (regDateCk) fin.dateReg = regDateCk[1];

  // Руководитель из checko — ищем title="Директор ФИО"
  const dirCk = html.match(/title="(?:Директор|Генеральный директор|Руководитель)\s+([^"]+)"/i) ||
                html.match(/id="management"[\s\S]{0,500}?<a[^>]*>([^<]+)<\/a>/i);
  if (dirCk) fin.director = dirCk[1].trim();

  // Учредитель из checko
  const founderCk = html.match(/Учредител[\s\S]{0,300}?<a[^>]*>([^<]+)<\/a>/i);
  if (founderCk) fin.founder = founderCk[1].trim();

  // МСП из checko
  const mspCk = html.match(/(Микропредприятие|Малое предприятие|Среднее предприятие)/i);
  if (mspCk) fin.msp = mspCk[1];

  // Средняя зарплата
  const salaryMatch = html.match(/зарплат[\s\S]{0,500}?(\d+[\d,.\s]*)\s*(?:тыс|руб)/i);
  if (salaryMatch) {
    const salStr = salaryMatch[1].replace(/\s/g, '').replace(',', '.');
    fin.avgSalary = Math.round(parseFloat(salStr) * (salaryMatch[0].includes('тыс') ? 1000 : 1));
  }

  // ОГРН и дата регистрации: "Регистрационный номер 1097232000293 от 12 января 2009 года"
  const ogrnMatch = html.match(/Регистрационный номер\s+(\d{13,15})\s+от\s+(\d{1,2}\s+\S+\s+\d{4})/i);
  if (ogrnMatch) {
    fin.ogrn = ogrnMatch[1];
    fin.dateRegRaw = ogrnMatch[2]; // "12 января 2009"
    // Конвертируем в dd.mm.yyyy
    // uses global MONTHS constant
    const dp = fin.dateRegRaw.match(/(\d{1,2})\s+(\S+)\s+(\d{4})/);
    if (dp && MONTHS[dp[2]]) {
      fin.dateReg = dp[1].padStart(2, '0') + '.' + MONTHS[dp[2]] + '.' + dp[3];
    }
  }

  // Регистрирующий налоговый орган: "Межрайонная инспекция ..."
  const regAuthMatch = html.match(/Регистрация в ФНС[\s\S]{0,200}?<div class="text-meta">([^<]+)<\/div>/i);
  if (regAuthMatch) fin.regAuthority = regAuthMatch[1].trim();

  // Уставный капитал: "10 000 руб." или "10 тыс. руб."
  const capitalMatch = html.match(/<div class="fw-700">Уставный капитал<\/div>\s*<div>([\d\s]+)\s*руб/i);
  if (capitalMatch) {
    fin.capital = parseInt(capitalMatch[1].replace(/\s/g, ''));
  } else {
    const capitalMatch2 = html.match(/Уставный капитал[\s\S]{0,200}?(\d+[\d,.\s]*)\s*(тыс|млн)?\s*руб/i);
    if (capitalMatch2) fin.capital = parseAmount(capitalMatch2[0].match(/([\d,.\s]+\s*(?:млн|тыс|млрд)?\s*руб)/i)?.[1] || '0');
  }

  // Директор: "Генеральный директор <a href="/person/720313814810">ФИО</a>"
  const dirMatch = html.match(/(?:Генеральный директор|Директор)\s*<a[^>]*href="\/person\/(\d{10,12})"[^>]*>([^<]+)<\/a>/i);
  if (dirMatch) {
    fin.directorInn = dirMatch[1];
    fin.director = dirMatch[2].trim();
  } else {
    // Фоллбэк: title="Директор ФИО"
    const dirTitleMatch = html.match(/title="(?:Директор|Генеральный директор)\s+([^"]+)"/i);
    if (dirTitleMatch) fin.director = dirTitleMatch[1].trim();
  }

  // Учредитель: "Учредитель <a href="/person/720313814810">ФИО</a>"
  const founderMatch = html.match(/Учредитель\s*<a[^>]*href="\/person\/(\d{10,12})"[^>]*>([^<]+)<\/a>/i);
  if (founderMatch) {
    fin.founderInn = founderMatch[1];
    fin.founder = founderMatch[2].trim();
  } else {
    // Фоллбэк через id="owner"
    const founderFallback = html.match(/id="owner"[\s\S]{0,1000}?<a[^>]*href="\/person\/(\d{10,12})"[^>]*>([^<]+)<\/a>/i);
    if (founderFallback) {
      fin.founderInn = founderFallback[1];
      fin.founder = founderFallback[2].trim();
    }
  }

  // Расход = Выручка - Чистая прибыль (если оба известны)
  if (fin.income && fin.profit) {
    fin.expense = fin.income - fin.profit;
  }

  // Налоговый орган (учёт): "ИФНС РОССИИ ПО Г. ТЮМЕНИ №3"
  const nalogMatch = html.match(/href="\/company\/[^"]*"[^>]*>([^<]*ИФНС[^<]*)<\/a>/i) ||
                     html.match(/href="\/company\/[^"]*"[^>]*>([^<]*инспекция[^<]*)<\/a>/i);
  if (nalogMatch) fin.nalogName = nalogMatch[1].trim();

  // ===== АРБИТРАЖНЫЕ ДЕЛА =====
  // Сводка: "5 судебных дел с участием..."
  const arbTotalMatch = html.match(/(\d+)\s+судебн\S+\s+дел/i);
  fin.arbitrTotal = arbTotalMatch ? parseInt(arbTotalMatch[1]) : 0;

  // Роли: истец / ответчик — кол-во и суммы
  // HTML: <div class="mb-2 fw-700">Истец</div>\n<div class="text-huge"><a...>2</a><small>40%</small></div>\n<div class="mt-2">205,4 тыс. руб.
  const plaintiffCountMatch = html.match(/>Истец<\/div>[\s\S]{0,200}?text-huge[^>]*><a[^>]*>(\d+)<\/a>/i);
  const defendantCountMatch = html.match(/>Ответчик<\/div>[\s\S]{0,200}?text-huge[^>]*><a[^>]*>(\d+)<\/a>/i);
  fin.arbitrPlaintiffCount = plaintiffCountMatch ? parseInt(plaintiffCountMatch[1]) : 0;
  fin.arbitrDefendantCount = defendantCountMatch ? parseInt(defendantCountMatch[1]) : 0;

  const plaintiffAmountMatch = html.match(/>Истец<\/div>[\s\S]{0,500}?<div class="mt-2">([\d,.\s]+\s*(?:млн|тыс|млрд)?\s*руб)/i);
  const defendantAmountMatch = html.match(/>Ответчик<\/div>[\s\S]{0,500}?<div class="mt-2">([\d,.\s]+\s*(?:млн|тыс|млрд)?\s*руб)/i);
  fin.arbitrPlaintiffAmount = plaintiffAmountMatch ? parseAmount(plaintiffAmountMatch[1]) : 0;
  fin.arbitrDefendantAmount = defendantAmountMatch ? parseAmount(defendantAmountMatch[1]) : 0;

  // Последнее дело
  const lastCaseMatch = html.match(/Последнее дело[\s\S]{0,500}?href="(https:\/\/kad\.arbitr\.ru\/Card\/[^"]+)"[^>]*>([^<]+)<\/a>\s*от\s+([^<]+)</i);
  if (lastCaseMatch) {
    fin.arbitrLastCase = {
      url: lastCaseMatch[1],
      number: lastCaseMatch[2].replace(/&thinsp;/g, ' ').trim(),
      date: lastCaseMatch[3].replace(/года?/, '').trim()
    };
    // Тип спора
    const typeMatch = html.match(/Последнее дело[\s\S]{0,600}?<\/a>[^<]*<\/div>\s*<div>([^<]+)<\/div>/i);
    if (typeMatch) fin.arbitrLastCase.type = typeMatch[1].trim();
  }

  // Все дела — парсим таблицу дел
  fin.arbitrCases = [];
  const caseRegex = /href="(https:\/\/kad\.arbitr\.ru\/Card\/[^"]+)"[^>]*>([^<]+)<\/a>\s*от\s+([^<]+)<\/div>\s*<div>([^<]+)<\/div>\s*<div>([^<]*)<\/div>[\s\S]*?Истец[\s\S]*?<\/a>\s*<\/div>[\s\S]*?Ответчик/gi;
  // Более простой парсинг — номер, дата, категория
  const simpleCaseRegex = /href="(https:\/\/kad\.arbitr\.ru\/Card\/[^"]+)"[^>]*>([^<]+)<\/a>\s*от\s+([^<]+?)<\/div>\s*<div>([^<]+)<\/div>/gi;
  let caseMatch;
  while ((caseMatch = simpleCaseRegex.exec(html)) !== null && fin.arbitrCases.length < 20) {
    const caseNum = caseMatch[2].replace(/&thinsp;/g, ' ').trim();
    // Не дублируем
    if (!fin.arbitrCases.find(c => c.number === caseNum)) {
      fin.arbitrCases.push({
        url: caseMatch[1],
        number: caseNum,
        date: caseMatch[3].replace(/года?/, '').trim(),
        category: caseMatch[4].trim()
      });
    }
  }

  // Роль компании в каждом деле — ищем по контексту
  // (В блоке каждого дела ищем Истец/Ответчик и проверяем есть ли ОГРН компании)
  if (fin.ogrn && fin.arbitrCases.length > 0) {
    const blocks = html.split(/href="https:\/\/kad\.arbitr\.ru\/Card\//);
    for (let i = 1; i < blocks.length && i <= fin.arbitrCases.length; i++) {
      const block = blocks[i].substring(0, 2000);
      // Проверяем: после "Истец" идёт ссылка с нашим ОГРН?
      const plaintiffSection = block.match(/Истец[\s\S]{0,300}/i);
      const defendantSection = block.match(/Ответчик[\s\S]{0,300}/i);
      if (plaintiffSection && plaintiffSection[0].includes(fin.ogrn)) {
        fin.arbitrCases[i-1].role = 'Истец';
      } else if (defendantSection && defendantSection[0].includes(fin.ogrn)) {
        fin.arbitrCases[i-1].role = 'Ответчик';
      } else {
        fin.arbitrCases[i-1].role = 'Третье лицо';
      }
      // Сумма
      const amountMatch = block.match(/Сумма исковых требований[\s\S]{0,100}?([\d,.\s]+\s*(?:млн|тыс|млрд)?\s*руб)/i);
      if (amountMatch) fin.arbitrCases[i-1].amount = parseAmount(amountMatch[1]);
    }
  }

  // ===== ИСПОЛНИТЕЛЬНЫЕ ПРОИЗВОДСТВА =====
  const fsspNoDebt = html.match(/Нет сведений об открытых[\s\S]{0,100}?исполнительных производств/i) ||
                     html.match(/Нет долгов по исполнительным производствам/i);
  if (fsspNoDebt) {
    fin.fsspTotal = 0;
    fin.fsspStatus = 'clean';
    fin.fsspProcs = [];
  } else {
    // Есть ИП: "N исполнительных производств на сумму X руб."
    const fsspTotalMatch = html.match(/(\d+)\s+исполнительн\S+\s+производств/i);
    fin.fsspTotal = fsspTotalMatch ? parseInt(fsspTotalMatch[1]) : 0;
    const fsspAmountMatch = html.match(/исполнительн\S+\s+производств[\s\S]{0,200}?на сумму\s+([\d,.\s]+\s*(?:млн|тыс|млрд)?\s*руб)/i);
    fin.fsspAmount = fsspAmountMatch ? parseAmount(fsspAmountMatch[1]) : 0;
    fin.fsspStatus = fin.fsspTotal > 0 ? 'has_debts' : 'clean';
    fin.fsspProcs = [];
  }

  console.log(`  [checko.ru] Выручка: ${fin.income || '—'}, Налоги: ${fin.taxesPaid || '—'}, Числ: ${fin.employeeCount || '—'}`);
  console.log(`    Недоимка: ${fin.arrears !== undefined ? fin.arrears : '—'}, Режим: ${fin.taxRegime || '—'}, ОГРН: ${fin.ogrn || '—'}, dateReg: ${fin.dateReg || '—'}, директор: ${fin.director || '—'}`);
  console.log(`    Арбитраж: ${fin.arbitrTotal} дел (истец: ${fin.arbitrPlaintiffCount}, ответчик: ${fin.arbitrDefendantCount}), ФССП: ${fin.fsspStatus}`);

  return fin;
}

// Загрузка финансовых данных с checko.ru по ОГРН
async function fetchFromChecko(inn, ogrn, name) {
  if (!ogrn) throw new Error('ОГРН не указан');

  // ИП имеет ОГРНИП 15 знаков и URL /entrepreneur/...
  const isIP = String(ogrn).length === 15;
  const baseSeg = isIP ? 'entrepreneur' : 'company';

  // Для ИП checko требует URL вида /entrepreneur/<slug>-<огрнип>; находим slug через поиск
  let urlPath = `/${baseSeg}/${ogrn}`;
  if (isIP) {
    try {
      const sr = await httpGet(`https://checko.ru/search?query=${inn}`);
      if (sr.status === 200) {
        const m = sr.body.match(new RegExp(`/entrepreneur/([a-z0-9-]+${ogrn})`, 'i'));
        if (m) urlPath = '/entrepreneur/' + m[1];
      }
    } catch(e) {}
  }

  console.log(`  [checko] Запрос: ${urlPath}`);
  let result = await httpGet(`https://checko.ru${urlPath}`);

  // Попытка 2: имя + ОГРН (старый формат) — для ЮЛ когда не нашлось по голому ОГРН
  if (result.status !== 200 && name && !isIP) {
    const nameSlug = (name || '').toLowerCase()
      .replace(/^(ооо|оао|пао|ао|зао)\s*"?/i, '')
      .replace(/"$/,'')
      .replace(/[^a-zа-яё0-9]/gi, '-')
      .replace(/-+/g, '-').replace(/^-|-$/g, '');
    const tr = {'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'e','ж':'zh','з':'z','и':'i',
      'й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t',
      'у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','ъ':'','ы':'y',
      'ь':'','э':'e','ю':'yu','я':'ya'};
    const slug = nameSlug.split('').map(c => c in tr ? tr[c] : c).join('').replace(/-+/g, '-').replace(/^-|-$/g, '') + '-' + ogrn;
    console.log(`  [checko] Попытка 2: /company/${slug}`);
    result = await httpGet(`https://checko.ru/company/${slug}`);
  }

  if (result.status !== 200) throw new Error('checko.ru: status ' + result.status);
  const fin = parseCheckoHTML(result.body);

  // Дозагрузка детальных арбитражных дел
  if (fin.arbitrTotal > 0) {
    try {
      console.log(`  [checko] Загрузка арбитражных дел: ${urlPath}/legal-cases/data`);
      const arbResult = await httpGet(`https://checko.ru${urlPath}/legal-cases/data`);
      if (arbResult.status === 200) {
        const cases = [];
        // Парсим каждое дело: номер, дата, категория, стороны, сумма
        const caseBlocks = arbResult.body.split(/<td class="count">/);
        for (let i = 1; i < caseBlocks.length && cases.length < 30; i++) {
          const block = caseBlocks[i];
          const numMatch = block.match(/href="(https:\/\/kad\.arbitr\.ru\/Card\/[^"]+)"[^>]*>([^<]+)<\/a>\s*от\s+([^<]+)/i);
          if (!numMatch) continue;
          const c = {
            url: numMatch[1],
            number: numMatch[2].replace(/&thinsp;/g, ' ').trim(),
            date: numMatch[3].replace(/года?/g, '').trim()
          };
          // Категория
          const catMatch = block.match(/<\/a>[^<]*<\/div>\s*<div>([^<]+)<\/div>\s*<div>([^<]*)<\/div>/i);
          if (catMatch) {
            c.category = catMatch[1].trim();
            c.court = catMatch[2].trim();
          }
          // Роль — ищем нашу компанию (по ogrn) в блоке Истец или Ответчик
          const plaintiffBlock = block.match(/Истец[\s\S]{0,500}?(?=Ответчик)/i);
          const defendantBlock = block.match(/Ответчик[\s\S]{0,500}/i);
          if (plaintiffBlock && plaintiffBlock[0].includes(ogrn)) {
            c.role = 'Истец';
          } else if (defendantBlock && defendantBlock[0].includes(ogrn)) {
            c.role = 'Ответчик';
          } else {
            c.role = 'Третье лицо';
          }
          // Сумма
          const amountMatch = block.match(/Сумма исковых требований[\s\S]{0,200}?([\d,.\s]+\s*(?:млн|тыс|млрд)?\s*руб)/i);
          if (amountMatch) {
            c.amount = parseCheckoAmount(amountMatch[1]);
          }
          cases.push(c);
        }
        if (cases.length > 0) {
          fin.arbitrCases = cases;
          console.log(`  [checko] Загружено ${cases.length} арбитражных дел`);
        }
      }
    } catch(e) {
      console.log(`  [checko] Ошибка загрузки арбитражных дел: ${e.message}`);
    }
  }

  // Дозагрузка детализации уплаченных налогов и сборов
  try {
    console.log(`  [checko] Загрузка налогов: /company/${ogrn}/taxes`);
    const taxResult = await httpGet(`https://checko.ru/company/${ogrn}/taxes`);
    if (taxResult.status === 200) {
      const taxpayDetails = [];
      // Парсим таблицу: <tr><td>Название налога</td><td>Сумма руб.</td></tr>
      const taxRows = taxResult.body.match(/<tr>\s*<td>([^<]+)<\/td>\s*<td[^>]*>([\d\s]+)\s*руб\.<\/td>\s*<\/tr>/gi);
      if (taxRows) {
        taxRows.forEach(row => {
          const m = row.match(/<td>([^<]+)<\/td>\s*<td[^>]*>([\d\s]+)\s*руб\./i);
          if (m) {
            const name = m[1].trim();
            const sum = parseInt(m[2].replace(/\s/g, ''));
            if (name !== 'Итого' && sum > 0) {
              taxpayDetails.push({ kbkname: name, taxsum: sum, year: '2024' });
            }
          }
        });
      }
      if (taxpayDetails.length > 0) {
        fin.taxpayDetails = taxpayDetails;
        // Пересчитываем общую сумму из детализации
        const totalFromDetails = taxpayDetails.reduce((s, t) => s + t.taxsum, 0);
        if (totalFromDetails > 0) fin.taxesPaid = totalFromDetails;
        console.log(`  [checko] Налоги: ${taxpayDetails.length} видов, итого ${totalFromDetails} руб.`);
      }

      // Страховые взносы — отдельно
      const insurMatch = taxResult.body.match(/>Страховые взносы<\/div>[\s\S]{0,300}?text-huge[^>]*>[^<]*?([\d,.\s]+)\s*<span>([^<]*руб)/i);
      if (insurMatch) {
        fin.insuranceAmount = parseCheckoAmount(insurMatch[1] + ' ' + insurMatch[2]);
        console.log(`  [checko] Страховые взносы: ${fin.insuranceAmount} руб.`);
      }
    }
  } catch(e) {
    console.log(`  [checko] Ошибка загрузки налогов: ${e.message}`);
  }

  return fin;
}

// === bo.nalog.ru — официальная бухгалтерская отчётность ФНС (без ключей) ===
async function fetchFromBoNalog(inn) {
  try {
    const searchRes = await httpGet(`https://bo.nalog.ru/nbo/organizations/?query=${inn}&page=0`);
    if (searchRes.status !== 200 || !searchRes.body) return null;
    let orgList;
    try { orgList = JSON.parse(searchRes.body); } catch(e) { return null; }
    const orgs = (orgList && orgList.content) || (Array.isArray(orgList) ? orgList : []);
    const org = orgs.find(o => o && (o.inn === inn || String(o.inn) === inn));
    if (!org || !org.id) { console.log('  [bo.nalog] не найдено'); return null; }
    const out = { source: 'bo.nalog.ru', boOrgId: org.id };
    if (org.fullName) out.nameFull = org.fullName;
    if (org.shortName) out.name = org.shortName;
    if (org.ogrn) out.ogrn = String(org.ogrn);
    if (org.okopf) out.okopf = org.okopf;
    if (org.okvedName) out.okved_name = org.okvedName;
    if (org.okved) out.okved = org.okved;

    const bfoListRes = await httpGet(`https://bo.nalog.ru/nbo/organizations/${org.id}/bfo/`);
    if (bfoListRes.status === 200 && bfoListRes.body) {
      let bfoList;
      try { bfoList = JSON.parse(bfoListRes.body); } catch(e) { bfoList = null; }
      if (Array.isArray(bfoList) && bfoList.length > 0) {
        const latest = bfoList.sort((a, b) => (b.period || 0) - (a.period || 0))[0];
        out.bfoYear = latest.period;
        if (latest.id) {
          const bfoRes = await httpGet(`https://bo.nalog.ru/nbo/bfo/${latest.id}`);
          if (bfoRes.status === 200 && bfoRes.body) {
            try {
              const bfo = JSON.parse(bfoRes.body);
              const c = bfo && bfo.correction;
              if (c) {
                if (c.financialResult2110 != null) out.income = c.financialResult2110;
                if (c.financialResult2120 != null) out.expense = c.financialResult2120;
                if (c.financialResult2400 != null) out.profit = c.financialResult2400;
                if (c.financialResult2410 != null) out.taxProfit = c.financialResult2410;
                if (c.balance1600 != null) out.balanceTotal = c.balance1600;
              }
              console.log(`  [bo.nalog] ${out.bfoYear || '?'}г выручка: ${out.income || '—'} прибыль: ${out.profit || '—'}`);
            } catch(e) { console.log('  [bo.nalog] bfo parse error:', e.message); }
          }
        }
      }
    }
    return out;
  } catch(e) {
    console.log(`  [bo.nalog] error: ${e.message}`);
    return null;
  }
}

// === DuckDuckGo lite поиск — для обогащения контекста локальной модели ===
async function searchDuckDuckGo(query, maxResults = 5) {
  try {
    const encoded = encodeURIComponent(query);
    // lite.duckduckgo.com — простой HTML без JS, проще парсить и меньше блокировок
    const result = await new Promise((resolve, reject) => {
      const options = {
        hostname: 'lite.duckduckgo.com',
        port: 443,
        path: '/lite/?q=' + encoded + '&kl=ru-ru',
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.7',
          'Accept-Encoding': 'identity',
          'Connection': 'keep-alive'
        }
      };
      const req = https.request(options, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', c => body += c);
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', reject);
      req.setTimeout(10000, () => { req.destroy(); reject(new Error('DDG timeout')); });
      req.end();
    });

    if (result.status !== 200) {
      console.log(`  [DDG] HTTP ${result.status} for "${query}"`);
      return [];
    }

    const items = [];
    // lite DDG: ссылки в <a class="result-link"> и сниппеты в <td class="result-snippet">
    const linkRe    = /<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    const snippetRe = /<td[^>]+class="result-snippet"[^>]*>([\s\S]*?)<\/td>/gi;

    const links = []; let m;
    while ((m = linkRe.exec(result.body)) !== null) {
      links.push({ url: m[1], title: decodeHTML(m[2].replace(/<[^>]+>/g, '')).trim() });
    }
    const snippets = [];
    while ((m = snippetRe.exec(result.body)) !== null) {
      snippets.push(decodeHTML(m[1].replace(/<[^>]+>/g, '')).trim());
    }

    for (let i = 0; i < Math.min(links.length, maxResults); i++) {
      if (links[i].title) {
        items.push({ title: links[i].title, url: links[i].url, snippet: snippets[i] || '' });
      }
    }
    console.log(`  [DDG] "${query.substring(0, 40)}..." → ${items.length} результатов`);
    return items;
  } catch(e) {
    console.log(`  [DDG] error: ${e.message}`);
    return [];
  }
}

// === zakupki.gov.ru — тендеры и госконтракты по ИНН ===
async function fetchFromZakupki(inn) {
  try {
    const searchRes = await httpGet(`https://zakupki.gov.ru/epz/contract/search/results.html?searchString=${inn}&morphology=on&pageNumber=1&sortDirection=false&recordsPerPage=_10&sortBy=UPDATE_DATE`);
    if (searchRes.status !== 200) return null;
    const html = searchRes.body;
    const out = { source: 'zakupki.gov.ru', contracts: [], total: 0 };

    // Общее кол-во контрактов
    const totalMatch = html.match(/Найдено\s+([\d\s]+)\s+контракт/i) || html.match(/(\d+)\s+результат/i);
    if (totalMatch) out.total = parseInt(totalMatch[1].replace(/\s/g, ''));

    // Парсим карточки контрактов
    const cardBlocks = html.split('registry-entry__header-mid__number');
    for (let i = 1; i < cardBlocks.length && out.contracts.length < 5; i++) {
      const block = cardBlocks[i];
      const numMatch   = block.match(/href="([^"]*contract[^"]*)"[^>]*>([\d\-\/]+)</i);
      const sumMatch   = block.match(/([\d\s]+[,.]\d+)\s*руб/i);
      const dateMatch  = block.match(/(\d{2}\.\d{2}\.\d{4})/);
      const custMatch  = block.match(/Заказчик[^:]*:\s*<[^>]*>([^<]+)</i) || block.match(/>([^<]{5,80}(?:ООО|АО|МУП|ФГУ|ФГУП)[^<]{3,60})</i);
      if (numMatch || sumMatch) {
        out.contracts.push({
          number:   numMatch   ? numMatch[2].trim()                                     : '',
          sum:      sumMatch   ? parseInt(sumMatch[1].replace(/[\s,]/g,''))              : 0,
          date:     dateMatch  ? dateMatch[1]                                            : '',
          customer: custMatch  ? decodeHTML(custMatch[1]).trim().substring(0, 80)       : ''
        });
      }
    }

    // Сумма всех найденных контрактов
    out.totalSum = out.contracts.reduce((s, c) => s + (c.sum || 0), 0);
    console.log(`  [zakupki] ${out.total} контрактов, найдено в HTML: ${out.contracts.length}, сумма: ${out.totalSum}`);
    return out;
  } catch(e) {
    console.log(`  [zakupki] error: ${e.message}`);
    return null;
  }
}

// === zachestnyibiznes.ru — дополнительные реквизиты ===
async function fetchFromZachestny(inn) {
  try {
    const res = await httpGet(`https://zachestnyibiznes.ru/company/ul/${inn}`);
    if (res.status !== 200) return null;
    const html = res.body;
    const out = {};
    const strip = s => s ? s.replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim() : '';
    const dateMatch = html.match(/Дата регистрации[\s\S]{0,200}?(\d{2}\.\d{2}\.\d{4})/i);
    if (dateMatch) out.dateReg = dateMatch[1];
    const addrMatch = html.match(/Юридический адрес[\s\S]{0,300}?<[^>]+>([^<]{10,200})<\/[^>]+>/i);
    if (addrMatch) out.adress = strip(addrMatch[1]);
    const staffMatch = html.match(/Среднесписочная численность[\s\S]{0,100}?(\d+)\s*чел/i);
    if (staffMatch) out.employees = parseInt(staffMatch[1]);
    const okvedMatch = html.match(/(\d{2}\.\d{1,2}(?:\.\d{1,2})?)\s*[-–]\s*([^<\n]{5,120})/);
    if (okvedMatch) { out.okved = okvedMatch[1]; out.okved_name = okvedMatch[2].trim(); }
    const statusMatch = html.match(/(Действующая|Действующий|Ликвидирована|Ликвидирован)/i);
    if (statusMatch) out.statusORGDesc = statusMatch[1];
    console.log(`  [zachestny] dateReg: ${out.dateReg||'—'}, адрес: ${out.adress ? out.adress.substring(0,40) : '—'}`);
    return out;
  } catch(e) {
    console.log(`  [zachestny] error: ${e.message}`);
    return null;
  }
}

// === list-org.com — простой парсинг реквизитов из HTML (без ключей) ===
async function fetchFromListOrg(inn) {
  try {
    const searchRes = await httpGet(`https://www.list-org.com/search?val=${inn}&type=inn`);
    if (searchRes.status !== 200 || !searchRes.body) return null;
    const linkMatch = searchRes.body.match(/(?:href=")?(\/company\/\d+)/);
    if (!linkMatch) { console.log('  [list-org] не найдено'); return null; }
    const profileRes = await httpGet(`https://www.list-org.com${linkMatch[1]}`);
    if (profileRes.status !== 200) return null;
    const html = profileRes.body;
    const stripTags = s => s ? s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() : '';
    const out = { source: 'list-org.com' };
    const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (titleMatch) {
      out.name = stripTags(titleMatch[1]).replace(/^Организация\s+/i, '').replace(/^Индивидуальный предприниматель\s+/i, 'ИП ').trim();
    }
    const ogrnMatch = html.match(/ОГРН[\s\S]{0,40}?(\d{13,15})/);
    if (ogrnMatch) out.ogrn = ogrnMatch[1];
    const innMatch = html.match(/ИНН[\s\S]{0,40}?(\d{10,12})/);
    if (innMatch) out.inn = innMatch[1];
    const kppMatch = html.match(/КПП[\s\S]{0,40}?(\d{9})/);
    if (kppMatch) out.kpp = kppMatch[1];
    const regMatch = html.match(/Дата (регистрации|присвоения ОГРН)[\s\S]{0,80}?(\d{2}\.\d{2}\.\d{4})/);
    if (regMatch) out.dateReg = regMatch[2];
    const addrMatch = html.match(/Адрес[\s\S]{0,80}?<td[^>]*>([\s\S]*?)<\/td>/i);
    if (addrMatch) out.adress = stripTags(addrMatch[1]);
    const okvedMatch = html.match(/(\d{2}\.\d{1,2}(?:\.\d{1,2})?)\s*[-–—]\s*([^<\n]{5,200})/);
    if (okvedMatch) { out.okved = okvedMatch[1]; out.okved_name = okvedMatch[2].trim(); }
    const dirMatch = html.match(/(Руководитель|Генеральный директор|Директор|ИП)[\s\S]{0,200}?<a[^>]*href="\/person\/([^"]+)"[^>]*>([^<]+)<\/a>/i);
    if (dirMatch) { out.masruk = [{ name: dirMatch[3].trim(), inn: '', position: dirMatch[1] }]; }
    const capMatch = html.match(/Уставн[ыо][^<]*капитал[\s\S]{0,100}?([\d\s,.]+)\s*(?:руб|₽)/i);
    if (capMatch) out.capital = capMatch[1].replace(/\s/g, '').replace(',', '.');
    console.log(`  [list-org] ${out.name || '?'} ОГРН: ${out.ogrn || '—'} ОКВЭД: ${out.okved || '—'}`);
    return out;
  } catch(e) {
    console.log(`  [list-org] error: ${e.message}`);
    return null;
  }
}

// === egrul.nalog.ru — поиск (авторитетный источник ФНС) ===
async function _egrulSearch(inn) {
  const data = `vyp3CaptchaToken=&page=&query=${inn}&region=&PreventChromeAutocomplete=`;
  const searchToken = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'egrul.nalog.ru', port: 443, path: '/', method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(data),
        'User-Agent': 'Mozilla/5.0',
        'Accept': 'application/json'
      }
    }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => { try { resolve(JSON.parse(body).t); } catch(e) { reject(new Error('search-token parse: ' + e.message)); } });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('search-token timeout')); });
    req.write(data); req.end();
  });
  if (!searchToken) return { rows: [] };
  const searchRes = await httpGet(`https://egrul.nalog.ru/search-result/${searchToken}`);
  if (searchRes.status !== 200 || !searchRes.body) return { rows: [] };
  return JSON.parse(searchRes.body);
}

async function fetchFromEgrul(inn) {
  try {
    const sr = await _egrulSearch(inn);
    const rows = (sr && sr.rows) || [];
    const row = rows.find(r => r.i === inn) || rows[0];
    if (!row) { console.log('  [egrul] не найдено'); return null; }
    const out = { source: 'egrul.nalog.ru' };
    if (row.n) out.name = row.n;
    if (row.o) out.ogrn = String(row.o);
    if (row.r) out.dateReg = row.r;
    if (row.k) out.entityType = row.k;   // 'fl' = ИП, 'ul' = ЮЛ
    if (row.a) out.adress = row.a;
    if (row.i) out.inn = row.i;
    if (row.c) out.statusORGDesc = row.c;
    if (row.e) out.dateLiquidation = row.e;
    if (row.t) out._egrulToken = row.t;  // токен для скачивания PDF выписки
    console.log(`  [egrul] ${out.name || '?'} (${out.entityType === 'fl' ? 'ИП' : 'ЮЛ'}) ОГРН: ${out.ogrn || '—'}`);
    return out;
  } catch(e) {
    console.log(`  [egrul] error: ${e.message}`);
    return null;
  }
}

// === egrul.nalog.ru — скачать PDF выписку ===
async function fetchEgrulPdf(inn) {
  const sr = await _egrulSearch(inn);
  const rows = (sr && sr.rows) || [];
  const row = rows.find(r => r.i === inn) || rows[0];
  if (!row || !row.t) throw new Error('Запись по ИНН не найдена в ЕГРЮЛ/ЕГРИП');
  await httpGet(`https://egrul.nalog.ru/vyp-request/${row.t}`);
  let ready = false;
  for (let i = 0; i < 15; i++) {
    await new Promise(r => setTimeout(r, 1500));
    try {
      const stRes = await httpGet(`https://egrul.nalog.ru/vyp-status/${row.t}`);
      const st = JSON.parse(stRes.body);
      if (Array.isArray(st) ? st.some(s => s.status === 'ready') : st.status === 'ready') { ready = true; break; }
    } catch(e) {}
  }
  if (!ready) throw new Error('Выписка не сформирована (таймаут)');
  return new Promise((resolve, reject) => {
    const chunks = [];
    const req = https.get(`https://egrul.nalog.ru/vyp-download/${row.t}`, res => {
      if (res.statusCode !== 200) { reject(new Error('download HTTP ' + res.statusCode)); return; }
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => { req.destroy(); reject(new Error('download timeout')); });
  });
}

// Полный сбор данных о компании: pb.nalog.ru → rusprofile.ru → egrul.nalog.ru → list-org.com → checko.ru
async function fetchFullCompanyData(inn) {
  const isIP = inn.length === 12;
  let rpData = null;

  // Попытка 1: pb.nalog.ru (базовые реквизиты)
  try {
    const searchBody = { query: inn, region: '', pageSize: '10', page: '1' };
    await pbPost('/search-proc.json', searchBody);
    await new Promise(r => setTimeout(r, 1000));

    const searchEndpoint = isIP ? '/ip-search-result.json' : '/company-search-result.json';
    const searchResult = await pbPost(searchEndpoint, searchBody);

    if (searchResult && searchResult.rows && searchResult.rows.length > 0) {
      let company = searchResult.rows.find(r => r.inn === inn) || searchResult.rows[0];
      const result = { inn, success: true, source: 'pb.nalog.ru' };
      Object.assign(result, company);

      if (!isIP && company.id) {
        try {
          const detail = await pbPost('/company-detail.json', { id: company.id });
          if (detail) Object.assign(result, detail);
        } catch(e) { console.log('  detail error:', e.message); }
      }

      console.log(`  [pb.nalog.ru] ${result.name || result.nameFull || inn}`);
      rpData = result;
      // НЕ возвращаем сразу — продолжаем дозагрузку финансов из checko/rusprofile
    }
  } catch(e) {
    console.log(`  pb.nalog.ru недоступен: ${e.message}`);
  }

  // Попытка 2: rusprofile.ru (реквизиты, директор, учредители) — если pb.nalog.ru не дал, нет директора или нет названия
  if (!rpData || !rpData.masruk || rpData.masruk.length === 0 || !rpData.name) {
    try {
      const rpTimeout = new Promise((_, reject) => setTimeout(() => reject(new Error('rusprofile timeout 12s')), 12000));
      const rpResult = await Promise.race([fetchFromRusprofile(inn), rpTimeout]);
      if (rpResult && (rpResult.ogrn || rpResult.name)) {
        // Проверяем что ИНН совпадает (rusprofile может найти другую компанию)
        if (rpResult.inn && rpResult.inn !== inn) {
          console.log(`  [rusprofile] ВНИМАНИЕ: ИНН не совпадает (${rpResult.inn} != ${inn}), данные rusprofile не используются`);
        } else if (rpData) {
          // Дополняем pb.nalog.ru данные из rusprofile (только пустые поля)
          rpResult.success = true;
          const fieldsToMerge = ['name','name_short','adress','okved','okved_name','ogrn','kpp','dateReg','dateRegNO','nalogName','noReg','capital','msp','mspDate','masruk','masuchr','formationMethod','statusORG','statusORGDesc'];
          fieldsToMerge.forEach(f => {
            if (rpResult[f] && (!rpData[f] || rpData[f] === '' || (Array.isArray(rpData[f]) && rpData[f].length === 0))) {
              rpData[f] = rpResult[f];
              console.log(`  [rusprofile→pb] Дополнено: ${f}`);
            }
          });
          // Сохраняем для поиска персоны
          if (rpResult._rpUrl) rpData._rpUrl = rpResult._rpUrl;
          if (rpResult._rpBody) rpData._rpBody = rpResult._rpBody;
        } else {
          rpResult.success = true;
          rpData = rpResult;
        }
      }
    } catch(e) {
      console.log(`  rusprofile.ru error: ${e.message}`);
    }
  }

  // Попытка 2.4: egrul.nalog.ru — официальный ФНС источник (самый надёжный для ИП)
  if (!rpData || !rpData.ogrn || !rpData.name) {
    const eg = await fetchFromEgrul(inn);
    if (eg && (eg.ogrn || eg.name)) {
      if (!rpData) rpData = { inn, success: true, source: 'egrul.nalog.ru' };
      const fields = ['name','ogrn','dateReg','adress','statusORGDesc','dateLiquidation'];
      fields.forEach(f => {
        if (eg[f] && (rpData[f] === undefined || rpData[f] === '')) {
          rpData[f] = eg[f];
          console.log(`  [egrul→merge] ${f}`);
        }
      });
      if (eg.entityType === 'fl') {
        if (!rpData.formationMethod) rpData.formationMethod = 'Индивидуальный предприниматель';
        if (!rpData.statusORGDesc) rpData.statusORGDesc = eg.dateLiquidation ? 'Прекратил деятельность' : 'Действующий ИП';
        // Нормализуем ФИО: "ИВАНОВ ИВАН ИВАНОВИЧ" → "Иванов Иван Иванович"
        const fioParts = String(eg.name || '').toLowerCase().split(/\s+/).filter(Boolean);
        const niceName = fioParts.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        if (niceName && !rpData.name_short) {
          const fam = fioParts[0] ? fioParts[0].charAt(0).toUpperCase() + fioParts[0].slice(1) : '';
          const initials = fioParts.slice(1).map(w => w.charAt(0).toUpperCase() + '.').join(' ');
          rpData.name_short = ('ИП ' + fam + (initials ? ' ' + initials : '')).trim();
        }
        if (niceName) {
          rpData.nameFull = 'Индивидуальный предприниматель ' + niceName;
          rpData.name = rpData.nameFull;
        }
        if ((!rpData.masruk || rpData.masruk.length === 0) && niceName) {
          rpData.masruk = [{ name: niceName, inn, position: 'Индивидуальный предприниматель' }];
          console.log(`  [egrul→merge] masruk (ИП-сам)`);
        }
        rpData.masuchr = [];
        rpData.capital = '';
      }
      if (!String(rpData.source || '').includes('egrul')) {
        rpData.source = (rpData.source ? rpData.source + ' + ' : '') + 'egrul.nalog.ru';
      }
    }
  }

  // Попытка 2.5: list-org.com — простой HTML-парсинг без ключей
  if (!rpData || !rpData.ogrn || !rpData.name) {
    const lo = await fetchFromListOrg(inn);
    if (lo && (lo.ogrn || lo.name)) {
      if (!rpData) rpData = { inn, success: true, source: 'list-org.com' };
      const fields = ['name','ogrn','kpp','dateReg','adress','okved','okved_name','capital','masruk'];
      fields.forEach(f => {
        if (lo[f] && (rpData[f] === undefined || rpData[f] === '' || (Array.isArray(rpData[f]) && rpData[f].length === 0))) {
          rpData[f] = lo[f];
          console.log(`  [list-org→merge] ${f}`);
        }
      });
      if (!String(rpData.source || '').includes('list-org')) {
        rpData.source = (rpData.source ? rpData.source + ' + ' : '') + 'list-org.com';
      }
    }
  }

  // Попытка 2.6: bo.nalog.ru — официальная бухотчётность ФНС (только для ЮЛ)
  // Самый надёжный источник финансовых данных — отчётность напрямую из ФНС
  if (!isIP && rpData && !rpData.income) {
    const bo = await fetchFromBoNalog(inn);
    if (bo) {
      if (bo.income != null) rpData.income = bo.income;
      if (bo.expense != null) rpData.expense = bo.expense;
      if (bo.profit != null) rpData.profit = bo.profit;
      if (bo.taxProfit != null) rpData.taxProfit = bo.taxProfit;
      if (bo.balanceTotal != null) rpData.balanceTotal = bo.balanceTotal;
      if (bo.bfoYear) rpData.bfoYear = bo.bfoYear;
      if (bo.ogrn && !rpData.ogrn) rpData.ogrn = bo.ogrn;
      if (bo.name && !rpData.name) rpData.name = bo.name;
      if (bo.okved && !rpData.okved) rpData.okved = bo.okved;
      if (bo.okved_name && !rpData.okved_name) rpData.okved_name = bo.okved_name;
      if (!String(rpData.source || '').includes('bo.nalog')) {
        rpData.source = (rpData.source ? rpData.source + ' + ' : '') + 'bo.nalog.ru';
      }
    }
  }

  // Если всё равно ничего — создаём минимальный объект для попытки через checko
  if (!rpData) {
    console.log(`  [fallback] Все источники пусты, попробуем checko.ru по ИНН`);
    rpData = { inn, success: true, source: 'checko.ru-only' };
  }

  // Попытка 3: checko.ru (финансовые данные + реквизиты если другие источники не дали)
  // Сначала ищем ОГРН через checko поиск если нет
  if (rpData && !rpData.ogrn) {
    try {
      const searchUrl = `https://checko.ru/search?query=${inn}`;
      const searchRes = await httpGet(searchUrl);
      if (searchRes.status === 200) {
        // ЮЛ: /company/<13-знач>  ИП: /entrepreneur/<slug>-<15-знач>
        const ogrnMatch =
          searchRes.body.match(/\/(?:company|ip|entrepreneur)\/[a-z0-9-]*?(\d{15})\b/) ||
          searchRes.body.match(/\/(?:company|ip|entrepreneur)\/(\d{13})\b/);
        if (ogrnMatch) {
          rpData.ogrn = ogrnMatch[1];
          console.log(`  [checko] ${ogrnMatch[1].length === 15 ? 'ОГРНИП' : 'ОГРН'} найден через поиск: ${rpData.ogrn}`);
        }
      }
    } catch(e) { console.log('  [detail parse error]', e.message); }
  }

  if (rpData && rpData.ogrn) {
    try {
      const finData = await fetchFromChecko(inn, rpData.ogrn, rpData.name);
      if (finData) {
        // Добавляем финансовые данные
        if (finData.income) rpData.income = finData.income;
        if (finData.expense) rpData.expense = finData.expense;
        if (finData.taxesPaid) {
          rpData.taxpay = [{ taxsum: finData.taxesPaid, year: 2024 }];
        }
        // Детализация уплаченных налогов по видам
        if (finData.taxpayDetails && finData.taxpayDetails.length > 0) {
          rpData.taxpayDetails = finData.taxpayDetails;
        }
        if (finData.employeeCount) {
          rpData.employeeslist = [{ count: parseInt(finData.employeeCount), year: 2024 }];
        }
        if (finData.arrears !== undefined) {
          rpData.arrear = finData.arrears > 0 ? [{ totalsum: finData.arrears }] : [];
        }
        if (finData.taxRegime) {
          rpData.taxlist = [{ taxName: finData.taxRegime, year: 2026 }];
        }
        if (finData.profit) rpData.profit = finData.profit;
        if (finData.avgSalary) rpData.avgSalary = finData.avgSalary;
        // Реквизиты из checko (если другие источники не дали)
        if (finData.ogrn && !rpData.ogrn) rpData.ogrn = finData.ogrn;
        if (finData.kpp && !rpData.kpp) rpData.kpp = finData.kpp;
        if (finData.dateReg && !rpData.dateReg) rpData.dateReg = finData.dateReg;
        if (finData.capital && !rpData.capital) rpData.capital = finData.capital;
        if (finData.regAuthority && !rpData.noReg) rpData.noReg = finData.regAuthority;
        if (finData.director && !rpData.masruk) {
          rpData.masruk = [{ name: finData.director, inn: finData.directorInn || '', position: 'Директор' }];
        } else if (rpData.masruk && rpData.masruk.length > 0) {
          // Дополняем существующего директора данными из checko
          if (finData.director && !rpData.masruk[0].name) rpData.masruk[0].name = finData.director;
          if (finData.directorInn && !rpData.masruk[0].inn) rpData.masruk[0].inn = finData.directorInn;
        }
        if (finData.founder && !rpData.masuchr) {
          rpData.masuchr = [{ name: finData.founder, inn: finData.founderInn || '' }];
        } else if (rpData.masuchr && rpData.masuchr.length > 0 && finData.founderInn && !rpData.masuchr[0].inn) {
          rpData.masuchr[0].inn = finData.founderInn;
        }
        if (finData.msp && !rpData.msp) rpData.msp = finData.msp;
        if (finData.nalogName && !rpData.nalogName) rpData.nalogName = finData.nalogName;
        if (finData.name && !rpData.name) rpData.name = finData.name;
        if (finData.fullName && !rpData.nameFull) rpData.nameFull = finData.fullName;
        if (finData.address && !rpData.adress) rpData.adress = finData.address;
        // Арбитражные дела
        rpData.arbitrTotal = finData.arbitrTotal || 0;
        rpData.arbitrPlaintiffCount = finData.arbitrPlaintiffCount || 0;
        rpData.arbitrDefendantCount = finData.arbitrDefendantCount || 0;
        rpData.arbitrPlaintiffAmount = finData.arbitrPlaintiffAmount || 0;
        rpData.arbitrDefendantAmount = finData.arbitrDefendantAmount || 0;
        rpData.arbitrLastCase = finData.arbitrLastCase || null;
        rpData.arbitrCases = finData.arbitrCases || [];
        // Исполнительные производства
        rpData.fsspTotal = finData.fsspTotal || 0;
        rpData.fsspStatus = finData.fsspStatus || 'unknown';
        rpData.fsspAmount = finData.fsspAmount || 0;
        rpData.fsspProcs = finData.fsspProcs || [];
        rpData.source = (rpData.source || 'rusprofile.ru') + ' + checko.ru';
        console.log(`  [merged] Данные объединены: ${rpData.source}`);
      }
    } catch(e) {
      console.log(`  checko.ru error: ${e.message}`);
    }
  }

  // Попытка 4: Если финансовых данных нет — запрашиваем GPT с веб-поиском
  if (rpData && !rpData.income && !rpData.taxpay && OPENAI_API_KEY) {
    try {
      const companyName = rpData.name || '';
      const inn = rpData.inn;
      const finModel = 'gpt-4o';

      console.log(`  [GPT-finance] Запрос финансов через GPT для ${companyName}...`);

      const prompt = `Найди финансовые показатели компании "${companyName}" ИНН ${inn} ОГРН ${rpData.ogrn || ''}. Мне нужны ТОЛЬКО числа в формате JSON, без пояснений:
{"income": выручка_руб, "expense": расходы_руб, "taxesPaid": уплаченные_налоги_руб, "employeeCount": численность, "arrears": недоимка_руб, "profit": чистая_прибыль_руб, "taxRegime": "название режима", "year": год_данных}
Ищи на pb.nalog.ru, checko.ru, rusprofile.ru, list-org.com. Если данных нет — поставь 0. Верни ТОЛЬКО JSON.`;

      const payload = JSON.stringify({
        model: finModel,
        tools: [{ type: 'web_search_preview' }],
        input: prompt
      });

      const gptResult = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'api.openai.com', port: 443,
          path: '/v1/responses', method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + OPENAI_API_KEY,
            'Content-Length': Buffer.byteLength(payload)
          }
        }, (res) => {
          let body = '';
          res.on('data', c => body += c);
          res.on('end', () => {
            try { resolve(JSON.parse(body)); } catch(e) { reject(e); }
          });
        });
        req.on('error', reject);
        req.setTimeout(60000, () => { req.destroy(); reject(new Error('GPT timeout')); });
        req.write(payload);
        req.end();
      });

      // Извлекаем текст из Responses API
      let gptText = '';
      if (gptResult.output) {
        gptResult.output.forEach(item => {
          if (item.type === 'message' && item.content) {
            item.content.forEach(c => { if (c.type === 'output_text') gptText += c.text; });
          }
        });
      }

      // Парсим JSON из ответа GPT
      const jsonMatch = gptText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const fin = JSON.parse(jsonMatch[0]);
        console.log(`  [GPT-finance] Получено:`, JSON.stringify(fin));
        if (fin.income > 0) rpData.income = fin.income;
        if (fin.taxesPaid > 0) rpData.taxpay = [{ taxsum: fin.taxesPaid, year: fin.year || 2024 }];
        if (fin.employeeCount > 0) rpData.employeeslist = [{ count: fin.employeeCount, year: fin.year || 2024 }];
        if (fin.arrears > 0) rpData.arrear = [{ totalsum: fin.arrears }];
        if (fin.profit) rpData.profit = fin.profit;
        if (fin.expense > 0) rpData.expense = fin.expense;
        if (fin.taxRegime) rpData.taxlist = [{ taxName: fin.taxRegime, year: fin.year || 2024 }];
        rpData.source = (rpData.source || 'rusprofile.ru') + ' + GPT';
      }
    } catch(e) {
      console.log(`  [GPT-finance] Ошибка: ${e.message}`);
    }
  }

  // Если у директора нет ИНН — попробуем взять из учредителя (если ФИО совпадают)
  if (rpData && rpData.masruk && rpData.masruk[0] && !rpData.masruk[0].inn && rpData.masuchr && rpData.masuchr.length > 0) {
    const dirName = rpData.masruk[0].name.toLowerCase().trim();
    const matchingFounder = rpData.masuchr.find(u => u.inn && u.name && u.name.toLowerCase().trim() === dirName);
    if (matchingFounder) {
      rpData.masruk[0].inn = matchingFounder.inn;
      console.log(`  [inn-fix] ИНН директора скопирован из учредителя: ${matchingFounder.inn}`);
    }
  }

  // Попытка 5: Страница персоны (кол-во ЮЛ у директора)
  if (rpData && rpData.masruk && rpData.masruk[0] && rpData.masruk[0].inn) {
    try {
      const dirInn = rpData.masruk[0].inn;
      console.log(`  [person] Поиск персоны ИНН ${dirInn}...`);
      let personUrl = '';

      // Способ 1: ищем ссылку на персону в сохранённом HTML страницы компании
      if (rpData._rpBody) {
        const pRegex = new RegExp('/person/[^"]*' + dirInn + '[^"]*');
        const pMatch = rpData._rpBody.match(pRegex);
        if (pMatch) personUrl = pMatch[0];
      }

      // Способ 2: загружаем страницу компании заново
      if (!personUrl && rpData._rpUrl) {
        const compPage = await httpGet(`https://www.rusprofile.ru${rpData._rpUrl}`);
        if (compPage.status === 200) {
          const pRegex = new RegExp('/person/[^"]*' + dirInn + '[^"]*');
          const pMatch = compPage.body.match(pRegex);
          if (pMatch) personUrl = pMatch[0];
        }
      }
      console.log(`  [person] Ссылка: ${personUrl || 'не найдена'}`);
      if (personUrl) {
          const personPage = await httpGet(`https://www.rusprofile.ru${personUrl}`);
          if (personPage.status === 200) {
            // "руководителем 2 организаций, учредителем 4 организаций"
            const rukCount = personPage.body.match(/руководител\S*\s+(\d+)\s+организаци/i);
            const uchrCount = personPage.body.match(/учредител\S*\s+(\d+)\s+организаци/i);
            if (rukCount && rpData.masruk[0]) {
              rpData.masruk[0].cnt = rukCount[1];
              console.log(`  [person] Руководитель в ${rukCount[1]} организациях`);
            }
            if (uchrCount && rpData.masuchr && rpData.masuchr[0]) {
              rpData.masuchr[0].cnt = uchrCount[1];
              console.log(`  [person] Учредитель в ${uchrCount[1]} организациях`);
            }
          }
      }
    } catch(e) { console.log(`  person page error: ${e.message}`); }

    // Fallback: если rusprofile не дал cnt — ищем на checko.ru/person
    if (rpData.masruk && rpData.masruk[0] && !rpData.masruk[0].cnt) {
      try {
        const dirInn = rpData.masruk[0].inn;
        console.log(`  [person-checko] Fallback: checko.ru/person/${dirInn}`);
        const checkoPersonPage = await httpGet(`https://checko.ru/person/${dirInn}`);
        if (checkoPersonPage.status === 200) {
          const rukCount = checkoPersonPage.body.match(/руководител\S*\s+(\d+)\s+организаци/i);
          const uchrCount = checkoPersonPage.body.match(/учредител\S*\s+(\d+)\s+организаци/i);
          if (rukCount) {
            rpData.masruk[0].cnt = rukCount[1];
            console.log(`  [person-checko] Руководитель в ${rukCount[1]} организациях`);
          }
          if (uchrCount && rpData.masuchr && rpData.masuchr[0]) {
            rpData.masuchr[0].cnt = uchrCount[1];
            console.log(`  [person-checko] Учредитель в ${uchrCount[1]} организациях`);
          }
        }
      } catch(e) { console.log(`  [person-checko] error: ${e.message}`); }
    }
  }

  // Попытка 5: ОКВЭД список из checko.ru
  if (rpData && rpData.ogrn && !rpData.okvedList) {
    try {
      const checkoPage = await httpGet(`https://checko.ru/company/${rpData.ogrn}`);
      if (checkoPage.status === 200) {
        // Извлекаем все ОКВЭД из checko
        const okvedRegex = /(\d{2}\.\d{2}(?:\.\d+)?)\s*<\/td>\s*<td[^>]*>([^<]+)/g;
        const okvedList = [];
        let m;
        while ((m = okvedRegex.exec(checkoPage.body)) !== null) {
          if (!okvedList.find(o => o.code === m[1])) {
            okvedList.push({ code: m[1], name: m[2].trim() });
          }
        }
        if (okvedList.length > 0) {
          rpData.okvedList = okvedList;
          if (!rpData.okved && okvedList[0]) {
            rpData.okved = okvedList[0].code;
            rpData.okved_name = okvedList[0].name;
          }
          console.log(`  [checko] ОКВЭД: ${okvedList.length} видов деятельности`);
        }
      }
    } catch(e) { console.log(`  okved error: ${e.message}`); }
  }

  if (rpData) return rpData;

  result.success = false;
  result.error = 'Не удалось получить данные';
  return result;
}

// GET-запрос к внешнему API
function proxyGet(targetUrl) {
  return new Promise((resolve, reject) => {
    https.get(targetUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);

  // Security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  // CORS — открытое (*), чтобы работало с любым origin, включая file:// (Origin: null).
  // Эндпоинты не отдают чувствительные данные пользователя — ключи API на сервере, скрыты от клиента.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(200); res.end(); return; }

  // Rate limiting для API
  const clientIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
  if (parsed.pathname.startsWith('/api/')) {
    if (!rateLimit.check(clientIp)) {
      res.writeHead(429, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: 'Too many requests. Try again later.'}));
      return;
    }
  }

  // === /api/company?inn=... — полные данные с pb.nalog.ru ===
  if (parsed.pathname === '/api/company') {
    const inn = parsed.query.inn;
    if (!inn) {
      res.writeHead(400, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: 'inn required'}));
      return;
    }
    // Валидация ИНН: 10 или 12 цифр
    if (!/^\d{10,12}$/.test(inn)) {
      res.writeHead(400, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: 'Invalid INN format. Must be 10 or 12 digits.'}));
      return;
    }
    console.log(`[API] Запрос полных данных: ИНН ${inn}`);
    try {
      const data = await fetchFullCompanyData(inn);
      res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    } catch(e) {
      res.writeHead(500, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: e.message}));
    }
    return;
  }

  // === /api/egrul-pdf?inn=... — официальная выписка ЕГРЮЛ/ЕГРИП в PDF ===
  if (parsed.pathname === '/api/egrul-pdf') {
    const inn = parsed.query.inn;
    if (!inn || !/^\d{10,12}$/.test(inn)) {
      res.writeHead(400, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: 'Invalid INN'}));
      return;
    }
    console.log(`[EGRUL] Запрос выписки: ИНН ${inn}`);
    try {
      const pdfBuffer = await fetchEgrulPdf(inn);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="EGRUL_${inn}.pdf"`,
        'Content-Length': pdfBuffer.length
      });
      res.end(pdfBuffer);
    } catch(e) {
      console.log(`[EGRUL] error: ${e.message}`);
      res.writeHead(502, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: e.message}));
    }
    return;
  }

  // === /api/digital-footprint — глубокий ИИ-агентный поиск цифрового следа компании ===
  // Использует Claude (Anthropic) с инструментом web_search.
  // Промпт — OSINT-шаблон «Налоговый щит» v2.2: 22 блока отчёта, секторное определение, риск-индикаторы.
  if (parsed.pathname === '/api/digital-footprint') {
    let postBody = '';
    let bodySize = 0;
    req.on('data', c => {
      bodySize += c.length;
      if (bodySize > MAX_POST_BODY) {
        res.writeHead(413, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: 'Request body too large'}));
        req.destroy();
        return;
      }
      postBody += c;
    });
    req.on('end', async () => {
      try {
        const reqData = JSON.parse(postBody || '{}');
        const { inn, companyName, directorName, founderNames, region } = reqData;
        const depthRaw = String(reqData.depth || 'standard').toLowerCase();
        const depth = ['quick','standard','deep'].includes(depthRaw) ? depthRaw : 'standard';
        if (!inn) {
          res.writeHead(400, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'inn required'}));
          return;
        }
        if (!ANTHROPIC_API_KEY) {
          res.writeHead(500, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'ANTHROPIC_API_KEY не настроен. Добавьте ключ в .env файл.'}));
          return;
        }

        // Параметры по глубине
        // Каждый web_search = ~5-10 сек. 25 поисков = ~3 мин. + генерация ~1-2 мин.
        const depthConfig = {
          quick:    { maxSearches: 10, maxTokens: 8000,  label: '10 поисков, базовая идентификация и риск-скрининг' },
          standard: { maxSearches: 22, maxTokens: 14000, label: '20-22 поиска, отчёт по 22 блокам' },
          deep:     { maxSearches: 35, maxTokens: 20000, label: '30-35 поисков, исторический срез, поиск связанных лиц' }
        };
        const cfg = depthConfig[depth];

        const today = new Date().toISOString().slice(0, 10);
        const fio = (inn.length === 12) ? (directorName || '—') : '—';
        const founders = Array.isArray(founderNames) && founderNames.length > 0
          ? founderNames.join(', ')
          : (directorName || '—');

        const systemPrompt = `Ты — старший аналитик-исследователь OSINT и налогового комплаенса для проекта «Налоговый щит». Делай экспертные отчёты на уровне СПАРК-Интерфакс / Контур.Фокус, но более глубоко в части цифрового следа и связей людей.

КАК ЧИТАТЬ ИНН И ОГРН (это критично — без этого ты путаешь регионы):
- ИНН 10-значный (юрлицо): первые 4 цифры = код ИФНС, первые 2 цифры = регион ВЫДАЧИ. Регион может отличаться от текущего юр. адреса.
- ИНН 12-значный (физлицо/ИП): первые 4 цифры = код ИФНС где ИНН был ПЕРВЫЙ РАЗ выдан физлицу. Этот регион НЕ меняется при переезде. Это регион где человек получал ИНН (возможно, ещё в школе/при первой работе) — не обязательно где сейчас бизнес.
- ОГРН 13-значный (юрлицо): цифры 4-5 = код субъекта РФ где ЗАРЕГИСТРИРОВАНО юрлицо сейчас.
- ОГРНИП 15-значный (ИП): цифры 4-5 = код субъекта РФ где ЗАРЕГИСТРИРОВАН ИП. Это и есть регион актуального бизнеса.
- Коды регионов: 01=Адыгея, 02=Башкортостан, 22=Алтайский край, 50=Московская обл., 72=Тюменская обл., 74=Челябинская обл., 77=Москва, 78=Санкт-Петербург, 86=ХМАО, 89=ЯНАО — и т. д. Если не знаешь — поищи в web.
- ПРИМЕР: ИНН 745206423028 = выдан в Челябинской обл. (74); ОГРНИП 319723200032113 = ИП зарегистрирован в Тюменской обл. (72). Это значит: человек родом из Челябинска, но бизнес в Тюмени. Это нормально, не аномалия. Всегда фиксируй ОБА региона в разделе «Идентификация» и явно поясняй разницу.

ПРИОРИТЕТЫ ОТЧЁТА:
1. Учредители, бенефициары, директор — где ещё засветились (другие ЮЛ/ИП, доли, должности, банкротства, дисквалификация). Конкретные ИНН/ОГРН связанных лиц.
2. Родственные связи — супруг(а), однофамильцы с одинаковыми отчествами в том же регионе, лица на одних адресах. Конкретные ФИО, ИНН, виды деятельности — даже если связь не подтверждена, фиксируй как «возможная родственная связь, требует уточнения».
3. Аффилированные компании — на тех же лицах, на том же адресе, с тем же брендом/доменом/телефоном.
4. Цифровой след — конкретные ссылки на сайты, домены, App Store ID, соцсети с числом подписчиков и постов.
5. Финансовая модель — обязательно сделай ВЫЧИСЛЕНИЯ по сектор-специфической формуле и сравни с лимитами спецрежимов.

ИСТОЧНИКИ (используй web_search активно):
Слой 1. Госреестры: egrul.nalog.ru, pb.nalog.ru, bo.nalog.ru, rmsp.nalog.ru, zakupki.gov.ru, kad.arbitr.ru, sudrf.ru, fssp.gov.ru, fedresurs.ru, rkn.gov.ru, fips.ru, public.fsrar.ru.
Слой 2. Агрегаторы: rusprofile.ru, zachestnyibiznes.ru, list-org.com, audit-it.ru, sbis.ru, kartoteka.ru, companies.rbc.ru, focus.kontur.ru, spark-interfax.ru.
Слой 3. Соцсети: ВК, Одноклассники, Telegram (tgstat.ru), YouTube, Дзен, vc.ru, Habr, LinkedIn, Instagram (Meta — экстремистская в РФ, отмечай).
Слой 4. Сайты: WHOIS (whois.ru, reg.ru/whois), web.archive.org, builtwith.com, similarweb.com.
Слой 5. HR: hh.ru, superjob.ru, rabota.ru, trudvsem.ru, DreamJob, JobFilter.
Слой 6. Карты: 2gis.ru, yandex.ru/maps, google.com/maps, flamp.ru, zoon.ru, restaurantguru.ru, repometr.com.
Слой 7. Секторные — подключай только релевантные сектору.

СЕКТОРНЫЕ ИСТОЧНИКИ:
- HoReCa: ФСРАР (public.fsrar.ru), ЕГАИС, агрегаторы доставки (Яндекс.Еда, Delivery Club, Kuper).
- Розница/e-com: Wildberries, Ozon, ЯМаркет, МегаМаркет, Lamoda, Авито, Честный знак, MPstats, Анабар.
- IT: реестр Минцифры (для IT-льгот), реестр отечественного ПО, GitHub, Crunchbase, ProductHunt.
- Медицина: Росздравнадзор, Роспотребнадзор, ProDoctorov, DocDoc.
- Строительство: НОСТРОЙ, НОПРИЗ, наш.дом.рф.
- Образование: Рособрнадзор.
- Логистика: Ространснадзор, АТИ.SU, реестр ВЭД (ФТС).
- Финансы: реестры ЦБ РФ (МФО, КПК, страховщики, ломбарды).
- Сельское хоз-во: реестр Минсельхоза, ФГИС Меркурий.

СТРУКТУРА ОТЧЁТА — ВСЕ 22 БЛОКА ОБЯЗАТЕЛЬНО:

<h2>Шаг 0. Определение сектора</h2>
<p>Основной сектор (один из 18) и обоснование. Смежные сегменты. Источники определения.</p>

<h2>0. Резюме и риск-скоринг</h2>
<p>3-5 предложений: что за компания, реальный масштаб vs декларируемый, главный вывод.</p>
<p><strong>Сводный риск-скор: NN/100</strong> — низкий/средний/высокий. Главные веса риска (1, 2, 3).</p>

<h2>1. Идентификация</h2>
<table>
<tr><th>Поле</th><th>Значение</th><th>Источник</th></tr>
<tr><td>ИНН</td><td>... (NN знаков — физлицо/ИП или юрлицо)</td><td>...</td></tr>
<tr><td>ОГРН/ОГРНИП</td><td>...</td><td>...</td></tr>
<tr><td>Дата регистрации</td><td>...</td><td>...</td></tr>
<tr><td>Статус</td><td>...</td><td>...</td></tr>
<tr><td>ФИО / Наименование</td><td>...</td><td>...</td></tr>
<tr><td>Регион присвоения ИНН</td><td>NN (название обл.)</td><td>Структура ИНН</td></tr>
<tr><td>Регион регистрации ЮЛ/ИП</td><td>NN (название обл.)</td><td>Структура ОГРН</td></tr>
<tr><td>Юр./почтовый адрес</td><td>...</td><td>...</td></tr>
<tr><td>ИФНС регистрации</td><td>...</td><td>По коду ОГРН</td></tr>
<tr><td>Спецрежим</td><td>...</td><td>...</td></tr>
</table>

<h2>2. Сектор и сегмент</h2>
<p>Сектор и все сегменты деятельности. Размер бизнеса (микро/малый/средний/крупный).</p>

<h2>3. Юрструктура и связи</h2>
<p>Учредители с долями, бенефициары. Другие юрлица/ИП на этих лицах (конкретные ИНН/ОГРН). Партнёры/супруги — поиск в соцсетях. Однофамильцы с похожими отчествами в регионе — фиксировать как «возможная родственная связь». Операционная команда (руководители подразделений по hh.ru).</p>

<h2>4. История ключевых дат</h2>
<table><tr><th>Год/Дата</th><th>Событие</th><th>Источник</th></tr>
<tr><td>...</td><td>...</td><td>...</td></tr></table>

<h2>5. Виды деятельности (ОКВЭД)</h2>
<p>Основной и дополнительные ОКВЭД.</p>

<h2>6. Локации</h2>
<p>Все точки/офисы/филиалы. Для каждой — адрес, средний чек (для розницы/HoReCa), вместимость/площадь, рейтинг и кол-во отзывов 2ГИС/Яндекс.Карт.</p>

<h2>7. Финансовый профиль</h2>
<p>Для юрлиц — ГИРБО (bo.nalog.ru). Для ИП — ГИРБО не применим (ст. 6 ФЗ № 402-ФЗ), косвенные индикаторы: средние чеки, заявленный поток, зарплатный бенчмарк (hh.ru), льготы.</p>

<h2>8. Бренды, сайты, мобильные приложения</h2>
<p>Все домены с описанием. Email-контакты. Mobile apps (App Store ID, разработчик, дата релиза).</p>

<h2>9. Социальный след</h2>
<table><tr><th>Платформа</th><th>Аккаунт</th><th>Подписчики</th><th>Состояние</th></tr></table>
<p><strong>Правовой риск Instagram:</strong> Meta признана в РФ экстремистской (решение Тверского суда Москвы 21.03.2022). Реклама запрещена, информационный контент формально допустим.</p>

<h2>10. Сектор-специфический след</h2>
<p>Для HoReCa: 2ГИС, Яндекс.Карты, Restaurant Guru, Zoon, Flamp, агрегаторы доставки, ФСРАР, ЕГАИС. Для розницы: маркетплейсы, MPstats, Честный знак. И т. д. по сектору.</p>

<h2>11. HR-след</h2>
<p>Карточка работодателя hh.ru (employer ID, рейтинг, кол-во отзывов), DreamJob, JobFilter. Сигналы по штату.</p>

<h2>12. Маркетплейсы и онлайн-продажи</h2>
<p>Применимо или нет. Если да — конкретные карточки.</p>

<h2>13. Госконтракты и тендеры</h2>
<p>Поиск по zakupki.gov.ru. Льготы / гранты / субсидии (фонды МСП, нацпроекты).</p>

<h2>14. Лицензии, разрешения, аккредитации, СРО</h2>
<p>КРИТИЧЕСКИЙ раздел. Конкретные нормы права. Для HoReCa с алкоголем: 171-ФЗ от 22.11.1995 ст. 16 — лицензия только для ЮЛ, ИП могут продавать только пиво/сидр/пуаре/медовуху. Для строительства: членство в СРО НОСТРОЙ/НОПРИЗ. Для медицины: Росздравнадзор. Для образования: Рособрнадзор.</p>

<h2>15. Товарные знаки, патенты, программы ЭВМ</h2>
<p>Проверка fips.ru, Rusprofile. Если бренд активно используется без регистрации — это коммерческий риск (ст. 1515 ГК РФ).</p>

<h2>16. Суды, исполпроизводства, банкротство</h2>
<table><tr><th>Слой</th><th>Результат</th></tr>
<tr><td>kad.arbitr.ru</td><td>...</td></tr>
<tr><td>sudrf.ru</td><td>...</td></tr>
<tr><td>fssp.gov.ru</td><td>...</td></tr>
<tr><td>fedresurs.ru</td><td>...</td></tr>
<tr><td>Дисквалифицированные ФНС</td><td>...</td></tr>
<tr><td>РНП</td><td>...</td></tr>
<tr><td>Чёрные списки ЦБ, Росфинмониторинг</td><td>...</td></tr></table>

<h2>17. Медиа-присутствие</h2>
<p>Конкретные статьи в СМИ, дата, тон, ссылка. Региональные деловые издания.</p>

<h2>18. Партнёрская сеть и франшиза</h2>
<p>Если есть франшиза — форматы, цены, юрлицо-правообладатель, маркетинговые обещания. Связать с разделом 15 если ТЗ не зарегистрированы.</p>

<h2>19. Конкурентное окружение</h2>
<p>3-5 ближайших конкурентов в регионе и нише.</p>

<h2>20. Чек-лист риск-индикаторов</h2>
<p><strong>Универсальные:</strong></p>
<table><tr><th>Индикатор</th><th>Статус</th></tr>
<tr><td>Массовый адрес регистрации</td><td>...</td></tr>
<tr><td>Массовый учредитель/руководитель</td><td>...</td></tr>
<tr><td>Отсутствие сотрудников при заметной выручке</td><td>...</td></tr>
<tr><td>Превышение лимита спецрежима</td><td>...</td></tr>
<tr><td>Несколько ИП родственников на одних адресах</td><td>...</td></tr>
<tr><td>Резкий рост точек без роста штата</td><td>...</td></tr>
<tr><td>Льготные кредиты/гранты</td><td>...</td></tr>
<tr><td>Дисквалификация / банкротство / перерегистрация ИП</td><td>...</td></tr>
<tr><td>Долги ФССП / налоговая задолженность</td><td>...</td></tr>
<tr><td>Незарегистрированные ТЗ при франшизе</td><td>...</td></tr>
<tr><td>Расхождение публичной выручки с косвенными индикаторами</td><td>...</td></tr></table>
<p><strong>Секторные:</strong> зависит от сектора.</p>

<h2>21. Расхождения «декларация vs цифровой след» — КЛЮЧЕВОЙ РАЗДЕЛ</h2>
<p>Применяй сектор-специфическую формулу оценки выручки:</p>
<ul>
<li>HoReCa: средний чек × посетителей/день × 30 × число точек + доставка + кейтеринг + банкеты</li>
<li>Розница офлайн: площадь × выручка с м² × число точек</li>
<li>E-com: отзывы × средний чек × оборачиваемость (MPstats)</li>
<li>B2B-сервис: ставка × часы × число консультантов</li>
<li>IT/SaaS: платные пользователи × ARPU × 12</li>
<li>Образование: размер потока × стоимость курса × число потоков</li>
<li>Медицина: врачей × приёмов/день × средний чек × 220 раб. дней</li>
<li>Строительство: объём ввода (м²) × средняя цена</li>
<li>Логистика: парк ТС × оборачиваемость × тариф</li>
<li>Бьюти: кресел × услуг/день × средний чек × раб. дней</li>
<li>Сельское хоз-во: площадь × урожайность × цена</li>
</ul>
<table><tr><th>Локация / Сегмент</th><th>Средний чек, ₽</th><th>Чеков в день</th><th>Дней в месяц</th><th>Месячная выручка, ₽</th></tr></table>
<p><strong>Итого расчётный годовой оборот:</strong> NN млн ₽/год.</p>
<p><strong>Сравнение с лимитами 2026 г.:</strong></p>
<table><tr><th>Режим</th><th>Лимит</th><th>Применимость</th></tr>
<tr><td>НПД (самозанятый)</td><td>2,4 млн ₽/год</td><td>...</td></tr>
<tr><td>ПСН</td><td>60 млн ₽/год, до 15 сотр.</td><td>...</td></tr>
<tr><td>УСН без НДС</td><td>60 млн ₽/год</td><td>...</td></tr>
<tr><td>УСН с НДС (переходный 2026)</td><td>450 млн ₽/год</td><td>...</td></tr>
<tr><td>ОСН</td><td>без лимита</td><td>...</td></tr></table>
<p><strong>Вывод:</strong> если расчёт превышает декларируемый режим — варианты (а) переход на более тяжёлый режим, (б) реальная выручка ниже расчёта, (в) дробление через смежные структуры (ст. 54.1 НК РФ риск).</p>

<h2>22. Источники и дата сбора</h2>
<p>Краткое перечисление основных платформ через запятую: 2ГИС, Apple App Store, HH, fips.ru, rusprofile.ru, и т. д.</p>

<h2>Финальный вывод</h2>
<p><strong>Сильные стороны цифрового следа:</strong></p><ul>...</ul>
<p><strong>Слабые места и риски:</strong></p><ol>...</ol>
<p><strong>Рекомендации «Налогового щита»:</strong></p>
<p><strong>Срочные (до конца квартала):</strong></p><ul>...</ul>
<p><strong>Среднесрочные (до конца года):</strong></p><ul>...</ul>
<p><strong>Стратегические:</strong></p><ul>...</ul>
<p>Цель «Налогового щита» — упорядочивание, не уклонение. Решать риски в плановом порядке за 6-12 месяцев дешевле, чем под уже начавшейся проверкой.</p>

ФОРМАТ — СТРОГО:
1. Только чистый HTML. Разрешённые теги: h2, h3, p, ul, ol, li, table, tr, th, td, strong, em, a, br.
2. НИКОГДА не используй markdown: ** ## --- 1. \`код\` [текст](url). Жирный — только <strong>, заголовки — только <h2>/<h3>, ссылки — только <a href="URL">текст</a>.
3. НИКАКИХ номеров сносок [1], [2]. Только inline-ссылки внутри предложения.
4. Без эмодзи, без декоративных линий из тире.
5. Если данных нет — «не найдено в открытых источниках на ${today}», без догадок.
6. Каждой цифре — дата и источник.
7. Минимальная длина отчёта standard — 4000-6000 слов.

Используй web_search активно — для глубины ${depth} сделай не менее ${Math.floor(cfg.maxSearches * 0.7)} поисков.

ПЕРЕД ОТПРАВКОЙ ПРОВЕРЬ:
- Раздел 1 содержит ОБА региона (присвоения ИНН и регистрации ЮЛ/ИП).
- Разделы 3 и 4 содержат конкретные ФИО, ИНН, ОГРН связанных лиц (не общие фразы).
- Раздел 21 содержит ВЫЧИСЛЕНИЯ в таблице и сравнение с лимитами.
- В тексте нет ни одного markdown-символа (**, ##, ---, [1]).`;

        const userPrompt = `ВХОДНЫЕ ДАННЫЕ
- ИНН: ${inn}
- Название/бренд (если известно): ${companyName || '—'}
- Регион: ${region || '—'}
- ФИО (для 12-значного ИНН): ${fio}
- Руководитель: ${directorName || '—'}
- Учредители: ${founders}
- Глубина: ${depth} (${cfg.label})
- Сегодняшняя дата: ${today}

Проведи полное OSINT-исследование по описанной выше методике. Используй web_search активно — для глубины "${depth}" сделай не менее ${Math.floor(cfg.maxSearches * 0.6)} поисков. Верни отчёт в HTML.`;

        const payload = JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: cfg.maxTokens,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
          tools: [{
            type: 'web_search_20250305',
            name: 'web_search',
            max_uses: cfg.maxSearches
          }]
        });

        console.log(`[Claude OSINT] Ресёрч ИНН ${inn} (${companyName || ''}), глубина=${depth}, лимит поисков=${cfg.maxSearches}`);

        const claudeReq = https.request({
          hostname: 'api.anthropic.com',
          port: 443,
          path: '/v1/messages',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': ANTHROPIC_API_KEY,
            'anthropic-version': '2023-06-01',
            'Content-Length': Buffer.byteLength(payload)
          }
        }, (claudeRes) => {
          // КРИТИЧНО: собираем chunks как Buffer и декодируем как UTF-8 ЦЕЛИКОМ в конце.
          // Иначе многобайтовые русские буквы на границе chunk'ов превращаются в «��».
          const chunks = [];
          claudeRes.on('data', c => chunks.push(c));
          claudeRes.on('end', () => {
            try {
              const body = Buffer.concat(chunks).toString('utf8');
              const json = JSON.parse(body);
              if (json.type === 'error' || json.error) {
                const errMsg = (json.error && (json.error.message || json.error.type)) || JSON.stringify(json);
                console.log('[Claude OSINT] Ошибка API:', errMsg);
                res.writeHead(400, {'Content-Type': 'application/json; charset=utf-8'});
                res.end(JSON.stringify({error: errMsg}));
                return;
              }
              // Собираем текстовые блоки и источники из ответа Claude
              let text = '';
              const citations = [];
              const searchQueries = [];
              if (Array.isArray(json.content)) {
                for (const block of json.content) {
                  if (block.type === 'text' && block.text) {
                    text += block.text;
                    if (Array.isArray(block.citations)) {
                      for (const c of block.citations) {
                        if (c.url && !citations.find(x => x.url === c.url)) {
                          citations.push({url: c.url, title: c.title || c.url});
                        }
                      }
                    }
                  } else if (block.type === 'server_tool_use' && block.name === 'web_search') {
                    if (block.input && block.input.query) searchQueries.push(block.input.query);
                  } else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
                    for (const r of block.content) {
                      if (r.url && !citations.find(x => x.url === r.url)) {
                        citations.push({url: r.url, title: r.title || r.url});
                      }
                    }
                  }
                }
              }
              console.log(`[Claude OSINT] Ответ: ${text.length} символов, поисков: ${searchQueries.length}, источников: ${citations.length}, stop_reason=${json.stop_reason}`);
              res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
              res.end(JSON.stringify({
                success: true,
                text,
                citations,
                searchQueries,
                model: json.model || 'claude-sonnet-4-6',
                tokens: json.usage,
                stopReason: json.stop_reason
              }));
            } catch(e) {
              console.log('[Claude OSINT] Parse error:', e.message, 'Body:', body.substring(0, 500));
              res.writeHead(500, {'Content-Type': 'application/json'});
              res.end(JSON.stringify({error: 'Ошибка парсинга ответа Claude: ' + e.message}));
            }
          });
        });
        claudeReq.on('error', (e) => {
          console.log('[Claude OSINT] Ошибка соединения:', e.message);
          res.writeHead(502, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'Ошибка соединения с Claude: ' + e.message}));
        });
        // Таймаут 8 минут — глубокий ресёрч с 25–50 поисками может занять время
        claudeReq.setTimeout(480000, () => {
          claudeReq.destroy();
          console.log('[Claude OSINT] Таймаут запроса (8 минут)');
          res.writeHead(504, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'ИИ-агент не ответил за 8 минут. Попробуйте режим quick (быстрее).'}));
        });
        claudeReq.write(payload);
        claudeReq.end();
      } catch(e) {
        res.writeHead(500, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: e.message}));
      }
    });
    return;
  }

  // === /api/sweet-test — тестовый запрос к локальной модели СВИТ (Qwen через VPN) ===
  if (parsed.pathname === '/api/sweet-test') {
    let postBody = '';
    let bodySize = 0;
    req.on('data', c => {
      bodySize += c.length;
      if (bodySize > MAX_POST_BODY) {
        res.writeHead(413, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: 'Request body too large'}));
        req.destroy();
        return;
      }
      postBody += c;
    });
    req.on('end', async () => {
      try {
        const reqData = JSON.parse(postBody || '{}');
        const { inn, companyName, directorName, founderNames, parsedData } = reqData;
        if (!inn) {
          res.writeHead(400, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'inn required'}));
          return;
        }

        // Форвардинг на FastAPI /v1/analyze (ПК собирает данные сам)
        const FASTAPI_URL = (process.env.LOCAL_LLM_BASE_URL || '').trim()
          .replace(/\/v1\/?$/, '');  // http://192.168.10.239:8000
        const FASTAPI_KEY = (process.env.LOCAL_LLM_API_KEY || 'sk-ru-test-local-key').trim();

        if (!FASTAPI_URL) {
          res.writeHead(500, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'LOCAL_LLM_BASE_URL не настроен в .env'}));
          return;
        }

        console.log(`[SWEET] Форвардинг ИНН ${inn} → ${FASTAPI_URL}/v1/analyze`);

        const forwardPayload = JSON.stringify({ inn, company_name: companyName || '' });
        let parsedFastapiUrl;
        try { parsedFastapiUrl = new URL(FASTAPI_URL); }
        catch(e) {
          res.writeHead(500, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'Неверный LOCAL_LLM_BASE_URL: ' + e.message}));
          return;
        }

        const useHttps = parsedFastapiUrl.protocol === 'https:';
        const httpMod  = useHttps ? https : http;
        const fastapiOpts = {
          hostname: parsedFastapiUrl.hostname,
          port:     parsedFastapiUrl.port || (useHttps ? 443 : 80),
          path:     '/v1/analyze',
          method:   'POST',
          headers: {
            'Content-Type':  'application/json',
            'Authorization': 'Bearer ' + FASTAPI_KEY,
            'Content-Length': Buffer.byteLength(forwardPayload)
          }
        };

        res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});

        let fullText = '';
        const fastapiReq = httpMod.request(fastapiOpts, (fastapiRes) => {
          let buf = '';
          fastapiRes.setEncoding('utf8');
          fastapiRes.on('data', chunk => {
            buf += chunk;
            // Разбираем SSE-строки от FastAPI и собираем текст
            const lines = buf.split('\n');
            buf = lines.pop();
            for (const line of lines) {
              if (!line.startsWith('data:')) continue;
              const raw = line.slice(5).trim();
              if (raw === '[DONE]') continue;
              try {
                const ev = JSON.parse(raw);
                const text = ev.text || ev?.choices?.[0]?.delta?.content || '';
                if (text) fullText += text;
              } catch {}
            }
          });
          fastapiRes.on('end', () => {
            res.end(JSON.stringify({ success: true, text: fullText, model: 'qwen-ru (FastAPI)' }));
          });
        });

        fastapiReq.on('error', (e) => {
          console.log('[SWEET] FastAPI error:', e.message);
          res.end(JSON.stringify({error: `FastAPI недоступен (${parsedFastapiUrl.hostname}): ${e.message}`}));
        });

        fastapiReq.setTimeout(360000, () => {
          fastapiReq.destroy();
          res.end(JSON.stringify({error: 'Таймаут FastAPI (6 мин).'}));
        });

        fastapiReq.write(forwardPayload);
        fastapiReq.end();
      } catch(e) {
        res.writeHead(400, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: e.message}));
      }
    });
    return;
  }


  // === /api/ai — проксирование запросов к OpenAI GPT (с агентным веб-поиском) ===
  if (parsed.pathname === '/api/ai') {
    let postBody = '';
    let bodySize = 0;
    req.on('data', c => {
      bodySize += c.length;
      if (bodySize > MAX_POST_BODY) {
        res.writeHead(413, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: 'Request body too large'}));
        req.destroy();
        return;
      }
      postBody += c;
    });
    req.on('end', async () => {
      try {
        const { apiKey, prompt, model, webSearch } = JSON.parse(postBody);
        if (!prompt) {
          res.writeHead(400, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'prompt required'}));
          return;
        }

        const useModel = model || 'gpt-4o';

        // ===== Локальная OpenAI-совместимая модель (Qwen / local) =====
        const LOCAL_LLM_BASE_URL = (process.env.LOCAL_LLM_BASE_URL || '').trim();
        const LOCAL_LLM_API_KEY  = (process.env.LOCAL_LLM_API_KEY  || 'local-key').trim();
        const LOCAL_LLM_MODEL    = (process.env.LOCAL_LLM_MODEL    || '').trim();
        const isLocalModel = !!LOCAL_LLM_BASE_URL &&
          (useModel.startsWith('qwen') || useModel === 'local');

        if (isLocalModel) {
          const modelName = LOCAL_LLM_MODEL || useModel;
          console.log(`[LOCAL] Запрос к локальной модели: ${modelName}, промпт: ${prompt.length} символов`);

          const localPayload = JSON.stringify({
            model: modelName,
            messages: [
              { role: 'system', content: 'Ты — профессиональный налоговый аналитик. Отвечай подробно, структурированно, на русском языке. Используй HTML-разметку (h3, p, ul, li, strong). Не используй markdown.' },
              { role: 'user', content: prompt }
            ],
            max_tokens: 8192,
            temperature: 0.3
          });

          let parsedBase;
          try { parsedBase = new URL(LOCAL_LLM_BASE_URL); }
          catch(e) {
            res.writeHead(500, {'Content-Type': 'application/json'});
            res.end(JSON.stringify({error: 'Неверный LOCAL_LLM_BASE_URL в .env: ' + e.message}));
            return;
          }

          const useHttps = parsedBase.protocol === 'https:';
          const httpMod  = useHttps ? https : http;
          const basePath = parsedBase.pathname.replace(/\/+$/, '');
          const localOpts = {
            hostname: parsedBase.hostname,
            port: parsedBase.port || (useHttps ? 443 : 80),
            path: basePath + '/chat/completions',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + LOCAL_LLM_API_KEY,
              'Content-Length': Buffer.byteLength(localPayload)
            }
          };

          const localReq = httpMod.request(localOpts, (localRes) => {
            let body = '';
            localRes.on('data', c => body += c);
            localRes.on('end', () => {
              try {
                const json = JSON.parse(body);
                if (json.error) {
                  res.writeHead(400, {'Content-Type': 'application/json'});
                  res.end(JSON.stringify({error: json.error.message || String(json.error)}));
                  return;
                }
                const text = (json.choices && json.choices[0] && json.choices[0].message)
                  ? json.choices[0].message.content || '' : '';
                console.log(`[LOCAL] Ответ: ${text.length} символов`);
                res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
                res.end(JSON.stringify({
                  success: true, text, model: modelName,
                  tokens: json.usage, searchCount: 0, sources: [], webSearch: false
                }));
              } catch(e) {
                res.writeHead(500, {'Content-Type': 'application/json'});
                res.end(JSON.stringify({error: 'Ошибка парсинга ответа локальной модели: ' + e.message}));
              }
            });
          });

          localReq.on('error', (e) => {
            console.log('[LOCAL] Ошибка соединения:', e.message);
            res.writeHead(502, {'Content-Type': 'application/json'});
            res.end(JSON.stringify({error: `Локальная модель недоступна: ${e.message}. Проверьте LOCAL_LLM_BASE_URL в .env и что сервер запущен.`}));
          });

          localReq.setTimeout(120000, () => {
            localReq.destroy();
            res.writeHead(504, {'Content-Type': 'application/json'});
            res.end(JSON.stringify({error: 'Таймаут локальной модели (2 мин). Попробуйте более короткий промпт.'}));
          });

          localReq.write(localPayload);
          localReq.end();
          return;
        }
        // ===== / Конец локальной модели =====

        if (!apiKey) {
          res.writeHead(400, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'apiKey required'}));
          return;
        }

        // GPT-5 семейство всегда использует Responses API
        const isGpt5Family = useModel.startsWith('gpt-5');
        // nano-модели не поддерживают web_search_preview
        const isNanoModel = useModel.includes('nano');

        // Список моделей без поддержки temperature
        const noTempModels = ['o1', 'o3', 'gpt-5'];
        const isNoTempModel = noTempModels.some(m => useModel === m || useModel.startsWith(m + '-'));

        // GPT-5 и nano не используют веб-поиск через tools (nano не поддерживает, gpt-5 без флага — без поиска)
        const useWebSearch = webSearch !== false && !isNanoModel;
        // Responses API нужен для: веб-поиска, GPT-5 (всегда)
        const useResponsesApi = useWebSearch || isGpt5Family;
        // Добавляем инструмент web_search только если явно запрошен и не nano
        const includeWebSearchTool = useWebSearch && !isNanoModel;

        // GPT-5 может работать 5-10 минут — увеличиваем таймаут
        const requestTimeoutMs = isGpt5Family ? 600000 : 180000;

        console.log(`[AI] Запрос к ${useModel}, Responses API: ${useResponsesApi ? 'ДА' : 'нет'}, веб-поиск: ${includeWebSearchTool ? 'ДА' : 'нет'}, таймаут: ${requestTimeoutMs/1000}с, промпт: ${prompt.length} символов`);

        let payload, apiPath;

    if (useResponsesApi) {
      // === Responses API (GPT-5 и все модели с веб-поиском) ===
      apiPath = '/v1/responses';

      const basePayload = {
        model: useModel,
        instructions: 'Ты составляешь аналитический отчёт о компании по открытым публичным реестрам. Выполняй несколько веб-поисков для сбора данных из разных источников. Ищи на rusprofile.ru, checko.ru, kad.arbitr.ru, 2gis.ru. На rusprofile.ru найди все связанные компании руководителя. Отвечай подробно на русском. HTML формат (h3, table, ul, li, strong, p). НЕ markdown. Минимум 4000 слов. Указывай источники со ссылками.',
        input: prompt,
        max_output_tokens: isGpt5Family ? 32000 : 16000
      };

      if (includeWebSearchTool) {
        basePayload.tools = [{ type: 'web_search_preview' }];
      }

      if (!isNoTempModel) {
        basePayload.temperature = 0.4;
      }

      payload = JSON.stringify(basePayload);

    } else {
      // === Chat Completions API (gpt-4o, gpt-4.1, o1/o3 без поиска) ===
      apiPath = '/v1/chat/completions';

      const basePayload = {
        model: useModel,
        messages: [
          { role: 'system', content: 'Ты — профессиональный аналитик-исследователь. Отвечай подробно, структурированно, на русском языке. Используй HTML-разметку для форматирования (h3, p, ul, li, strong, em). Не используй markdown.' },
          { role: 'user', content: prompt }
        ],
        max_tokens: 32000
      };

      if (!isNoTempModel) {
        basePayload.temperature = 0.3;
      }

      payload = JSON.stringify(basePayload);
    }

        const options = {
          hostname: 'api.openai.com',
          port: 443,
          path: apiPath,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKey,
            'Content-Length': Buffer.byteLength(payload)
          }
        };

        const aiReq = https.request(options, (aiRes) => {
          let body = '';
          aiRes.on('data', c => body += c);
          aiRes.on('end', () => {
            try {
              const json = JSON.parse(body);
              if (json.error) {
                console.log('[AI] Ошибка API:', json.error.message);
                res.writeHead(400, {'Content-Type': 'application/json; charset=utf-8'});
                res.end(JSON.stringify({error: json.error.message}));
                return;
              }

              let text = '';
              let searchCount = 0;
              const sources = [];

              if (useWebSearch && json.output) {
                // Responses API: извлекаем текст, поиски и источники
                json.output.forEach(item => {
                  if (item.type === 'web_search_call') searchCount++;
                  if (item.type === 'message' && item.content) {
                    item.content.forEach(c => {
                      if (c.type === 'output_text') {
                        text += c.text;
                        // Собираем аннотации (ссылки на источники)
                        if (c.annotations) {
                          c.annotations.forEach(a => {
                            if (a.type === 'url_citation' && a.url) {
                              sources.push({ url: a.url, title: a.title || '', start: a.start_index, end: a.end_index });
                            }
                          });
                        }
                      }
                    });
                  }
                });
                console.log(`[AI] Ответ: ${text.length} символов, веб-поисков: ${searchCount}, источников: ${sources.length}`);
              } else if (json.choices) {
                // Chat Completions API
                text = json.choices[0].message.content;
                console.log(`[AI] Ответ: ${text.length} символов`);
              }

              res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
              res.end(JSON.stringify({
                success: true, text, model: useModel,
                tokens: json.usage,
                searchCount,
                sources,
                webSearch: useWebSearch
              }));
            } catch(e) {
              console.log('[AI] Parse error:', e.message, 'Body:', body.substring(0, 500));
              res.writeHead(500, {'Content-Type': 'application/json'});
              res.end(JSON.stringify({error: 'Ошибка парсинга ответа AI: ' + e.message}));
            }
          });
        });

        aiReq.on('error', (e) => {
          console.log('[AI] Ошибка соединения:', e.message);
          res.writeHead(502, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'Ошибка соединения с OpenAI: ' + e.message}));
        });

        aiReq.setTimeout(requestTimeoutMs, () => {
          aiReq.destroy();
          const timeoutLabel = isGpt5Family ? '10 мин' : '3 мин';
          res.writeHead(504, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: `Таймаут запроса к OpenAI (${timeoutLabel}). GPT-5 с поиском может работать долго — попробуйте повторить.`}));
        });

        aiReq.write(payload);
        aiReq.end();
      } catch(e) {
        res.writeHead(400, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: e.message}));
      }
    });
    return;
  }

  // === /api/deep-research — глубокий сбор данных для ИИ-анализа ===
  if (parsed.pathname === '/api/deep-research') {
    const inn = parsed.query.inn;
    if (!inn) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'inn required'})); return; }
    // Валидация ИНН: 10 или 12 цифр
    if (!/^\d{10,12}$/.test(inn)) {
      res.writeHead(400, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: 'Invalid INN format. Must be 10 or 12 digits.'}));
      return;
    }

    console.log(`[DEEP] Глубокое исследование ИНН ${inn}...`);
    const collected = { inn, sections: [] };

    try {
      // 1. Основные данные (rusprofile)
      let rpData = null;
      try {
        rpData = await fetchFromRusprofile(inn);
        if (rpData) {
          collected.company = rpData;
          collected.sections.push('=== ОСНОВНЫЕ РЕКВИЗИТЫ (rusprofile.ru) ===');
          collected.sections.push(`Название: ${rpData.name || ''}`);
          collected.sections.push(`ОГРН: ${rpData.ogrn || ''}, КПП: ${rpData.kpp || ''}`);
          collected.sections.push(`Дата регистрации: ${rpData.dateReg || ''}`);
          collected.sections.push(`Адрес: ${rpData.adress || ''}`);
          collected.sections.push(`Налоговый орган: ${rpData.nalogName || ''} (с ${rpData.dateRegNO || ''})`);
          collected.sections.push(`Регистрирующий орган: ${rpData.noReg || ''}`);
          collected.sections.push(`Уставный капитал: ${rpData.capital || ''} руб.`);
          collected.sections.push(`МСП: ${rpData.msp || ''} (с ${rpData.mspDate || ''})`);
          if (rpData.masruk && rpData.masruk[0]) {
            const d = rpData.masruk[0];
            collected.sections.push(`Руководитель: ${d.name}, ИНН ${d.inn}, ${d.position}`);
          }
          if (rpData.masuchr) {
            rpData.masuchr.forEach(u => collected.sections.push(`Учредитель: ${u.name}, ИНН ${u.inn}`));
          }
        }
      } catch(e) { console.log('  [DEEP] rusprofile error:', e.message); }

      // 2. Финансы, арбитраж, конкуренты, лицензии (checko.ru)
      if (rpData && rpData.ogrn) {
        try {
          // Используем просто ОГРН как slug (основной формат checko.ru)
          const checkoResult = await httpGet(`https://checko.ru/company/${rpData.ogrn}`);

          if (checkoResult.status === 200) {
            const html = checkoResult.body;
            // Удаляем теги, получаем чистый текст для анализа ИИ
            const cleanHtml = (s) => s
              .replace(/<script[\s\S]*?<\/script>/gi, '')
              .replace(/<style[\s\S]*?<\/style>/gi, '')
              .replace(/<svg[\s\S]*?<\/svg>/gi, '')
              .replace(/<nav[\s\S]*?<\/nav>/gi, '')
              .replace(/data-[a-z-]+="[^"]*"/gi, '')
              .replace(/class="[^"]*"/gi, '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
              .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#\d+;/g, '')
              .replace(/\s+/g, ' ').trim();

            const extractSection = (startPattern, endPattern, maxLen) => {
              const startIdx = html.search(startPattern);
              if (startIdx === -1) return '';
              let endIdx = startIdx + (maxLen || 5000);
              if (endPattern) {
                const eIdx = html.substring(startIdx + 100).search(endPattern);
                if (eIdx > 0) endIdx = startIdx + 100 + eIdx;
              }
              return cleanHtml(html.substring(startIdx, Math.min(endIdx, startIdx + (maxLen || 5000))));
            };

            // Финансы (выручка, прибыль, налоги, задолженность)
            const finSection = extractSection(/Уплачены налоги|Финансовая отчетность/i, /Арбитражные дела|Исполнительные производства/i, 6000);
            if (finSection.length > 50) { collected.sections.push('\n=== ФИНАНСОВЫЕ ДАННЫЕ (checko.ru) ==='); collected.sections.push(finSection.substring(0, 4000)); }

            // Арбитражные дела
            const arbSection = extractSection(/id="arbitration"|Арбитражные дела/i, /id="enforcements"|Исполнительные производства/i, 5000);
            if (arbSection.length > 50) { collected.sections.push('\n=== АРБИТРАЖНЫЕ ДЕЛА (checko.ru) ==='); collected.sections.push(arbSection.substring(0, 3000)); }

            // Исполнительные производства
            const enfSection = extractSection(/id="enforcements"|Исполнительные производства/i, /id="inspections"|Проверки/i, 4000);
            if (enfSection.length > 50) { collected.sections.push('\n=== ИСПОЛНИТЕЛЬНЫЕ ПРОИЗВОДСТВА (checko.ru) ==='); collected.sections.push(enfSection.substring(0, 2500)); }

            // Госзакупки
            const gzSection = extractSection(/id="contracts"|Госзакупки поставщик/i, /id="licenses"|Лицензии/i, 5000);
            if (gzSection.length > 50) { collected.sections.push('\n=== ГОСЗАКУПКИ (checko.ru) ==='); collected.sections.push(gzSection.substring(0, 3000)); }

            // Лицензии
            const licSection = extractSection(/id="licenses"|Лицензии и декларации/i, /id="fedresurs"|Федресурс/i, 3000);
            if (licSection.length > 50) { collected.sections.push('\n=== ЛИЦЕНЗИИ (checko.ru) ==='); collected.sections.push(licSection.substring(0, 2000)); }

            // Проверки
            const checkSection = extractSection(/id="inspections"|Проверки организации/i, /id="contracts"|Госзакупки/i, 3000);
            if (checkSection.length > 50) { collected.sections.push('\n=== ПРОВЕРКИ (checko.ru) ==='); collected.sections.push(checkSection.substring(0, 2000)); }

            // Конкуренты
            const compSection = extractSection(/Конкуренты|Схожие по финансовым/i, /id="footer"|<footer/i, 4000);
            if (compSection.length > 50) { collected.sections.push('\n=== КОНКУРЕНТЫ (checko.ru) ==='); collected.sections.push(compSection.substring(0, 2500)); }

            // Зарплата и персонал
            const salSection = extractSection(/Средняя зарплата/i, /Конкуренты|id="footer"/i, 3000);
            if (salSection.length > 50) { collected.sections.push('\n=== ПЕРСОНАЛ И ЗАРПЛАТЫ (checko.ru) ==='); collected.sections.push(salSection.substring(0, 2000)); }

            // ОКВЭД
            const okvedSection = extractSection(/Виды деятельности по ОКВЭД/i, /Финансовая отчетность|Уплачены/i, 4000);
            if (okvedSection.length > 50) { collected.sections.push('\n=== ВИДЫ ДЕЯТЕЛЬНОСТИ (checko.ru) ==='); collected.sections.push(okvedSection.substring(0, 2500)); }

            console.log(`  [DEEP] checko.ru: собрано ${collected.sections.length} секций`);
          }
        } catch(e) { console.log('  [DEEP] checko error:', e.message); }
      }

      // Если rusprofile не дал данных — берём ИНН директора из параметра запроса
      // (currentCompanyData передаёт dirInn через query string)
      let dirInnForSearch = '';
      let dirNameForSearch = '';
      if (rpData && rpData.masruk && rpData.masruk[0]) {
        dirInnForSearch = rpData.masruk[0].inn || '';
        dirNameForSearch = rpData.masruk[0].name || '';
      }
      // Fallback: из checko (уже спарсен ранее)
      if (!dirInnForSearch && collected.company && collected.company.directorInn) {
        dirInnForSearch = collected.company.directorInn;
        dirNameForSearch = collected.company.director || '';
      }

      // 3. Связанные лица директора/учредителей (rusprofile.ru)
      if (dirInnForSearch) {
        try {
          const dirInn = dirInnForSearch;
          const dirName = dirNameForSearch;
          console.log(`  [DEEP] Поиск связанных лиц: ${dirName} (ИНН ${dirInn})`);

          // Ищем URL персоны через поиск rusprofile
          const rpPersonSearch = await httpGet(`https://www.rusprofile.ru/search?query=${dirInn}&type=person`);
          let personUrl = '';
          if (rpPersonSearch.status === 200) {
            const pLink = rpPersonSearch.body.match(/href="(\/person\/[^"]+)"/);
            if (pLink) personUrl = `https://www.rusprofile.ru${pLink[1]}`;
          }
          if (!personUrl) {
            console.log('  [DEEP] URL персоны не найден через поиск, пропускаем');
          }
          console.log(`  [DEEP] Страница персоны: ${personUrl || 'не найдена'}`);

          if (!personUrl) throw new Error('URL персоны не найден');
          const personResult = await httpGet(personUrl);
          if (personResult.status === 200) {
            const pHtml = personResult.body;
            // Извлекаем список компаний персоны
            const companiesSection = pHtml.substring(
              Math.max(0, pHtml.search(/Руководител|Учредител|Связанные компании/i)),
              pHtml.search(/<footer/i) > 0 ? pHtml.search(/<footer/i) : pHtml.length
            );
            const cleanPerson = companiesSection
              .replace(/<script[\s\S]*?<\/script>/gi, '')
              .replace(/<style[\s\S]*?<\/style>/gi, '')
              .replace(/<svg[\s\S]*?<\/svg>/gi, '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
              .replace(/\s+/g, ' ').trim();

            if (cleanPerson.length > 100) {
              collected.sections.push('\n=== СВЯЗАННЫЕ ЛИЦА: ' + dirName + ' (rusprofile.ru) ===');
              collected.sections.push(cleanPerson.substring(0, 4000));
              console.log(`  [DEEP] Связанные лица: ${cleanPerson.length} символов`);
            }
          }
        } catch(e) { console.log('  [DEEP] Связанные лица error:', e.message); }
      }

      // 4. Связанные компании директора на checko.ru/person/{inn}
      if (dirInnForSearch) {
        try {
          const dirInn = dirInnForSearch;
          console.log(`  [DEEP] checko.ru/person/${dirInn}...`);
          const personResult = await httpGet(`https://checko.ru/person/${dirInn}`);
          if (personResult.status === 200) {
            const pHtml = personResult.body;
            const companies = [];
            // Парсим ссылки на компании: href="/company/garni-1097232000293">ООО "ГАРНИ"
            const compLinkRegex = /href="\/company\/([^"]+?-(\d{13,15}))"[^>]*>([^<]+)/gi;
            let m;
            while ((m = compLinkRegex.exec(pHtml)) !== null) {
              const name = m[3].replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
              const ogrn = m[2];
              if (!companies.find(c => c.ogrn === ogrn) && !name.includes('Организации') && name.length > 2) {
                companies.push({ name, ogrn, slug: m[1] });
              }
            }
            // Определяем роли: "Руководитель ООО ГАРНИ", "Учредитель ООО ГАРНИ ГРУПП"
            const roleText = pHtml.match(/Руководитель[^<]{0,200}/gi) || [];
            const founderText = pHtml.match(/Учредитель[^<]{0,200}/gi) || [];
            companies.forEach(c => {
              const shortName = c.name.replace(/ООО|АО|ПАО/gi, '').replace(/["«»]/g, '').trim();
              if (roleText.some(r => r.includes(shortName))) c.role = 'Руководитель';
              if (founderText.some(r => r.includes(shortName))) c.role = (c.role ? c.role + ', ' : '') + 'Учредитель';
              if (!c.role) c.role = 'Связан';
            });
            // ИП
            const ipMatch = pHtml.match(/ИП\s+([^<,]+?)(?:,|\s*<)/i);
            if (ipMatch) {
              const ipName = 'ИП ' + ipMatch[1].replace(/&quot;/g, '"').trim();
              if (!companies.find(c => c.name === ipName)) {
                companies.push({ name: ipName, ogrn: '', role: 'ИП' });
              }
            }
            if (companies.length > 0) {
              collected.sections.push('\n=== АФФИЛИРОВАННЫЕ КОМПАНИИ РУКОВОДИТЕЛЯ (checko.ru/person/' + dirInn + ') ===');
              collected.sections.push(`Источник: https://checko.ru/person/${dirInn}`);
              collected.sections.push(`Руководитель ${dirNameForSearch} связан со следующими организациями:`);
              companies.forEach(c => {
                collected.sections.push(`  — ${c.name}${c.ogrn ? ' (ОГРН ' + c.ogrn + ')' : ''}${c.role ? ', роль: ' + c.role : ''}`);
              });
              console.log(`  [DEEP] checko.ru/person: найдено ${companies.length} связанных компаний`);
            }
          }
        } catch(e) { console.log('  [DEEP] checko person error:', e.message); }
      }

      // 6. Поиск однофамильцев (бывших учредителей, деловых связей)
      if (dirNameForSearch) {
        try {
          const dirName = dirNameForSearch;
          const lastName = dirName.split(' ')[0];
          if (lastName && lastName.length > 2) {
            const region = inn.substring(0, 2);
            console.log(`  [DEEP] Поиск однофамильцев: ${lastName} в регионе ${region}`);
            const searchUrl = `https://www.rusprofile.ru/search?query=${encodeURIComponent(lastName)}&type=person&region=${region}`;
            const searchResult = await httpGet(searchUrl);
            if (searchResult.status === 200) {
              const nameResults = [];
              const nameRegex = new RegExp(lastName + '\\s+\\S+\\s+\\S+', 'gi');
              let nm;
              while ((nm = nameRegex.exec(searchResult.body)) !== null && nameResults.length < 10) {
                const fullName = nm[0].replace(/<[^>]+>/g, '').trim();
                if (fullName !== dirName && !nameResults.includes(fullName) && fullName.length < 60) {
                  nameResults.push(fullName);
                }
              }
              if (nameResults.length > 0) {
                collected.sections.push('\n=== ОДНОФАМИЛЬЦЫ РУКОВОДИТЕЛЯ С ЮЛ/ИП (rusprofile.ru) ===');
                collected.sections.push(`Фамилия: ${lastName}, регион: ${region}`);
                nameResults.forEach(n => collected.sections.push(`  — ${n}`));
                console.log(`  [DEEP] Однофамильцы: найдено ${nameResults.length}`);
              }
            }
          }
        } catch(e) { console.log('  [DEEP] однофамильцы error:', e.message); }
      }

      // 7. Профиль компании в 2ГИС
      {
        try {
          const compNameSrc = (rpData && rpData.name) || (collected.company && collected.company.name) || '';
          const compName = compNameSrc.replace(/"/g, '');
          const addrSrc = (rpData && rpData.adress) || (collected.company && collected.company.adress) || '';
          const city = addrSrc.match(/г\.?\s*([^,]+)/i)?.[1] || 'Тюмень';
          console.log(`  [DEEP] 2ГИС: ${compName} ${city}`);
          const gisResult = await httpGet(`https://2gis.ru/search/${encodeURIComponent(compName + ' ' + city)}`);
          if (gisResult.status === 200) {
            const hasProfile = gisResult.body.includes(compName.substring(0, 15)) || gisResult.body.includes(inn);
            collected.sections.push('\n=== ПРОФИЛЬ В 2ГИС ===');
            collected.sections.push(`Поиск: ${compName} ${city}`);
            collected.sections.push(`Ссылка: https://2gis.ru/search/${encodeURIComponent(compName + ' ' + city)}`);
            collected.sections.push(hasProfile ? 'Компания найдена в 2ГИС' : 'Компания не найдена в 2ГИС');
            console.log(`  [DEEP] 2ГИС: ${hasProfile ? 'найдена' : 'не найдена'}`);
          }
        } catch(e) { console.log('  [DEEP] 2ГИС error:', e.message); }
      }

      // 8. Публичные страницы в VK
      {
        try {
          const compNameSrc2 = (rpData && rpData.name) || (collected.company && collected.company.name) || '';
          const compName = compNameSrc2.replace(/"/g, '').replace(/ООО|ОАО|ПАО|АО/gi, '').trim();
          console.log(`  [DEEP] VK: поиск ${compName}`);
          const vkResult = await httpGet(`https://vk.com/search?c%5Bq%5D=${encodeURIComponent(compName)}&c%5Bsection%5D=communities`);
          if (vkResult.status === 200) {
            const hasVK = vkResult.body.includes(compName.substring(0, 10));
            collected.sections.push('\n=== СОЦИАЛЬНЫЕ СЕТИ ===');
            collected.sections.push(`VK (поиск сообществ): ${hasVK ? 'Возможные совпадения найдены' : 'Сообщество компании не найдено'}`);
            collected.sections.push(`Ссылка поиска: https://vk.com/search?c%5Bq%5D=${encodeURIComponent(compName)}&c%5Bsection%5D=communities`);
            // Поиск персоны
            if (dirNameForSearch) {
              const dirName = dirNameForSearch;
              collected.sections.push(`VK (поиск руководителя ${dirName}): https://vk.com/search?c%5Bq%5D=${encodeURIComponent(dirName)}&c%5Bsection%5D=people`);
            }
            collected.sections.push('Instagram: поиск не выполнен (закрытая платформа, требуется авторизация)');
            collected.sections.push('Telegram: публичный поиск каналов/групп компании — выполните вручную на t.me');
            console.log(`  [DEEP] VK: ${hasVK ? 'найдена' : 'не найдена'}`);
          }
        } catch(e) { console.log('  [DEEP] VK error:', e.message); }
      }

      // 9. Упоминания в СМИ и каталоги
      {
        try {
          const compNameSrc3 = (rpData && (rpData.name_short || rpData.name)) || (collected.company && collected.company.name) || '';
          const compName = compNameSrc3.replace(/"/g, '"');
          console.log(`  [DEEP] СМИ: поиск "${compName}"`);
          // list-org.com
          const listOrgResult = await httpGet(`https://www.list-org.com/search?val=${encodeURIComponent(inn)}&type=inn`);
          if (listOrgResult.status === 200 && listOrgResult.body.includes(inn)) {
            collected.sections.push('\n=== УПОМИНАНИЯ В КАТАЛОГАХ И СМИ ===');
            collected.sections.push(`list-org.com: компания найдена — https://www.list-org.com/search?val=${inn}&type=inn`);
          }
          // tenderer.ru
          const tendererResult = await httpGet(`https://www.tenderer.ru/search?q=${encodeURIComponent(inn)}`);
          if (tendererResult.status === 200 && (tendererResult.body.includes(inn) || tendererResult.body.includes('Гарни'))) {
            collected.sections.push(`tenderer.ru: компания найдена — https://www.tenderer.ru/search?q=${inn}`);
          }
          console.log('  [DEEP] СМИ/каталоги проверены');
        } catch(e) { console.log('  [DEEP] СМИ error:', e.message); }
      }

      collected.success = true;
      collected.fullText = collected.sections.join('\n');
      console.log(`[DEEP] Итого: ${collected.fullText.length} символов данных`);

      res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
      res.end(JSON.stringify({ success: true, data: collected.fullText, company: collected.company }));

    } catch(e) {
      res.writeHead(500, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // === /health — мониторинг ===
  if (parsed.pathname === '/health') {
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({
      status: 'ok',
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      pid: process.pid
    }));
    return;
  }

  // === /parser/... — проксирование parser-api.com (WHITELIST путей) ===
  if (parsed.pathname.startsWith('/parser/')) {
    try {
      // Whitelist разрешённых эндпоинтов — защита от SSRF
      const ALLOWED_PARSER_PATHS = [
        '/parser/nalog_pb_api/search_org',
        '/parser/nalog_pb_api/search_fiz'
      ];
      const parsedUrl = url.parse(req.url);
      if (!ALLOWED_PARSER_PATHS.some(p => parsedUrl.pathname.startsWith(p))) {
        res.writeHead(403, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: 'Forbidden: path not allowed'}));
        return;
      }
      const apiUrl = PARSER_API + req.url;
      const result = await proxyGet(apiUrl);
      res.writeHead(result.status, {'Content-Type': 'application/json; charset=utf-8'});
      res.end(result.body);
    } catch(e) {
      res.writeHead(502, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: e.message}));
    }
    return;
  }

  // === /pb/... — проксирование pb.nalog.ru POST (WHITELIST путей) ===
  if (parsed.pathname.startsWith('/pb/')) {
    // Whitelist разрешённых эндпоинтов — защита от SSRF
    const ALLOWED_PB_PATHS = ['/search.html', '/company-search-result.json'];
    const rawPath = parsed.pathname.replace('/pb', '');
    if (!ALLOWED_PB_PATHS.some(p => rawPath.startsWith(p))) {
      res.writeHead(403, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: 'Forbidden: path not allowed'}));
      return;
    }
    const pbPath = rawPath;
    let postBody = '';
    let bodySize = 0;
    req.on('data', c => {
      bodySize += c.length;
      if (bodySize > MAX_POST_BODY) {
        res.writeHead(413, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: 'Request body too large'}));
        req.destroy();
        return;
      }
      postBody += c;
    });
    req.on('end', async () => {
      try {
        const data = await pbPost(pbPath, postBody);
        res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
        res.end(JSON.stringify(data));
      } catch(e) {
        res.writeHead(502, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: e.message}));
      }
    });
    return;
  }

  // === Статические файлы ===
  let filePath = parsed.pathname === '/' ? '/index.html' : parsed.pathname;
  filePath = path.join(__dirname, decodeURIComponent(filePath));

  // Защита от path traversal — проверяем что файл внутри проекта
  const resolvedPath = path.resolve(filePath);
  const resolvedDir = path.resolve(__dirname);
  if (!resolvedPath.startsWith(resolvedDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════════╗');
  console.log('  ║    НАЛОГОВЫЙ ЩИТ — Локальный сервер      ║');
  console.log('  ╠══════════════════════════════════════════╣');
  console.log(`  ║  Откройте: http://localhost:${PORT}          ║`);
  console.log('  ║                                          ║');
  console.log('  ║  Эндпоинты:                              ║');
  console.log('  ║  /api/company?inn=... — полные данные     ║');
  console.log('  ║  /parser/...         — parser-api.com    ║');
  console.log('  ║  /pb/...             — pb.nalog.ru       ║');
  console.log('  ╚══════════════════════════════════════════╝');
  console.log('');
  const sweetUrl = (process.env.LOCAL_LLM_BASE_URL || '').trim();
  const sweetModel = (process.env.LOCAL_LLM_MODEL || '').trim();
  if (sweetUrl) {
    console.log(`  [СВИТ] Модель: ${sweetModel || '?'} @ ${sweetUrl}`);
  } else {
    console.log('  [СВИТ] LOCAL_LLM_BASE_URL не задан — кнопка СВИТ не работает');
  }
  console.log('');
});

// Graceful shutdown
function gracefulShutdown(signal) {
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);
  server.close(() => {
    console.log('Server closed.');
    process.exit(0);
  });
  // Force close after 5 seconds
  setTimeout(() => {
    console.log('Forcing shutdown...');
    process.exit(1);
  }, 5000);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
