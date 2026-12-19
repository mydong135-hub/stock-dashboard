#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
주식·환율·거시 대시보드 데이터 수집 스크립트
================================================
공개 소스에서 실제 데이터를 받아 data/ 아래 JSON으로 저장합니다.

데이터 소스
- 시세·차트(3년 일봉 OHLCV, 현재가), 환율, 유가: Yahoo Finance (yfinance)
- 5개년 연간·20분기 재무 및 밸류에이션(StockAnalysis): https://stockanalysis.com
  · 337930.KS, 088350.KS, 003690.KS, BTI, RLX, 6969.HK
- 한국 종목 최신 연간(2023~2025)·최근 5분기 재무/밸류에이션: 네이버금융 모바일 API
  · m.stock.naver.com/api/stock/{code}/finance/{annual|quarter}
- 미국 M2: 미국 연준 H.6 통계 릴리스 (월간, 계절조정 M2, 십억 USD)
- 한국 M2: IMF IFS Broad Money (FMB_XDC) — DBnomics API 경유 (백만 KRW → 조원 환산)
- REER(실질실효환율): BIS Effective exchange rate dataset (월간, Real, Broad, 2020=100)

실행:
    pip install -r scripts/requirements.txt
    python scripts/fetch_data.py

실패한 부분은 기존 data/ 파일이 있으면 그대로 유지합니다(부분 갱신).
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import sys
import time
import zipfile
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests

try:
    import yfinance as yf
except Exception as exc:  # pragma: no cover
    print("[WARN] yfinance import failed:", exc)
    yf = None

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
STOCKS_DIR = DATA / "stocks"

KST = timezone(timedelta(hours=9))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
HEADERS = {"User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8"}


# --------------------------------------------------------------------------- #
# 공통 유틸
# --------------------------------------------------------------------------- #
def now_kst() -> str:
    return datetime.now(KST).replace(microsecond=0).isoformat()


def http_get(url: str, timeout: int = 40, retries: int = 3, headers: dict | None = None) -> requests.Response:
    last = None
    for attempt in range(retries):
        try:
            r = requests.get(url, headers=headers or HEADERS, timeout=timeout)
            if r.status_code == 200:
                return r
            last = f"HTTP {r.status_code}"
        except Exception as exc:  # noqa: BLE001
            last = repr(exc)
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET failed ({last}): {url}")


