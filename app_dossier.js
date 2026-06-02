// ===== ДОСЬЕ ДОЛЖНОЙ ОСМОТРИТЕЛЬНОСТИ =====
const DD_GROUPS = {legal:'Документы контрагента', deal:'Документы по сделке', comm:'Переписка и договорённости', real:'Реальность сделки'};

function calcDossierReadiness() {
  const items = document.querySelectorAll('#check-dossier-card [data-dd]');
  if (!items.length) return 0;
  let total = 0, got = 0, criticalMissing = [];
  items.forEach(el => {
    const w = parseInt(el.dataset.w || '5', 10);
    total += w;
    if (el.checked) got += w;
    else if (w >= 10) criticalMissing.push((el.parentElement.textContent || '').trim());
  });
  const pct = total > 0 ? Math.round(got / total * 100) : 0;
  const pctEl = document.getElementById('dossier-pct');
  const labelEl = document.getElementById('dossier-label');
  const hintEl = document.getElementById('dossier-hint');
  const circle = document.getElementById('dossier-circle');
  if (!pctEl) return pct;
  pctEl.textContent = pct + '%';
  let level, color, hint;
  if (pct >= 85) { level = 'Досье полное — высокая защита'; color = 'var(--green)'; hint = 'Документов достаточно для защиты в спорах с ФНС и при банкротстве контрагента'; }
  else if (pct >= 60) { level = 'Досье на достаточном уровне'; color = 'var(--orange)'; hint = 'Доберите недостающие документы — это снизит риск претензий'; }
  else if (pct >= 30) { level = 'Досье неполное'; color = 'var(--red)'; hint = 'Высокий риск: при споре или банкротстве защититься будет трудно'; }
  else { level = 'Досье практически отсутствует'; color = '#7f1d1d'; hint = 'Критический риск: в случае проверки или банкротства контрагента вы беззащитны'; }
  labelEl.textContent = level;
  labelEl.style.color = color;
  if (criticalMissing.length && pct < 85) {
    hintEl.innerHTML = hint + '<br><span style="color:var(--red);font-weight:600">Критично отсутствуют:</span> ' + criticalMissing.slice(0, 3).join('; ');
  } else {
    hintEl.textContent = hint;
  }
  if (circle) circle.style.background = color;
  return pct;
}

document.addEventListener('change', e => {
  if (e.target && e.target.matches && e.target.matches('#check-dossier-card [data-dd]')) calcDossierReadiness();
});

function _dossierKey(inn) { return 'tax_shield_dossier_' + (inn || 'manual'); }

function _collectDossierItems() {
  const items = [];
  document.querySelectorAll('#check-dossier-card [data-dd]').forEach(el => {
    items.push({
      group: el.dataset.dd,
      label: (el.parentElement.textContent || '').trim(),
      weight: parseInt(el.dataset.w || '5', 10),
      checked: !!el.checked
    });
  });
  return items;
}

function saveDossier() {
  const innInput = document.getElementById('check-inn-input');
  const inn = (innInput && innInput.value || '').trim();
  if (!inn || inn.length < 10) { alert('Сначала введите ИНН контрагента в поле «Проверка по ИНН» — досье сохраняется по ИНН'); return; }
  const data = {
    inn,
    savedAt: new Date().toISOString(),
    readinessPct: calcDossierReadiness(),
    items: _collectDossierItems()
  };
  try {
    localStorage.setItem(_dossierKey(inn), JSON.stringify(data));
    alert('Досье сохранено для ИНН ' + inn + ' (' + data.readinessPct + '% готовности)');
  } catch(e) { alert('Ошибка сохранения: ' + e.message); }
}

