"""A synthetic source snapshot, shaped like the real one, for tests that touch no network."""

from __future__ import annotations

import datetime as dt
import json
from decimal import Decimal
from pathlib import Path

from fermata_bench.sources import Company, Snapshot

SEED = bytes(range(32))
OTHER_SEED = bytes(range(1, 33))
COMPANIES = tuple(Company(f"C{i:02d}", 1000 + i, f"Company {i:02d} Inc.") for i in range(26))
FISCAL_YEARS = range(2017, 2026)


def days(start: dt.date, end: dt.date, step: int = 1):
    d = start
    while d <= end:
        yield d
        d += dt.timedelta(days=step)


def months(start: dt.date, end: dt.date):
    y, m = start.year, start.month
    while dt.date(y, m, 1) <= end:
        yield dt.date(y, m, 1)
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def fred_csv(series: str, rows: list[tuple[dt.date, str]]) -> str:
    return f"observation_date,{series}\n" + "".join(f"{d.isoformat()},{v}\n" for d, v in rows)


def cpi_index() -> dict[dt.date, Decimal]:
    out, level = {}, Decimal("240")
    for i, month in enumerate(months(dt.date(2017, 1, 1), dt.date(2026, 11, 1))):
        level = level * (Decimal("1.0012") + Decimal(i % 7) / Decimal(2000))
        out[month] = level.quantize(Decimal("0.001"))
    return out


def tenk_accession(company: Company, year: int) -> str:
    return f"{company.cik:010d}-{(year + 1) % 100:02d}-{company.cik % 1000:03d}{year % 100:03d}"


def revenue(company: Company, year: int) -> int:
    return (1000 + 37 * (company.cik % 100) + 11 * (year - 2000)) * 1_000_000


def net_income(company: Company, year: int) -> int:
    value = (100 + 7 * (company.cik % 100) + 3 * (year - 2000)) * 1_000_000
    return -value if company.ticker == "C03" and year == 2021 else value


def facts_for(company: Company) -> dict:
    revenues, sales, income = [], [], []
    for year in FISCAL_YEARS:
        accn, filed = tenk_accession(company, year), f"{year + 1}-02-15"
        for back in range(3):  # each 10-K reports its year and the two before, the older restated +1%
            y = year - back
            scale = 1 if back == 0 else 1.01
            row = {"start": f"{y}-01-01", "end": f"{y}-12-31", "accn": accn, "fy": year, "fp": "FY",
                   "form": "10-K", "filed": filed}
            revenues.append({**row, "val": int(revenue(company, y) * scale)})
            income.append({**row, "val": int(net_income(company, y) * scale)})
        # A smaller sub-line under another tag in the same filing: the largest tag wins.
        sales.append({"start": f"{year}-01-01", "end": f"{year}-12-31", "accn": accn, "fy": year,
                      "fp": "FY", "form": "10-K", "filed": f"{year + 1}-02-15",
                      "val": revenue(company, year) // 2})
    return {
        "cik": company.cik,
        "entityName": company.name,
        "facts": {"us-gaap": {
            "Revenues": {"units": {"USD": revenues}},
            "SalesRevenueNet": {"units": {"USD": sales}},
            "NetIncomeLoss": {"units": {"USD": income}},
        }},
    }


def submissions_for(company: Company) -> dict:
    rows = [
        {"accessionNumber": tenk_accession(company, y), "filingDate": f"{y + 1}-02-15",
         "reportDate": f"{y}-12-31", "form": "10-K", "primaryDocument": "a.htm"}
        for y in FISCAL_YEARS
    ]
    rows.append({"accessionNumber": f"{company.cik:010d}-22-900001", "filingDate": "2022-04-01",
                 "reportDate": "2021-12-31", "form": "10-K/A", "primaryDocument": "b.htm"})
    if company.ticker == "C01":  # two original 10-Ks for one report date: left out as ambiguous
        rows.append({"accessionNumber": f"{company.cik:010d}-20-900002", "filingDate": "2020-03-01",
                     "reportDate": "2019-12-31", "form": "10-K", "primaryDocument": "c.htm"})
    return {"cik": company.cik, "name": company.name.upper(), "tickers": [company.ticker], "annual_reports": rows}


def write_snapshot(root: Path, *, bls: str = "ok") -> Snapshot:
    """bls: "ok" (agrees with FRED), "refused" (quota) or "disagrees"."""
    root.mkdir(parents=True, exist_ok=True)
    snapshot = Snapshot(root)
    end = dt.date(2026, 12, 18)
    dgs10 = [(d, "." if d.day == 1 else f"{2 + (d.toordinal() % 300) / 100:.2f}")
             for d in days(dt.date(2018, 1, 1), end) if d.weekday() < 5]
    mortgage = [(d, f"{3 + (d.toordinal() % 400) / 100:.2f}") for d in days(dt.date(2018, 1, 4), end, 7)]
    fedfunds = [(m, f"{(i % 50) / 10:.2f}") for i, m in enumerate(months(dt.date(2018, 1, 1), dt.date(2026, 11, 1)))]
    index = cpi_index()
    for series, rows in (("DGS10", dgs10), ("MORTGAGE30US", mortgage), ("FEDFUNDS", fedfunds),
                         ("CPIAUCNS", [(m, str(v)) for m, v in index.items()])):
        snapshot.write(f"fred/{series}.csv", fred_csv(series, rows).encode())
        snapshot.record(f"https://fred.example/{series}", b"x", f"fred/{series}.csv")
    if bls == "refused":
        body = {"status": "REQUEST_NOT_PROCESSED", "message": ["daily threshold reached"], "Results": {}}
    else:
        data = [{"year": str(m.year), "period": f"M{m.month:02d}",
                 "value": str(v + (Decimal("0.001") if bls == "disagrees" and m == dt.date(2024, 5, 1) else 0))}
                for m, v in index.items() if m.year >= 2018]
        data.append({"year": "2024", "period": "M13", "value": "999"})
        body = {"status": "REQUEST_SUCCEEDED", "Results": {"series": [{"seriesID": "CUUR0000SA0", "data": data}]}}
    snapshot.write("bls/CUUR0000SA0.json", body)
    for company in COMPANIES:
        snapshot.write(f"sec/facts/CIK{company.cik:010d}.json", facts_for(company))
        snapshot.write(f"sec/submissions/CIK{company.cik:010d}.json", submissions_for(company))
    snapshot.save()
    return snapshot


def dumps(records) -> str:
    return "".join(json.dumps(r) + "\n" for r in records)
