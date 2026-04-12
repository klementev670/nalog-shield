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

const PORT = process.env.PORT || 3000;
const PARSER_API = 'https://parser-api.com';
const PB_NALOG = 'https://pb.nalog.ru';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css',
  '.js': 'application/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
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
function httpGet(targetUrl) {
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
      // Обработка редиректов
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const redirectUrl = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, targetUrl).href;
        httpGet(redirectUrl).then(resolve).catch(reject);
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

  // ОГРН
  const ogrnMeta = html.match(/ОГРН\s+(1\d{12})/);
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
    const months = {'января':'01','февраля':'02','марта':'03','апреля':'04','мая':'05','июня':'06',
      'июля':'07','августа':'08','сентября':'09','октября':'10','ноября':'11','декабря':'12'};
    const parts = taxDateMatch[1].split(/\s+/);
    if (parts.length === 3 && months[parts[1]]) {
      result.dateRegNO = parts[0].padStart(2, '0') + '.' + months[parts[1]] + '.' + parts[2];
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
    // Должность
    const posMatch = block.match(/chief-title">(\w[^<]{2,30})<\/span>\s*<span class="company-info/);
    const position = posMatch ? posMatch[1].trim() : '';
    // ФИО и ИНН из ссылки "/person/name-INNINNINN"
    const personMatch = block.match(/\/person\/[^"]*?(\d{12})"[\s\S]{0,300}?margin-right[^>]*>([^<]+)/);
    if (personMatch) {
      result.masruk = [{
        name: decodeHTML(personMatch[2]).trim(),
        inn: personMatch[1],
        position: position || 'Директор'
      }];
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
      const months = {'января':'01','февраля':'02','марта':'03','апреля':'04','мая':'05','июня':'06',
        'июля':'07','августа':'08','сентября':'09','октября':'10','ноября':'11','декабря':'12'};
      const parts = mspDate[1].split(/\s+/);
      if (parts.length === 3 && months[parts[1]]) {
        result.mspDate = parts[0].padStart(2, '0') + '.' + months[parts[1]] + '.' + parts[2];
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

  // Шаг 1: Поиск — получаем URL карточки
  const searchResult = await httpGet(`https://www.rusprofile.ru/search?query=${inn}&type=ul`);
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

  // Шаг 2: Получаем полную карточку
  const cardUrl = `https://www.rusprofile.ru${bestLink}`;
  console.log(`  [rusprofile] Карточка: ${cardUrl}`);
  const cardResult = await httpGet(cardUrl);
  if (cardResult.status !== 200) throw new Error('rusprofile card failed: ' + cardResult.status);

  // Проверяем что ИНН на странице совпадает с запрошенным
  const pageInn = cardResult.body.match(/clip_inn[^>]*>(\d{10,12})/);
  if (pageInn && pageInn[1] !== inn) {
    console.log(`  [rusprofile] ИНН не совпадает: найден ${pageInn[1]}, нужен ${inn}. Ищем дальше...`);
    // Пробуем другие ссылки
    for (const link of allLinks) {
      const m = link.match(/href="(\/id\/\d+)"/);
      if (m && m[1] !== bestLink) {
        const altResult = await httpGet(`https://www.rusprofile.ru${m[1]}`);
        if (altResult.status === 200) {
          const altInn = altResult.body.match(/clip_inn[^>]*>(\d{10,12})/);
          if (altInn && altInn[1] === inn) {
            console.log(`  [rusprofile] Найдена правильная карточка: ${m[1]}`);
            const rpResult = parseRusprofileHTML(altResult.body, inn);
            rpResult._rpUrl = m[1];
            rpResult._rpBody = altResult.body;
            return rpResult;
          }
        }
      }
    }
    // Компания не найдена на rusprofile — не используем неправильные данные
    throw new Error('Компания с ИНН ' + inn + ' не найдена на rusprofile.ru (найден другой ИНН: ' + pageInn[1] + ')');
  }

  const rpResult = parseRusprofileHTML(cardResult.body, inn);
  rpResult._rpUrl = bestLink;
  rpResult._rpBody = cardResult.body;
  return rpResult;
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
  const addrMatch = html.match(/(\d{6},\s*[^<"]{10,120})/);
  if (addrMatch) fin.address = decodeHTML(addrMatch[1]).replace(/\s*-\s*Директор.*$/, '').replace(/\s*-\s*Реквизиты.*$/, '').trim();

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
    const months = {'января':'01','февраля':'02','марта':'03','апреля':'04','мая':'05','июня':'06','июля':'07','августа':'08','сентября':'09','октября':'10','ноября':'11','декабря':'12'};
    const dp = fin.dateRegRaw.match(/(\d{1,2})\s+(\S+)\s+(\d{4})/);
    if (dp && months[dp[2]]) {
      fin.dateReg = dp[1].padStart(2, '0') + '.' + months[dp[2]] + '.' + dp[3];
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

  // Попытка 1: просто ОГРН (основной формат checko.ru)
  console.log(`  [checko] Запрос: /company/${ogrn}`);
  let result = await httpGet(`https://checko.ru/company/${ogrn}`);

  // Попытка 2: имя + ОГРН (старый формат)
  if (result.status !== 200 && name) {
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
      console.log(`  [checko] Загрузка арбитражных дел: /company/${ogrn}/legal-cases/data`);
      const arbResult = await httpGet(`https://checko.ru/company/${ogrn}/legal-cases/data`);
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

// Полный сбор данных о компании: pb.nalog.ru → rusprofile.ru + checko.ru (fallback)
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
      const rpResult = await fetchFromRusprofile(inn);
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

  // Если rusprofile не нашёл — создаём базовый объект из parser-api данных
  if (!rpData) {
    console.log(`  [fallback] Создаём объект из parser-api + checko.ru`);
    rpData = { inn, success: true, source: 'parser-api.com' };
    // Пробуем получить базовые данные из parser-api (с проверкой лимита)
    try {
      const parserResp = await new Promise((resolve, reject) => {
        https.get(`https://parser-api.com/parser/nalog_pb_api/search_org?key=1647a4568eb6e0964732db20597724af&inn=${inn}`, res => {
          let body = '';
          res.on('data', c => body += c);
          res.on('end', () => { try { resolve(JSON.parse(body)); } catch(e) { reject(e); } });
        }).on('error', reject);
      });
      // Проверяем лимит — если исчерпан, не пытаемся парсить
      if (parserResp.error_code === 40305) {
        console.log(`  [parser-api] Лимит запросов исчерпан — пропускаем, используем checko.ru`);
      } else if (parserResp.success && parserResp.org && parserResp.org.length > 0) {
        const o = parserResp.org[0];
        // Копируем ВСЕ доступные поля из parser-api
        rpData.name = o.name || '';
        rpData.name_short = o.name_short || o.abbreviated_name || '';
        rpData.okved = o.okved || '';
        rpData.okved_name = o.okved_name || '';
        rpData.adress = o.address || o.adress || '';
        // Реквизиты
        if (o.ogrn) rpData.ogrn = o.ogrn;
        if (o.kpp) rpData.kpp = o.kpp;
        if (o.dateReg) rpData.dateReg = o.dateReg;
        if (o.dateRegNO) rpData.dateRegNO = o.dateRegNO;
        if (o.nalogName) rpData.nalogName = o.nalogName;
        if (o.noReg) rpData.noReg = o.noReg;
        if (o.capital) rpData.capital = o.capital;
        if (o.statusORG) rpData.statusORG = o.statusORG;
        if (o.statusORGDesc) rpData.statusORGDesc = o.statusORGDesc;
        // Руководитель и учредители
        if (o.masruk && o.masruk.length > 0) rpData.masruk = o.masruk;
        if (o.masuchr && o.masuchr.length > 0) rpData.masuchr = o.masuchr;
        // Финансовые данные
        if (o.taxpay) rpData.taxpay = o.taxpay;
        if (o.employeeslist) rpData.employeeslist = o.employeeslist;
        if (o.taxlist) rpData.taxlist = o.taxlist;
        if (o.arrear) rpData.arrear = o.arrear;
        if (o.income) rpData.income = o.income;
        if (o.expense) rpData.expense = o.expense;
        // ЭДО, МСП
        if (o.edo) rpData.edo = o.edo;
        if (o.msp) rpData.msp = o.msp;
        if (o.mspDate) rpData.mspDate = o.mspDate;
        if (o.formationMethod) rpData.formationMethod = o.formationMethod;
        console.log(`  [parser-api] Полные данные: ${rpData.name}, ОГРН: ${rpData.ogrn || '—'}, dateReg: ${rpData.dateReg || '—'}, masruk: ${(rpData.masruk||[]).length}`);
      }
    } catch(e) { console.log(`  parser-api fallback error: ${e.message}`); }
  }

  // Попытка 3: checko.ru (финансовые данные + реквизиты если rusprofile не дал)
  // Сначала ищем ОГРН через checko поиск если нет
  if (rpData && !rpData.ogrn) {
    try {
      const searchUrl = `https://checko.ru/search?query=${inn}`;
      const searchRes = await httpGet(searchUrl);
      if (searchRes.status === 200) {
        const ogrnMatch = searchRes.body.match(/\/company\/(\d{13})/);
        if (ogrnMatch) {
          rpData.ogrn = ogrnMatch[1];
          console.log(`  [checko] ОГРН найден через поиск: ${rpData.ogrn}`);
        }
      }
    } catch(e) {}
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
  if (rpData && !rpData.income && !rpData.taxpay) {
    try {
      const companyName = rpData.name || '';
      const inn = rpData.inn;
      const OPENAI_KEY = '${OPENAI_KEY_PLACEHOLDER}';

      console.log(`  [GPT-finance] Запрос финансов через GPT для ${companyName}...`);

      const prompt = `Найди финансовые показатели компании "${companyName}" ИНН ${inn} ОГРН ${rpData.ogrn || ''}. Мне нужны ТОЛЬКО числа в формате JSON, без пояснений:
{"income": выручка_руб, "expense": расходы_руб, "taxesPaid": уплаченные_налоги_руб, "employeeCount": численность, "arrears": недоимка_руб, "profit": чистая_прибыль_руб, "taxRegime": "название режима", "year": год_данных}
Ищи на pb.nalog.ru, checko.ru, rusprofile.ru, list-org.com. Если данных нет — поставь 0. Верни ТОЛЬКО JSON.`;

      const payload = JSON.stringify({
        model: 'gpt-4o-mini',
        tools: [{ type: 'web_search_preview' }],
        input: prompt,
        temperature: 0
      });

      const gptResult = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'api.openai.com', port: 443,
          path: '/v1/responses', method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer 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',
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
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(200); res.end(); return; }

  const parsed = url.parse(req.url, true);

  // === /api/company?inn=... — полные данные с pb.nalog.ru ===
  if (parsed.pathname === '/api/company') {
    const inn = parsed.query.inn;
    if (!inn) {
      res.writeHead(400, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: 'inn required'}));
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

  // === /api/ai — проксирование запросов к OpenAI GPT (с агентным веб-поиском) ===
  if (parsed.pathname === '/api/ai') {
    let postBody = '';
    req.on('data', c => postBody += c);
    req.on('end', async () => {
      try {
        const { apiKey, prompt, model, webSearch } = JSON.parse(postBody);
        if (!apiKey || !prompt) {
          res.writeHead(400, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'apiKey and prompt required'}));
          return;
        }

        const useModel = model || 'gpt-4o';
        // web_search_preview поддерживается только gpt-4o и gpt-4o-mini
        const supportsWebSearch = useModel.startsWith('gpt-4o');
        const useWebSearch = webSearch !== false && supportsWebSearch;
        console.log(`[AI] Запрос к ${useModel}, веб-поиск: ${useWebSearch ? 'ДА' : 'нет'}, промпт: ${prompt.length} символов`);

        let payload, apiPath;

        if (useWebSearch) {
          // === Responses API с web_search_preview (агентный поиск) ===
          apiPath = '/v1/responses';
          payload = JSON.stringify({
            model: useModel,
            tools: [{ type: 'web_search_preview' }],
            instructions: 'Ты составляешь аналитический отчёт о компании по открытым публичным реестрам. Выполняй несколько веб-поисков для сбора данных из разных источников. Ищи на rusprofile.ru, checko.ru, kad.arbitr.ru, 2gis.ru. На rusprofile.ru найди все связанные компании руководителя. Отвечай подробно на русском. HTML формат (h3, table, ul, li, strong, p). НЕ markdown. Минимум 4000 слов. Указывай источники со ссылками.',
            input: prompt,
            temperature: 0.4,
            max_output_tokens: 16000
          });
        } else {
          // === Chat Completions API (без поиска) ===
          apiPath = '/v1/chat/completions';
          payload = JSON.stringify({
            model: useModel,
            messages: [
              { role: 'system', content: 'Ты — профессиональный аналитик-исследователь. Отвечай подробно, структурированно, на русском языке. Используй HTML-разметку для форматирования (h3, p, ul, li, strong, em). Не используй markdown.' },
              { role: 'user', content: prompt }
            ],
            max_tokens: 32000,
            temperature: 0.3
          });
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

        aiReq.setTimeout(180000, () => {
          aiReq.destroy();
          res.writeHead(504, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: 'Таймаут запроса к OpenAI (3 мин)'}));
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
      // Fallback: попробуем получить из parser-api если rusprofile не отдал
      if (!dirInnForSearch) {
        try {
          const pResp = await proxyGet(`https://parser-api.com/parser/nalog_pb_api/search_org?key=1647a4568eb6e0964732db20597724af&inn=${inn}`);
          if (pResp.status === 200) {
            const pData = JSON.parse(pResp.body);
            if (pData.success && pData.org && pData.org[0] && pData.org[0].masruk && pData.org[0].masruk[0]) {
              dirInnForSearch = pData.org[0].masruk[0].inn || '';
              dirNameForSearch = pData.org[0].masruk[0].name || '';
              console.log(`  [DEEP] Директор из parser-api: ${dirNameForSearch} (${dirInnForSearch})`);
            }
          }
        } catch(e) {}
      }
      // Ещё fallback: из checko (уже спарсен ранее)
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

      // 4. Данные search_fiz через parser-api.com (кол-во компаний по ИНН физлица)
      if (dirInnForSearch) {
        try {
          const fizUrl = `https://parser-api.com/parser/nalog_pb_api/search_fiz?key=1647a4568eb6e0964732db20597724af&inn=${dirInnForSearch}`;
          const fizResult = await proxyGet(fizUrl);
          if (fizResult.status === 200) {
            const fizData = JSON.parse(fizResult.body);
            if (fizData.success) {
              collected.sections.push('\n=== ДАННЫЕ О ФИЗЛИЦЕ-РУКОВОДИТЕЛЕ (parser-api.com/ФНС) ===');
              if (fizData.director && fizData.director.length > 0) {
                collected.sections.push('Является руководителем:');
                fizData.director.forEach(d => {
                  collected.sections.push(`  — ${d.name || ''} (ИНН ${d.inn || ''}), ОГРН ${d.ogrn || ''}, статус: ${d.statusORGDesc || d.statusIPDesc || 'действующая'}`);
                });
              }
              if (fizData.owner && fizData.owner.length > 0) {
                collected.sections.push('Является учредителем:');
                fizData.owner.forEach(o => {
                  collected.sections.push(`  — ${o.name || ''} (ИНН ${o.inn || ''}), ОГРН ${o.ogrn || ''}, статус: ${o.statusORGDesc || 'действующая'}`);
                });
              }
            }
          }
        } catch(e) { console.log('  [DEEP] search_fiz error:', e.message); }
      }

      // 5. Связанные компании директора на checko.ru/person/{inn}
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

  // === /parser/... — проксирование parser-api.com ===
  if (parsed.pathname.startsWith('/parser/')) {
    try {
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

  // === /pb/... — проксирование pb.nalog.ru POST ===
  if (parsed.pathname.startsWith('/pb/')) {
    const pbPath = parsed.pathname.replace('/pb', '');
    let postBody = '';
    req.on('data', c => postBody += c);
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
});