function loadDossier() {
  const innInput = document.getElementById('check-inn-input');
  const inn = (innInput && innInput.value || '').trim();
  if (!inn || inn.length < 10) { alert('Введите ИНН контрагента в поле «Проверка по ИНН»'); return; }
  const raw = localStorage.getItem(_dossierKey(inn));
  if (!raw) { alert('Досье по ИНН ' + inn + ' не найдено'); return; }
  try {
    const data = JSON.parse(raw);
    const labels = {};
    (data.items || []).forEach(it => { labels[it.label] = it.checked; });
    document.querySelectorAll('#check-dossier-card [data-dd]').forEach(el => {
      const lbl = (el.parentElement.textContent || '').trim();
      if (labels.hasOwnProperty(lbl)) el.checked = !!labels[lbl];
    });
    calcDossierReadiness();
    const dt = new Date(data.savedAt).toLocaleString('ru-RU');
    alert('Загружено досье от ' + dt + ' (' + (data.readinessPct || 0) + '% готовности)');
  } catch(e) { alert('Ошибка загрузки: ' + e.message); }
}

function exportDossierPDF() {
  if (!window.jspdf) { alert('jsPDF не загружен'); return; }
  const innInput = document.getElementById('check-inn-input');
  const inn = (innInput && innInput.value || '').trim() || '—';
  const pct = calcDossierReadiness();
  const items = _collectDossierItems();

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('p', 'mm', 'a4');
  const W = 210, H = 297, M = 18;
  const navy = [46, 64, 120], gray = [136, 146, 164], white = [255, 255, 255], red = [200, 30, 30];

  doc.setFillColor.apply(doc, navy); doc.rect(0, 0, W, 28, 'F');
  doc.setTextColor.apply(doc, white); doc.setFontSize(15);
  doc.text('ДОСЬЕ ДОЛЖНОЙ ОСМОТРИТЕЛЬНОСТИ', M, 12);
  doc.setFontSize(9);
  doc.text('Налоговый щит  |  ст. 54.1 НК РФ  |  ' + new Date().toLocaleDateString('ru-RU'), M, 20);

  let y = 38;
  doc.setTextColor.apply(doc, navy); doc.setFontSize(11);
  doc.text('ИНН контрагента: ' + inn, M, y); y += 6;
  doc.text('Дата формирования: ' + new Date().toLocaleString('ru-RU'), M, y); y += 6;
  doc.setFontSize(12);
  doc.text('Готовность досье: ' + pct + '%', M, y); y += 4;
  doc.setDrawColor(220, 220, 220); doc.setFillColor(240, 240, 240);
  doc.roundedRect(M, y, 174, 6, 1.5, 1.5, 'FD');
  const fillColor = pct >= 85 ? [42, 157, 143] : pct >= 60 ? [255, 117, 31] : [200, 30, 30];
  doc.setFillColor.apply(doc, fillColor);
  doc.roundedRect(M, y, Math.max(174 * pct / 100, 1), 6, 1.5, 1.5, 'F');
  y += 14;

  Object.keys(DD_GROUPS).forEach(g => {
    const groupItems = items.filter(it => it.group === g);
    if (!groupItems.length) return;
    if (y > 250) { doc.addPage(); y = 20; }
    doc.setTextColor.apply(doc, navy); doc.setFontSize(12);
    doc.text(DD_GROUPS[g], M, y); y += 2;
    doc.setDrawColor.apply(doc, navy); doc.line(M, y, W - M, y); y += 6;
    doc.setFontSize(10);
    groupItems.forEach(it => {
      if (y > 275) { doc.addPage(); y = 20; }
      const mark = it.checked ? '[V]' : '[ ]';
      const color = it.checked ? [42, 157, 143] : gray;
      doc.setTextColor.apply(doc, color);
      const lines = doc.splitTextToSize(mark + '  ' + it.label, 174);
      doc.text(lines, M, y);
      y += lines.length * 5;
    });
    y += 4;
  });

  if (y > 230) { doc.addPage(); y = 20; }
  y += 4;
  doc.setFillColor(255, 240, 240);
  doc.rect(M, y, 174, 38, 'F');
  doc.setDrawColor.apply(doc, red); doc.setLineWidth(0.6);
  doc.line(M, y, M, y + 38);
  doc.setTextColor.apply(doc, red); doc.setFontSize(11);
  doc.text('Что грозит без первички и досье', M + 4, y + 8);
  doc.setTextColor.apply(doc, navy); doc.setFontSize(9);
  doc.text('- Снятие вычетов по НДС', M + 4, y + 16);
  doc.text('- Непризнание расходов (рост налога на прибыль / УСН)', M + 4, y + 22);
  doc.text('- Доначисление налогов и штрафы', M + 4, y + 28);
  doc.text('- При банкротстве контрагента - возврат денег по требованию управляющего', M + 4, y + 34);

  doc.setFontSize(8); doc.setTextColor.apply(doc, gray);
  doc.text('Сформировано системой «Налоговый щит»', M, H - 10);
  doc.text(new Date().toLocaleDateString('ru-RU'), W - M, H - 10, { align: 'right' });

  doc.save('dossier_' + inn + '_' + new Date().toISOString().slice(0, 10) + '.pdf');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', calcDossierReadiness);
} else {
  setTimeout(calcDossierReadiness, 0);
}

