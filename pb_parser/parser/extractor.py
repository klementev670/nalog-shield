"""Извлечение структурированных данных из ответов pb.nalog.ru

Поддерживает 3 источника:
1. XHR/API JSON-ответы (наиболее надёжный)
2. HTML-страницы (fallback)
3. Скопированный текст (для совместимости с веб-приложением)
"""

import logging
import re
from datetime import datetime
from typing import Optional

from .models import (
    AuthorizedCapital,
    CompanyData,
    Director,
    FinancialData,
    Founder,
    OkvedItem,
    ParsingMetadata,
    TaxAuthority,
    TaxDebt,
    TaxPaid,
)
from .validator import normalize_okved, validate_okved

logger = logging.getLogger("pb_parser")


class DataExtractor:
    """Извлечение данных из различных форматов ответа pb.nalog.ru."""

    def extract(self, raw_data: dict, inn: str) -> CompanyData:
        """Основной метод: определяет формат и извлекает данные."""
        source = raw_data.get("source", "")
        data_type = raw_data.get("type", "org")
        data = raw_data.get("data", {})

        if source in ("xhr", "api", "xhr_detail"):
            return self._extract_from_json(data, inn, data_type)
        elif source in ("html", "html_detail"):
            if "page_text" in data:
                return self._extract_from_text(data["page_text"], inn, data_type)
            return self._extract_from_json(data, inn, data_type)
        else:
            # Пробуем как JSON, потом как текст
            if isinstance(data, dict) and ("rows" in data or "items" in data or "inn" in data):
                return self._extract_from_json(data, inn, data_type)
            if isinstance(data, dict) and "page_text" in data:
                return self._extract_from_text(data["page_text"], inn, data_type)
            return self._extract_from_json(data, inn, data_type)

    def _extract_from_json(self, data: dict, inn: str, data_type: str) -> CompanyData:
        """Извлечение данных из JSON-ответа API pb.nalog.ru."""
        # API возвращает rows[] или items[] — берём первый элемент с нужным ИНН
        items = data.get("rows") or data.get("items") or []
        d = None
        if items and isinstance(items, list):
            for item in items:
                if isinstance(item, dict) and item.get("inn") == inn:
                    d = item
                    break
            if not d and items:
                d = items[0]  # Берём первый, если точного совпадения нет
        elif isinstance(data, dict) and data.get("inn"):
            d = data
        else:
            d = data

        if not d or not isinstance(d, dict):
            logger.warning(f"Не удалось извлечь данные из JSON для ИНН {inn}")
            return CompanyData(inn=inn, metadata=self._metadata(inn))

        is_ip = data_type == "ip" or len(inn) == 12

        # --- ОКВЭД (КРИТИЧНЫЕ ДАННЫЕ) ---
        okved_main = self._extract_okved_main(d)
        okved_additional = self._extract_okved_additional(d)

        # --- Руководитель ---
        director = self._extract_director(d)

        # --- Учредители ---
        founders = self._extract_founders(d)

        # --- Налоговая задолженность ---
        tax_debt = self._extract_tax_debt(d)

        # --- Уплаченные налоги ---
        tax_paid = self._extract_tax_paid(d)

        # --- Численность ---
        employees = self._extract_employees(d)

        # --- Финансовые данные ---
        financial = self._extract_financial(d)

        # --- Статус ---
        status, status_desc = self._extract_status(d, is_ip)

        # --- Налоговый режим ---
        tax_regime = self._extract_tax_regime(d)

        # --- Уставный капитал ---
        capital = self._extract_capital(d)

        # --- МСП ---
        msp = self._extract_msp(d)

        # --- ЭДО ---
        edo = bool(d.get("edo"))

        return CompanyData(
            inn=d.get("inn", inn),
            ogrn=d.get("ogrn", ""),
            kpp=d.get("kpp", ""),
            name_full=d.get("name", "") or d.get("nameFull", ""),
            name_short=d.get("abbreviated_name", "") or d.get("nameShort", ""),
            company_type="ИП" if is_ip else "ЮЛ",
            okved_main=okved_main,
            okved_additional=okved_additional,
            status=status,
            status_desc=status_desc,
            registration_date=d.get("dateReg", "") or d.get("regDate", ""),
            address_legal=d.get("adress", "") or d.get("address", ""),
            region=self._extract_region(d),
            tax_authority=self._extract_tax_authority(d),
            director=director,
            founders=founders,
            tax_debt=tax_debt,
            tax_paid=tax_paid,
            authorized_capital=capital,
            employees_count=employees[0],
            employees_date=employees[1],
            financial=financial,
            tax_regime=tax_regime,
            msp_category=msp,
            edo=edo,
            metadata=self._metadata(inn),
        )

    def _extract_okved_main(self, d: dict) -> Optional[OkvedItem]:
        """Извлечение основного ОКВЭД — КРИТИЧНАЯ ФУНКЦИЯ."""
        # Варианты полей в API
        okved_code = d.get("okved") or d.get("okvedCode") or d.get("okved_code") or ""
        okved_name = d.get("okved_name") or d.get("okvedName") or d.get("okved_desc") or ""

        if not okved_code:
            # Пробуем из okvedList / okvedData
            okved_list = d.get("okvedList") or d.get("okved_list") or d.get("okvedData") or []
            if okved_list and isinstance(okved_list, list):
                for item in okved_list:
                    if isinstance(item, dict):
                        if item.get("main") or item.get("isMain") or item.get("type") == "main":
                            okved_code = item.get("code", "")
                            okved_name = item.get("name", "") or item.get("desc", "")
                            break
                # Если нет пометки main — берём первый
                if not okved_code and okved_list:
                    first = okved_list[0]
                    if isinstance(first, dict):
                        okved_code = first.get("code", "")
                        okved_name = first.get("name", "") or first.get("desc", "")

        if not okved_code:
            return None

        okved_code = normalize_okved(okved_code)
        return OkvedItem(
            code=okved_code,
            full_code=okved_code,
            name=okved_name,
        )

    def _extract_okved_additional(self, d: dict) -> list[OkvedItem]:
        """Извлечение дополнительных ОКВЭД."""
        result = []
        main_code = (d.get("okved") or d.get("okvedCode") or "").strip()
        okved_list = d.get("okvedList") or d.get("okved_list") or d.get("okvedData") or []

        if not isinstance(okved_list, list):
            return result

        for item in okved_list:
            if not isinstance(item, dict):
                continue
            code = normalize_okved(item.get("code", ""))
            if code and code != main_code:
                result.append(OkvedItem(
                    code=code,
                    full_code=code,
                    name=item.get("name", "") or item.get("desc", ""),
                ))
        return result

    def _extract_director(self, d: dict) -> Optional[Director]:
        """Извлечение данных руководителя."""
        # Из masruk (массив руководителей)
        masruk = d.get("masruk") or d.get("directors") or []
        if masruk and isinstance(masruk, list) and len(masruk) > 0:
            r = masruk[0]
            return Director(
                fio=r.get("name", "") or r.get("fio", ""),
                position=r.get("position", ""),
                inn=r.get("inn") or None,
                company_count=int(r.get("cnt", 0) or 0) or None,
            )
        # Из плоских полей
        if d.get("director") or d.get("directorFio"):
            return Director(
                fio=d.get("director", "") or d.get("directorFio", ""),
                position=d.get("directorPosition", ""),
                inn=d.get("directorInn") or None,
            )
        return None

    def _extract_founders(self, d: dict) -> list[Founder]:
        """Извлечение учредителей."""
        result = []
        masuchr = d.get("masuchr") or d.get("founders") or []
        if isinstance(masuchr, list):
            for u in masuchr:
                if isinstance(u, dict):
                    result.append(Founder(
                        name=u.get("name", "") or u.get("fio", ""),
                        inn=u.get("inn") or None,
                        company_count=int(u.get("cnt", 0) or 0) or None,
                    ))
        return result

    def _extract_tax_debt(self, d: dict) -> TaxDebt:
        """Извлечение данных о налоговой задолженности."""
        arrear = d.get("arrear") or d.get("arrears") or []
        total = 0.0
        details = []

        if isinstance(arrear, list):
            for a in arrear:
                if isinstance(a, dict):
                    total += float(a.get("totalsum", 0) or a.get("amount", 0) or 0)
                    details.append(a.get("name", "") or a.get("taxName", ""))
        elif isinstance(arrear, (int, float)):
            total = float(arrear)

        has_debt = total > 0
        detail_str = "; ".join(filter(None, details)) or None

        return TaxDebt(
            has_debt=has_debt,
            total_amount=total if has_debt else 0,
            details=detail_str,
        )

    def _extract_tax_paid(self, d: dict) -> TaxPaid:
        """Извлечение данных об уплаченных налогах."""
        taxpay = d.get("taxpay") or d.get("taxPaid") or []
        total = 0.0
        year = ""
        details_list = []

        if isinstance(taxpay, list):
            for t in taxpay:
                if isinstance(t, dict):
                    total += float(t.get("taxsum", 0) or t.get("amount", 0) or 0)
                    if not year:
                        year = str(t.get("year", ""))
                    details_list.append(t)
        elif isinstance(taxpay, (int, float)):
            total = float(taxpay)

        return TaxPaid(total=total, year=year or None, details=details_list)

    def _extract_employees(self, d: dict) -> tuple[Optional[int], str]:
        """Извлечение численности сотрудников."""
        emp_list = d.get("employeeslist") or d.get("employees") or []
        if isinstance(emp_list, list) and emp_list:
            latest = emp_list[-1]
            if isinstance(latest, dict):
                count = latest.get("count") or latest.get("cnt")
                year = latest.get("year", "")
                date = f"31.12.{year}" if year else ""
                return (int(count) if count else None, date)
        # Плоское поле
        count = d.get("employeeCount") or d.get("employees_count")
        if count:
            return (int(count), "")
        return (None, "")

    def _extract_financial(self, d: dict) -> Optional[FinancialData]:
        """Извлечение финансовых данных (доход/расход)."""
        income = d.get("income") or d.get("revenue")
        expense = d.get("expense") or d.get("costs")
        year = d.get("finYear") or d.get("financialYear")

        if income or expense:
            return FinancialData(
                income=float(income) if income else None,
                expense=float(expense) if expense else None,
                year=str(year) if year else None,
            )
        return None

    def _extract_status(self, d: dict, is_ip: bool) -> tuple[str, str]:
        """Извлечение статуса организации."""
        if is_ip:
            status_code = d.get("statusIP", d.get("status", 1))
            status_desc = d.get("statusIPDesc", "")
        else:
            status_code = d.get("statusORG", d.get("status", 1))
            status_desc = d.get("statusORGDesc", "")

        if status_code == 1 or str(status_code).lower() in ("active", "1", "действующее"):
            return "Действующее", status_desc
        return "Ликвидировано", status_desc

    def _extract_tax_regime(self, d: dict) -> str:
        """Извлечение налогового режима."""
        taxlist = d.get("taxlist") or d.get("taxRegimes") or []
        if isinstance(taxlist, list) and taxlist:
            latest = taxlist[-1]
            if isinstance(latest, dict):
                return latest.get("taxName", "") or latest.get("name", "")
        return d.get("taxRegime", "")

    def _extract_capital(self, d: dict) -> Optional[AuthorizedCapital]:
        """Извлечение уставного капитала."""
        cap = d.get("capital") or d.get("authorizedCapital") or d.get("ustav_capital")
        if cap:
            try:
                return AuthorizedCapital(amount=float(cap))
            except (ValueError, TypeError):
                pass
        return None

    def _extract_msp(self, d: dict) -> str:
        """Извлечение категории МСП."""
        msp = d.get("msp") or d.get("mspCategory") or ""
        if isinstance(msp, dict):
            return msp.get("category", "") or msp.get("name", "")
        return str(msp)

    def _extract_region(self, d: dict) -> str:
        """Извлечение региона из адреса."""
        address = d.get("adress", "") or d.get("address", "")
        if not address:
            return ""
        # Регион обычно идёт первым
        parts = address.split(",")
        if parts:
            return parts[0].strip()
        return ""

    def _extract_tax_authority(self, d: dict) -> Optional[TaxAuthority]:
        """Извлечение налогового органа."""
        code = d.get("noReg", "") or d.get("taxAuthorityCode", "")
        name = d.get("taxAuthority", "") or d.get("taxAuthorityName", "")
        if code or name:
            return TaxAuthority(code=str(code), name=str(name))
        return None

    def _metadata(self, inn: str) -> ParsingMetadata:
        return ParsingMetadata(
            parsed_at=datetime.now().isoformat(),
            source_url=f"https://pb.nalog.ru/search.html#query={inn}",
            parser_version="1.0.0",
        )

    # ========== ПАРСИНГ ИЗ ТЕКСТА (для ручного копирования) ==========

    def _extract_from_text(self, text: str, inn: str, data_type: str) -> CompanyData:
        """Извлечение данных из скопированного текста страницы pb.nalog.ru.

        Алгоритм аналогичен parsePBText() в index.html, но с расширенными паттернами.
        """
        is_ip = data_type == "ip" or len(inn) == 12

        def get(label: str) -> str:
            patterns = [
                re.compile(re.escape(label) + r'\s*[:：]\s*\n?\s*(.+?)(?=\n|$)', re.IGNORECASE),
                re.compile(re.escape(label) + r'\s*\n\s*(.+?)(?=\n|$)', re.IGNORECASE),
            ]
            for p in patterns:
                m = p.search(text)
                if m and m.group(1).strip():
                    return m.group(1).strip()
            return ""

        # Основные поля
        full_name = get("Полное наименование") or get("Полное название")
        short_name = get("Сокращенное наименование") or get("Сокращённое наименование")
        ogrn = get("ОГРН") or get("ОГРНИП")
        kpp = get("КПП")
        reg_date = get("Дата регистрации")

        # ОКВЭД — КРИТИЧНАЯ ФУНКЦИЯ
        okved_main = self._extract_okved_from_text(text)

        # Адрес
        address = get("Адрес организации") or get("Адрес")

        # Уставный капитал
        capital = None
        cap_match = re.search(
            r'(?:уставн\w+\s+капитал|складочн\w+\s+капитал)[^\d]*?([\d\s]+)\s*(?:₽|руб)', text, re.IGNORECASE
        )
        if cap_match:
            cap_val = int(cap_match.group(1).replace(" ", "").replace("\xa0", ""))
            if cap_val:
                capital = AuthorizedCapital(amount=float(cap_val))

        # МСП
        msp = ""
        if re.search(r'микропредприятие', text, re.IGNORECASE):
            msp = "Микропредприятие"
        elif re.search(r'малое предприятие', text, re.IGNORECASE):
            msp = "Малое предприятие"
        elif re.search(r'среднее предприятие', text, re.IGNORECASE):
            msp = "Среднее предприятие"

        # Руководитель
        director = self._extract_director_from_text(text)

        # Учредители
        founders = self._extract_founders_from_text(text)

        # Задолженность
        tax_debt = self._extract_debt_from_text(text)

        # Численность
        employees_count, employees_date = self._extract_employees_from_text(text)

        # Уплаченные налоги
        tax_paid = self._extract_tax_paid_from_text(text)

        # Доходы / Расходы
        financial = self._extract_financial_from_text(text)

        # Налоговый режим
        tax_regime = ""
        if re.search(r'упрощ[её]нная система', text, re.IGNORECASE):
            tax_regime = "Упрощенная система налогообложения"
        elif re.search(r'общая система', text, re.IGNORECASE):
            tax_regime = "Общая система налогообложения"
        elif re.search(r'патентная', text, re.IGNORECASE):
            tax_regime = "Патентная система налогообложения"
        elif re.search(r'ЕСХН|единый сельскохозяйственный', text, re.IGNORECASE):
            tax_regime = "ЕСХН"

        # Статус
        status = "Действующее"
        if re.search(r'ликвидир|прекращ|недействующ', text, re.IGNORECASE):
            status = "Ликвидировано"

        # ЭДО
        edo = bool(re.search(r'участник ЭДО', text, re.IGNORECASE))

        return CompanyData(
            inn=inn,
            ogrn=ogrn,
            kpp=kpp,
            name_full=full_name,
            name_short=short_name,
            company_type="ИП" if is_ip else "ЮЛ",
            okved_main=okved_main,
            status=status,
            registration_date=reg_date,
            address_legal=address,
            director=director,
            founders=founders,
            tax_debt=tax_debt,
            tax_paid=tax_paid,
            authorized_capital=capital,
            employees_count=employees_count,
            employees_date=employees_date,
            financial=financial,
            tax_regime=tax_regime,
            msp_category=msp,
            edo=edo,
            metadata=self._metadata(inn),
        )

    def _extract_okved_from_text(self, text: str) -> Optional[OkvedItem]:
        """Извлечение ОКВЭД из текста — расширенные паттерны."""
        patterns = [
            # "Основной вид деятельности (ОКВЭД)\n62.01 Разработка..."
            re.compile(
                r'(?:основной\s+)?(?:вид\s+деятельности|ОКВЭД)\s*(?:\(ОКВЭД\))?\s*[:：]?\s*\n?\s*'
                r'(\d{2}(?:\.\d{1,2}){0,2})\s+(.+?)(?=\n|$)', re.IGNORECASE
            ),
            # "62.01 Разработка компьютерного программного обеспечения" (любой код + кириллица)
            re.compile(r'(\d{2}\.\d{1,2}(?:\.\d{1,2})?)\s+([А-Яа-яЁё].+?)(?=\n|$)'),
            # "ОКВЭД: 62.01"
            re.compile(r'ОКВЭД\s*[:：]\s*(\d{2}(?:\.\d{1,2}){0,2})', re.IGNORECASE),
        ]
        for p in patterns:
            m = p.search(text)
            if m:
                code = normalize_okved(m.group(1))
                name = m.group(2).strip() if m.lastindex >= 2 else ""
                return OkvedItem(code=code, full_code=code, name=name)
        return None

    def _extract_director_from_text(self, text: str) -> Optional[Director]:
        """Извлечение руководителя из текста."""
        # Секция "Сведения о лице, имеющем право без доверенности"
        section_start = text.find("Сведения о лице, имеющем право без доверенности")
        section_end = text.find("Сведения об учредителях", section_start + 1 if section_start >= 0 else 0)

        if section_start >= 0:
            section = text[section_start:section_end if section_end > section_start else section_start + 500]

            fio_match = re.search(r'([А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+)', section)
            inn_match = re.search(r'ИНН\s*[:：]?\s*\n?\s*(\d{10,12})', section, re.IGNORECASE)
            pos_match = re.search(r'[Дд]олжность\s*(?:руководителя)?\s*[:：]?\s*\n?\s*([^\n]+)', section)

            if fio_match:
                return Director(
                    fio=fio_match.group(1),
                    position=pos_match.group(1).strip() if pos_match else "",
                    inn=inn_match.group(1) if inn_match else None,
                )
        return None

    def _extract_founders_from_text(self, text: str) -> list[Founder]:
        """Извлечение учредителей из текста."""
        result = []
        section_start = text.find("Сведения об учредителях")
        section_end = text.find("Сведения о превышающей", section_start + 1 if section_start >= 0 else 0)

        if section_start >= 0:
            section = text[section_start:section_end if section_end > section_start else section_start + 500]
            fio_match = re.search(r'([А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+)', section)
            inn_match = re.search(r'ИНН\s*[:：]?\s*\n?\s*(\d{10,12})', section, re.IGNORECASE)
            if fio_match:
                result.append(Founder(
                    name=fio_match.group(1),
                    inn=inn_match.group(1) if inn_match else None,
                ))
        return result

    def _extract_debt_from_text(self, text: str) -> TaxDebt:
        """Извлечение задолженности из текста."""
        if re.search(r'не имеет задолженност', text, re.IGNORECASE):
            return TaxDebt(has_debt=False, total_amount=0)

        patterns = [
            re.compile(
                r'(?:Общая сумма|недоимк\w+|задолженност\w+(?:\s+по\s+налог\w*)?)[^\d\n]{0,40}?'
                r'([\d][\d\s]*\d)\s*[₽руб]', re.IGNORECASE
            ),
            re.compile(r'задолженност\w+\s*[:：]?\s*\n?\s*([\d\s]+)\s*[₽руб]', re.IGNORECASE),
            re.compile(r'([\d][\d\s]*\d)\s*[₽руб][\s\S]{0,30}задолженност', re.IGNORECASE),
        ]
        for p in patterns:
            m = p.search(text)
            if m:
                amount = int(m.group(1).replace(" ", "").replace("\xa0", ""))
                if amount > 0:
                    return TaxDebt(has_debt=True, total_amount=float(amount), details="Недоимка по налогам")

        return TaxDebt(has_debt=False, total_amount=0)

    def _extract_employees_from_text(self, text: str) -> tuple[Optional[int], str]:
        """Извлечение численности из текста."""
        patterns = [
            re.compile(r'численност\w+\s+работник\w+[\s\S]{0,80}?(\d+)\s*чел', re.IGNORECASE),
            re.compile(r'(\d+)\s*чел[\s.]*\n[\s\S]{0,30}подробнее', re.IGNORECASE),
            re.compile(r'численност\w+[^\d]{0,60}?(\d+)\s*чел', re.IGNORECASE),
        ]
        for p in patterns:
            m = p.search(text)
            if m:
                count = int(m.group(1))
                # Дата
                date_match = re.search(
                    r'численност\w+[\s\S]{0,100}?[Дд]анные\s+на\s+(\d{1,2}\s+\S+\s+\d{4}|\d[\d.]+)',
                    text, re.IGNORECASE
                )
                date = date_match.group(1) if date_match else ""
                return count, date
        return None, ""

    def _extract_tax_paid_from_text(self, text: str) -> TaxPaid:
        """Извлечение уплаченных налогов из текста."""
        patterns = [
            re.compile(r'[Уу]плаченн\w+\s+сумм\w*\s+([\d][\d\s]*\d)\s*₽'),
            re.compile(r'[Уу]плаченн\w+\s+сумм\w*\s+([\d][\d\s]*\d)\s*[₽руб]'),
            re.compile(r'[Уу]плаченн\w+\s+налог\w*[\s\S]{0,120}?([\d][\d\s]*\d)\s*₽'),
            re.compile(r'([\d][\d\s]{2,}[\d])\s*₽[\s\S]{0,30}[Пп]одробнее[\s\S]{0,30}[Сс]уммы\s+доходов'),
        ]
        for p in patterns:
            m = p.search(text)
            if m:
                total = int(m.group(1).replace(" ", "").replace("\xa0", ""))
                year_match = re.search(
                    r'[Уу]плаченн\w+\s+налог[\s\S]{0,60}?[Дд]анные\s+за\s+(\d{4})', text, re.IGNORECASE
                )
                year = year_match.group(1) if year_match else "2024"
                return TaxPaid(total=float(total), year=year)

        # Fallback
        last_try = re.search(r'[Уу]плаченн[\s\S]{0,200}?([\d][\d\s]*[\d])\s*₽', text)
        if last_try:
            total = int(last_try.group(1).replace(" ", "").replace("\xa0", ""))
            return TaxPaid(total=float(total), year="2024")

        return TaxPaid(total=0)

    def _extract_financial_from_text(self, text: str) -> Optional[FinancialData]:
        """Извлечение доходов/расходов из текста."""
        income = 0
        expense = 0

        for p in [
            re.compile(r'Доход\s*\n\s*([\d][\d\s]*\d)\s*[₽руб]', re.IGNORECASE),
            re.compile(r'Доход\s*[:：]?\s*\n?\s*([\d][\d\s]*\d)\s*[₽руб]', re.IGNORECASE),
        ]:
            m = p.search(text)
            if m:
                income = int(m.group(1).replace(" ", "").replace("\xa0", ""))
                break

        for p in [
            re.compile(r'Расход\s*\n\s*([\d][\d\s]*\d)\s*[₽руб]', re.IGNORECASE),
            re.compile(r'Расход\s*[:：]?\s*\n?\s*([\d][\d\s]*\d)\s*[₽руб]', re.IGNORECASE),
        ]:
            m = p.search(text)
            if m:
                expense = int(m.group(1).replace(" ", "").replace("\xa0", ""))
                break

        if income or expense:
            return FinancialData(income=float(income), expense=float(expense), year="2024")
        return None
