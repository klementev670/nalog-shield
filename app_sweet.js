// Тестовый запрос к локальной модели СВИТ (Qwen через VPN)
// Использует /api/sweet-test → LOCAL_LLM_BASE_URL из .env

async function generateSweetModelTest() {
  const data = (typeof currentCompanyData !== 'undefined') ? currentCompanyData : null;
  if (!data || !data.inn) {
    alert('Сначала загрузите данные о компании (введите ИНН)');
    return;
  }

  const btn = document.getElementById('btn-sweet-test');
  const container = document.getElementById('sweet-test-result');

  if (btn) { btn.disabled = true; btn.textContent = '⏳ СВИТ АНАЛИЗИРУЕТ...'; }

  if (container) {
    container.style.display = 'block';
    container.innerHTML =
      '<div style="padding:20px;border-radius:12px;background:linear-gradient(135deg,rgba(22,101,52,.07),rgba(21,128,61,.05));border-left:4px solid #166534;text-align:center">'
      + '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:16px;letter-spacing:1.5px;color:#166534;margin-bottom:10px">МОДЕЛЬ СВИТ В РАБОТЕ</div>'
      + '<div class="spinner" style="margin:0 auto 10px"></div>'
      + '<div style="font-size:12px;color:var(--gray)">Запрос к локальной модели через VPN. Ожидание до 6 минут.</div>'
      + '</div>';
  }

  const companyName = data.fullName || data.shortName || data.name || '';

  try {
    const localProxy = (location.protocol === 'file:' || !location.origin || location.origin === 'null')
      ? 'http://localhost:3000'
      : location.origin;

    // Передаём ВСЕ данные парсера чтобы модель могла их использовать
    const payload = {
      inn: data.inn,
      companyName,
      directorName: data.director || (data.masruk && data.masruk[0] && data.masruk[0].name) || '',
      founderNames: Array.isArray(data.masuchr) ? data.masuchr.map(u => u.name).filter(Boolean) : [],
      // Полные данные парсера
      parsedData: {
        ogrn:            data.ogrn || '',
        kpp:             data.kpp || '',
        dateReg:         data.dateReg || '',
        adress:          data.adress || '',
        okved:           data.okved || '',
        okved_name:      data.okved_name || '',
        statusORGDesc:   data.statusORGDesc || '',
        msp:             data.msp || '',
        capital:         data.capital || '',
        nalogName:       data.nalogName || '',
        income:          data.income || null,
        expense:         data.expense || null,
        profit:          data.profit || null,
        taxesPaid:       data.taxpay && data.taxpay[0] ? data.taxpay[0].taxsum : null,
        taxpayDetails:   data.taxpayDetails || [],
        employees:       data.employeeslist && data.employeeslist[0] ? data.employeeslist[0].count : null,
        arrears:         data.arrear && data.arrear[0] ? data.arrear[0].totalsum : (data.arrear && data.arrear.length === 0 ? 0 : null),
        taxRegime:       data.taxlist && data.taxlist[0] ? data.taxlist[0].taxName : '',
        arbitrTotal:     data.arbitrTotal || 0,
        arbitrPlaintiff: data.arbitrPlaintiffCount || 0,
        arbitrDefendant: data.arbitrDefendantCount || 0,
        fsspStatus:      data.fsspStatus || '',
        fsspAmount:      data.fsspAmount || 0,
        masruk:          data.masruk || [],
        masuchr:         data.masuchr || [],
        source:          data.source || ''
      }
    };

    const abortCtrl = new AbortController();
    const abortTimer = setTimeout(() => abortCtrl.abort(), 390000); // 6.5 мин
    const resp = await fetch(localProxy + '/api/sweet-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: abortCtrl.signal
    });
    clearTimeout(abortTimer);

    const result = await resp.json();
    if (result.error) throw new Error(result.error);

    let cleanText = (result.text || '')
      // убираем thinking-блоки
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      // убираем ```html ... ``` артефакты
      .replace(/```html\s*/gi, '')
      .replace(/```\s*/g, '')
      // убираем повторяющиеся заключительные фразы модели
      .replace(/Если вам нужно (больше|что-то|ещё)[^<]{0,300}/gi, '')
      .replace(/Если у вас (есть|возникнут)[^<]{0,300}/gi, '')
      .replace(/Пожалуйста, (дайте|сообщите)[^<]{0,300}/gi, '')
      .trim();

    // Конвертируем markdown в HTML если модель всё равно выдала markdown
    if (/^#{1,4}\s/m.test(cleanText) || /\*\*/.test(cleanText)) {
      cleanText = cleanText
        .replace(/^####\s+(.+)$/gm, '<h4>$1</h4>')
        .replace(/^###\s+(.+)$/gm, '<h3>$1</h3>')
        .replace(/^##\s+(.+)$/gm, '<h2>$1</h2>')
        .replace(/^#\s+(.+)$/gm, '<h2>$1</h2>')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.+?)\*/g, '<em>$1</em>')
        .replace(/^- (.+)$/gm, '<li>$1</li>')
        .replace(/(<li>.*<\/li>\n?)+/g, s => '<ul>' + s + '</ul>')
        .replace(/\n\n+/g, '</p><p>')
        .replace(/^(?!<)/, '<p>')
        .replace(/(?<!>)$/, '</p>');
    }

    let html = '<div style="padding:14px 16px;border-radius:12px;background:linear-gradient(135deg,#166534,#15803d);color:#fff;margin-bottom:14px">';
    html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px">';
    html +=   '<div>';
    html +=     '<div style="font-family:\'Bebas Neue\',sans-serif;font-size:20px;letter-spacing:2px">ТЕСТ МОДЕЛИ СВИТ — LOCAL LLM</div>';
    html +=     '<div style="font-size:12px;opacity:.85;margin-top:3px">' + (companyName || data.inn) + '</div>';
    html +=     '<div style="font-size:10px;opacity:.7;margin-top:5px">Модель: ' + (result.model || 'local');
    html +=     ' | Дата: ' + new Date().toLocaleDateString('ru-RU');
    if (result.tokens) {
      const t = result.tokens;
      const total = t.total_tokens || ((t.prompt_tokens || 0) + (t.completion_tokens || 0));
      if (total) html += ' | Токены: ' + total;
    }
    html +=     '</div>';
    html +=   '</div>';
    html +=   '<span style="background:rgba(255,255,255,.2);padding:4px 10px;border-radius:20px;font-size:11px;font-weight:700;white-space:nowrap">✅ СОЕДИНЕНИЕ OK</span>';
    html += '</div>';
    html += '</div>';
    html += '<div style="font-size:13px;line-height:1.8;color:var(--navy)">' + cleanText + '</div>';

    if (container) container.innerHTML = html;
  } catch (e) {
    console.error('[SWEET] Ошибка:', e);
    if (container) {
      container.innerHTML =
        '<div style="padding:16px;border-radius:12px;background:rgba(244,67,54,.06);border-left:4px solid var(--red)">'
        + '<div style="font-size:13px;font-weight:700;color:var(--red);margin-bottom:6px">&#9888; Ошибка модели СВИТ</div>'
        + '<div style="font-size:12px;color:var(--gray);line-height:1.6">' + (e.message || 'Неизвестная ошибка') + '</div>'
        + '<div style="margin-top:10px;font-size:11px;color:var(--gray)">Проверьте: <strong>LOCAL_LLM_BASE_URL</strong> в .env (IP вашего ПК по VPN + порт, напр. <code>http://10.x.x.x:11434/v1</code>). Модель Qwen должна быть запущена на ПК и принимать запросы.</div>'
        + '</div>';
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🧪 ПРОВЕРКА ТЕСТОВАЯ ЧЕРЕЗ МОДЕЛЬ СВИТ'; }
  }
}
