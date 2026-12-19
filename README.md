# 📊 주식·환율 대시보드

관심 주식과 환율·유가·통화량(M2)·실질실효환율(REER)을 한 화면에서 보는 개인용 정적 대시보드입니다.
GitHub Pages로 배포되며, GitHub Actions가 매일 데이터를 갱신합니다.

- **사이트**: https://mydong135-hub.github.io/stock-dashboard/
- **저장소**: https://github.com/mydong135-hub/stock-dashboard

## 주요 기능

### 관심주식
- 국내주식 카테고리: `배당` `금융` `일상` `반도체` `제약` `기타`
- 해외주식 카테고리: `배당` `컨텐츠` `금융` `일상` `중국` `일본`
- 기본 등록 종목(7개)
  - 국내 `일상`: 젝시믹스(`337930.KS`), 참좋은여행(`094850.KQ`)
  - 국내 `금융`: 한화생명(`088350.KS`), 코리안리(`003690.KS`)
  - 해외 `배당`: BTI(`BTI`)
  - 해외 `중국`: RLX(`RLX`), 스무어 인터내셔널(`06969.HK`)
- **종목 추가/삭제**: 카테고리별 `＋ 추가` 버튼 또는 상단 `＋ 종목 추가` — 직접 추가한 종목은 브라우저 `localStorage`에 저장
- **수동 새로고침**: 상단 `↻ 새로고침` 버튼 — 캐시를 무시하고 최신 `data/*.json`을 다시 불러와 현재 화면(목록·상세 차트·재무표·통화/정책)을 갱신
- **백업/복원**: 사용자 추가 종목을 JSON으로 내보내기/가져오기, 초기화
- **종목 상세**
  - 최신 주가 · 전일 대비 등락 · 통화 · 최근 거래일
  - **3년 일봉 캔들 차트** + 거래량 (TradingView Lightweight Charts)
  - **5개년 재무지표**: 매출액, 영업이익, 영업이익률, PER, PBR, EPS, BPS, DPS, 배당수익률 — **연간 / 분기 토글**(표 + 추이 차트)

### 통화·정책
- **환율**: 달러/원(USD/KRW), 엔/원(JPY/KRW, 1엔 기준), 유로/원(EUR/KRW), 위안/원(CNY/KRW) — 최신 + 5년 일별 차트
- **유가**: WTI 원유, 브렌트유 — 최신 + 5년 일별 차트
- **M2 (통화량)**: 미국 M2(연준 H.6, 계절조정), 한국 M2(IMF IFS Broad Money, 한국은행 원자료) — 최근 5년 월별
- **REER (실질실효환율)**: BIS 실질실효환율(Broad, 2020=100) — 한국·미국·일본·중국·유로지역 최근 5년 월별

## 데이터 소스

| 데이터 | 소스 | 비고 |
| --- | --- | --- |
| 주가·3년 일봉 OHLCV·현재가 | Yahoo Finance (`yfinance`) | 일별, 비수정 종가 기준 OHLC |
| 환율·유가 5년 일별 | Yahoo Finance (`KRW=X`, `JPYKRW=X`, `EURKRW=X`, `USDCNY=X`, `CL=F`, `BZ=F`) | 위안/원은 `USD/KRW ÷ USD/CNY` 교차환율 |
| 5개년 연간·20분기 재무·밸류에이션 | [StockAnalysis](https://stockanalysis.com) | 337930·088350·003690·BTI·RLX·6969.HK |
| 한국 종목 최신 연간(2023~2025)·최근 5분기 | 네이버금융 모바일 API (`m.stock.naver.com`) | 참좋은여행(094850)은 이 소스 + Yahoo Finance 2022년 파생값만 제공 |
| 미국 M2 (월간, 계절조정, 십억 USD) | Federal Reserve H.6 릴리스 CSV | `M2.M` 열 |
| 한국 M2 (월간, 조원) | IMF IFS `FMB_XDC` (DBnomics API 경유) | IFS 제공 최신 월 기준(발표 시차 있음) |
| REER (월간, Real Broad, 2020=100) | BIS Effective exchange rate dataset (`WS_EER`) | 한국·미국·일본·중국·유로지역 |

### 알려진 한계
- **참좋은여행(094850.KQ)**: 무료 공개 소스에 2021년 연간과 2025년 2분기 이전 분기 재무가 없어 `-`로 표시합니다. 2022년 연간은 Yahoo Finance 재무제표로 계산한 파생값입니다.
- **스무어 인터내셔널(06969.HK)**: 홍콩 상장(반기 보고) 종목으로 무료 공개 소스의 분기 세부 수치가 신뢰할 만하지 않아 **분기 보기를 제공하지 않고 연간 5개년만 표시**합니다.
- **BTI**: 반기(H1/H2) 보고 기준이라 분기 탭이 반기 단위로 표시됩니다. 재무 수치는 보고통화(GBP), 주가·밸류에이션은 거래통화(USD) 기준입니다.
- **한국 M2**: IMF IFS가 제공하는 최신 월 자료 기준이라 한국은행 발표보다 몇 달 지연될 수 있습니다.
- **사용자 추가 종목(브라우저에서 직접 추가)**: 정적 GitHub Pages에서는 브라우저가 임의 종목의 시세·재무를 직접 수집할 수 없어, 상세 화면에서 **TradingView 무료 위젯 차트**만 바로 표시하고 현재가·3년 일봉·5개년 재무는 `data/tickers.json`에 등록 후 데이터 수집을 실행해야 채워집니다.

## 데이터 갱신

- GitHub Actions 워크플로 `.github/workflows/update-data.yml`
  - 정기 실행: 매일 07:00 KST (`cron: "0 22 * * *"`, UTC 22:00)
  - 수동 실행: Actions → **Update data** → **Run workflow**
- 로컬 실행:

```bash
pip install -r scripts/requirements.txt
python scripts/fetch_data.py
```

## 새 종목 등록 (현재가·차트·재무까지 표시)

`data/tickers.json`의 `tickers` 배열에 항목을 추가합니다.

```json
{
  "id": "005930.KS",
  "name": "삼성전자",
  "name_en": "Samsung Electronics",
  "ticker": "005930.KS",
  "yahoo": "005930.KS",
  "market": "domestic",
  "exchange": "KOSPI",
  "currency": "KRW",
  "financial_currency": "KRW",
  "category": "반도체",
  "naver_code": "005930",
  "sa_symbol": "quote/krx/005930",
  "data_mode": "kr"
}
```

- `data_mode: "kr"` — 네이버금융(최신) + StockAnalysis(이전 기간) 조합
- `data_mode: "sa"` — StockAnalysis만 사용 (해외 종목)
- 커밋 후 **Update data** 워크플로를 실행하면 `data/stocks/<id>.json`과 `data/stocks.json`이 갱신됩니다.

## 파일 구조

```
index.html                     대시보드 화면
style.css                      스타일
app.js                         프론트엔드 로직 (차트·표·로컬스토리지·백업)
vendor/lightweight-charts.standalone.production.js   TradingView Lightweight Charts v4.2.3
data/tickers.json              수집 대상 종목 설정
data/stocks.json               종목 요약(현재가·등락·스파크라인)
data/stocks/<id>.json          3년 일봉 OHLCV + 연간 5개년·분기 재무지표
data/macro.json                환율·유가·M2·REER
scripts/fetch_data.py          데이터 수집 스크립트
scripts/requirements.txt       파이썬 의존성
.github/workflows/update-data.yml   매일 자동 갱신 워크플로
```
