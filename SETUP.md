# 📋 Инструкция по запуску "Налоговый Щит"

## Требования

- **Node.js >= 18** (проверить: `node --version`)
- **npm** (устанавливается вместе с Node.js)
- **(Опционально)** Python 3.10+ для pb_parser

---

## 🚀 Быстрый запуск

### 1. Основной сервер (Node.js)

```bash
# Перейдите в директорию проекта
cd "налоговый-щит"

# Запуск (зависимостей нет — чистый Node.js)
node proxy.js
```

Сервер запустится на **http://localhost:3000**

### 2. Парсер pb.nalog.ru (Python, опционально)

```bash
# В другом терминале
cd "налоговый-щит\pb_parser"

# Установка зависимостей
pip install -r requirements.txt

# Запуск API-сервера
python main.py --server --port 5000
```

---

## 🛑 Остановка сервера

### Windows (Ctrl+C)
Нажмите **`Ctrl + C`** в терминале, где запущен сервер.

### Windows (через диспетчер задач)
```cmd
taskkill /F /IM node.exe
```

### Если сервер запущен в фоне
```cmd
# Найти PID
netstat -ano | findstr :3000

# Остановить (замените PID на номер процесса)
taskkill /F /PID <PID>
```

---

## ⚙️ Настройка через .env

Скопируйте `.env.example` в `.env` и заполните ключи:

```bash
# Копирование (PowerShell)
copy .env.example .env

# Открыть для редактирования
notepad .env
```

### Обязательные переменные:

| Переменная | Описание | Где взять |
|-----------|----------|-----------|
| `PARSER_API_KEY` | Ключ для parser-api.com | https://parser-api.com |
| `OPENAI_API_KEY` | Ключ OpenAI | https://platform.openai.com/api-keys |
| `PB_PARSER_API_KEY` | Ключ для pb_parser API | Любой случайный ключ |

### Необязательные переменные:

| Переменная | По умолчанию | Описание |
|-----------|-------------|----------|
| `PORT` | `3000` | Порт основного сервера |
| `ALLOWED_ORIGINS` | `http://localhost:3000,https://pikusproai.ru` | Разрешённые CORS origins |
| `RATE_LIMIT_PER_MINUTE` | `10` | Лимит запросов/мин для pb_parser |

> ⚠️ **Без API ключей** сервер запустится, но функции анализа через parser-api.com и OpenAI не будут работать. Основные функции (rusprofile.ru / checko.ru) работают без ключей.

---

## 📂 Структура файлов

```
налоговый-щит/
├── index.html          ← HTML разметка (~1784 строки)
├── style.css           ← Все стили
├── app.js              ← Весь JavaScript
├── proxy.js            ← Node.js сервер
├── .env                ← Переменные окружения (НЕ коммитить!)
├── .env.example        ← Шаблон .env
├── firebase.json       ← Конфиг Firebase
├── firestore.rules     ← Правила Firestore
│
├── pb_parser/          ← Python парсер
│   ├── main.py         ← CLI + Flask API
│   ├── parser/         ← Модули парсера
│   │   ├── scraper.py  ← Selenium скрейпер
│   │   ├── extractor.py← Извлечение данных
│   │   └── models.py   ← Pydantic модели
│   └── requirements.txt
│
└── marketing/          ← Маркетинговые материалы
```

---

## 🔍 Проверка работоспособности

После запуска проверьте:

```bash
# Health endpoint
curl http://localhost:3000/health

# Проверка компании по ИНН
curl "http://localhost:3000/api/company?inn=7707083893"
```

Ожидаемый ответ `/health`:
```json
{
  "status": "ok",
  "uptime": 12.345,
  "memory": { "rss": 50000000, ... },
  "pid": 12345
}
```

---

## 🌐 Деплой на Firebase

```bash
# Установка Firebase CLI (если не установлен)
npm install -g firebase-tools

# Авторизация
firebase login

# Деплой
firebase deploy
```

## 🌐 Деплой на Render

1. Подключите репозиторий на https://render.com
2. Создайте Web Service
3. Build Command: `npm install`
4. Start Command: `node proxy.js`
5. Добавьте переменные окружения из `.env`

---

## ❓ Частые проблемы

### Порт 3000 занят
```bash
# Найти процесс
netstat -ano | findstr :3000

# Убить процесс
taskkill /F /PID <PID>

# Или запустить на другом порту
set PORT=3001
node proxy.js
```

### Ошибка: `MODULE_NOT_FOUND`
Зависимостей нет — сервер работает на чистом Node.js. Проверьте что `proxy.js` в текущей директории.

### CORS ошибки в браузере
Убедитесь что `ALLOWED_ORIGINS` в `.env` содержит ваш frontend URL.

### Python pb_parser не запускается
```bash
# Проверить Python
python --version

# Установить зависимости
pip install -r requirements.txt

# Запустить с флагом verbose для отладки
python main.py --server --verbose
```
