"""
Добавь эти импорты и роуты в server/main.py.
НЕ заменяй существующий код — вставь в конец файла (перед if __name__ == "__main__").
"""

# ── добавь в импорты ──────────────────────────────────────────────────────────
import os, json, asyncio
from datetime import date
from fastapi.responses import StreamingResponse, HTMLResponse
from server.tools.bo_nalog import fetch_bo_nalog
# lookup_company и research_company уже импортированы в твоём main.py

OLLAMA_HOST  = os.getenv("OLLAMA_HOST",  "http://localhost:11434")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen-ru")
API_KEY      = os.getenv("API_KEY",      "sk-ru-test-local-key")

# ── /v1/analyze ───────────────────────────────────────────────────────────────

@app.post("/v1/analyze")
async def analyze(request: Request):
    """Аналог proxy.js /api/sweet-test — обогащение данных + 22-блочный отчёт."""

    # Bearer auth
    auth = request.headers.get("authorization", "")
    if not auth.startswith("Bearer ") or auth.split(" ", 1)[1] != API_KEY:
        return JSONResponse({"error": "Unauthorized"}, status_code=401)

    body = await request.json()
    inn: str = (body.get("inn") or "").strip()
    if not inn:
        return JSONResponse({"error": "inn required"}, status_code=400)

    today = date.today().strftime("%d.%m.%Y")

    # ── сбор данных параллельно ───────────────────────────────────────────────
    company, research, bo = await asyncio.gather(
        lookup_company(inn),
        research_company(inn, body.get("company_name", "")),
        fetch_bo_nalog(inn),
        return_exceptions=True,
    )

    if isinstance(company, Exception):  company = {}
    if isinstance(research, Exception): research = ""
    if isinstance(bo, Exception):       bo = None

    # ── блок данных для промпта ───────────────────────────────────────────────
    def fmt(v):
        return str(v) if v not in (None, "", 0) else "—"

    def fmt_rub(v):
        try:
            return f"{int(v):,} руб.".replace(",", " ") if v else "—"
        except Exception:
            return "—"

    c = company or {}
    b = bo or {}

    income  = b.get("income")  or c.get("revenue")
    expense = b.get("expense") or c.get("expenses")
    profit  = b.get("profit")  or c.get("profit")

    parsed_block = f"""
ДАННЫЕ КОМПАНИИ (уже собраны):
- ИНН: {inn}
- Название: {fmt(c.get('name'))}
- ОГРН: {fmt(c.get('ogrn') or b.get('ogrn'))}
- КПП: {fmt(c.get('kpp'))}
- Дата регистрации: {fmt(c.get('registration_date'))}
- Адрес: {fmt(c.get('address'))}
- ОКВЭД: {fmt(c.get('okved'))} — {fmt(c.get('okved_name') or b.get('okved_name'))}
- Статус: {fmt(c.get('status'))}
- Директор: {fmt(c.get('director'))}
- Учредители: {fmt(c.get('founders'))}
- Выручка: {fmt_rub(income)}
- Расходы: {fmt_rub(expense)}
- Чистая прибыль: {fmt_rub(profit)}
- Год отчётности: {fmt(b.get('bfo_year'))}
- Баланс: {fmt_rub(b.get('balance_total'))}
- Сотрудников: {fmt(c.get('employees'))}
- Госконтракты: {fmt(c.get('gov_contracts'))}
- Арбитраж: {fmt(c.get('arbitration'))}
- Дата анализа: {today}
"""

    research_block = f"\nДАННЫЕ ИЗ ОТКРЫТЫХ ИСТОЧНИКОВ:\n{research[:8000]}" if research else ""

    # ── промпт ───────────────────────────────────────────────────────────────
    SYSTEM = f"""Ты — старший налоговый аналитик системы «Налоговый щит». Пишешь подробные экспертные отчёты.

ПРАВИЛА:
1. Только HTML: h2, h3, p, ul, ol, li, table, tr, th, td, strong, em. Никакого markdown.
2. Каждый раздел — минимум 3 абзаца или таблица + 2 абзаца анализа.
3. Начинай сразу с <h2>, без предисловий. Не добавляй ничего после финального вывода.
4. Минимум 3000 слов итогового отчёта.

ИНН/ОГРН: ИНН 10 зн. = юрлицо, первые 2 цифры = регион (86=ХМАО, 72=Тюменская, 77=Москва, 78=СПб).
ОГРН 13 зн. = юрлицо, цифры 4-5 = регион регистрации. Всегда указывай ОБА региона.

ОБЯЗАТЕЛЬНЫЕ РАЗДЕЛЫ (все 22 + финальный вывод, строго по порядку):
Шаг 0. Определение сектора
0. Резюме и риск-скоринг (скор NN/100)
1. Идентификация (таблица: ИНН, ОГРН, КПП, дата рег, статус, адрес, оба региона)
2. Сектор и сегмент
3. Юрструктура и связи
4. История ключевых дат (таблица)
5. ОКВЭД и виды деятельности
6. Локации
7. Финансовый профиль (с расчётом налоговой нагрузки %)
8. Бренды и цифровые активы
9. Социальный след (таблица)
10. Отраслевые реестры и регуляторы
11. HR-след (штат, ФОТ, бенчмарк зарплат)
12. Маркетплейсы и онлайн-продажи
13. Госконтракты и тендеры
14. Лицензии и СРО
15. Товарные знаки
16. Суды и исполнительные производства (таблица)
17. Медиа-присутствие
18. Франшиза и партнёры
19. Конкурентное окружение (3-5 конкурентов)
20. Чек-лист риск-индикаторов (таблица)
21. Расхождение декларация vs реальность (расчёт + таблица лимитов 2026: НПД 2.4М, ПСН 60М, УСН 60М/450М, ОСН)
22. Источники
Финальный вывод (сильные стороны / риски / рекомендации срочные·средне·стратег.)"""

    USER = f"""Напиши полный отчёт по компании ИНН {inn}. Используй все данные ниже.
{parsed_block}
{research_block}"""

    PREFILL = "<h2>Шаг 0. Определение сектора</h2>\n<p>"

    payload = {
        "model": OLLAMA_MODEL,
        "messages": [
            {"role": "system",    "content": SYSTEM},
            {"role": "user",      "content": USER},
            {"role": "assistant", "content": PREFILL},
        ],
        "stream": True,
        "options": {"num_ctx": 16384, "temperature": 0.3},
    }

    # ── SSE-стриминг из Ollama ────────────────────────────────────────────────
    async def stream_ollama():
        yield f"data: {json.dumps({'type': 'prefill', 'text': PREFILL})}\n\n"
        async with httpx.AsyncClient(timeout=360) as client:
            async with client.stream(
                "POST",
                f"{OLLAMA_HOST}/v1/chat/completions",
                json=payload,
                headers={"Authorization": f"Bearer local-key"},
            ) as resp:
                async for line in resp.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    chunk = line[5:].strip()
                    if chunk == "[DONE]":
                        yield "data: [DONE]\n\n"
                        break
                    try:
                        delta = json.loads(chunk)
                        text = (delta.get("choices", [{}])[0]
                                .get("delta", {}).get("content", ""))
                        if text:
                            yield f"data: {json.dumps({'type': 'text', 'text': text})}\n\n"
                    except Exception:
                        pass

    return StreamingResponse(stream_ollama(), media_type="text/event-stream")


