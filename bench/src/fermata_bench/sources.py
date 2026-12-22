"""Fetch the primary sources into a private snapshot, which the builder reads offline.

Partly ported from github.com/bilgin-kocak/harness-lab, file
studies/2026-11-28-aisa-cost-per-verified-answer/build_questions.py at commit
cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9 (``fetch``, ``fred_series``, ``bls_cpi``). MIT License,
Copyright (c) 2026 Bilgin Kocak: see bench/LICENSE-harness-lab.

Changes from the original: fetching is split from building, so the build is a pure function of a
snapshot and the seed; SEC requests carry the operator's ``SEC_USER_AGENT`` (or, in a cloud
session, the same value set by the environment's network secret) and are paced to at most 5 a
second (SEC's limit is 10); the 10-K filing list comes from the EDGAR submissions API.

A snapshot is a folder under ``data/private/sources/``:

* ``manifest.json``: for every request, the URL, when it was made, and the SHA-256 and size of the
  bytes received (before any trimming), so a later fetch can be compared;
* ``fred/<series>.csv`` and ``bls/CUUR0000SA0.json``: the responses as received;
* ``sec/company_tickers.json``, ``sec/facts/CIK*.json`` and ``sec/submissions/CIK*.json``: SEC
  responses trimmed to the tickers, tags and forms the builder uses.

FRED and BLS get urllib's default User-Agent. FRED drops connections from some descriptive
agents, and neither asks for contact details.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path

from . import paths

FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={series}"
FRED_SERIES = ("MORTGAGE30US", "DGS10", "FEDFUNDS", "CPIAUCNS")
BLS_SERIES = "CUUR0000SA0"
BLS_API = "https://api.bls.gov/publicAPI/v2/timeseries/data/{series}?startyear={start}&endyear={end}"
# One request: the anonymous API serves up to 10 years, and 2018 gives 2019's 12-month changes.
BLS_YEARS = (2018, 2026)

SEC_TICKERS = "https://www.sec.gov/files/company_tickers.json"
SEC_FACTS = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
SEC_SUBMISSIONS = "https://data.sec.gov/submissions/CIK{cik:010d}.json"
SEC_SUBMISSIONS_PAGE = "https://data.sec.gov/submissions/{name}"
SEC_HOSTS = ("www.sec.gov", "data.sec.gov")
# SEC allows 10 requests a second for all of sec.gov; stay at half.
SEC_MIN_INTERVAL_S = 0.2
# Older submissions pages are fetched only if they hold filings from this date on.
SUBMISSIONS_SINCE = "2018-06-01"

REVENUE_TAGS = (
    "Revenues",
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "SalesRevenueNet",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
)
NET_INCOME_TAG = "NetIncomeLoss"
ANNUAL_FORMS = ("10-K", "10-K/A", "10-KT", "10-KT/A")


@dataclass(frozen=True)
class Company:
    ticker: str
    cik: int
    name: str


# The study's 26 companies (one unambiguous total-revenue line, no bank or insurance accounting),
# plus 19 more of the same kind so that 60 10-K questions can use distinct (company, year) pairs.
COMPANIES: tuple[Company, ...] = tuple(
    Company(*row)
    for row in [
        ("AAPL", 320193, "Apple Inc."),
        ("MSFT", 789019, "Microsoft Corporation"),
        ("NVDA", 1045810, "NVIDIA Corporation"),
        ("AMZN", 1018724, "Amazon.com, Inc."),
        ("GOOGL", 1652044, "Alphabet Inc."),
        ("META", 1326801, "Meta Platforms, Inc."),
        ("TSLA", 1318605, "Tesla, Inc."),
        ("NFLX", 1065280, "Netflix, Inc."),
        ("WMT", 104169, "Walmart Inc."),
        ("COST", 909832, "Costco Wholesale Corporation"),
        ("KO", 21344, "The Coca-Cola Company"),
        ("PEP", 77476, "PepsiCo, Inc."),
        ("NKE", 320187, "NIKE, Inc."),
        ("ORCL", 1341439, "Oracle Corporation"),
        ("ADBE", 796343, "Adobe Inc."),
        ("CRM", 1108524, "Salesforce, Inc."),
        ("AMD", 2488, "Advanced Micro Devices, Inc."),
        ("CSCO", 858877, "Cisco Systems, Inc."),
        ("MCD", 63908, "McDonald's Corporation"),
        ("SBUX", 829224, "Starbucks Corporation"),
        ("DIS", 1744489, "The Walt Disney Company"),
        ("HD", 354950, "The Home Depot, Inc."),
        ("IBM", 51143, "International Business Machines Corporation"),
        ("UBER", 1543151, "Uber Technologies, Inc."),
        ("INTC", 50863, "Intel Corporation"),
        ("QCOM", 804328, "QUALCOMM Incorporated"),
        ("AVGO", 1730168, "Broadcom Inc."),
        ("TXN", 97476, "Texas Instruments Incorporated"),
        ("LOW", 60667, "Lowe's Companies, Inc."),
        ("TGT", 27419, "Target Corporation"),
        ("PG", 80424, "The Procter & Gamble Company"),
        ("JNJ", 200406, "Johnson & Johnson"),
        ("PFE", 78003, "Pfizer Inc."),
        ("MRK", 310158, "Merck & Co., Inc."),
        ("ABBV", 1551152, "AbbVie Inc."),
        ("LLY", 59478, "Eli Lilly and Company"),
        ("INTU", 896878, "Intuit Inc."),
        ("AMAT", 6951, "Applied Materials, Inc."),
        ("MU", 723125, "Micron Technology, Inc."),
        ("BKNG", 1075531, "Booking Holdings Inc."),
        ("TJX", 109198, "The TJX Companies, Inc."),
        ("HON", 773840, "Honeywell International Inc."),
        ("UNP", 100885, "Union Pacific Corporation"),
        ("LMT", 936468, "Lockheed Martin Corporation"),
        ("MDLZ", 1103982, "Mondelez International, Inc."),
    ]
)


class SourceError(RuntimeError):
    pass


# --- configuration -------------------------------------------------------------------------


def read_dotenv(path: Path) -> dict[str, str]:
    """KEY=value lines of a .env file; the last assignment of a name wins."""
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[name.strip()] = value
    return values


# Sent instead of the agent when the environment's network secret supplies it: the proxy replaces
# this header on requests to the sec.gov hosts, so the real value never enters the container.
NETWORK_SECRET_PLACEHOLDER = "user-agent-set-by-network-secret"


def sec_user_agent(
    env: dict[str, str] | None = None, dotenv: Path | None = None, *, from_network_secret: bool = False
) -> str:
    """SEC_USER_AGENT from the environment, else from .env. SEC asks for a contact email in it.

    With ``from_network_secret``, the cloud environment's network secret for data.sec.gov and
    www.sec.gov sets the header instead, and the request carries only a placeholder.
    """
    if from_network_secret:
        return NETWORK_SECRET_PLACEHOLDER
    env = os.environ if env is None else env
    value = (env.get("SEC_USER_AGENT") or "").strip()
    if not value:
        value = read_dotenv(paths.REPO / ".env" if dotenv is None else dotenv).get("SEC_USER_AGENT", "")
    if not value or "@" not in value:
        raise SourceError(
            "SEC requests need SEC_USER_AGENT: a descriptive name and a contact email, for example "
            "'Example research admin@example.com'. Set it in the environment or in .env "
            "(gitignored). It is sent only to sec.gov hosts."
        )
    return value


# --- HTTP ------------------------------------------------------------------------------------

Opener = Callable[[urllib.request.Request, float], bytes]


def urlopen_bytes(request: urllib.request.Request, timeout: float) -> bytes:
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


class Fetcher:
    """GET with retries for transient failures, pacing requests to sec.gov hosts."""

    def __init__(
        self,
        opener: Opener = urlopen_bytes,
        *,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        attempts: int = 4,
        timeout: float = 60.0,
    ) -> None:
        self.opener = opener
        self.sleep = sleep
        self.clock = clock
        self.attempts = attempts
        self.timeout = timeout
        self._last_sec: float | None = None
        self.requests = 0

    def _pace(self, url: str) -> None:
        if urllib.parse.urlsplit(url).hostname not in SEC_HOSTS:
            return
        now = self.clock()
        if self._last_sec is not None and now - self._last_sec < SEC_MIN_INTERVAL_S:
            self.sleep(SEC_MIN_INTERVAL_S - (now - self._last_sec))
        self._last_sec = self.clock()

    def get(self, url: str, headers: dict[str, str] | None = None) -> bytes:
        request = urllib.request.Request(url, headers=headers or {})
        for attempt in range(self.attempts):
            self._pace(url)
            self.requests += 1
            try:
                return self.opener(request, self.timeout)
            except urllib.error.HTTPError as error:
                transient = error.code == 429 or error.code >= 500
                if not transient or attempt == self.attempts - 1:
                    raise SourceError(f"GET {url}: HTTP {error.code}") from error
            except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                if attempt == self.attempts - 1:
                    raise SourceError(f"GET {url}: {error}") from error
            self.sleep(2.0 * (attempt + 1))
        raise AssertionError("unreachable")


# --- snapshot --------------------------------------------------------------------------------


def utc_now() -> str:
    return dt.datetime.now(dt.UTC).isoformat(timespec="seconds")


def new_snapshot_dir(root: Path | None = None) -> Path:
    stamp = dt.datetime.now(dt.UTC).strftime("%Y-%m-%dT%H-%M-%SZ")
    path = (root or paths.PRIVATE / "sources") / stamp
    path.mkdir(parents=True, exist_ok=False)
    return path


class Snapshot:
    """A snapshot folder and its manifest of requests."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.manifest_path = root / "manifest.json"
        if self.manifest_path.exists():
            self.manifest = json.loads(self.manifest_path.read_text())
        else:
            self.manifest = {"version": 1, "created_at": utc_now(), "requests": []}

    def record(self, url: str, raw: bytes, file: str | None, note: str | None = None) -> None:
        self.manifest["requests"] = [r for r in self.manifest["requests"] if r["url"] != url]
        self.manifest["requests"].append(
            {
                "url": url,
                "retrieved_at": utc_now(),
                "sha256": hashlib.sha256(raw).hexdigest(),
                "bytes": len(raw),
                "file": file,
                **({"note": note} if note else {}),
            }
        )

    def write(self, relative: str, data: bytes | dict | list) -> None:
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(data, bytes):
            path.write_bytes(data)
        else:
            path.write_text(json.dumps(data, indent=1, sort_keys=True) + "\n")

    def read_json(self, relative: str) -> dict | list:
        return json.loads((self.root / relative).read_text())

    def read_text(self, relative: str) -> str:
        return (self.root / relative).read_text()

    def exists(self, relative: str) -> bool:
        return (self.root / relative).exists()

    def save(self) -> None:
        self.manifest["requests"].sort(key=lambda r: r["url"])
        self.manifest_path.write_text(json.dumps(self.manifest, indent=1) + "\n")


