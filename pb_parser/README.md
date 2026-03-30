# Парсер pb.nalog.ru — Налоговый Щит

Python-парсер для извлечения данных о компаниях с сайта ФНС (pb.nalog.ru).
Интегрируется с веб-приложением "Налоговый Щит" для анализа налоговых рисков.

## Установка

```bash
cd pb_parser
pip install -r requirements.txt
```

**Требуется:** Python 3.10+, Google Chrome

## Использование

### Парсинг одного ИНН
```bash
python main.py --inn 7707083893 --output sberbank.json
```

### Формат приложения (для интеграции с Налоговым Щитом)
```bash
python main.py --inn 7707083893 --format app --output sberbank.json
```

### Пакетная обработка
```bash
# Создайте файл inn_list.txt (по одному ИНН на строку)
python main.py --file inn_list.txt --format excel --output companies.xlsx
```

### Экспорт для 1С
```bash
python main.py --file inn_list.txt --format 1c --output contractors.csv
```

### Режим API-сервера
```bash
python main.py --server --port 5000
```

Эндпоинты:
- `POST /api/parse` — парсинг ИНН (формат приложения)
- `POST /api/parse/full` — полные данные
- `POST /api/parse/batch` — пакетный парсинг
- `POST /api/validate` — валидация ИНН
- `POST /api/okved/match` — маппинг ОКВЭД на отрасль

Пример:
```bash
curl -X POST http://localhost:5000/api/parse \
  -H "Content-Type: application/json" \
  -d '{"inn": "7707083893"}'
```

## Структура проекта

```
pb_parser/
├── main.py              # CLI и API-сервер
├── parser/
│   ├── scraper.py       # Selenium-скрейпер pb.nalog.ru
│   ├── extractor.py     # Извлечение данных из JSON/HTML/текста
│   ├── validator.py     # Валидация ИНН/ОКВЭД по ГОСТ
│   └── models.py        # Pydantic-модели данных
├── utils/
│   ├── okved_matcher.py # Маппинг ОКВЭД на отрасли
│   └── export.py        # Экспорт JSON/CSV/Excel/1С
├── requirements.txt
└── README.md
```

## Извлекаемые данные

| Данные | Приоритет | Поле |
|--------|-----------|------|
| ОКВЭД (основной + доп.) | КРИТИЧНЫЙ | `okved_main`, `okved_additional` |
| Налоговая задолженность | ВЫСОКИЙ | `tax_debt` |
| Уплаченные налоги | ВЫСОКИЙ | `tax_paid` |
| ИНН, ОГРН, КПП | Стандартный | `inn`, `ogrn`, `kpp` |
| Наименование | Стандартный | `name_full`, `name_short` |
| Статус | Стандартный | `status` |
| Руководитель | Стандартный | `director` |
| Учредители | Стандартный | `founders` |
| Адрес | Стандартный | `address_legal` |
| Численность | Стандартный | `employees_count` |
| Доход/Расход | Стандартный | `financial` |
| Налоговый режим | Стандартный | `tax_regime` |
| МСП | Стандартный | `msp_category` |

## Правовая справка

Данные с pb.nalog.ru — **открытые данные ФНС России** (ст. 102 НК РФ).
Парсинг публичных данных для анализа рисков контрагентов — законная практика.

Источники: ЕГРЮЛ, ЕГРИП, открытые данные о задолженностях ФНС.
