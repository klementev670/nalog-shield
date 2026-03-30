"""Selenium-скрейпер для pb.nalog.ru

pb.nalog.ru загружает данные через внутренние API-запросы (XHR).
Стратегия: используем Selenium для обхода защиты от ботов,
перехватываем XHR-ответы для извлечения структурированных данных.
Fallback: парсинг HTML через BeautifulSoup.
"""

import json
import logging
import time
from typing import Optional

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait
from webdriver_manager.chrome import ChromeDriverManager

logger = logging.getLogger("pb_parser")


class PBNalogScraper:
    """Скрейпер pb.nalog.ru с поддержкой headless Chrome."""

    SEARCH_URL = "https://pb.nalog.ru/search.html"
    # API-эндпоинты pb.nalog.ru (внутренние XHR)
    SEARCH_API = "https://pb.nalog.ru/search-proc.json"
    COMPANY_API = "https://pb.nalog.ru/company-search-result.json"
    IP_API = "https://pb.nalog.ru/ip-search-result.json"

    def __init__(self, headless: bool = True, timeout: int = 30, retry_count: int = 3):
        self.headless = headless
        self.timeout = timeout
        self.retry_count = retry_count
        self.driver: Optional[webdriver.Chrome] = None

    def _create_driver(self) -> webdriver.Chrome:
        """Создание Chrome-драйвера с нужными опциями."""
        options = Options()
        if self.headless:
            options.add_argument("--headless=new")
        options.add_argument("--no-sandbox")
        options.add_argument("--disable-dev-shm-usage")
        options.add_argument("--disable-gpu")
        options.add_argument("--window-size=1920,1080")
        options.add_argument("--disable-blink-features=AutomationControlled")
        options.add_argument(
            "--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        )
        # Отключаем обнаружение автоматизации
        options.add_experimental_option("excludeSwitches", ["enable-automation"])
        options.add_experimental_option("useAutomationExtension", False)

        # Включаем перехват сетевых запросов
        options.set_capability("goog:loggingPrefs", {"performance": "ALL"})

        service = Service(ChromeDriverManager().install())
        driver = webdriver.Chrome(service=service, options=options)

        # Скрываем webdriver
        driver.execute_cdp_cmd(
            "Page.addScriptToEvaluateOnNewDocument",
            {"source": "Object.defineProperty(navigator, 'webdriver', {get: () => undefined})"},
        )
        return driver

    def start(self):
        """Запуск браузера."""
        if not self.driver:
            logger.info("Запуск Chrome...")
            self.driver = self._create_driver()
            logger.info("Chrome запущен")

    def stop(self):
        """Остановка браузера."""
        if self.driver:
            self.driver.quit()
            self.driver = None
            logger.info("Chrome остановлен")

    def __enter__(self):
        self.start()
        return self

    def __exit__(self, *args):
        self.stop()

    def _check_captcha(self) -> bool:
        """Проверка наличия капчи на странице."""
        try:
            captcha_selectors = [
                "//iframe[contains(@src, 'captcha')]",
                "//div[contains(@class, 'captcha')]",
                "//div[contains(@class, 'g-recaptcha')]",
                "//img[contains(@src, 'captcha')]",
            ]
            for sel in captcha_selectors:
                elements = self.driver.find_elements(By.XPATH, sel)
                if elements:
                    return True
            return False
        except Exception:
            return False

    def _wait_for_captcha(self):
        """Ожидание решения капчи пользователем."""
        if not self._check_captcha():
            return

        logger.warning("=" * 60)
        logger.warning("ОБНАРУЖЕНА КАПЧА! Пожалуйста, решите её в окне браузера.")
        logger.warning("Ожидание до 120 секунд...")
        logger.warning("=" * 60)

        # Если headless — переключаемся в visible
        if self.headless:
            logger.warning("Капча невозможна в headless-режиме. Перезапускаем с UI...")
            current_url = self.driver.current_url
            self.stop()
            self.headless = False
            self.start()
            self.driver.get(current_url)

        for i in range(120):
            time.sleep(1)
            if not self._check_captcha():
                logger.info("Капча решена!")
                return
            if i % 15 == 0 and i > 0:
                logger.warning(f"Ожидание капчи... ({i} сек)")

        logger.error("Таймаут ожидания капчи (120 сек)")

    def _extract_network_responses(self, url_filter: str) -> list[dict]:
        """Извлечение ответов из network-логов Chrome по фильтру URL."""
        results = []
        try:
            logs = self.driver.get_log("performance")
            for entry in logs:
                try:
                    msg = json.loads(entry["message"])["message"]
                    if msg["method"] == "Network.responseReceived":
                        resp_url = msg["params"]["response"]["url"]
                        if url_filter in resp_url:
                            request_id = msg["params"]["requestId"]
                            try:
                                body = self.driver.execute_cdp_cmd(
                                    "Network.getResponseBody", {"requestId": request_id}
                                )
                                data = json.loads(body.get("body", "{}"))
                                results.append(data)
                            except Exception:
                                pass
                except (KeyError, json.JSONDecodeError):
                    pass
        except Exception as e:
            logger.debug(f"Ошибка извлечения network-логов: {e}")
        return results

    def search_inn(self, inn: str) -> Optional[dict]:
        """Поиск компании/ИП по ИНН через pb.nalog.ru.

        Стратегия:
        1. Открываем страницу поиска
        2. Вводим ИНН
        3. Перехватываем XHR-ответы с данными
        4. Если XHR не перехвачен — парсим HTML

        Returns:
            dict с сырыми данными или None
        """
        if not self.driver:
            self.start()

        is_ip = len(inn) == 12
        last_error = None

        for attempt in range(1, self.retry_count + 1):
            try:
                logger.info(f"Попытка {attempt}/{self.retry_count}: поиск ИНН {inn}")

                # Очищаем логи
                try:
                    self.driver.get_log("performance")
                except Exception:
                    pass

                # Открываем страницу поиска
                search_url = f"{self.SEARCH_URL}#t={int(time.time()*1000)}&query={inn}"
                self.driver.get(search_url)

                # Ждём загрузки
                time.sleep(2)
                self._wait_for_captcha()

                # Пробуем найти поле поиска и ввести ИНН
                try:
                    wait = WebDriverWait(self.driver, self.timeout)

                    # Ищем поле ввода
                    search_input = None
                    input_selectors = [
                        (By.ID, "queryAll"),
                        (By.CSS_SELECTOR, "input[name='query']"),
                        (By.CSS_SELECTOR, "input.pb-search-input"),
                        (By.CSS_SELECTOR, "#searchAll input"),
                        (By.CSS_SELECTOR, "input[type='text']"),
                    ]
                    for by, sel in input_selectors:
                        try:
                            search_input = wait.until(
                                EC.presence_of_element_located((by, sel))
                            )
                            if search_input:
                                break
                        except Exception:
                            continue

                    if search_input:
                        search_input.clear()
                        search_input.send_keys(inn)
                        time.sleep(0.5)

                        # Нажимаем кнопку поиска
                        btn_selectors = [
                            (By.ID, "searchAll"),
                            (By.CSS_SELECTOR, "button.pb-search-btn"),
                            (By.CSS_SELECTOR, "button[type='submit']"),
                            (By.CSS_SELECTOR, ".search-btn"),
                        ]
                        for by, sel in btn_selectors:
                            try:
                                btn = self.driver.find_element(by, sel)
                                btn.click()
                                break
                            except Exception:
                                continue

                        time.sleep(3)
                        self._wait_for_captcha()

                except Exception as e:
                    logger.debug(f"Поле поиска не найдено (используем URL): {e}")

                # Ждём результатов
                time.sleep(3)

                # Стратегия 1: перехват XHR-ответов
                api_filter = "ip-search-result" if is_ip else "company-search-result"
                network_data = self._extract_network_responses(api_filter)

                if network_data:
                    logger.info(f"Данные получены через XHR ({len(network_data)} ответов)")
                    # Берём последний ответ — он самый актуальный
                    return {"source": "xhr", "type": "ip" if is_ip else "org", "data": network_data[-1]}

                # Стратегия 2: поиск через прямые API-запросы
                result = self._try_direct_api(inn, is_ip)
                if result:
                    return result

                # Стратегия 3: парсинг HTML
                html_data = self._parse_html_page(inn, is_ip)
                if html_data:
                    return {"source": "html", "type": "ip" if is_ip else "org", "data": html_data}

                # Если ничего не нашли, пробуем кликнуть на результат
                result_data = self._click_result_and_extract(inn, is_ip)
                if result_data:
                    return result_data

                logger.warning(f"Попытка {attempt}: данные не найдены")

            except Exception as e:
                last_error = e
                logger.error(f"Попытка {attempt} не удалась: {e}")
                if attempt < self.retry_count:
                    delay = 2 ** attempt
                    logger.info(f"Повтор через {delay} сек...")
                    time.sleep(delay)

        logger.error(f"Все {self.retry_count} попыток исчерпаны для ИНН {inn}")
        if last_error:
            logger.error(f"Последняя ошибка: {last_error}")
        return None

    def _try_direct_api(self, inn: str, is_ip: bool) -> Optional[dict]:
        """Попытка получить данные через прямые POST-запросы к API pb.nalog.ru."""
        try:
            # Выполняем fetch прямо из браузера (чтобы использовать куки сессии)
            if is_ip:
                js_code = f"""
                return await fetch('https://pb.nalog.ru/ip-search-result.json', {{
                    method: 'POST',
                    headers: {{'Content-Type': 'application/x-www-form-urlencoded'}},
                    body: 'inn={inn}&sort=inn&order=asc&page=1&pageSize=10'
                }}).then(r => r.json()).catch(() => null);
                """
            else:
                js_code = f"""
                return await fetch('https://pb.nalog.ru/company-search-result.json', {{
                    method: 'POST',
                    headers: {{'Content-Type': 'application/x-www-form-urlencoded'}},
                    body: 'inn={inn}&sort=inn&order=asc&page=1&pageSize=10'
                }}).then(r => r.json()).catch(() => null);
                """

            result = self.driver.execute_script(js_code)
            if result and (result.get("rows") or result.get("items")):
                logger.info("Данные получены через прямой API-запрос")
                return {"source": "api", "type": "ip" if is_ip else "org", "data": result}
        except Exception as e:
            logger.debug(f"Прямой API-запрос не удался: {e}")
        return None

    def _parse_html_page(self, inn: str, is_ip: bool) -> Optional[dict]:
        """Парсинг HTML-страницы результатов поиска."""
        try:
            from bs4 import BeautifulSoup

            html = self.driver.page_source
            soup = BeautifulSoup(html, "lxml")

            # Ищем результаты поиска
            result_items = soup.select(".result-item, .search-result-item, .pb-result, tr.result-row")

            for item in result_items:
                text = item.get_text(" ", strip=True)
                if inn in text:
                    return self._extract_from_html_element(item, inn, is_ip)

            # Если не нашли в элементах — парсим весь текст страницы
            page_text = soup.get_text("\n", strip=True)
            if inn in page_text:
                return {"page_text": page_text, "inn": inn}

        except Exception as e:
            logger.debug(f"Парсинг HTML не удался: {e}")
        return None

    def _extract_from_html_element(self, element, inn: str, is_ip: bool) -> dict:
        """Извлечение данных из HTML-элемента результата."""
        text = element.get_text("\n", strip=True)
        data = {"page_text": text, "inn": inn}

        # Пытаемся извлечь ссылку на детальную страницу
        link = element.select_one("a[href]")
        if link:
            data["detail_url"] = link.get("href", "")

        return data

    def _click_result_and_extract(self, inn: str, is_ip: bool) -> Optional[dict]:
        """Кликнуть на первый результат поиска и извлечь данные со страницы компании."""
        try:
            # Ищем ссылку с ИНН
            links = self.driver.find_elements(By.CSS_SELECTOR, "a")
            for link in links:
                try:
                    if inn in link.text or inn in (link.get_attribute("href") or ""):
                        link.click()
                        time.sleep(3)
                        self._wait_for_captcha()

                        # Перехватываем XHR с детальной страницы
                        api_filter = "ip-search-result" if is_ip else "company-search-result"
                        network_data = self._extract_network_responses(api_filter)
                        if network_data:
                            return {"source": "xhr_detail", "type": "ip" if is_ip else "org", "data": network_data[-1]}

                        # Парсим HTML детальной страницы
                        page_text = self.driver.find_element(By.TAG_NAME, "body").text
                        if inn in page_text:
                            return {"source": "html_detail", "type": "ip" if is_ip else "org",
                                    "data": {"page_text": page_text, "inn": inn}}
                        break
                except Exception:
                    continue
        except Exception as e:
            logger.debug(f"Клик по результату не удался: {e}")
        return None

    def get_page_text(self, inn: str) -> Optional[str]:
        """Получить текст страницы компании для ручного парсинга."""
        result = self.search_inn(inn)
        if result and "data" in result:
            data = result["data"]
            if isinstance(data, dict) and "page_text" in data:
                return data["page_text"]
        # Вернуть текст текущей страницы
        if self.driver:
            try:
                return self.driver.find_element(By.TAG_NAME, "body").text
            except Exception:
                pass
        return None
