"""Экспорт данных в JSON, CSV, Excel (в т.ч. для импорта в 1С)."""

import csv
import json
import logging
from pathlib import Path
from typing import Union

from parser.models import CompanyData

logger = logging.getLogger("pb_parser")


def export_json(data: Union[CompanyData, list[CompanyData]], filepath: str):
    """Экспорт в JSON."""
    path = Path(filepath)
    if isinstance(data, list):
        payload = [d.model_dump(mode="json") for d in data]
    else:
        payload = data.model_dump(mode="json")

    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    logger.info(f"JSON сохранён: {path}")


def export_json_app_format(data: Union[CompanyData, list[CompanyData]], filepath: str):
    """Экспорт в JSON в формате веб-приложения Налоговый Щит."""
    path = Path(filepath)
    if isinstance(data, list):
        payload = [d.to_app_format() for d in data]
    else:
        payload = data.to_app_format()

    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    logger.info(f"JSON (app format) сохранён: {path}")


def export_csv(data: list[CompanyData], filepath: str):
    """Экспорт в CSV."""
    if not data:
        return

    path = Path(filepath)
    rows = []
    for d in data:
        rows.append({
            "ИНН": d.inn,
            "ОГРН": d.ogrn,
            "Наименование": d.name_full,
            "Краткое наименование": d.name_short,
            "Тип": d.company_type,
            "ОКВЭД (код)": d.okved_main.code if d.okved_main else "",
            "ОКВЭД (название)": d.okved_main.name if d.okved_main else "",
            "Статус": d.status,
            "Дата регистрации": d.registration_date,
            "Адрес": d.address_legal,
            "Руководитель": d.director.fio if d.director else "",
            "Должность руководителя": d.director.position if d.director else "",
            "Задолженность": "Да" if d.tax_debt.has_debt else "Нет",
            "Сумма задолженности": d.tax_debt.total_amount or 0,
            "Уплаченные налоги": d.tax_paid.total,
            "Численность": d.employees_count or "",
            "Доход": d.financial.income if d.financial else "",
            "Расход": d.financial.expense if d.financial else "",
            "Уставный капитал": d.authorized_capital.amount if d.authorized_capital else "",
            "МСП": d.msp_category,
            "Налоговый режим": d.tax_regime,
        })

    with path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=rows[0].keys(), delimiter=";")
        writer.writeheader()
        writer.writerows(rows)

    logger.info(f"CSV сохранён: {path}")


def export_excel(data: list[CompanyData], filepath: str):
    """Экспорт в Excel (XLSX)."""
    import pandas as pd

    if not data:
        return

    rows = []
    for d in data:
        rows.append({
            "ИНН": d.inn,
            "ОГРН": d.ogrn,
            "Наименование": d.name_full,
            "Краткое наименование": d.name_short,
            "Тип": d.company_type,
            "ОКВЭД (код)": d.okved_main.code if d.okved_main else "",
            "ОКВЭД (название)": d.okved_main.name if d.okved_main else "",
            "Статус": d.status,
            "Дата регистрации": d.registration_date,
            "Адрес": d.address_legal,
            "Руководитель": d.director.fio if d.director else "",
            "Должность руководителя": d.director.position if d.director else "",
            "Задолженность": "Да" if d.tax_debt.has_debt else "Нет",
            "Сумма задолженности (руб.)": d.tax_debt.total_amount or 0,
            "Уплаченные налоги (руб.)": d.tax_paid.total,
            "Год уплаты": d.tax_paid.year or "",
            "Численность": d.employees_count or "",
            "Доход (руб.)": d.financial.income if d.financial else "",
            "Расход (руб.)": d.financial.expense if d.financial else "",
            "Уставный капитал (руб.)": d.authorized_capital.amount if d.authorized_capital else "",
            "МСП": d.msp_category,
            "Налоговый режим": d.tax_regime,
            "ЭДО": "Да" if d.edo else "Нет",
        })

    df = pd.DataFrame(rows)
    df.to_excel(filepath, index=False, engine="openpyxl")
    logger.info(f"Excel сохранён: {filepath}")


def export_1c_csv(data: list[CompanyData], filepath: str):
    """Экспорт в CSV для импорта контрагентов в 1С.

    Формат колонок:
    ИНН; КПП; Наименование; Полное наименование; Юридический адрес; ОГРН; Телефон; Руководитель
    """
    if not data:
        return

    path = Path(filepath)
    rows = []
    for d in data:
        rows.append({
            "ИНН": d.inn,
            "КПП": d.kpp,
            "Наименование": d.name_short or d.name_full,
            "Полное наименование": d.name_full,
            "Юридический адрес": d.address_legal,
            "ОГРН": d.ogrn,
            "Телефон": "",
            "Руководитель": d.director.fio if d.director else "",
        })

    with path.open("w", newline="", encoding="windows-1251", errors="replace") as f:
        writer = csv.DictWriter(f, fieldnames=rows[0].keys(), delimiter=";")
        writer.writeheader()
        writer.writerows(rows)

    logger.info(f"CSV для 1С сохранён: {path}")