def read_json(path: Path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return default


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    tmp.replace(path)


def r2(v, nd=2):
    if v is None:
        return None
    try:
        if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            return None
        return round(float(v), nd)
    except Exception:  # noqa: BLE001
        return None


def parse_num(s):
    """'2,741' / '-' / '' 같은 문자열을 float로."""
    if s is None:
        return None
    s = str(s).strip().replace(",", "").replace("%", "")
    if s in ("", "-", "N/A", "n/a", "null", "None"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


# --------------------------------------------------------------------------- #
# Yahoo Finance (시세·차트·배당)
# --------------------------------------------------------------------------- #
def yahoo_download(ticker: str, period: str = "6y"):
    if yf is None:
        raise RuntimeError("yfinance not installed")
    df = yf.download(ticker, period=period, interval="1d", progress=False,
                     auto_adjust=False, threads=False)
    if df is None or len(df) == 0:
        raise RuntimeError(f"no history for {ticker}")
    if getattr(df.columns, "nlevels", 1) > 1:
        df.columns = df.columns.get_level_values(0)
    df = df.dropna(subset=["Close"])
    return df


def yahoo_history_and_dividends(ticker: str, period: str = "6y"):
    df = yahoo_download(ticker, period=period)
    divs = []
    try:
        d = yf.Ticker(ticker).dividends
        for idx, val in d.items():
            dt = idx.date() if hasattr(idx, "date") else idx
            if val is not None and not (isinstance(val, float) and math.isnan(val)):
                divs.append((dt, float(val)))
    except Exception as exc:  # noqa: BLE001
        print(f"[WARN] dividends fetch failed for {ticker}: {exc}")
    divs.sort()
    rows = []
    for idx, row in df.iterrows():
        dt = idx.date() if hasattr(idx, "date") else idx
        rows.append({
            "d": dt.isoformat(),
            "o": float(row["Open"]), "h": float(row["High"]),
            "l": float(row["Low"]), "c": float(row["Close"]),
            "v": int(row["Volume"]) if not math.isnan(row["Volume"]) else 0,
        })
    return rows, divs


def slice_years(rows: list[dict], years: float = 3) -> list[dict]:
    if not rows:
        return []
    end = date.fromisoformat(rows[-1]["d"])
    start = end - timedelta(days=int(365.25 * years))
    return [r for r in rows if r["d"] >= start.isoformat()]


def close_on(rows: list[dict], day: str):
    """day 이전(또는 당일) 마지막 종가."""
    found = None
    for r in rows:
        if r["d"] <= day:
            found = r["c"]
        else:
            break
    return found


def price_summary(rows: list[dict]):
    if not rows:
        return {}
    last = rows[-1]
    prev = rows[-2]["c"] if len(rows) > 1 else None
    chg = last["c"] - prev if prev is not None else None
    pct = (chg / prev * 100) if (prev not in (None, 0) and chg is not None) else None
    return {
        "last": r2(last["c"], 4), "prev": r2(prev, 4),
        "change": r2(chg, 4), "pct": r2(pct, 2), "date": last["d"],
    }


# --------------------------------------------------------------------------- #
# 배당 귀속 (기간별 합계)
# --------------------------------------------------------------------------- #
def dividends_by_period(periods: list[dict], divs: list[tuple], kind: str) -> dict:
    """각 기간(종료일 date 기준)에 배당락일이 속하는 배당금 합계."""
    ordered = sorted(periods, key=lambda p: p["date"])
    out = {}
    prev_end = None
    for p in ordered:
        end = p["date"]
        if kind == "annual":
            start = f"{end[:4]}-01-01"
        else:
            # 분기/반기: 직전 기간 종료일 다음날 ~ 이번 기간 종료일
            if prev_end is None:
                start = (date.fromisoformat(end) - timedelta(days=100)).isoformat()
            else:
                start = (date.fromisoformat(prev_end) + timedelta(days=1)).isoformat()
        total = sum(v for (d, v) in divs if start <= d.isoformat() <= end)
        out[p["key"]] = r2(total, 4)
        prev_end = end
    return out


# --------------------------------------------------------------------------- #
# StockAnalysis.com 파싱
# --------------------------------------------------------------------------- #
def _conv_js_obj(s: str) -> str:
    s = re.sub(r'([{,])([A-Za-z_][\w]*):', r'\1"\2":', s)
    s = re.sub(r'([:\[,])\.(\d)', r'\g<1>0.\2', s)
    s = re.sub(r'([:\[,])-\.(\d)', r'\g<1>-0.\2', s)
    s = s.replace(":void 0", ":null").replace(":NaN", ":null")
    return s


def _match_brace(text: str, start_idx: int) -> int:
    depth = 0
    in_str = False
    quote = ""
    esc = False
    for i in range(start_idx, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == quote:
                in_str = False
            continue
        if ch in ('"', "'"):
            in_str = True
            quote = ch
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
    raise ValueError("unbalanced braces")


def _sa_financial_data(html: str, statement: str, period: str):
    marker = f'statement:"{statement}",period:"{period}"'
    i = html.find(marker)
    if i < 0:
        raise ValueError(f"statement block not found: {statement}/{period}")
    j = html.find("financialData:{", i)
    if j < 0:
        raise ValueError(f"financialData not found: {statement}/{period}")
    k = j + len("financialData:")
    end = _match_brace(html, k)
    return json.loads(_conv_js_obj(html[k:end]))


def _sa_revenue_income_section(html: str):
    """overview 페이지의 'revenue-income' 섹션 data:{...}."""
    i = html.find('id:"revenue-income"')
    if i < 0:
        raise ValueError("revenue-income section not found")
    j = html.find("data:{", i)
    k = j + len("data:")
    end = _match_brace(html, k)
    return json.loads(_conv_js_obj(html[k:end]))


def _sa_ratios(html: str, period: str):
    return _sa_financial_data(html, "ratios", period)


def fetch_sa(sa_symbol: str):
    """StockAnalysis에서 연간(5개년)·분기(최대 20개) 재무와 밸류에이션을 가져온다."""
    base = f"https://stockanalysis.com/{sa_symbol}/financials/"
    ann_html = http_get(base).text
    q_html = http_get(base + "?p=quarterly").text
    ann_rat_html = http_get(base + "ratios/").text
    q_rat_html = http_get(base + "ratios/?p=quarterly").text
    time.sleep(0.4)

    ann_fin = _sa_revenue_income_section(ann_html)
    ann_rat = _sa_ratios(ann_rat_html, "annual")
    q_fin = _sa_revenue_income_section(q_html)
    q_rat = _sa_ratios(q_rat_html, "quarterly")

    out = {"annual": [], "quarterly": []}

    def _ratio_rows(rat):
        """TTM을 제외한 (date, fiscalQuarter, pe, pb) 목록 — datekey 순서(최신순) 그대로."""
        dk = rat.get("datekey") or []
        fq = rat.get("fiscalQuarter") or [None] * len(dk)
        pe = rat.get("pe") or [None] * len(dk)
        pb = rat.get("pb") or [None] * len(dk)
        rows_ = []
        for i, d in enumerate(dk):
            if d == "TTM":
                continue
            rows_.append({"date": d, "fq": fq[i] if i < len(fq) else None,
                          "pe": pe[i] if i < len(pe) else None,
                          "pb": pb[i] if i < len(pb) else None})
        return rows_

    # ---- annual ----
    arows = _ratio_rows(ann_rat)
    n = len(ann_fin.get("revenue", []))
    arows = arows[:n]
    for i, rr in enumerate(arows):
        d = rr["date"]
        rev = ann_fin["revenue"][i]
        op = ann_fin["opinc"][i]
        out["annual"].append({
            "date": d, "key": d, "label": d[:4],
            "revenue": r2(rev, 0), "opIncome": r2(op, 0),
            "opMargin": r2(op / rev * 100, 2) if (rev and op is not None and rev != 0) else None,
            "eps": r2(ann_fin["epsdil"][i], 4),
            "bps": None,
            "per": r2(rr["pe"], 2),
            "pbr": r2(rr["pb"], 2),
            "dps": None, "dividendYield": None,
            "fiscalQuarter": rr["fq"],
        })

    # ---- quarterly ----
    qrows = _ratio_rows(q_rat)
    nq = len(q_fin.get("revenue", []))
    qrows = qrows[:nq]
    for i, rr in enumerate(qrows):
        d = rr["date"]
        rev = q_fin["revenue"][i]
        op = q_fin["opinc"][i]
        quarter = rr["fq"]
        year = d[:4]
        if quarter in ("H1", "H2"):
            label = f"{year} {quarter}"
        elif quarter:
            label = f"{year} {quarter}"
        else:
            label = f"{year} {d[5:7]}/{d[8:10]}"
        out["quarterly"].append({
            "date": d, "key": d, "label": label, "quarter": quarter,
            "revenue": r2(rev, 0), "opIncome": r2(op, 0),
            "opMargin": r2(op / rev * 100, 2) if (rev and op is not None and rev != 0) else None,
            "eps": r2(q_fin["epsdil"][i], 4),
            "bps": None,
            "per": r2(rr["pe"], 2),
            "pbr": r2(rr["pb"], 2),
            "dps": None, "dividendYield": None,
        })
    out["annual"].sort(key=lambda p: p["date"])
    out["quarterly"].sort(key=lambda p: p["date"])

    # 분기 데이터 품질 점검: 영업이익 == 매출액(값 오류)이나 직전 분기와 값이 완전히 겹치는 경우가 많으면
    # (홍콩 상장 반기 보고 종목 등) 분기 데이터를 신뢰할 수 없는 것으로 보고 비운다.
    q = out["quarterly"]
    bad = 0
    for i, p in enumerate(q):
        rev, op = p.get("revenue"), p.get("opIncome")
        if rev and op is not None and rev > 0 and abs(op - rev) < 1e-3 * abs(rev):
            bad += 1
        elif i > 0 and rev and q[i - 1].get("revenue") == rev and q[i - 1].get("eps") == p.get("eps"):
            bad += 1
    if q and bad >= max(3, int(len(q) * 0.15)):
        out["quarterly"] = []
        out["quarterly_unreliable"] = True
    return out


# --------------------------------------------------------------------------- #
# 네이버금융 (한국 종목 최신 재무)
# --------------------------------------------------------------------------- #
NAVER_HEADERS = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) "
                               "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile Safari/604.1",
                 "Accept": "application/json"}

Q_FROM_MONTH = {3: "Q1", 6: "Q2", 9: "Q3", 12: "Q4"}


def _naver_rows(payload):
    info = payload.get("financeInfo", {})
    rows = {}
    for r in info.get("rowList", []):
        rows[r["title"]] = {k: parse_num(v.get("value")) for k, v in r.get("columns", {}).items()}
    cols = [c for c in info.get("trTitleList", []) if c.get("isConsensus") != "Y"]
    return cols, rows


def fetch_naver_annual(code: str):
    payload = http_get(f"https://m.stock.naver.com/api/stock/{code}/finance/annual",
                       headers=NAVER_HEADERS).json()
    cols, rows = _naver_rows(payload)
    out = []
    for c in cols:
        k = c["key"]
        year = k[:4]
        rev = rows.get("매출액", {}).get(k)
        op = rows.get("영업이익", {}).get(k)
        out.append({
            "date": f"{year}-12-31", "key": year, "label": year,
            "revenue": r2(rev * 1e8, 0) if rev is not None else None,
            "opIncome": r2(op * 1e8, 0) if op is not None else None,
            "opMargin": r2(rows.get("영업이익률", {}).get(k), 2),
            "eps": r2(rows.get("EPS", {}).get(k), 4),
            "bps": r2(rows.get("BPS", {}).get(k), 4),
            "per": r2(rows.get("PER", {}).get(k), 2),
            "pbr": r2(rows.get("PBR", {}).get(k), 2),
            "dps": r2(rows.get("주당배당금", {}).get(k), 4),
            "dividendYield": None,
            "source": "네이버금융",
        })
    return out


def fetch_naver_quarter(code: str):
    payload = http_get(f"https://m.stock.naver.com/api/stock/{code}/finance/quarter",
                       headers=NAVER_HEADERS).json()
    cols, rows = _naver_rows(payload)
    out = []
    for c in cols:
        k = c["key"]
        year, month = k[:4], int(k[4:6])
        q = Q_FROM_MONTH.get(month)
        if q is None:
            continue
        # 분기 말일
        end_month = {"Q1": "03", "Q2": "06", "Q3": "09", "Q4": "12"}[q]
        end_day = {"03": "31", "06": "30", "09": "30", "12": "31"}[end_month]
        rev = rows.get("매출액", {}).get(k)
        op = rows.get("영업이익", {}).get(k)
        out.append({
            "date": f"{year}-{end_month}-{end_day}", "key": f"{year}-{end_month}-{end_day}",
            "label": f"{year} {q}", "quarter": q,
            "revenue": r2(rev * 1e8, 0) if rev is not None else None,
            "opIncome": r2(op * 1e8, 0) if op is not None else None,
            "opMargin": r2(rows.get("영업이익률", {}).get(k), 2),
            "eps": r2(rows.get("EPS", {}).get(k), 4),
            "bps": r2(rows.get("BPS", {}).get(k), 4),
            "per": r2(rows.get("PER", {}).get(k), 2),
            "pbr": r2(rows.get("PBR", {}).get(k), 2),
            "dps": r2(rows.get("주당배당금", {}).get(k), 4),
            "dividendYield": None,
            "source": "네이버금융",
        })
    return out


# --------------------------------------------------------------------------- #
# 종목 1개 처리
# --------------------------------------------------------------------------- #
def apply_dps_and_yield(periods: list[dict], divs: list[tuple], rows: list[dict], kind: str,
                        default_dps: dict | None = None):
    """기간별 DPS와 배당수익률(DPS ÷ 기말종가)을 채운다.

    - 네이버금융 값은 해당 기간의 귀속 배당이 직접 보고된 값이므로 '-'이면 0으로 둔다(다른 배당으로 대체하지 않는다).
    - 그 외(StockAnalysis) 기간은 Yahoo Finance 배당락일 기준 합계를 사용한다.
    """
    by_period = dividends_by_period(periods, divs, kind)
    for p in periods:
        end_price = close_on(rows, p["date"])
        if p.get("source") == "네이버금융":
            if p.get("dps") is None:
                p["dps"] = 0.0
        elif p.get("dps") is None:
            p["dps"] = by_period.get(p["key"], 0.0)
        if p.get("dividendYield") is None and p.get("dps") is not None and end_price:
            p["dividendYield"] = r2(p["dps"] / end_price * 100, 2)
        if p.get("source") is None:
            p["source"] = "StockAnalysis"


def build_stock(cfg: dict) -> dict:
    sid = cfg["id"]
    yahoo = cfg["yahoo"]
    mode = cfg["data_mode"]
    print(f"\n=== {sid} ({cfg['name']}) mode={mode} ===")

    rows, divs = yahoo_history_and_dividends(yahoo, period="6y")
    px = price_summary(rows)
    rows3 = slice_years(rows, 3.05)

    fin = {"annual": [], "quarterly": [], "notes": [], "sources": []}

    if mode == "sa":
        sa = fetch_sa(cfg["sa_symbol"])
        fin["annual"] = sa["annual"]
        fin["quarterly"] = sa["quarterly"]
        apply_dps_and_yield(fin["annual"], divs, rows, "annual")
        apply_dps_and_yield(fin["quarterly"], divs, rows, "quarterly")
        fin["notes"].append("재무 수치는 보고통화(" + cfg["financial_currency"] + ") 기준, 주가·밸류에이션은 거래통화(" + cfg["currency"] + ") 기준입니다.")
        if cfg["financial_currency"] != cfg["currency"]:
            fin["notes"].append(f"밸류에이션(PER·PBR)은 StockAnalysis가 거래통화로 환산해 제공하는 값을 사용했습니다.")
        if any(p.get("quarter") in ("H1", "H2") for p in fin["quarterly"]):
            fin["notes"].append("이 종목은 반기 보고(H1/H2) 기준으로 재무를 공시해 분기 탭이 반기 단위로 표시됩니다.")
        if sa.get("quarterly_unreliable"):
            fin["quarterly"] = []
            fin["quarterly_note"] = ("이 종목(홍콩 상장·반기 보고)은 무료 공개 소스의 분기 세부 재무 수치가 신뢰할 만하지 않아 "
                                     "분기 보기를 제공하지 않습니다. 연간 5개년 데이터를 확인해 주세요.")
            fin["notes"].append(fin["quarterly_note"])
        fin["sources"] = ["StockAnalysis (재무·밸류에이션)", "Yahoo Finance (주가·배당)"]

    elif mode == "kr":
        sa = fetch_sa(cfg["sa_symbol"])
        nv_ann = fetch_naver_annual(cfg["naver_code"])
        nv_q = fetch_naver_quarter(cfg["naver_code"])

        sa_ann = {p["label"]: p for p in sa["annual"]}           # 2021..2025
        nv_ann_map = {p["label"]: p for p in nv_ann}             # 2023..2025
        annual = []
        for year in ["2021", "2022", "2023", "2024", "2025"]:
            if year in nv_ann_map:
                annual.append(dict(nv_ann_map[year]))
            elif year in sa_ann:
                p = dict(sa_ann[year])
                p["source"] = "StockAnalysis"
                annual.append(p)
            else:
                annual.append({"date": f"{year}-12-31", "key": year, "label": year,
                               "revenue": None, "opIncome": None, "opMargin": None, "eps": None,
                               "bps": None, "per": None, "pbr": None, "dps": None,
                               "dividendYield": None, "source": None})
        apply_dps_and_yield(annual, divs, rows, "annual")
        # 네이버 제공 DPS(귀속 연도 기준)는 그대로 두되, 없으면 Yahoo 합계 사용
        fin["annual"] = annual

        sa_q = {p["date"]: p for p in sa["quarterly"]}
        nv_q_map = {p["date"]: p for p in nv_q}
        qdates = sorted(set(list(sa_q.keys()) + list(nv_q_map.keys())))
        quarterly = []
        for d in qdates:
            if d in nv_q_map:
                quarterly.append(dict(nv_q_map[d]))
            else:
                p = dict(sa_q[d])
                p["source"] = "StockAnalysis"
                quarterly.append(p)
        apply_dps_and_yield(quarterly, divs, rows, "quarterly")
        fin["quarterly"] = quarterly

        fin["notes"].append("연간 2023~2025·최근 5분기는 네이버금융, 그 이전 기간(2021~2022·2021Q4~2025Q2)은 StockAnalysis 자료입니다.")
        fin["notes"].append("PER·PBR은 각 기간 말 종가와 보고 EPS·BPS 기준이며, 영업이익률은 영업이익÷매출액입니다.")
        fin["notes"].append("배당수익률 = 기간 DPS ÷ 기간 말 종가. 2021~2022년 DPS는 Yahoo Finance 배당락일 기준 합계(참고치)입니다.")
        fin["notes"].append("금융업(보험) 종목은 영업이익 개념이 다르거나 일부 기간 미공시로 '-'로 표시될 수 있습니다.")
        fin["sources"] = ["네이버금융 (2023~2025 연간·최근 5분기)", "StockAnalysis (이전 기간)", "Yahoo Finance (주가·배당)"]

    elif mode == "kr_naver_only":
        nv_ann = fetch_naver_annual(cfg["naver_code"])
        nv_q = fetch_naver_quarter(cfg["naver_code"])
        nv_ann_map = {p["label"]: p for p in nv_ann}

        annual = []
        for year in ["2021", "2022", "2023", "2024", "2025"]:
            if year in nv_ann_map:
                annual.append(dict(nv_ann_map[year]))
            elif year == "2022":
                annual.append(derive_from_yahoo(cfg, rows))
            else:
                annual.append({"date": f"{year}-12-31", "key": year, "label": year,
                               "revenue": None, "opIncome": None, "opMargin": None, "eps": None,
                               "bps": None, "per": None, "pbr": None, "dps": None,
                               "dividendYield": None, "source": None})
        # 2023~2025 네이버 값은 그대로, 2022년은 Yahoo 파생값
        for p in annual:
            if p.get("source") is None and p.get("revenue") is not None:
                p["source"] = "Yahoo Finance (파생)"
        apply_dps_and_yield([p for p in annual if p.get("revenue") is not None], divs, rows, "annual")
        fin["annual"] = annual

        quarterly = [dict(p) for p in nv_q]
        apply_dps_and_yield(quarterly, divs, rows, "quarterly")
        fin["quarterly"] = quarterly

        fin["notes"].append("이 종목은 무료 공개 소스에 2021년 연간과 2025년 2분기 이전 분기 재무가 없어 해당 기간을 '-'로 표시했습니다.")
        fin["notes"].append("2022년 연간은 Yahoo Finance 재무제표(매출·영업이익·EPS·자본총계)와 연말 종가로 계산한 값입니다.")
        fin["sources"] = ["네이버금융 (2023~2025 연간·최근 5분기)", "Yahoo Finance (2022 연간 파생·주가·배당)"]

    else:
        raise ValueError(f"unknown data_mode: {mode}")

    for p in fin["annual"]:
        p.pop("key", None)
    for p in fin["quarterly"]:
        p.pop("key", None)

    ohlcv = {
        "dates": [r["d"] for r in rows3],
        "open": [r2(r["o"], 4) for r in rows3],
        "high": [r2(r["h"], 4) for r in rows3],
        "low": [r2(r["l"], 4) for r in rows3],
        "close": [r2(r["c"], 4) for r in rows3],
        "volume": [r["v"] for r in rows3],
    }

    doc = {
        "id": sid,
        "name": cfg["name"],
        "name_en": cfg.get("name_en"),
        "ticker": cfg["ticker"],
        "market": cfg["market"],
        "exchange": cfg["exchange"],
        "category": cfg["category"],
        "currency": cfg["currency"],
        "financial_currency": cfg["financial_currency"],
        "updated_at": now_kst(),
        "price": {**px, "currency": cfg["currency"], "source": "Yahoo Finance"},
        "chart_range": {"from": ohlcv["dates"][0], "to": ohlcv["dates"][-1]},
        "ohlcv": ohlcv,
        "financials": fin,
    }
    write_json(STOCKS_DIR / f"{sid}.json", doc)

    return {
        "id": sid, "name": cfg["name"], "name_en": cfg.get("name_en"),
        "ticker": cfg["ticker"], "market": cfg["market"], "exchange": cfg["exchange"],
        "category": cfg["category"], "currency": cfg["currency"],
        "financial_currency": cfg["financial_currency"],
        "price": doc["price"],
        "spark": [r2(c, 4) for c in ohlcv["close"][-60:]],
        "has_financials": any(p.get("revenue") is not None for p in fin["annual"]) or len(fin["annual"]) > 0,
        "annual_periods": [p["label"] for p in fin["annual"]],
        "quarterly_periods": len(fin["quarterly"]),
    }


def derive_from_yahoo(cfg: dict, rows: list[dict]) -> dict:
    """2022년(또는 지정 연도) 연간 지표를 Yahoo Finance 재무제표 + 연말 종가로 계산."""
    year = 2022
    tk = yf.Ticker(cfg["yahoo"])
    inc = tk.income_stmt
    bs = tk.balance_sheet
    col = None
    for c in inc.columns:
        if str(c.date())[:4] == str(year):
            col = c
            break
    if col is None:
        return {"date": f"{year}-12-31", "label": str(year), "revenue": None, "opIncome": None,
                "opMargin": None, "eps": None, "bps": None, "per": None, "pbr": None,
                "dps": None, "dividendYield": None, "source": "Yahoo Finance (파생)"}

    def val(df, key, c=col):
        try:
            if key in df.index and c in df.columns:
                v = df.loc[key, c]
                if v is not None and not (isinstance(v, float) and math.isnan(v)):
                    return float(v)
        except Exception:  # noqa: BLE001
            pass
        return None

    rev = val(inc, "Total Revenue") or val(inc, "Operating Revenue")
    op = val(inc, "Operating Income")
    eps = val(inc, "Diluted EPS") or val(inc, "Basic EPS")

    bcol = None
    for c in bs.columns:
        if str(c.date())[:4] == str(year):
            bcol = c
            break
    eq = val(bs, "Stockholders Equity", bcol) if bcol is not None else None
    sh = val(bs, "Ordinary Shares Number", bcol) if bcol is not None else None
    bps = (eq / sh) if (eq and sh) else None
    end_price = close_on(rows, f"{year}-12-31")
    per = (end_price / eps) if (end_price and eps and eps > 0) else None
    pbr = (end_price / bps) if (end_price and bps and bps > 0) else None
    return {
        "date": f"{year}-12-31", "key": str(year), "label": str(year),
        "revenue": r2(rev, 0), "opIncome": r2(op, 0),
        "opMargin": r2(op / rev * 100, 2) if (rev and op is not None) else None,
        "eps": r2(eps, 4), "bps": r2(bps, 4),
        "per": r2(per, 2), "pbr": r2(pbr, 2),
        "dps": None, "dividendYield": None,
        "source": "Yahoo Finance (파생)",
    }


# --------------------------------------------------------------------------- #
# 통화·정책 (환율, 유가, M2, REER)
# --------------------------------------------------------------------------- #
FX_DEFS = [
    ("usdkrw", "KRW=X", "달러/원", "USD/KRW", "원", "USD 1 = ? KRW"),
    ("jpkrw", "JPYKRW=X", "엔/원", "JPY/KRW", "원", "1엔 = ? KRW"),
    ("eurkrw", "EURKRW=X", "유로/원", "EUR/KRW", "원", "EUR 1 = ? KRW"),
    ("cnukrw", "CNYKRW=X", "위안/원", "CNY/KRW", "원", "CNY 1 = ? KRW"),
]
OIL_DEFS = [
    ("wti", "CL=F", "WTI 원유", "WTI Crude", "USD/배럴"),
    ("brent", "BZ=F", "브렌트유", "Brent Crude", "USD/배럴"),
]


def daily_macro_series(yahoo_ticker: str, years: float = 5.0):
    rows = yahoo_download(yahoo_ticker, period="6y")
    all_rows = []
    for idx, row in rows.iterrows():
        dt = idx.date() if hasattr(idx, "date") else idx
        if dt.weekday() >= 5:  # Yahoo 환율 데이터에 끼는 주말(토요일) 봉 제외
            continue
        all_rows.append({"d": dt.isoformat(), "c": float(row["Close"])})
    if not all_rows:
        raise ValueError(f"no weekday rows for {yahoo_ticker}")
    end = date.fromisoformat(all_rows[-1]["d"])
    start = end - timedelta(days=int(365.25 * years))
    series = [r for r in all_rows if r["d"] >= start.isoformat()]
    last, prev = series[-1], (series[-2] if len(series) > 1 else None)
    chg = last["c"] - prev["c"] if prev else None
    pct = chg / prev["c"] * 100 if prev and prev["c"] else None
    return {
        "latest": r2(last["c"], 4), "prev": r2(prev["c"], 4) if prev else None,
        "change": r2(chg, 4), "pct": r2(pct, 2), "date": last["d"],
        "series": [[r["d"], r2(r["c"], 4)] for r in series],
        "source": "Yahoo Finance",
    }


def cross_krw_series(years: float = 5.0):
    """CNY/KRW 교차환율 = USD/KRW ÷ USD/CNY (Yahoo에 CNY/KRW 직접 시세가 최근 1일치만 있어 파생)."""
    krw = daily_macro_series("KRW=X", years=years)
    cny = daily_macro_series("USDCNY=X", years=years)
    cny_map = {d: v for d, v in cny["series"]}
    series = [[d, r2(v / cny_map[d], 4)] for d, v in krw["series"] if cny_map.get(d)]
    last, prev = series[-1], (series[-2] if len(series) > 1 else None)
    chg = last[1] - prev[1] if prev else None
    pct = chg / prev[1] * 100 if prev and prev[1] else None
    return {
        "latest": last[1], "prev": prev[1] if prev else None,
        "change": r2(chg, 4), "pct": r2(pct, 2), "date": last[0],
        "series": series,
        "source": "Yahoo Finance (USD/KRW ÷ USD/CNY 교차환율)",
    }


def fetch_m2_us(years: float = 5.0):
    url = ("https://www.federalreserve.gov/datadownload/Output.aspx?rel=H6"
           "&series=798e2796917702a5f8423426ba7e6b42&lastobs=&from=&to="
           "&filetype=csv&label=include&layout=seriescolumn&type=package")
    txt = http_get(url, timeout=60).text
    lines = txt.splitlines()
    hdr_idx = None
    for i, ln in enumerate(lines):
        if ln.startswith('"Time Period"'):
            hdr_idx = i
            break
    if hdr_idx is None:
        raise RuntimeError("H6 header not found")
    header = next(csv.reader([lines[hdr_idx]]))
    col_idx = header.index("M2.M")  # M2, seasonally adjusted, monthly, billions USD
    obs = []
    for ln in lines[hdr_idx + 1:]:
        if not ln.strip():
            continue
        parts = next(csv.reader([ln]))
        if len(parts) <= col_idx:
            continue
        m = re.match(r"^(\d{4})-(\d{2})$", parts[0].strip())
        if not m:
            continue
        v = parse_num(parts[col_idx])
        if v is None:
            continue
        obs.append((parts[0].strip(), v))
    obs.sort()
    end = obs[-1][0]
    ey, em = int(end[:4]), int(end[5:7])
    start_y = ey - int(years)
    start = f"{start_y:04d}-{em:02d}"
    series = [(d, v) for d, v in obs if d >= start]
    last, prev = series[-1], (series[-2] if len(series) > 1 else None)
    chg = last[1] - prev[1] if prev else None
    pct = chg / prev[1] * 100 if prev and prev[1] else None
    return {
        "name": "미국 M2", "full_name": "미국 M2 통화량 (계절조정, 월간)",
        "unit": "십억 USD", "latest": r2(last[1], 1),
        "prev": r2(prev[1], 1) if prev else None,
        "change": r2(chg, 1), "pct": r2(pct, 2), "date": last[0],
        "series": [[d, r2(v, 1)] for d, v in series],
        "source": "Federal Reserve H.6 (M2, seasonally adjusted)",
    }


def fetch_m2_kr(years: float = 5.0):
    dims = json.dumps({"INDICATOR": ["FMB_XDC"], "REF_AREA": ["KR"], "FREQ": ["M"]})
    url = ("https://api.db.nomics.world/v22/series/IMF/IFS"
           f"?dimensions={requests.utils.quote(dims)}&observations=1&limit=5")
    j = http_get(url, timeout=60).json()
    docs = j.get("series", {}).get("docs", [])
    if not docs:
        raise RuntimeError("IMF IFS FMB_XDC KR not found")
    d = docs[0]
    obs = []
    for p, v in zip(d.get("period", []), d.get("value", [])):
        if v is None or p < "1990":
            continue
        # 백만 KRW → 조원
        obs.append((p, float(v) / 1e6))
    obs.sort()
    end = obs[-1][0]
    start = f"{int(end[:4]) - int(years):04d}-{end[5:7]}"
    series = [(p, v) for p, v in obs if p >= start]
    last, prev = series[-1], (series[-2] if len(series) > 1 else None)
    chg = last[1] - prev[1] if prev else None
    pct = chg / prev[1] * 100 if prev and prev[1] else None
    return {
        "name": "한국 M2", "full_name": "한국 광의통화 M2 (평잔, 월간)",
        "unit": "조원", "latest": r2(last[1], 1),
        "prev": r2(prev[1], 1) if prev else None,
        "change": r2(chg, 2), "pct": r2(pct, 2), "date": last[0],
        "series": [[p, r2(v, 2)] for p, v in series],
        "source": "IMF IFS Broad Money (FMB_XDC) · 한국은행 원자료, DBnomics 경유",
        "note": "IMF IFS가 제공하는 최신 월 자료 기준입니다(한국은행 발표 시차로 최근 몇 달은 비어 있을 수 있음).",
    }


def fetch_reer(years: float = 5.0):
    url = "https://data.bis.org/static/bulk/WS_EER_csv_col.zip"
    content = http_get(url, timeout=180).content
    zf = zipfile.ZipFile(io.BytesIO(content))
    name = [n for n in zf.namelist() if n.endswith(".csv")][0]
    text = io.TextIOWrapper(zf.open(name), encoding="utf-8-sig")
    reader = csv.DictReader(text)
    rows = [r for r in reader]
    if not rows:
        raise RuntimeError("BIS EER csv empty")
    months = [c for c in rows[0].keys() if c and len(c) == 7 and c[4] == "-"]
    months.sort()
    areas = [("kr", "KR", "한국"), ("us", "US", "미국"), ("jp", "JP", "일본"),
             ("cn", "CN", "중국"), ("ea", "XM", "유로지역")]
    out = {}
    for key, code, name_ko in areas:
        row = None
        for r in rows:
            if (r.get("FREQ") == "M" and r.get("EER_TYPE") == "R"
                    and r.get("EER_BASKET") == "B" and r.get("REF_AREA") == code):
                row = r
                break
        if row is None:
            continue
        obs = [(m, parse_num(row.get(m))) for m in months]
        obs = [(m, v) for m, v in obs if v is not None]
        if not obs:
            continue
        end = obs[-1][0]
        start = f"{int(end[:4]) - int(years):04d}-{end[5:7]}"
        series = [(m, v) for m, v in obs if m >= start]
        last, prev = series[-1], (series[-2] if len(series) > 1 else None)
        chg = last[1] - prev[1] if prev else None
        pct = chg / prev[1] * 100 if prev and prev[1] else None
        out[key] = {"name": name_ko, "latest": r2(last[1], 2),
                    "prev": r2(prev[1], 2) if prev else None,
                    "change": r2(chg, 2), "pct": r2(pct, 2), "date": last[0],
                    "series": [[m, r2(v, 2)] for m, v in series]}
    return out


def build_macro(old: dict | None):
    old = old or {}
    macro = {
        "updated_at": now_kst(),
        "fx": {}, "oil": {},
        "m2": {}, "reer": {"series": {}},
    }
    # 환율
    for key, yt, name_ko, pair, unit, desc in FX_DEFS:
        try:
            try:
                s = daily_macro_series(yt)
            except Exception:
                if key != "cnukrw":
                    raise
                s = cross_krw_series()
            if len(s["series"]) < 200 and key == "cnukrw":
                s = cross_krw_series()
            macro["fx"][key] = {"name": name_ko, "pair": pair, "unit": unit, "desc": desc, **s}
            print(f"[fx] {key}: {s['latest']} ({s['date']}) n={len(s['series'])}")
        except Exception as exc:  # noqa: BLE001
            print(f"[WARN] fx {key} failed: {exc}")
            if key in old.get("fx", {}):
                macro["fx"][key] = old["fx"][key]
    # 유가
    for key, yt, name_ko, name_en, unit in OIL_DEFS:
        try:
            s = daily_macro_series(yt)
            macro["oil"][key] = {"name": name_ko, "name_en": name_en, "unit": unit, **s}
            print(f"[oil] {key}: {s['latest']} ({s['date']})")
        except Exception as exc:  # noqa: BLE001
            print(f"[WARN] oil {key} failed: {exc}")
            if key in old.get("oil", {}):
                macro["oil"][key] = old["oil"][key]
    # M2
    for key, fn in [("us", fetch_m2_us), ("kr", fetch_m2_kr)]:
        try:
            macro["m2"][key] = fn()
            print(f"[m2] {key}: {macro['m2'][key]['latest']} {macro['m2'][key]['unit']} ({macro['m2'][key]['date']})")
        except Exception as exc:  # noqa: BLE001
            print(f"[WARN] m2 {key} failed: {exc}")
            if key in old.get("m2", {}):
                macro["m2"][key] = old["m2"][key]
    # REER
    try:
        reer = fetch_reer()
        macro["reer"] = {
            "name": "BIS 실질실효환율 (Real, Broad)",
            "full_name": "BIS 실질실효환율 지수 (Broad basket, 2020=100)",
            "unit": "지수 (2020=100)",
            "source": "BIS Effective exchange rate dataset (WS_EER)",
            "series": reer,
        }
        print("[reer]", {k: (v["latest"], v["date"]) for k, v in reer.items()})
    except Exception as exc:  # noqa: BLE001
        print(f"[WARN] reer failed: {exc}")
        if old.get("reer"):
            macro["reer"] = old["reer"]

    return macro


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
def main():
    t0 = time.time()
    cfg_path = DATA / "tickers.json"
    cfg = read_json(cfg_path)
    if not cfg:
        print("data/tickers.json not found", file=sys.stderr)
        sys.exit(1)

    summaries = []
    for t in cfg["tickers"]:
        try:
            s = build_stock(t)
            summaries.append(s)
        except Exception as exc:  # noqa: BLE001
            print(f"[ERROR] {t['id']} 실패: {exc!r}")
            # 기존 요약 유지 시도
            prev = read_json(STOCKS_DIR / f"{t['id']}.json")
            if prev:
                summaries.append({
                    "id": t["id"], "name": t["name"], "name_en": t.get("name_en"),
                    "ticker": t["ticker"], "market": t["market"], "exchange": t["exchange"],
                    "category": t["category"], "currency": t["currency"],
                    "financial_currency": t["financial_currency"],
                    "price": prev.get("price", {}),
                    "spark": prev.get("ohlcv", {}).get("close", [])[-60:],
                    "has_financials": True, "stale": True,
                })

    stocks_doc = {
        "updated_at": now_kst(),
        "categories": cfg["categories"],
        "stocks": summaries,
    }
    write_json(DATA / "stocks.json", stocks_doc)

    old_macro = read_json(DATA / "macro.json")
    macro = build_macro(old_macro)
    write_json(DATA / "macro.json", macro)

    print(f"\nDone in {time.time() - t0:.1f}s. stocks={len(summaries)}")


if __name__ == "__main__":
    main()
