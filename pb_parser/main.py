#!/usr/bin/env python3
"""
Парсер pb.nalog.ru для приложения "Налоговый Щит"

Использование:
  # Парсинг одного ИНН
  python main.py --inn 7707083893 --output sberbank.json

  # Пакетная обработка
  python main.py --file inn_list.txt --format excel --output companies.xlsx

  # Режим API-сервера
  python main.py --server --port 5000

  # Экспорт для 1С
  python main.py --inn 7707083893 --format 1c --output contractor.csv
"""

import argparse
import json
import logging
import os
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

# Добавляем корень проекта в sys.path
sys.path.insert(0, str(Path(__file__).parent))

from parser.extractor import DataExtractor
from parser.models import CompanyData, ErrorResponse
from parser.scraper import PBNalogScraper
from parser.validator import validate_inn
from utils.export import export_1c_csv, export_csv, export_excel, export_json, export_json_app_format
from utils.okved_matcher import match_okved_to_industry

# Настройка логирования
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("pb_parser")

# Кэш результатов (ИНН → (timestamp, CompanyData))
_cache: dict[str, tuple[float, CompanyData]] = {}
CACHE_TTL = 86400  # 24 часа


def parse_inn(inn: str, scraper: Optional[PBNalogScraper] = None, use_cache: bool = True) -> CompanyData | ErrorResponse:
    """Парсинг данных компании по ИНН.

    Args:
        inn: ИНН компании (10 или 12 цифр)
        scraper: экземпляр скрейпера (если None — создастся новый)
        use_cache: использовать кэш (по умолчанию True)

    Returns:
        CompanyData или ErrorResponse
    """
    # Валидация ИНН
    is_valid, error_msg = validate_inn(inn)
    if not is_valid:
        return ErrorResponse(error="INVALID_INN", message=error_msg, inn=inn)

    # Проверка кэша
    if use_cache and inn in _cache:
        cached_time, cached_data = _cache[inn]
        if time.time() - cached_time < CACHE_TTL:
            logger.info(f"ИНН {inn}: данные из кэша (возраст: {int(time.time() - cached_time)}с)")
            return cached_data

    # Создаём скрейпер если не передан
    own_scraper = scraper is None
    if own_scraper:
        scraper = PBNalogScraper(headless=True, timeout=30, retry_count=3)
        scraper.start()

    try:
        # Скрейпинг
        logger.info(f"Парсинг ИНН {inn}...")
        raw_data = scraper.search_inn(inn)

        if not raw_data:
            return ErrorResponse(
                error="INN_NOT_FOUND",
                message=f"Данные для ИНН {inn} не найдены на pb.nalog.ru",
                inn=inn,
            )

        # Извлечение структурированных данных
        extractor = DataExtractor()
        company = extractor.extract(raw_data, inn)

        # ОКВЭД маппинг
        if company.okved_main:
            industry = match_okved_to_industry(company.okved_main.code)
            logger.info(
                f"ОКВЭД {company.okved_main.code} → {industry['industry_name']} "
                f"(совпадение: {industry['match_type']}, код: {industry['matched_code']})"
            )

        # Кэширование
        _cache[inn] = (time.time(), company)

        logger.info(f"ИНН {inn}: парсинг завершён — {company.name_full}")
        return company

    except Exception as e:
        logger.error(f"Ошибка парсинга ИНН {inn}: {e}")
        return ErrorResponse(error="PARSE_ERROR", message=str(e), inn=inn)

    finally:
        if own_scraper:
            scraper.stop()


