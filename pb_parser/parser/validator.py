"""Валидация ИНН и ОКВЭД по ГОСТ"""

import re


def validate_inn(inn: str) -> tuple[bool, str]:
    """Валидация ИНН по контрольной сумме (ГОСТ).

    Returns:
        (is_valid, error_message)
    """
    if not inn or not inn.isdigit():
        return False, "ИНН должен содержать только цифры"

    if len(inn) == 10:
        # ИНН юридического лица — 10 цифр
        weights = [2, 4, 10, 3, 5, 9, 4, 6, 8]
        checksum = sum(int(inn[i]) * weights[i] for i in range(9)) % 11 % 10
        if checksum != int(inn[9]):
            return False, "Неверная контрольная сумма ИНН (10 цифр)"
        return True, ""

    elif len(inn) == 12:
        # ИНН физического лица / ИП — 12 цифр
        weights1 = [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]
        weights2 = [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]
        check1 = sum(int(inn[i]) * weights1[i] for i in range(10)) % 11 % 10
        check2 = sum(int(inn[i]) * weights2[i] for i in range(11)) % 11 % 10
        if check1 != int(inn[10]) or check2 != int(inn[11]):
            return False, "Неверная контрольная сумма ИНН (12 цифр)"
        return True, ""

    return False, f"ИНН должен содержать 10 или 12 цифр (получено: {len(inn)})"


def validate_okved(code: str) -> bool:
    """Проверка формата кода ОКВЭД."""
    return bool(re.match(r'^\d{2}(\.\d{1,2}){0,2}$', code))


def normalize_okved(code: str) -> str:
    """Нормализация кода ОКВЭД: убирает лишние пробелы, точки в конце."""
    code = code.strip().rstrip('.')
    return code


def get_okved_group(code: str) -> str:
    """Получить двузначную группу ОКВЭД (первые 2 цифры)."""
    return code[:2] if code else ""


def get_okved_subgroup(code: str) -> str:
    """Получить подгруппу ОКВЭД (XX.XX)."""
    parts = code.split('.')
    if len(parts) >= 2:
        return f"{parts[0]}.{parts[1]}"
    return code