# --- macro -----------------------------------------------------------------------------------


def fetch_macro(snapshot: Snapshot, fetcher: Fetcher) -> list[str]:
    """FRED CSVs and the BLS CPI series. A BLS refusal is recorded, not raised: the builder then
    uses FRED's CPIAUCNS mirror, as the AIsa study did."""
    notes = []
    for series in FRED_SERIES:
        url = FRED_CSV.format(series=series)
        raw = fetcher.get(url)
        if not raw.startswith(b"observation_date,") and not raw.startswith(b"DATE,"):
            raise SourceError(f"{url}: not a FRED CSV")
        snapshot.write(f"fred/{series}.csv", raw)
        snapshot.record(url, raw, f"fred/{series}.csv")
    url = BLS_API.format(series=BLS_SERIES, start=BLS_YEARS[0], end=BLS_YEARS[1])
    try:
        raw = fetcher.get(url)
    except SourceError as error:
        raw = json.dumps({"status": "FETCH_FAILED", "message": [str(error)]}).encode()
        snapshot.record(url, b"", "bls/CUUR0000SA0.json", note=f"request failed: {error}")
    else:
        snapshot.record(url, raw, "bls/CUUR0000SA0.json")
    snapshot.write("bls/CUUR0000SA0.json", raw)
    status = json.loads(raw).get("status")
    if status != "REQUEST_SUCCEEDED":
        notes.append(f"BLS API answered {status}; the build will use FRED's CPIAUCNS mirror")
    return notes