def parse_batch(inns: list[str], output_path: str, output_format: str = "json"):
    """Пакетная обработка списка ИНН.

    Args:
        inns: список ИНН
        output_path: путь для сохранения результатов
        output_format: формат (json, csv, excel, 1c)
    """
    results: list[CompanyData] = []
    errors: list[ErrorResponse] = []

    with PBNalogScraper(headless=True, timeout=30, retry_count=3) as scraper:
        total = len(inns)
        for i, inn in enumerate(inns, 1):
            inn = inn.strip()
            if not inn:
                continue

            logger.info(f"[{i}/{total}] Обработка ИНН {inn}")
            result = parse_inn(inn, scraper=scraper)

            if isinstance(result, CompanyData):
                results.append(result)
                okved_info = ""
                if result.okved_main:
                    okved_info = f" | ОКВЭД: {result.okved_main.code}"
                logger.info(f"  ✓ {result.name_full}{okved_info}")
            else:
                errors.append(result)
                logger.warning(f"  ✗ {result.error}: {result.message}")

            # Пауза между запросами (не нагружаем сервер)
            if i < total:
                time.sleep(2)

    # Экспорт
    if results:
        if output_format == "json":
            export_json(results, output_path)
        elif output_format == "json_app":
            export_json_app_format(results, output_path)
        elif output_format == "csv":
            export_csv(results, output_path)
        elif output_format == "excel":
            export_excel(results, output_path)
        elif output_format == "1c":
            export_1c_csv(results, output_path)

    # Отчёт
    logger.info(f"\nИтого: {len(results)} успешно, {len(errors)} ошибок")
    if errors:
        logger.info("Ошибки:")
        for e in errors:
            logger.info(f"  ИНН {e.inn}: {e.error} — {e.message}")

    return results, errors


