// =============================================================================
// АФХД — Анализ финансово-хозяйственной деятельности
// Нормативная база:
//   • Постановление Правительства РФ № 367 от 25.06.2003 (методика финанализа АУ)
//   • Приказ Минфина РФ № 66н от 02.07.2010 (формы бух. отчётности)
//   • Приказ ФНС № ММ-3-06/333@ (12 критериев самостоятельной оценки рисков)
//   • Приказ ФНС № ЕД-7-31/1041@ (расширенные критерии)
// =============================================================================

(function(){
  'use strict';

  // ---------- Утилиты форматирования и подсветки ----------
  const fmtMoney = (v) => (v || v === 0)
    ? Number(v).toLocaleString('ru-RU', {maximumFractionDigits: 0}) + ' ₽'
    : '—';
  const fmtNum = (v, d) => (v != null && isFinite(v))
    ? Number(v).toLocaleString('ru-RU', {minimumFractionDigits: d || 0, maximumFractionDigits: d || 2})
    : '—';
  const fmtPct = (v, d) => (v != null && isFinite(v))
    ? Number(v).toFixed(d != null ? d : 1) + ' %'
    : '—';

  // Статус ячейки по диапазону (green/yellow/red)
  const grade = (value, thresholds) => {
    // thresholds = { green: [min,max], yellow: [min,max], inverse: false }
    if (value == null || !isFinite(value)) return 'na';
    const inGreen = thresholds.green && value >= thresholds.green[0] && value <= thresholds.green[1];
    const inYellow = thresholds.yellow && value >= thresholds.yellow[0] && value <= thresholds.yellow[1];
    if (inGreen) return 'green';
    if (inYellow) return 'yellow';
    return 'red';
  };
  const colorFor = (g) => ({green: '#16A34A', yellow: '#CA8A04', red: '#DC2626', na: '#999'}[g] || '#333');
  const labelFor = (g) => ({green: 'Норма', yellow: 'Внимание', red: 'Риск', na: 'Нет данных'}[g] || '');

  // ---------- Сбор контекста ----------
  function collectAFHDContext() {
    const company = (typeof currentCompanyData !== 'undefined' && currentCompanyData) ? currentCompanyData : {};
    const buh = window.buhReports || {};
    const years = Object.keys(buh)
      .map(Number)
      .filter(y => buh[y] && (buh[y].assets > 0 || buh[y].revenue > 0))
      .sort((a,b) => a - b);
    const latest = years.length ? buh[years[years.length - 1]] : null;
    const prev   = years.length > 1 ? buh[years[years.length - 2]] : null;
    return {
      company,
      buh, years, latest, prev,
      rsv:  window.rsvData  || {},
      ndfl: window.ndflData || {},
      osv:  window.osvData  || null,
      decl: window.taxDeclarations || {},
      hasData: !!latest
    };
  }

  // ---------- Расчёт коэффициентов (ПП РФ № 367) ----------
  function calcCoefficients(b) {
    if (!b) return null;
    const r = {};
    const safe = (n, d) => (d && isFinite(d) && d !== 0) ? n / d : null;

    // К1 — Абсолютная ликвидность (норма ≥ 0,2)
    r.K1 = safe(b.cash, b.shortTermLiab);
    // К2 — Текущая ликвидность (норма ≥ 2,0; приемлемо ≥ 1,5)
    r.K2 = safe(b.currentAssets, b.shortTermLiab);
    // К3 — Обеспеченность обязательств активами (норма ≥ 1)
    const totalLiab = (b.longTermLiab || 0) + (b.shortTermLiab || 0);
    r.K3 = safe((b.assets || 0) - (b.receivables || 0), totalLiab);
    // К4 — Степень платежеспособности по тек. обяз. (мес., норма < 3)
    const avgMonthlyRev = b.revenue ? b.revenue / 12 : null;
    r.K4 = safe(b.shortTermLiab, avgMonthlyRev);
    // К5 — Коэффициент автономии (норма ≥ 0,5)
    r.K5 = safe(b.equity, b.assets);
    // К6 — Обеспеченность СОС (норма ≥ 0,1)
    const sos = (b.equity || 0) - ((b.assets || 0) - (b.currentAssets || 0));
    r.K6 = safe(sos, b.currentAssets);

    // Рентабельность
    r.ROS = b.revenue ? safe(b.netProfit, b.revenue) * 100 : null;
    r.ROA = b.assets  ? safe(b.netProfit, b.assets)  * 100 : null;
    r.ROE = b.equity  ? safe(b.netProfit, b.equity)  * 100 : null;
    r.grossMargin = b.revenue ? safe(b.revenue - (b.costOfSales || 0), b.revenue) * 100 : null;

    // Оборачиваемость
    r.assetTurnover = safe(b.revenue, b.assets);
    r.receivableDays = safe((b.receivables || 0) * 365, b.revenue);
    r.payableDays    = safe((b.payables    || 0) * 365, b.costOfSales || b.revenue);
    r.inventoryDays  = safe((b.inventories || 0) * 365, b.costOfSales || b.revenue);
    r.operatingCycle = (r.inventoryDays != null && r.receivableDays != null)
      ? r.inventoryDays + r.receivableDays : null;
    r.financialCycle = (r.operatingCycle != null && r.payableDays != null)
      ? r.operatingCycle - r.payableDays : null;

    // Z-Altman (4-факторная для непубличных, 1995)
    const T1 = safe(b.currentAssets - (b.shortTermLiab || 0), b.assets);
    const T2 = safe(b.retainedEarnings, b.assets);
    const T3 = safe(b.profitBeforeTax, b.assets);
    const T4 = safe(b.equity, totalLiab);
    r.zAltman = (T1 != null && T2 != null && T3 != null && T4 != null)
      ? 6.56*T1 + 3.26*T2 + 6.72*T3 + 1.05*T4 : null;

    // Беликов-Давыдов (Иркутская модель)
    const K_bd_1 = safe(b.currentAssets - (b.shortTermLiab || 0), b.assets);
    const K_bd_2 = safe(b.netProfit, b.equity);
    const K_bd_3 = safe(b.revenue, b.assets);
    const K_bd_4 = safe(b.netProfit, b.costOfSales);
    r.zBelikov = (K_bd_1 != null && K_bd_2 != null && K_bd_3 != null && K_bd_4 != null)
      ? 8.38*K_bd_1 + K_bd_2 + 0.054*K_bd_3 + 0.63*K_bd_4 : null;

    return r;
  }

  // ---------- Подсветка коэффициентов по ПП 367 ----------
  const COEF_THRESHOLDS = {
    K1: { green: [0.2, 999],   yellow: [0.1, 0.2] },
    K2: { green: [2.0, 999],   yellow: [1.5, 2.0] },
    K3: { green: [1.0, 999],   yellow: [0.85, 1.0] },
    K4: { green: [0, 3],       yellow: [3, 12], inverse: true }, // меньше — лучше
    K5: { green: [0.5, 999],   yellow: [0.3, 0.5] },
    K6: { green: [0.1, 999],   yellow: [0, 0.1] },
  };

  // ---------- Шаблоны рендера ----------
  const card = (title, body, anchor) => `
    <div class="card afhd-block" ${anchor ? 'id="afhd-' + anchor + '"' : ''}>
      <div class="card-title">
        <div class="icon" style="background:var(--orange)">${title.icon || '📊'}</div>
        ${title.text}
      </div>
      ${title.note ? '<p style="font-size:11px;color:var(--gray);margin:-8px 0 14px;line-height:1.5">' + title.note + '</p>' : ''}
      ${body}
    </div>
  `;

  const metricRow = (label, value, status, note) => {
    const color = status ? colorFor(status) : '#333';
    const badge = status && status !== 'na'
      ? '<span style="display:inline-block;padding:2px 8px;border-radius:8px;background:' + color + '22;color:' + color + ';font-size:10px;font-weight:700;margin-left:8px">' + labelFor(status) + '</span>'
      : '';
    return `
      <tr>
        <td style="padding:8px 12px;font-size:12px">${label}</td>
        <td style="padding:8px 12px;text-align:right;font-weight:700;color:${color}">${value}${badge}</td>
        ${note ? '<td style="padding:8px 12px;font-size:11px;color:var(--gray)">' + note + '</td>' : '<td></td>'}
      </tr>
    `;
  };

  const tableWrap = (rows) => `
    <div class="batch-table-wrap" style="margin-top:8px">
      <table class="batch-table" style="width:100%">
        <thead><tr>
          <th style="text-align:left">Показатель</th>
          <th style="text-align:right">Значение</th>
          <th style="text-align:left">Норматив / комментарий</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  // ---------- БЛОК 1: Профиль компании ----------
  function renderProfile(ctx) {
    const c = ctx.company || {};
    const l = ctx.latest;
    const yrs = ctx.years.length ? ctx.years.join(', ') : 'нет загруженной отчётности';
    return card({icon:'🏢', text:'1. ПРОФИЛЬ КОМПАНИИ', note:'Источники: ЕГРЮЛ, pb.nalog.ru, загруженные отчёты'},
      tableWrap(
        metricRow('Наименование', c.fullName || c.shortName || c.name || '—') +
        metricRow('ИНН',          c.inn || '—') +
        metricRow('ОКВЭД',        (c.okved || '—') + (c.okved_name ? ' — ' + c.okved_name : '')) +
        metricRow('Налоговый режим', c.taxRegime || '—') +
        metricRow('Численность (последняя)', c.employeeCount || '—') +
        metricRow('Дата регистрации', c.dateReg || '—') +
        metricRow('Уставный капитал', l && l.charterCapital ? fmtMoney(l.charterCapital) : (c.capital ? fmtMoney(c.capital) : '—')) +
        metricRow('Загружено лет отчётности', yrs) +
        metricRow('Статус ФНС', c.statusDesc || c.status || '—')
      ),
      'profile'
    );
  }

  // ---------- БЛОК 2: Ликвидность (ПП 367, К1-К3) ----------
  function renderLiquidity(ctx, k) {
    if (!ctx.latest) return placeholderBlock('2. ЛИКВИДНОСТЬ', '💧');
    const b = ctx.latest;
    const rows =
      metricRow('К1 — Абсолютная ликвидность',
        fmtNum(k.K1, 2),
        grade(k.K1, COEF_THRESHOLDS.K1),
        'Денежные средства / Краткосрочные обязательства. Норма ≥ 0,2 (ПП 367)') +
      metricRow('К2 — Текущая ликвидность',
        fmtNum(k.K2, 2),
        grade(k.K2, COEF_THRESHOLDS.K2),
        'Оборотные активы / Краткосрочные обязательства. Норма ≥ 2,0; приемлемо ≥ 1,5') +
      metricRow('К3 — Обеспеченность обязательств активами',
        fmtNum(k.K3, 2),
        grade(k.K3, COEF_THRESHOLDS.K3),
        '(Активы – ДЗ) / Все обязательства. Норма ≥ 1,0') +
      metricRow('Чистый оборотный капитал',
        fmtMoney((b.currentAssets || 0) - (b.shortTermLiab || 0)),
        ((b.currentAssets || 0) - (b.shortTermLiab || 0)) > 0 ? 'green' : 'red',
        'ОА – КО. Положительный = «подушка» ликвидности');
    return card({icon:'💧', text:'2. ЛИКВИДНОСТЬ', note:'ПП РФ № 367 от 25.06.2003, п. 6'}, tableWrap(rows), 'liquidity');
  }

  // ---------- БЛОК 3: Финансовая устойчивость (К5, К6) ----------
  function renderStability(ctx, k) {
    if (!ctx.latest) return placeholderBlock('3. ФИНАНСОВАЯ УСТОЙЧИВОСТЬ', '🏛');
    const b = ctx.latest;
    const debtToEquity = ((b.longTermLiab || 0) + (b.shortTermLiab || 0)) / (b.equity || 1);
    const rows =
      metricRow('К5 — Коэффициент автономии',
        fmtNum(k.K5, 2),
        grade(k.K5, COEF_THRESHOLDS.K5),
        'Собственный капитал / Активы. Норма ≥ 0,5') +
      metricRow('К6 — Обеспеченность СОС',
        fmtNum(k.K6, 2),
        grade(k.K6, COEF_THRESHOLDS.K6),
        '(СК – ВнА) / ОА. Норма ≥ 0,1') +
      metricRow('Финансовый рычаг (D/E)',
        fmtNum(debtToEquity, 2),
        debtToEquity < 1 ? 'green' : (debtToEquity < 2 ? 'yellow' : 'red'),
        'Обязательства / СК. Норма < 1; критично > 2') +
      metricRow('Собственный капитал',
        fmtMoney(b.equity),
        (b.equity || 0) > 0 ? 'green' : 'red',
        'Отрицательный СК — признак несостоятельности');
    return card({icon:'🏛', text:'3. ФИНАНСОВАЯ УСТОЙЧИВОСТЬ', note:'ПП РФ № 367 от 25.06.2003, п. 8'}, tableWrap(rows), 'stability');
  }

  // ---------- БЛОК 4: Платежеспособность (К4) ----------
  function renderSolvency(ctx, k) {
    if (!ctx.latest) return placeholderBlock('4. ПЛАТЁЖЕСПОСОБНОСТЬ', '💳');
    const k4label = k.K4 == null ? '—'
      : k.K4 < 3  ? 'платежеспособная'
      : k.K4 < 12 ? 'проблемная'
      :             'неплатежеспособная';
    const rows =
      metricRow('К4 — Степень платежеспособности по тек. обязательствам',
        fmtNum(k.K4, 1) + ' мес.',
        grade(k.K4, COEF_THRESHOLDS.K4),
        'КО / (Выручка / 12). < 3 мес. = платежеспособная; 3–12 мес. = проблемная; > 12 мес. = неплатежеспособная') +
      metricRow('Категория организации (по ПП 367)',
        k4label,
        k.K4 == null ? 'na' : (k.K4 < 3 ? 'green' : k.K4 < 12 ? 'yellow' : 'red'),
        'Постановление Правительства РФ № 367, п. 9');
    return card({icon:'💳', text:'4. ПЛАТЁЖЕСПОСОБНОСТЬ', note:'ПП РФ № 367 от 25.06.2003, п. 9'}, tableWrap(rows), 'solvency');
  }

  // ---------- БЛОК 5: Рентабельность ----------
  function renderProfitability(ctx, k) {
    if (!ctx.latest) return placeholderBlock('5. РЕНТАБЕЛЬНОСТЬ', '💰');
    const rosT = { green: [5, 999],  yellow: [1, 5] };
    const roaT = { green: [4, 999],  yellow: [1, 4] };
    const roeT = { green: [15, 999], yellow: [5, 15] };
    const gmT  = { green: [20, 999], yellow: [10, 20] };
    const b = ctx.latest;
    const rows =
      metricRow('ROS — Рентабельность продаж',
        fmtPct(k.ROS, 2),
        grade(k.ROS, rosT),
        'Чистая прибыль / Выручка. Низкая ROS привлекает внимание ФНС (приказ № ММ-3-06/333@, критерий 11)') +
      metricRow('ROA — Рентабельность активов',
        fmtPct(k.ROA, 2),
        grade(k.ROA, roaT),
        'Чистая прибыль / Активы. Сравнивается со среднеотраслевой') +
      metricRow('ROE — Рентабельность собственного капитала',
        fmtPct(k.ROE, 2),
        grade(k.ROE, roeT),
        'Чистая прибыль / СК. Норма ≥ 15 % (выше ключевой ставки ЦБ)') +
      metricRow('Валовая маржа',
        fmtPct(k.grossMargin, 2),
        grade(k.grossMargin, gmT),
        '(Выручка – Себестоимость) / Выручка') +
      metricRow('Чистая прибыль',
        fmtMoney(b.netProfit),
        (b.netProfit || 0) > 0 ? 'green' : 'red',
        'Убыток >2 лет подряд = критерий ФНС № 2 для выездной проверки');
    return card({icon:'💰', text:'5. РЕНТАБЕЛЬНОСТЬ', note:'Приказ ФНС № ММ-3-06/333@, критерии 1, 2, 11'}, tableWrap(rows), 'profitability');
  }

  // ---------- БЛОК 6: Деловая активность ----------
  function renderActivity(ctx, k) {
    if (!ctx.latest) return placeholderBlock('6. ДЕЛОВАЯ АКТИВНОСТЬ', '🔄');
    const rows =
      metricRow('Оборачиваемость активов', fmtNum(k.assetTurnover, 2) + ' раз/год', null,
        'Выручка / Активы. Чем выше — тем эффективнее использование активов') +
      metricRow('Период оборота ДЗ',  fmtNum(k.receivableDays, 0) + ' дн.',
        k.receivableDays == null ? 'na' : (k.receivableDays < 60 ? 'green' : k.receivableDays < 120 ? 'yellow' : 'red'),
        'ДЗ × 365 / Выручка. < 60 дн. — норма; > 120 дн. — проблема') +
      metricRow('Период оборота КЗ',  fmtNum(k.payableDays, 0) + ' дн.',
        k.payableDays == null ? 'na' : (k.payableDays < 90 ? 'green' : k.payableDays < 180 ? 'yellow' : 'red'),
        'КЗ × 365 / Себестоимость. > 180 дн. — риск претензий') +
      metricRow('Период оборота запасов', fmtNum(k.inventoryDays, 0) + ' дн.', null,
        'Запасы × 365 / Себестоимость') +
      metricRow('Операционный цикл (ОЦ)', fmtNum(k.operatingCycle, 0) + ' дн.', null,
        'Период от закупки сырья до получения денег от покупателей') +
      metricRow('Финансовый цикл (ФЦ)',  fmtNum(k.financialCycle, 0) + ' дн.',
        k.financialCycle == null ? 'na' : (k.financialCycle < 60 ? 'green' : k.financialCycle < 120 ? 'yellow' : 'red'),
        'ОЦ – оборачиваемость КЗ. Чем меньше — тем меньше потребность в оборотных средствах');
    return card({icon:'🔄', text:'6. ДЕЛОВАЯ АКТИВНОСТЬ'}, tableWrap(rows), 'activity');
  }

  // ---------- БЛОК 7: Риск банкротства ----------
  function renderBankruptcy(ctx, k) {
    if (!ctx.latest) return placeholderBlock('7. РИСК БАНКРОТСТВА', '⚠');

    const altmanZone =
      k.zAltman == null ? 'na'
      : k.zAltman > 2.6  ? 'green'
      : k.zAltman > 1.1  ? 'yellow'
      :                    'red';
    const altmanLabel =
      k.zAltman == null ? '—'
      : k.zAltman > 2.6  ? 'Безопасная зона'
      : k.zAltman > 1.1  ? 'Серая зона (неопределённость)'
      :                    'Зона банкротства';

    const belikovZone =
      k.zBelikov == null ? 'na'
      : k.zBelikov > 0.42 ? 'green'
      : k.zBelikov > 0.32 ? 'yellow'
      : k.zBelikov > 0.18 ? 'yellow'
      : k.zBelikov > 0    ? 'red'
      :                     'red';
    const belikovLabel =
      k.zBelikov == null ? '—'
      : k.zBelikov > 0.42 ? 'Минимальный риск'
      : k.zBelikov > 0.32 ? 'Низкий риск (60–80 %)'
      : k.zBelikov > 0.18 ? 'Средний риск (35–50 %)'
      : k.zBelikov > 0    ? 'Высокий риск (60–80 %)'
      :                     'Максимальный риск (90–100 %)';

    const rows =
      metricRow('Z-Altman (4-факторная модель)', fmtNum(k.zAltman, 2), altmanZone,
        '6,56·T1 + 3,26·T2 + 6,72·T3 + 1,05·T4. Зона безопасности > 2,6') +
      metricRow('Заключение Altman', altmanLabel, altmanZone, 'Модель Altman для непубличных компаний (1995)') +
      metricRow('Z-Беликова-Давыдовой (Иркутская модель)', fmtNum(k.zBelikov, 2), belikovZone,
        '8,38·K1 + K2 + 0,054·K3 + 0,63·K4. Минимальный риск > 0,42') +
      metricRow('Заключение Беликов-Давыдов', belikovLabel, belikovZone, 'Российская адаптация модели прогноза банкротства');
    return card({icon:'⚠', text:'7. РИСК БАНКРОТСТВА', note:'Альтман + Беликова-Давыдовой'}, tableWrap(rows), 'bankruptcy');
  }

  // ---------- БЛОК 8: Кадры и зарплата ----------
  function renderPersonnel(ctx) {
    const c = ctx.company || {};
    const b = ctx.latest;
    const empCount = parseInt(c.employeeCount) || 0;
    const revenue = b ? b.revenue : 0;

    // Берём последний РСВ и 6-НДФЛ
    const rsvYears = Object.keys(ctx.rsv).sort();
    const ndflYears = Object.keys(ctx.ndfl).sort();
    const rsv  = rsvYears.length  ? ctx.rsv [rsvYears [rsvYears.length  - 1]] : null;
    const ndfl = ndflYears.length ? ctx.ndfl[ndflYears[ndflYears.length - 1]] : null;

    const productivity = (revenue && empCount) ? revenue / empCount : null;
    const fotShare    = (rsv && rsv.base && revenue) ? (rsv.base / revenue) * 100 : null;
    const avgSalary   = (rsv && rsv.base && empCount) ? rsv.base / empCount / 12 : null;
    const industryAvg = c.avgSalary || null; // подтянут из ЦД (Росстат)
    const salaryDevPct = (avgSalary && industryAvg)
      ? ((avgSalary - industryAvg) / industryAvg) * 100 : null;

    // Сверка база РСВ vs доход 6-НДФЛ — критерий выездной (>0,5 % = риск)
    let rsvNdflDiffPct = null;
    if (rsv && rsv.base && ndfl && ndfl.incomeAccrued) {
      rsvNdflDiffPct = ((ndfl.incomeAccrued - rsv.base) / rsv.base) * 100;
    }

    const rows =
      metricRow('Производительность труда',
        productivity != null ? fmtMoney(productivity) + ' / чел.' : '—',
        productivity == null ? 'na' : (productivity > 5e6 ? 'green' : productivity > 1.5e6 ? 'yellow' : 'red'),
        'Выручка / численность. < 1,5 млн ₽ — низкая, > 5 млн ₽ — высокая') +
      metricRow('Средняя ЗП в месяц',
        avgSalary != null ? fmtMoney(avgSalary) : '—',
        avgSalary == null || !industryAvg ? 'na'
          : salaryDevPct < -25 ? 'red'
          : salaryDevPct < -10 ? 'yellow' : 'green',
        industryAvg
          ? 'Среднеотраслевая по Тюменской обл. (Росстат): ' + fmtMoney(industryAvg)
            + (salaryDevPct != null ? ' (отклонение: ' + (salaryDevPct >= 0 ? '+' : '') + salaryDevPct.toFixed(1) + ' %)' : '')
          : 'Среднеотраслевая ЗП по Росстату не загружена') +
      metricRow('Доля ФОТ в выручке',
        fmtPct(fotShare, 1),
        fotShare == null ? 'na' : (fotShare < 25 ? 'green' : fotShare < 40 ? 'yellow' : 'red'),
        'База РСВ / Выручка. Норма по отрасли: 15–25 % (торговля), 30–40 % (услуги)') +
      metricRow('Расхождение базы 6-НДФЛ и РСВ',
        rsvNdflDiffPct != null ? (rsvNdflDiffPct >= 0 ? '+' : '') + rsvNdflDiffPct.toFixed(2) + ' %' : '—',
        rsvNdflDiffPct == null ? 'na' : (Math.abs(rsvNdflDiffPct) < 0.5 ? 'green' : 'red'),
        '> 0,5 % = автоматический триггер выездной проверки ФНС (контрольные соотношения)') +
      metricRow('Численность (РСВ)',
        rsv && rsv.persons ? rsv.persons : '—', null,
        'Кол-во застрахованных лиц');
    return card({icon:'👥', text:'8. КАДРЫ И ЗАРПЛАТА', note:'Приказ ФНС № ММ-3-06/333@, критерий 5; контрольные соотношения 6-НДФЛ и РСВ'},
      tableWrap(rows), 'personnel');
  }

  // ---------- БЛОК 9: Сводное заключение для аутсорсера ----------
  function renderConclusion(ctx, k) {
    if (!ctx.latest) return placeholderBlock('9. ЗАКЛЮЧЕНИЕ', '📋');

    // Балльная оценка (100 макс)
    let score = 0;
    const items = [];
    const add = (label, points, maxPoints, comment) => {
      score += points;
      items.push({label, points, maxPoints, comment});
    };

    // Ликвидность (20)
    let liqPts = 0;
    if (grade(k.K1, COEF_THRESHOLDS.K1) === 'green') liqPts += 7;
    else if (grade(k.K1, COEF_THRESHOLDS.K1) === 'yellow') liqPts += 3;
    if (grade(k.K2, COEF_THRESHOLDS.K2) === 'green') liqPts += 8;
    else if (grade(k.K2, COEF_THRESHOLDS.K2) === 'yellow') liqPts += 4;
    if (grade(k.K3, COEF_THRESHOLDS.K3) === 'green') liqPts += 5;
    else if (grade(k.K3, COEF_THRESHOLDS.K3) === 'yellow') liqPts += 2;
    add('Ликвидность (К1–К3)', liqPts, 20, 'Способность гасить обязательства');

    // Устойчивость (20)
    let stabPts = 0;
    if (grade(k.K5, COEF_THRESHOLDS.K5) === 'green') stabPts += 10;
    else if (grade(k.K5, COEF_THRESHOLDS.K5) === 'yellow') stabPts += 5;
    if (grade(k.K6, COEF_THRESHOLDS.K6) === 'green') stabPts += 10;
    else if (grade(k.K6, COEF_THRESHOLDS.K6) === 'yellow') stabPts += 5;
    add('Финансовая устойчивость (К5, К6)', stabPts, 20, 'Доля собственного капитала');

    // Платёжеспособность (15)
    let solvPts = 0;
    if (grade(k.K4, COEF_THRESHOLDS.K4) === 'green') solvPts = 15;
    else if (grade(k.K4, COEF_THRESHOLDS.K4) === 'yellow') solvPts = 7;
    add('Платёжеспособность (К4)', solvPts, 15, 'Месяцев до погашения краткоср. обязательств');

    // Рентабельность (15)
    let profPts = 0;
    if (k.ROS != null && k.ROS > 5) profPts += 5; else if (k.ROS != null && k.ROS > 1) profPts += 2;
    if (k.ROA != null && k.ROA > 4) profPts += 5; else if (k.ROA != null && k.ROA > 1) profPts += 2;
    if (k.ROE != null && k.ROE > 15) profPts += 5; else if (k.ROE != null && k.ROE > 5) profPts += 2;
    add('Рентабельность (ROS, ROA, ROE)', profPts, 15, 'Эффективность бизнеса');

    // Деловая активность (10)
    let actPts = 0;
    if (k.receivableDays != null && k.receivableDays < 60) actPts += 4;
    else if (k.receivableDays != null && k.receivableDays < 120) actPts += 2;
    if (k.financialCycle != null && k.financialCycle < 60) actPts += 3;
    else if (k.financialCycle != null && k.financialCycle < 120) actPts += 1;
    if (k.assetTurnover != null && k.assetTurnover > 1) actPts += 3;
    else if (k.assetTurnover != null && k.assetTurnover > 0.5) actPts += 1;
    add('Деловая активность', actPts, 10, 'Скорость оборота капитала');

    // Банкротство (10)
    let bankPts = 0;
    if (k.zAltman != null && k.zAltman > 2.6) bankPts += 5;
    else if (k.zAltman != null && k.zAltman > 1.1) bankPts += 2;
    if (k.zBelikov != null && k.zBelikov > 0.42) bankPts += 5;
    else if (k.zBelikov != null && k.zBelikov > 0.18) bankPts += 2;
    add('Риск банкротства', bankPts, 10, 'Z-Altman + Беликов-Давыдов');

    // Кадры (10) — на основе сверки и доли ФОТ
    let hrPts = 5; // базовые 5, если нет данных
    const rsv = Object.keys(ctx.rsv).length ? ctx.rsv[Object.keys(ctx.rsv).sort().pop()] : null;
    const ndfl = Object.keys(ctx.ndfl).length ? ctx.ndfl[Object.keys(ctx.ndfl).sort().pop()] : null;
    if (rsv && ndfl && rsv.base && ndfl.incomeAccrued) {
      const diff = Math.abs((ndfl.incomeAccrued - rsv.base) / rsv.base) * 100;
      hrPts = diff < 0.5 ? 10 : (diff < 5 ? 5 : 0);
    }
    add('Кадры и налоговая дисциплина по ФОТ', hrPts, 10, 'Сверка 6-НДФЛ ↔ РСВ');

    // Итоговый цвет
    let verdict, verdictColor, verdictText;
    if (score >= 80)       { verdict = '✅ Зелёный';   verdictColor = '#16A34A'; verdictText = 'Компания финансово здорова, риски при заключении договора аутсорсинга — низкие.'; }
    else if (score >= 60)  { verdict = '⚠ Жёлтый';    verdictColor = '#CA8A04'; verdictText = 'Приемлемо, но есть зоны риска. Перед принятием на сопровождение — детально проработать обозначенные направления.'; }
    else if (score >= 40)  { verdict = '🟠 Оранжевый'; verdictColor = '#EA580C'; verdictText = 'Финансовое состояние нестабильно. Аутсорсинг возможен только при условии корректировки учёта и устранения нарушений.'; }
    else                    { verdict = '🚨 Красный';   verdictColor = '#DC2626'; verdictText = 'Высокий риск. Рекомендуется отказаться от приёма на стандартный аутсорсинг или предложить услугу финансового оздоровления отдельно.'; }

    const itemsHtml = items.map(it => `
      <tr>
        <td style="padding:6px 12px;font-size:12px">${it.label}</td>
        <td style="padding:6px 12px;text-align:right;font-weight:700">${it.points} / ${it.maxPoints}</td>
        <td style="padding:6px 12px;font-size:11px;color:var(--gray)">${it.comment}</td>
      </tr>
    `).join('');

    // Критические замечания
    const flags = [];
    if (grade(k.K2, COEF_THRESHOLDS.K2) === 'red')      flags.push('Текущая ликвидность ниже 1,5 — риск неплатежей в краткосрочной перспективе');
    if (grade(k.K5, COEF_THRESHOLDS.K5) === 'red')      flags.push('Низкая автономия (< 30 %) — высокая зависимость от заёмного капитала');
    if (ctx.latest && (ctx.latest.equity || 0) < 0)     flags.push('Отрицательный собственный капитал — признак фактической несостоятельности');
    if (ctx.latest && (ctx.latest.netProfit || 0) < 0 && ctx.prev && (ctx.prev.netProfit || 0) < 0)
      flags.push('Убытки 2+ года подряд — критерий ФНС № 2 для выездной проверки');
    if (k.zAltman != null && k.zAltman < 1.1)           flags.push('Z-Altman в зоне банкротства');
    if (k.zBelikov != null && k.zBelikov < 0.18)        flags.push('Z-Беликов высокий риск');
    if (k.K4 != null && k.K4 > 12)                      flags.push('Платёжеспособность по тек. обязательствам > 12 мес. — неплатежеспособная');

    const flagsHtml = flags.length
      ? '<div style="margin-top:14px;padding:12px;background:rgba(220,38,38,.06);border-left:4px solid #DC2626;border-radius:8px"><strong style="color:#DC2626">🚨 Критические замечания:</strong><ul style="margin:8px 0 0 16px;font-size:12px;line-height:1.7">' + flags.map(f => '<li>' + f + '</li>').join('') + '</ul></div>'
      : '<div style="margin-top:14px;padding:12px;background:rgba(22,163,74,.06);border-left:4px solid #16A34A;border-radius:8px;font-size:12px;color:#16A34A"><strong>✓ Критических замечаний не выявлено.</strong></div>';

    const body = `
      <div style="display:flex;align-items:center;gap:16px;margin-bottom:18px;padding:16px;background:${verdictColor}11;border-left:4px solid ${verdictColor};border-radius:8px">
        <div style="font-family:'Bebas Neue',sans-serif;font-size:48px;color:${verdictColor};line-height:1">${score}</div>
        <div>
          <div style="font-weight:700;color:${verdictColor};font-size:16px;margin-bottom:4px">${verdict} (${score} / 100 баллов)</div>
          <div style="font-size:12px;color:var(--navy);line-height:1.5">${verdictText}</div>
        </div>
      </div>
      <div class="batch-table-wrap">
        <table class="batch-table" style="width:100%">
          <thead><tr><th style="text-align:left">Направление</th><th style="text-align:right">Баллы</th><th>Комментарий</th></tr></thead>
          <tbody>${itemsHtml}</tbody>
        </table>
      </div>
      ${flagsHtml}
    `;
    return card({icon:'📋', text:'9. ЗАКЛЮЧЕНИЕ ДЛЯ АУТСОРСЕРА', note:'Сводная балльная оценка по 7 направлениям'}, body, 'conclusion');
  }

  // ---------- Заглушка для блока без данных ----------
  function placeholderBlock(title, icon) {
    return `
      <div class="card afhd-block">
        <div class="card-title"><div class="icon" style="background:var(--gray)">${icon}</div>${title}</div>
        <div style="padding:20px;text-align:center;color:var(--gray);font-size:13px">
          Загрузите бухгалтерскую отчётность (XML) в Цифровом двойнике, чтобы рассчитать показатели.
        </div>
      </div>
    `;
  }

  // ---------- Главная точка входа ----------
  function renderAFHD() {
    const container = document.getElementById('afhd-content');
    if (!container) return;
    const ctx = collectAFHDContext();

    if (!ctx.company || !ctx.company.inn) {
      container.innerHTML = `
        <div class="card">
          <div style="padding:30px;text-align:center">
            <div style="font-size:14px;font-weight:700;color:var(--orange);margin-bottom:8px">⚠ Сначала загрузите компанию</div>
            <div style="font-size:12px;color:var(--gray);line-height:1.7">
              Перейдите во вкладку <strong>«Цифровой двойник»</strong>, введите ИНН и загрузите данные компании.<br>
              Для полного АФХД дополнительно загрузите бухгалтерскую отчётность, 6-НДФЛ и РСВ (XML).
            </div>
          </div>
        </div>
      `;
      return;
    }

    const k = ctx.latest ? calcCoefficients(ctx.latest) : {};
    let html = '';
    html += renderProfile(ctx);
    html += renderLiquidity(ctx, k);
    html += renderStability(ctx, k);
    html += renderSolvency(ctx, k);
    html += renderProfitability(ctx, k);
    html += renderActivity(ctx, k);
    html += renderBankruptcy(ctx, k);
    html += renderPersonnel(ctx);
    html += renderConclusion(ctx, k);

    container.innerHTML = html;
  }

  // Экспортируем в глобал — для вызова из switchToTab/кнопок
  window.renderAFHD = renderAFHD;

  // Кнопка «Печать / PDF» в шапке раздела
  window.printAFHD = function() {
    const node = document.getElementById('section-afhd');
    if (!node) return;
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>АФХД — отчёт</title>
      <style>
        body{font-family:Arial,sans-serif;font-size:12px;color:#1a1a1a;padding:24px}
        h1{font-size:18px;margin:0 0 16px}
        .card{border:1px solid #ddd;border-radius:8px;padding:16px;margin-bottom:14px;page-break-inside:avoid}
        .card-title{font-weight:700;font-size:14px;margin-bottom:10px}
        table{width:100%;border-collapse:collapse}
        th,td{border-bottom:1px solid #eee;padding:6px 8px;text-align:left;vertical-align:top}
        th{background:#f5f5f5}
        .icon{display:none}
      </style></head><body>
      <h1>Анализ финансово-хозяйственной деятельности</h1>
      ${node.innerHTML}
      </body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 200);
  };
})();