# ── GET /chat — обновлённый UI ────────────────────────────────────────────────

CHAT_HTML = r"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Налоговый щит — AI</title>
<style>
  :root{--bg:#0f1117;--surface:#1a1d27;--border:#2a2d3e;--accent:#4f8ef7;--green:#22c55e;--red:#ef4444;--text:#e2e8f0;--gray:#94a3b8;--font:'Inter',system-ui,sans-serif}
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:var(--bg);color:var(--text);font-family:var(--font);min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:24px 16px}
  h1{font-size:22px;font-weight:700;letter-spacing:2px;color:#fff;margin-bottom:4px}
  .sub{font-size:12px;color:var(--gray);margin-bottom:28px}
  .card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:20px;width:100%;max-width:780px;margin-bottom:16px}
  .row{display:flex;gap:10px;flex-wrap:wrap}
  input,textarea{background:#111827;border:1px solid var(--border);color:var(--text);border-radius:8px;padding:10px 14px;font-size:14px;outline:none;width:100%;transition:border .2s}
  input:focus,textarea:focus{border-color:var(--accent)}
  input[name=inn]{max-width:200px;flex-shrink:0}
  textarea{resize:vertical;min-height:72px}
  .btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
  button{border:none;cursor:pointer;border-radius:8px;padding:10px 20px;font-size:13px;font-weight:600;transition:.15s}
  .btn-primary{background:var(--accent);color:#fff}
  .btn-primary:hover{background:#3b7de8}
  .btn-analyze{background:var(--green);color:#fff}
  .btn-analyze:hover{background:#16a34a}
  .btn-clear{background:transparent;border:1px solid var(--border);color:var(--gray)}
  button:disabled{opacity:.5;cursor:not-allowed}
  #key-wrap{display:flex;gap:8px;align-items:center;margin-bottom:14px}
  #key-wrap input{font-family:monospace;font-size:12px}
  .tag{font-size:10px;background:#1e2a3a;color:var(--accent);padding:2px 8px;border-radius:20px}
  #output{width:100%;max-width:780px}
  .msg{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:20px;margin-bottom:12px;font-size:14px;line-height:1.8;color:var(--text)}
  .msg h2{font-size:17px;font-weight:700;color:#fff;margin:18px 0 8px;border-bottom:1px solid var(--border);padding-bottom:6px}
  .msg h3{font-size:14px;font-weight:600;color:var(--accent);margin:14px 0 6px}
  .msg table{width:100%;border-collapse:collapse;margin:10px 0;font-size:13px}
  .msg th{background:#111827;color:var(--gray);font-weight:600;padding:8px 10px;text-align:left;border-bottom:1px solid var(--border)}
  .msg td{padding:7px 10px;border-bottom:1px solid #1e2030}
  .msg ul,.msg ol{padding-left:20px;margin:6px 0}
  .msg li{margin:3px 0}
  .msg strong{color:#fff}
  .spinner{display:inline-block;width:16px;height:16px;border:2px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:spin .7s linear infinite;vertical-align:middle;margin-right:8px}
  @keyframes spin{to{transform:rotate(360deg)}}
  .status{font-size:12px;color:var(--gray);padding:12px 16px;display:flex;align-items:center;gap:8px}
  .err{color:var(--red)}
</style>
</head>
<body>

<h1>НАЛОГОВЫЙ ЩИТ</h1>
<p class="sub">AI-аудитор для бизнеса &nbsp;·&nbsp; локальная модель</p>

<div class="card">
  <div id="key-wrap">
    <span style="font-size:12px;color:var(--gray);white-space:nowrap">API-ключ:</span>
    <input id="apikey" type="password" placeholder="sk-ru-test-local-key" style="max-width:280px">
    <button onclick="saveKey()" class="btn-clear" style="white-space:nowrap;padding:8px 14px;font-size:12px">Сохранить</button>
    <span id="key-status" class="tag" style="display:none">✓ сохранён</span>
  </div>

  <div class="row">
    <input name="inn" id="inn" placeholder="ИНН компании" maxlength="12" oninput="this.value=this.value.replace(/\D/g,'')">
    <input id="question" placeholder="Вопрос (необязательно)" style="flex:1">
  </div>
  <div class="btns">
    <button class="btn-analyze" onclick="analyze()" id="btn-analyze">Полный анализ (22 раздела)</button>
    <button class="btn-primary"  onclick="chat()"    id="btn-chat">Спросить агента</button>
    <button class="btn-clear"    onclick="clearOut()">Очистить</button>
  </div>
</div>

<div id="output"></div>

<script>
const BASE = location.origin;
let KEY = localStorage.getItem('api_key') || 'sk-ru-test-local-key';

window.onload = () => {
  if (localStorage.getItem('api_key')) {
    document.getElementById('apikey').value = localStorage.getItem('api_key');
    document.getElementById('key-status').style.display = '';
  }
};

function saveKey() {
  const k = document.getElementById('apikey').value.trim();
  if (k) { localStorage.setItem('api_key', k); KEY = k; }
  document.getElementById('key-status').style.display = '';
}

function getKey() {
  const v = document.getElementById('apikey').value.trim();
  return v || KEY;
}

function clearOut() { document.getElementById('output').innerHTML = ''; }

function addMsg(id) {
  const d = document.createElement('div');
  d.className = 'msg'; d.id = id;
  document.getElementById('output').prepend(d);
  return d;
}

function setStatus(el, html) {
  let s = el.querySelector('.status');
  if (!s) { s = document.createElement('div'); s.className = 'status'; el.prepend(s); }
  s.innerHTML = html;
}

// ── Полный анализ ────────────────────────────────────────────────────────────
async function analyze() {
  const inn = document.getElementById('inn').value.trim();
  if (!/^\d{10,12}$/.test(inn)) { alert('Введите корректный ИНН (10 или 12 цифр)'); return; }

  const btn = document.getElementById('btn-analyze');
  btn.disabled = true;
  const msgId = 'msg-' + Date.now();
  const el = addMsg(msgId);
  setStatus(el, '<span class="spinner"></span>Сбор данных и генерация отчёта (до 6 мин)...');

  let body = '';

  try {
    const resp = await fetch(BASE + '/v1/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getKey() },
      body: JSON.stringify({ inn }),
    });

    if (!resp.ok) { throw new Error('HTTP ' + resp.status); }

    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (raw === '[DONE]') break;
        try {
          const ev = JSON.parse(raw);
          if (ev.type === 'text' || ev.type === 'prefill') {
            body += ev.text;
            el.innerHTML = '<div>' + body + '</div>';
            setStatus(el, '<span class="spinner"></span>Генерация...');
          }
        } catch {}
      }
    }

    setStatus(el, '✅ Готово');
  } catch (e) {
    setStatus(el, '<span class="err">❌ ' + e.message + '</span>');
  } finally {
    btn.disabled = false;
  }
}

// ── Агент (свободный вопрос) ─────────────────────────────────────────────────
async function chat() {
  const inn      = document.getElementById('inn').value.trim();
  const question = document.getElementById('question').value.trim();
  const text     = question || (inn ? 'Проанализируй компанию ИНН ' + inn : '');
  if (!text) { alert('Введите вопрос или ИНН'); return; }

  const btn = document.getElementById('btn-chat');
  btn.disabled = true;
  const msgId = 'msg-' + Date.now();
  const el = addMsg(msgId);
  setStatus(el, '<span class="spinner"></span>Отправка запроса...');

  let body = '';

  try {
    const resp = await fetch(BASE + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getKey() },
      body: JSON.stringify({
        model: 'qwen-ru',
        stream: true,
        messages: [{ role: 'user', content: text }],
      }),
    });

    if (!resp.ok) throw new Error('HTTP ' + resp.status);

    const reader = resp.body.getReader();
    const dec    = new TextDecoder();
    let buf = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (raw === '[DONE]') break;
        try {
          const chunk = JSON.parse(raw);
          const delta = chunk?.choices?.[0]?.delta?.content || '';
          if (delta) {
            body += delta;
            el.innerHTML = '<div>' + body + '</div>';
          }
        } catch {}
      }
    }

    setStatus(el, '✅ Готово');
  } catch (e) {
    setStatus(el, '<span class="err">❌ ' + e.message + '</span>');
  } finally {
    btn.disabled = false;
  }
}

// Enter отправляет
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    const inn = document.getElementById('inn').value.trim();
    inn ? analyze() : chat();
  }
});
</script>
</body>
</html>"""

@app.get("/chat", response_class=HTMLResponse)
async def chat_ui():
    return HTMLResponse(content=CHAT_HTML)