def run_server(host: str = "0.0.0.0", port: int = 5000):
    """Запуск API-сервера для интеграции с веб-приложением."""
    from collections import defaultdict
    import threading
    from flask import Flask, jsonify, request
    from flask_cors import CORS

    app = Flask(__name__)

    # CORS — только разрешённые origins (не wildcard!)
    allowed_origins = os.environ.get("ALLOWED_ORIGINS", "http://localhost:3000,https://pikusproai.ru").split(",")
    CORS(app, origins=allowed_origins, supports_credentials=True)

    # API ключ из переменной окружения
    API_KEY = os.environ.get("PB_PARSER_API_KEY", "")
    if not API_KEY:
        logger.warning("WARNING: PB_PARSER_API_KEY is not set — API открыт для всех!")

    # Rate limiting: простой token bucket на поток
    MAX_REQUESTS_PER_MINUTE = int(os.environ.get("RATE_LIMIT_PER_MINUTE", "10"))
    request_timestamps = defaultdict(list)  # IP -> [timestamps]
    rate_lock = threading.Lock()

    def check_rate_limit(client_ip: str) -> bool:
        """Проверка rate limit. Возвращает True если запрос разрешён."""
        now = time.time()
        window = 60  # 1 минута
        with rate_lock:
            # Удаляем старые записи
            request_timestamps[client_ip] = [
                t for t in request_timestamps[client_ip] if now - t < window
            ]
            if len(request_timestamps[client_ip]) >= MAX_REQUESTS_PER_MINUTE:
                return False
            request_timestamps[client_ip].append(now)
            return True

    def require_api_key():
        """Проверка API ключа. Возвращает None если OK, иначе Response."""
        if not API_KEY:
            return None  # Ключ не установлен — пропускаем
        key = request.headers.get("X-API-Key") or request.args.get("api_key")
        if not key or key != API_KEY:
            return jsonify({"error": "UNAUTHORIZED", "message": "Invalid or missing API key"}), 401
        return None

    # Один скрейпер на все запросы
    scraper = PBNalogScraper(headless=True, timeout=30, retry_count=3)
    scraper.start()

    @app.route("/api/parse", methods=["POST"])
    def api_parse():
        """POST /api/parse — парсинг ИНН.

        Body: {"inn": "7707083893"}
        Response: CompanyData в формате приложения
        """
        # Проверка API ключа
        auth_error = require_api_key()
        if auth_error:
            return auth_error

        # Rate limiting
        client_ip = request.remote_addr
        if not check_rate_limit(client_ip):
            return jsonify({"error": "RATE_LIMITED", "message": f"Max {MAX_REQUESTS_PER_MINUTE} requests per minute"}), 429

        data = request.get_json(silent=True) or {}
        inn = data.get("inn", "").strip()

        if not inn:
            return jsonify({"error": "MISSING_INN", "message": "Укажите ИНН"}), 400

        result = parse_inn(inn, scraper=scraper)

        if isinstance(result, ErrorResponse):
            status_code = 404 if result.error == "INN_NOT_FOUND" else 400
            # Не раскрываем внутренние ошибки
            safe_error = {"error": result.error, "message": result.message if result.error != "PARSE_ERROR" else "Internal parsing error", "inn": inn}
            return jsonify(safe_error), status_code

        # Возвращаем в формате совместимом с приложением
        return jsonify(result.to_app_format())

    @app.route("/api/parse/full", methods=["POST"])
    def api_parse_full():
        """POST /api/parse/full — полные данные.

        Body: {"inn": "7707083893"}
        Response: CompanyData полная модель
        """
        auth_error = require_api_key()
        if auth_error:
            return auth_error

        client_ip = request.remote_addr
        if not check_rate_limit(client_ip):
            return jsonify({"error": "RATE_LIMITED", "message": f"Max {MAX_REQUESTS_PER_MINUTE} requests per minute"}), 429

        data = request.get_json(silent=True) or {}
        inn = data.get("inn", "").strip()

        if not inn:
            return jsonify({"error": "MISSING_INN", "message": "Укажите ИНН"}), 400

        result = parse_inn(inn, scraper=scraper)

        if isinstance(result, ErrorResponse):
            status_code = 404 if result.error == "INN_NOT_FOUND" else 400
            safe_error = {"error": result.error, "message": result.message if result.error != "PARSE_ERROR" else "Internal parsing error", "inn": inn}
            return jsonify(safe_error), status_code

        return jsonify(result.model_dump(mode="json"))

    @app.route("/api/parse/batch", methods=["POST"])
    def api_parse_batch():
        """POST /api/parse/batch — пакетный парсинг.

        Body: {"inns": ["7707083893", "7728240240"]}
        """
        auth_error = require_api_key()
        if auth_error:
            return auth_error

        client_ip = request.remote_addr
        if not check_rate_limit(client_ip):
            return jsonify({"error": "RATE_LIMITED", "message": f"Max {MAX_REQUESTS_PER_MINUTE} requests per minute"}), 429

        data = request.get_json(silent=True) or {}
        inns = data.get("inns", [])

        if not inns:
            return jsonify({"error": "MISSING_INNS", "message": "Укажите массив ИНН"}), 400

        # Лимит batch size — максимум 50 ИНН за запрос
        MAX_BATCH_SIZE = 50
        if len(inns) > MAX_BATCH_SIZE:
            return jsonify({
                "error": "BATCH_TOO_LARGE",
                "message": f"Максимум {MAX_BATCH_SIZE} ИНН за запрос, получено {len(inns)}"
            }), 400

        results = []
        errors = []
        for inn in inns:
            inn = inn.strip()
            result = parse_inn(inn, scraper=scraper)
            if isinstance(result, CompanyData):
                results.append(result.to_app_format())
            else:
                safe_err = {"error": result.error, "message": result.message if result.error != "PARSE_ERROR" else "Internal parsing error", "inn": inn}
                errors.append(safe_err)

        return jsonify({"results": results, "errors": errors, "total": len(inns)})

    @app.route("/api/validate", methods=["POST"])
    def api_validate():
        """POST /api/validate — валидация ИНН."""
        data = request.get_json(silent=True) or {}
        inn = data.get("inn", "").strip()
        is_valid, msg = validate_inn(inn)
        return jsonify({"inn": inn, "valid": is_valid, "message": msg})

    @app.route("/api/okved/match", methods=["POST"])
    def api_okved_match():
        """POST /api/okved/match — маппинг ОКВЭД на отрасль."""
        data = request.get_json(silent=True) or {}
        code = data.get("code", "").strip()
        result = match_okved_to_industry(code)
        return jsonify(result)

    @app.route("/health")
    def health():
        return jsonify({"status": "ok", "version": "1.0.0"})

    @app.teardown_appcontext
    def shutdown(exc):
        pass  # scraper будет остановлен при завершении процесса

    logger.info(f"API-сервер запущен: http://{host}:{port}")
    logger.info("Эндпоинты:")
    logger.info(f"  POST http://localhost:{port}/api/parse       — парсинг ИНН (формат приложения)")
    logger.info(f"  POST http://localhost:{port}/api/parse/full  — парсинг ИНН (полные данные)")
    logger.info(f"  POST http://localhost:{port}/api/parse/batch — пакетный парсинг")
    logger.info(f"  POST http://localhost:{port}/api/validate    — валидация ИНН")
    logger.info(f"  POST http://localhost:{port}/api/okved/match — маппинг ОКВЭД")

    import signal

    def graceful_shutdown(signum, frame):
        logger.info("Получен сигнал завершения — останавливаю скрейпер...")
        scraper.stop()
        sys.exit(0)

    signal.signal(signal.SIGINT, graceful_shutdown)
    signal.signal(signal.SIGTERM, graceful_shutdown)

    # По умолчанию слушаем только localhost — безопаснее
    safe_host = host if host != "0.0.0.0" else "127.0.0.1"
    if host == "0.0.0.0":
        logger.warning("ВНИМАНИЕ: Сервер слушает на всех интерфейсах (0.0.0.0). Для production используйте 127.0.0.1 + reverse proxy.")

    try:
        app.run(host=safe_host, port=port, debug=False)
    finally:
        scraper.stop()


