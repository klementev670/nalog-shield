"""Pydantic-модели данных для парсера pb.nalog.ru"""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from pydantic import BaseModel, Field


class OkvedItem(BaseModel):
    code: str = Field(description="Код ОКВЭД (XX.XX или XX.XX.XX)")
    full_code: Optional[str] = Field(default=None, description="Полный код с подклассами")
    name: str = Field(default="", description="Описание вида деятельности")


class TaxAuthority(BaseModel):
    code: str = Field(default="", description="Код налогового органа")
    name: str = Field(default="", description="Название ИФНС")


class Director(BaseModel):
    fio: str = Field(default="", description="ФИО руководителя")
    position: str = Field(default="", description="Должность")
    inn: Optional[str] = Field(default=None, description="ИНН руководителя")
    company_count: Optional[int] = Field(default=None, description="Кол-во компаний где руководитель")


class Founder(BaseModel):
    name: str = Field(description="ФИО или наименование")
    inn: Optional[str] = Field(default=None)
    share: Optional[float] = Field(default=None, description="Доля в %")
    company_count: Optional[int] = Field(default=None)


class TaxDebt(BaseModel):
    has_debt: bool = Field(default=False, description="Есть ли задолженность")
    total_amount: Optional[float] = Field(default=None, description="Общая сумма задолженности (руб.)")
    details: Optional[str] = Field(default=None, description="Детали задолженности")


class AuthorizedCapital(BaseModel):
    amount: Optional[float] = Field(default=None, description="Размер уставного капитала")
    currency: str = Field(default="RUB")


class TaxPaid(BaseModel):
    total: float = Field(default=0, description="Общая сумма уплаченных налогов")
    year: Optional[str] = Field(default=None, description="За какой год")
    details: list[dict] = Field(default_factory=list, description="Детализация по налогам")


class FinancialData(BaseModel):
    income: Optional[float] = Field(default=None, description="Доход")
    expense: Optional[float] = Field(default=None, description="Расход")
    year: Optional[str] = Field(default=None)


class ParsingMetadata(BaseModel):
    parsed_at: str = Field(default_factory=lambda: datetime.now().isoformat())
    source_url: str = Field(default="https://pb.nalog.ru")
    parser_version: str = Field(default="1.0.0")
    data_freshness: Optional[str] = Field(default=None, description="Актуальность данных")


class CompanyData(BaseModel):
    """Полная модель данных о компании"""
    inn: str
    ogrn: str = ""
    kpp: str = ""
    name_full: str = ""
    name_short: str = ""
    company_type: str = Field(default="ЮЛ", description="ЮЛ или ИП")

    okved_main: Optional[OkvedItem] = None
    okved_additional: list[OkvedItem] = Field(default_factory=list)

    status: str = Field(default="Действующее")
    status_desc: str = ""
    registration_date: str = ""
    liquidation_date: Optional[str] = None

    address_legal: str = ""
    region: str = ""
    tax_authority: Optional[TaxAuthority] = None

    director: Optional[Director] = None
    founders: list[Founder] = Field(default_factory=list)

    tax_debt: TaxDebt = Field(default_factory=TaxDebt)
    penalties: Optional[float] = None
    fines: Optional[float] = None
    tax_paid: TaxPaid = Field(default_factory=TaxPaid)

    authorized_capital: Optional[AuthorizedCapital] = None
    employees_count: Optional[int] = None
    employees_date: str = ""

    financial: Optional[FinancialData] = None

    tax_regime: str = ""
    msp_category: str = ""
    edo: bool = False

    metadata: ParsingMetadata = Field(default_factory=ParsingMetadata)

    def to_app_format(self) -> dict:
        """Конвертация в формат, совместимый с веб-приложением Налоговый Щит"""
        okved_code = self.okved_main.code if self.okved_main else ""
        okved_name = self.okved_main.name if self.okved_main else ""
        okved_list = [{"code": o.code, "name": o.name} for o in self.okved_additional]

        status = "active" if self.status in ("Действующее", "Действующая организация") else "inactive"

        arrears = self.tax_debt.total_amount or 0

        return {
            "fullName": self.name_full,
            "shortName": self.name_short,
            "inn": self.inn,
            "ogrn": self.ogrn,
            "kpp": self.kpp,
            "regDate": self.registration_date,
            "formationMethod": "",
            "regAuthority": "",
            "taxRegDate": "",
            "taxAuthority": self.tax_authority.name if self.tax_authority else "",
            "vestnik": "",
            "okved": okved_code,
            "okvedName": okved_name,
            "okvedList": okved_list,
            "address": self.address_legal,
            "capital": self.authorized_capital.amount if self.authorized_capital else 0,
            "msp": self.msp_category,
            "mspDate": "",
            "director": self.director.fio if self.director else "",
            "directorInn": self.director.inn or "" if self.director else "",
            "directorPosition": self.director.position if self.director else "",
            "directorCompanyCount": str(self.director.company_count or "") if self.director else "",
            "founders": [
                {"name": f.name, "inn": f.inn or "", "companyCount": str(f.company_count or "")}
                for f in self.founders
            ],
            "debt": arrears == 0,
            "debtSum": arrears,
            "reporting": True,
            "taxRegime": self.tax_regime,
            "taxRegimeDate": "",
            "arrears": arrears,
            "arrearsDate": "",
            "arrearDetails": [],
            "violations": "Сведения отсутствуют",
            "violationsDate": "",
            "employeeCount": str(self.employees_count) if self.employees_count else "",
            "employeeDate": self.employees_date,
            "taxesPaid": self.tax_paid.total,
            "taxesPaidYear": self.tax_paid.year or "",
            "taxpayDetails": self.tax_paid.details,
            "income": self.financial.income or 0 if self.financial else 0,
            "expense": self.financial.expense or 0 if self.financial else 0,
            "finYear": self.financial.year or "" if self.financial else "",
            "status": status,
            "statusDesc": self.status_desc,
            "edo": self.edo,
            "formDate": datetime.now().strftime("%d.%m.%Y"),
            "fromAPI": True,
        }


class ErrorResponse(BaseModel):
    error: str
    message: str
    inn: Optional[str] = None
