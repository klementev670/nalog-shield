"""bo.nalog.ru — официальная бухотчётность ГИРБО (без ключей)"""
import httpx
from typing import Optional

_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Accept": "application/json",
}


async def fetch_bo_nalog(inn: str) -> Optional[dict]:
    """Вернуть финансовые данные из ГИРБО или None если не найдено."""
    try:
        async with httpx.AsyncClient(timeout=15, follow_redirects=True) as client:
            # 1. Поиск организации
            r = await client.get(
                f"https://bo.nalog.ru/nbo/organizations/?query={inn}&page=0",
                headers=_HEADERS,
            )
            if r.status_code != 200:
                return None

            raw = r.json()
            orgs = raw.get("content") or (raw if isinstance(raw, list) else [])
            org = next((o for o in orgs if str(o.get("inn")) == inn), None)
            if not org or not org.get("id"):
                return None

            out: dict = {
                "source": "bo.nalog.ru",
                "bo_org_id": org["id"],
            }
            for k, v in [
                ("name",      org.get("shortName") or org.get("fullName")),
                ("ogrn",      str(org["ogrn"]) if org.get("ogrn") else None),
                ("okved",     org.get("okved")),
                ("okved_name",org.get("okvedName")),
            ]:
                if v:
                    out[k] = v

            # 2. Список отчётностей
            r2 = await client.get(
                f"https://bo.nalog.ru/nbo/organizations/{org['id']}/bfo/",
                headers=_HEADERS,
            )
            if r2.status_code != 200 or not r2.text.strip():
                return out

            bfo_list = r2.json()
            if not isinstance(bfo_list, list) or not bfo_list:
                return out

            latest = sorted(bfo_list, key=lambda x: x.get("period", 0), reverse=True)[0]
            out["bfo_year"] = latest.get("period")

            if not latest.get("id"):
                return out

            # 3. Финансовые показатели
            r3 = await client.get(
                f"https://bo.nalog.ru/nbo/bfo/{latest['id']}",
                headers=_HEADERS,
            )
            if r3.status_code != 200:
                return out

            bfo = r3.json()
            c = bfo.get("correction") if bfo else None
            if c:
                mapping = {
                    "income":        "financialResult2110",  # Выручка
                    "expense":       "financialResult2120",  # Себестоимость
                    "profit":        "financialResult2400",  # Чистая прибыль
                    "tax_profit":    "financialResult2410",  # Налог на прибыль
                    "balance_total": "balance1600",           # Баланс
                }
                for field, key in mapping.items():
                    if c.get(key) is not None:
                        out[field] = c[key]

            print(f"  [bo.nalog] {out.get('bfo_year','?')}г "
                  f"выручка={out.get('income','—')} прибыль={out.get('profit','—')}")
            return out

    except Exception as e:
        print(f"  [bo.nalog] error: {e}")
        return None