def main():
    parser = argparse.ArgumentParser(
        description="Парсер pb.nalog.ru для приложения «Налоговый Щит»",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Примеры:
  python main.py --inn 7707083893 --output sberbank.json
  python main.py --inn 7707083893 --format app --output sberbank_app.json
  python main.py --file inn_list.txt --format excel --output companies.xlsx
  python main.py --file inn_list.txt --format 1c --output for_1c.csv
  python main.py --server --port 5000
        """,
    )

    parser.add_argument("--inn", help="ИНН для парсинга (10 или 12 цифр)")
    parser.add_argument("--file", help="Файл со списком ИНН (по одному на строку)")
    parser.add_argument(
        "--format",
        choices=["json", "app", "csv", "excel", "1c"],
        default="json",
        help="Формат вывода (default: json, app=формат Налогового Щита)",
    )
    parser.add_argument("--output", "-o", help="Файл для сохранения результатов")
    parser.add_argument("--server", action="store_true", help="Запустить API-сервер")
    parser.add_argument("--port", type=int, default=5000, help="Порт API-сервера (default: 5000)")
    parser.add_argument("--host", default="0.0.0.0", help="Хост API-сервера (default: 0.0.0.0)")
    parser.add_argument("--no-headless", action="store_true", help="Показывать окно браузера")
    parser.add_argument("--no-cache", action="store_true", help="Отключить кэширование")
    parser.add_argument("--verbose", "-v", action="store_true", help="Подробный лог")

    args = parser.parse_args()

    if args.verbose:
        logging.getLogger().setLevel(logging.DEBUG)

    # Режим API-сервера
    if args.server:
        run_server(host=args.host, port=args.port)
        return

    # Парсинг одного ИНН
    if args.inn:
        result = parse_inn(args.inn, use_cache=not args.no_cache)

        if isinstance(result, ErrorResponse):
            print(json.dumps(result.model_dump(), ensure_ascii=False, indent=2))
            sys.exit(1)

        # Вывод
        if args.format == "app":
            output = result.to_app_format()
        else:
            output = result.model_dump(mode="json")

        output_json = json.dumps(output, ensure_ascii=False, indent=2)

        if args.output:
            Path(args.output).write_text(output_json, encoding="utf-8")
            logger.info(f"Результат сохранён в {args.output}")
        else:
            print(output_json)

        # Информация об ОКВЭД
        if result.okved_main:
            industry = match_okved_to_industry(result.okved_main.code)
            logger.info(f"\nОКВЭД: {result.okved_main.code} — {result.okved_main.name}")
            logger.info(f"Отрасль: {industry['industry_name']} (совпадение: {industry['match_type']})")
        return

    # Пакетная обработка
    if args.file:
        filepath = Path(args.file)
        if not filepath.exists():
            logger.error(f"Файл не найден: {filepath}")
            sys.exit(1)

        inns = [line.strip() for line in filepath.read_text(encoding="utf-8").splitlines() if line.strip()]
        if not inns:
            logger.error("Файл пуст")
            sys.exit(1)

        logger.info(f"Загружено {len(inns)} ИНН из {filepath}")

        output_path = args.output or f"results_{datetime.now():%Y%m%d_%H%M%S}"
        fmt = args.format
        if fmt == "app":
            fmt = "json_app"

        # Добавить расширение если нет
        if not Path(output_path).suffix:
            ext_map = {"json": ".json", "json_app": ".json", "csv": ".csv", "excel": ".xlsx", "1c": ".csv"}
            output_path += ext_map.get(fmt, ".json")

        parse_batch(inns, output_path, fmt)
        return

    # Если ничего не указано — показать справку
    parser.print_help()


if __name__ == "__main__":
    main()