# --- SEC -------------------------------------------------------------------------------------


def trim_facts(facts: dict) -> dict:
    """Only the revenue and net income tags, in USD, from annual-report forms."""
    gaap = facts.get("facts", {}).get("us-gaap", {})
    kept = {}
    for tag in (*REVENUE_TAGS, NET_INCOME_TAG):
        rows = gaap.get(tag, {}).get("units", {}).get("USD", [])
        rows = [r for r in rows if r.get("form") in ANNUAL_FORMS]
        if rows:
            kept[tag] = {"units": {"USD": rows}}
    return {"cik": facts.get("cik"), "entityName": facts.get("entityName"), "facts": {"us-gaap": kept}}


SUBMISSION_FIELDS = ("accessionNumber", "filingDate", "reportDate", "form", "primaryDocument")


def annual_rows(columns: dict) -> list[dict]:
    """Rows of a columnar submissions table whose form is an annual report."""
    forms = columns.get("form", [])
    rows = []
    for i, form in enumerate(forms):
        if form in ANNUAL_FORMS:
            rows.append({field: columns.get(field, [None] * len(forms))[i] for field in SUBMISSION_FIELDS})
    return rows


def fetch_sec(
    snapshot: Snapshot,
    fetcher: Fetcher,
    user_agent: str,
    companies: Iterable[Company] = COMPANIES,
) -> list[str]:
    headers = {"User-Agent": user_agent, "Accept-Encoding": "identity"}
    snapshot.manifest["sec_user_agent"] = (
        "set by the environment's network secret for data.sec.gov and www.sec.gov"
        if user_agent == NETWORK_SECRET_PLACEHOLDER
        else "SEC_USER_AGENT"
    )
    companies = list(companies)
    raw = fetcher.get(SEC_TICKERS, headers)
    tickers = {row["ticker"]: row for row in json.loads(raw).values()}
    snapshot.record(SEC_TICKERS, raw, "sec/company_tickers.json")
    wanted = {c.ticker: tickers.get(c.ticker) for c in companies}
    snapshot.write("sec/company_tickers.json", wanted)
    wrong = [
        f"{c.ticker}: listed CIK {c.cik}, SEC has {wanted[c.ticker] and wanted[c.ticker]['cik_str']}"
        for c in companies
        if not wanted[c.ticker] or int(wanted[c.ticker]["cik_str"]) != c.cik
    ]
    if wrong:
        raise SourceError("company list disagrees with SEC's ticker file: " + "; ".join(wrong))

    for company in companies:
        url = SEC_FACTS.format(cik=company.cik)
        raw = fetcher.get(url, headers)
        relative = f"sec/facts/CIK{company.cik:010d}.json"
        snapshot.write(relative, trim_facts(json.loads(raw)))
        snapshot.record(url, raw, relative, note="trimmed to revenue and net income tags, annual forms")

        relative = f"sec/submissions/CIK{company.cik:010d}.json"
        url = SEC_SUBMISSIONS.format(cik=company.cik)
        raw = fetcher.get(url, headers)
        submissions = json.loads(raw)
        snapshot.record(url, raw, relative, note="annual reports only, merged with older pages")
        rows = annual_rows(submissions.get("filings", {}).get("recent", {}))
        for page in submissions.get("filings", {}).get("files", []):
            if page.get("filingTo", "") < SUBMISSIONS_SINCE:
                continue
            page_url = SEC_SUBMISSIONS_PAGE.format(name=page["name"])
            page_raw = fetcher.get(page_url, headers)
            snapshot.record(page_url, page_raw, relative, note="annual reports only, merged into the file")
            rows.extend(annual_rows(json.loads(page_raw)))
        rows.sort(key=lambda r: (r["filingDate"], r["accessionNumber"]))
        snapshot.write(
            relative,
            {"cik": company.cik, "name": submissions.get("name"), "tickers": submissions.get("tickers"),
             "annual_reports": rows},
        )
        snapshot.save()
    return []
