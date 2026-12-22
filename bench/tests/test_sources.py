"""Source fetching with a fake network and a fake clock."""

from __future__ import annotations

import io
import json
import urllib.error

import pytest

from fermata_bench import sources as src
from fermata_bench.sources import Company, Fetcher, Snapshot, SourceError


class FakeNet:
    """Serves canned bodies by URL; a list of bodies (or exceptions) is served in turn."""

    def __init__(self, routes: dict[str, object]) -> None:
        self.routes = {url: list(v) if isinstance(v, list) else [v] for url, v in routes.items()}
        self.calls: list[tuple[str, dict, float]] = []
        self.now = 0.0

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds

    def open(self, request, timeout):
        self.calls.append((request.full_url, dict(request.header_items()), self.now))
        queue = self.routes[request.full_url]
        item = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(item, BaseException):
            raise item
        return item if isinstance(item, bytes) else json.dumps(item).encode()

    def fetcher(self) -> Fetcher:
        return Fetcher(self.open, sleep=self.sleep, clock=self.clock)


def http_error(url: str, code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(url, code, "x", {}, io.BytesIO(b""))


def test_retries_transient_failures_then_succeeds():
    url = "https://fred.stlouisfed.org/x"
    net = FakeNet({url: [http_error(url, 503), urllib.error.URLError("reset"), b"ok"]})
    assert net.fetcher().get(url) == b"ok"
    assert len(net.calls) == 3


def test_does_not_retry_a_refusal():
    url = "https://data.sec.gov/x"
    net = FakeNet({url: http_error(url, 403)})
    with pytest.raises(SourceError, match="HTTP 403"):
        net.fetcher().get(url)
    assert len(net.calls) == 1


def test_gives_up_after_the_last_attempt():
    url = "https://fred.stlouisfed.org/x"
    net = FakeNet({url: http_error(url, 500)})
    with pytest.raises(SourceError):
        net.fetcher().get(url)
    assert len(net.calls) == 4


def test_paces_sec_requests_but_not_others():
    urls = ["https://data.sec.gov/a", "https://www.sec.gov/b", "https://data.sec.gov/c"]
    other = "https://fred.stlouisfed.org/d"
    net = FakeNet({u: b"x" for u in [*urls, other]})
    fetcher = net.fetcher()
    for u in urls:
        fetcher.get(u)
    fetcher.get(other)
    fetcher.get(other)
    times = [t for _, _, t in net.calls]
    gaps = [b - a for a, b in zip(times[:2], times[1:3], strict=True)]
    assert len(gaps) == 2
    assert all(g >= src.SEC_MIN_INTERVAL_S - 1e-9 for g in gaps)
    assert times[3] == times[4] == times[2]  # FRED is not paced


def test_sec_user_agent_from_env_then_dotenv(tmp_path):
    dotenv = tmp_path / ".env"
    with pytest.raises(SourceError, match="SEC_USER_AGENT"):
        src.sec_user_agent({}, dotenv)
    dotenv.write_text("SEC_USER_AGENT=\n# comment\nSEC_USER_AGENT='Lab research ops@example.org'\n")
    assert src.sec_user_agent({}, dotenv) == "Lab research ops@example.org"
    assert src.sec_user_agent({"SEC_USER_AGENT": "Env name env@example.org"}, dotenv) == "Env name env@example.org"
    dotenv.write_text("SEC_USER_AGENT=no contact here\n")
    with pytest.raises(SourceError):
        src.sec_user_agent({}, dotenv)


def test_sec_user_agent_from_a_network_secret_is_a_placeholder(tmp_path):
    agent = src.sec_user_agent({}, tmp_path / ".env", from_network_secret=True)
    assert agent == src.NETWORK_SECRET_PLACEHOLDER and "@" not in agent


def fred_body(series: str) -> bytes:
    return f"observation_date,{series}\n2024-01-04,6.62\n".encode()


def test_fetch_macro_records_every_request(tmp_path):
    routes = {src.FRED_CSV.format(series=s): fred_body(s) for s in src.FRED_SERIES}
    bls_url = src.BLS_API.format(series="CUUR0000SA0", start=2018, end=2026)
    routes[bls_url] = {"status": "REQUEST_NOT_PROCESSED", "message": ["daily threshold"]}
    net = FakeNet(routes)
    snapshot = Snapshot(tmp_path)
    notes = src.fetch_macro(snapshot, net.fetcher())
    snapshot.save()
    assert "CPIAUCNS mirror" in notes[0]
    assert all("User-Agent" not in headers for _, headers, _ in net.calls)
    manifest = json.loads((tmp_path / "manifest.json").read_text())
    assert {r["url"] for r in manifest["requests"]} == set(routes)
    assert (tmp_path / "fred" / "DGS10.csv").read_bytes() == fred_body("DGS10")


def test_fetch_macro_rejects_a_non_csv(tmp_path):
    routes = {src.FRED_CSV.format(series=s): b"<html>blocked</html>" for s in src.FRED_SERIES}
    with pytest.raises(SourceError, match="not a FRED CSV"):
        src.fetch_macro(Snapshot(tmp_path), FakeNet(routes).fetcher())


ACME = Company("ACME", 42, "Acme Corp.")


def sec_routes(cik_in_ticker_file: int = 42) -> dict[str, object]:
    recent = {
        "accessionNumber": ["0000000042-24-000001", "0000000042-24-000002"],
        "filingDate": ["2024-02-15", "2024-03-01"],
        "reportDate": ["2023-12-31", "2024-02-28"],
        "form": ["10-K", "4"],
        "primaryDocument": ["a.htm", "b.xml"],
    }
    old_page = {k: v[:1] for k, v in recent.items()}
    old_page.update(accessionNumber=["0000000042-19-000001"], filingDate=["2019-02-15"], reportDate=["2018-12-31"])
    return {
        src.SEC_TICKERS: {"0": {"cik_str": cik_in_ticker_file, "ticker": "ACME", "title": "ACME CORP"},
                          "1": {"cik_str": 7, "ticker": "OTHER", "title": "OTHER"}},
        src.SEC_FACTS.format(cik=42): {"cik": 42, "entityName": "ACME", "facts": {"us-gaap": {
            "Revenues": {"units": {"USD": [{"form": "10-K", "val": 1}, {"form": "10-Q", "val": 2}]}},
            "Assets": {"units": {"USD": [{"form": "10-K", "val": 3}]}},
        }}},
        src.SEC_SUBMISSIONS.format(cik=42): {"name": "ACME CORP", "tickers": ["ACME"], "filings": {
            "recent": recent,
            "files": [{"name": "CIK0000000042-submissions-001.json", "filingTo": "2019-03-01"},
                      {"name": "CIK0000000042-submissions-002.json", "filingTo": "2010-01-01"}],
        }},
        src.SEC_SUBMISSIONS_PAGE.format(name="CIK0000000042-submissions-001.json"): old_page,
    }


def test_fetch_sec_trims_and_sends_the_agent(tmp_path):
    net = FakeNet(sec_routes())
    snapshot = Snapshot(tmp_path)
    src.fetch_sec(snapshot, net.fetcher(), "Lab research ops@example.org", [ACME])
    assert all(h.get("User-agent") == "Lab research ops@example.org" for _, h, _ in net.calls)
    assert len(net.calls) == 4  # the page older than SUBMISSIONS_SINCE is not fetched
    facts = snapshot.read_json("sec/facts/CIK0000000042.json")
    assert facts["facts"]["us-gaap"] == {"Revenues": {"units": {"USD": [{"form": "10-K", "val": 1}]}}}
    subs = snapshot.read_json("sec/submissions/CIK0000000042.json")
    assert [r["accessionNumber"] for r in subs["annual_reports"]] == ["0000000042-19-000001", "0000000042-24-000001"]
    assert snapshot.read_json("sec/company_tickers.json") == {"ACME": {"cik_str": 42, "ticker": "ACME", "title": "ACME CORP"}}
    assert snapshot.manifest["sec_user_agent"] == "SEC_USER_AGENT"
    files = {r["url"]: r["file"] for r in snapshot.manifest["requests"]}
    assert files[src.SEC_SUBMISSIONS_PAGE.format(name="CIK0000000042-submissions-001.json")] == "sec/submissions/CIK0000000042.json"


def test_fetch_sec_stops_on_a_wrong_cik(tmp_path):
    net = FakeNet(sec_routes(cik_in_ticker_file=43))
    with pytest.raises(SourceError, match="ACME: listed CIK 42, SEC has 43"):
        src.fetch_sec(Snapshot(tmp_path), net.fetcher(), "Lab research ops@example.org", [ACME])
    assert len(net.calls) == 1


def test_company_list_has_no_duplicates_and_keeps_the_studys_26():
    tickers = [c.ticker for c in src.COMPANIES]
    ciks = [c.cik for c in src.COMPANIES]
    assert len(set(tickers)) == len(tickers) == 45 and len(set(ciks)) == len(ciks)
    assert tickers[:26][-1] == "QCOM"


def test_fetch_sec_records_that_a_network_secret_set_the_agent(tmp_path):
    net = FakeNet(sec_routes())
    snapshot = Snapshot(tmp_path)
    src.fetch_sec(snapshot, net.fetcher(), src.NETWORK_SECRET_PLACEHOLDER, [ACME])
    assert all(h.get("User-agent") == src.NETWORK_SECRET_PLACEHOLDER for _, h, _ in net.calls)
    assert snapshot.manifest["sec_user_agent"].startswith("set by the environment's network secret")