// ===== ВЫПИСКА ЕГРЮЛ ЧЕРЕЗ ЛОКАЛЬНЫЙ ПРОКСИ (без CORS) =====
// Перекрывает старую версию downloadEGRULPDF из app.js
window.downloadEGRULPDF = async function downloadEGRULPDF() {
  const innInput = document.getElementById('twin-inn');
  const inn = (innInput && innInput.value || '').trim();
  if (!inn || !/^\d{10,12}$/.test(inn)) { alert('Введите корректный ИНН (10 или 12 цифр)'); return; }

  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.3);z-index:999';
  const statusDiv = document.createElement('div');
  statusDiv.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#fff;padding:30px 40px;border-radius:14px;box-shadow:0 8px 40px rgba(0,0,0,.2);z-index:1000;text-align:center;font-family:Montserrat,sans-serif;min-width:280px';
  statusDiv.innerHTML = '<div class="spinner" style="width:40px;height:40px;border:4px solid #E2E8F0;border-top-color:#FF751F;border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 12px"></div><div id="egrul-msg" style="font-size:14px;font-weight:600;color:#2E4078">Запрос выписки ЕГРЮЛ через ФНС…</div><div style="font-size:11px;color:#8892A4;margin-top:6px">ИНН: ' + inn + '<br>Это занимает 5–25 секунд</div>';
  document.body.appendChild(overlay);
  document.body.appendChild(statusDiv);

  try {
    const url = (location.protocol === 'file:' ? 'http://localhost:3000' : '') + '/api/egrul-pdf?inn=' + encodeURIComponent(inn);
    const resp = await fetch(url);
    if (!resp.ok) {
      let msg = 'HTTP ' + resp.status;
      try { const j = await resp.json(); if (j.error) msg = j.error; } catch(e) {}
      throw new Error(msg);
    }
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('pdf')) throw new Error('Сервер вернул не PDF: ' + ct);
    const blob = await resp.blob();
    const dl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dl;
    a.download = 'EGRUL_' + inn + '.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(dl);
    statusDiv.innerHTML = '<div style="font-size:28px;margin-bottom:8px">✔</div><div style="font-size:14px;font-weight:600;color:#16A34A">Выписка ЕГРЮЛ скачана</div><div style="font-size:11px;color:#8892A4;margin-top:6px">Источник: egrul.nalog.ru (ФНС)</div>';
    setTimeout(() => { try { document.body.removeChild(statusDiv); document.body.removeChild(overlay); } catch(e){} }, 2000);
  } catch(e) {
    console.warn('EGRUL via proxy error:', e.message);
    statusDiv.innerHTML = '<div style="font-size:14px;font-weight:600;color:var(--orange,#FF751F);margin-bottom:10px">Не удалось получить выписку с egrul.nalog.ru</div><div style="font-size:12px;color:#8892A4;margin-bottom:14px">' + (e.message || '') + '<br>Сейчас сформируем выписку из загруженных данных…</div>';
    setTimeout(() => {
      try { document.body.removeChild(statusDiv); document.body.removeChild(overlay); } catch(err){}
      if (typeof generateLocalEGRUL === 'function') generateLocalEGRUL();
    }, 1500);
  }
};
