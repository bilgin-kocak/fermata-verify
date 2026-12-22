# M1 candidates for the shortlist

Generated 2026-12-22T06:48:05.077Z from the Circle Discovery API, `network=eip155:5042`.
Searches: `category=FINANCIAL_ANALYSIS` (322), `query=sec` (81), `query=filing` (49), `query=10-k` (0), `query=edgar` (1), `query=earnings` (4), `query=fundamentals` (1), `query=cpi` (2), `query=inflation` (5), `query=treasury` (3), `query=fred` (46), `query=macro` (96), `query=answer` (31), `query=search` (1437).

1802 unique listings were found; 45 are listed here as relevant. Every listing,
relevant or not, is in `candidates.csv`.

Class and families are **keyword suggestions**, not decisions. "Probe" is one unpaid request:
`confirmed` means the endpoint answered 402 with an Arc USDC option at the listed price. Prices
above the per-call cap of $0.1 are marked ⚠.

## Answer endpoints (20)

Take a natural-language question, so each could cover every family.

| id | provider | endpoint | price $ | rail | probe | families | description |
|----|----------|----------|---------|------|-------|----------|-------------|
| c-f5855c0d | AIsa API | `POST` https://api.aisa.one/apis/v2/exa/answer | 0.1 | gateway | confirmed | all | Get a direct, cited answer to a question. |
| c-9ed93e2e | anchor-x402 | `POST` https://api.anchor-x402.com/v1/oracle | 0.05 | vanilla | confirmed | all | Answer a yes-or-no question with an LLM, signed and anchored onchain |
| c-22b963fa | BlockRun.AI | `POST` https://nano.blockrun.ai/api/v1/chat/completions | 0.003 | gateway | price differs: 402 asks 0.015772 | all | Chat completions with 33+ AI models including GPT-5.5, Claude Opus 4.6, and more. Supports OpenAI-compatible f |
| c-0a40a7a5 | Orthogonal | `POST` https://np.orthogonal.com/airscale/v1/airsearch | 0.002044 | gateway | confirmed | all | Researches a public question and returns a sourced answer with optional requested output fields |
| c-1941c967 | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/bing.copilot | 0.00702 | gateway | confirmed | all | Ask Microsoft Copilot (the AI answer in Bing) a question and get its web-grounded answer with the sources it c |
| c-9e852751 | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/chatgpt.search | 0.005232 | gateway | confirmed | all | Ask ChatGPT a web-grounded question and receive an answer with source citations |
| c-a305727a | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/gemini.search | 0.005232 | gateway | confirmed | all | Ask Gemini a web-grounded question and receive an answer with source citations |
| c-81db4c30 | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/google.ai_mode | 0.00218 | gateway | confirmed | all | Ask Google AI Mode a prompt and receive the cited answer it generates |
| c-3ccc9839 | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/google.ai_overview | 0.005232 | gateway | confirmed | all | Ask Google Search a prompt and receive the AI Overview it generated for that scrape, with every source Google  |
| c-cfbb8f68 | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/google.ai_overview_preview | 0.000763 | gateway | confirmed | all | Ask Google Search a prompt and receive the AI Overview as a searcher first sees it, before selecting Show more |
| c-f7fd7f97 | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/perplexity.search | 0.010856 | gateway | confirmed | all | Ask Perplexity a web-grounded question and receive an answer with source citations |
| c-fc02ef81 | Orthogonal | `POST` https://np.orthogonal.com/extruct-ai/v1/deep_research_tasks | 0.9 ⚠ | gateway | confirmed | all | Create an async Extruct AI Deep Research task that produces a cited report on a company, person, or team |
| c-454fa8b4 | Orthogonal | `GET` https://np.orthogonal.com/joinmassive/ai | 0.0625 | gateway | confirmed | all | Retrieve an LLM completion |
| c-d2fc6bef | Orthogonal | `POST` https://np.orthogonal.com/linkup/research | 1.5 ⚠ | gateway | confirmed | all | Creates an asynchronous research task that performs comprehensive multi-step web research |
| c-a663407d | Orthogonal | `POST` https://np.orthogonal.com/litescrape/api/copilot/chat/completions | 0.000164 | gateway | confirmed | all | Text completions through Microsoft Copilot |
| c-e4ec9c7e | Orthogonal | `GET` https://np.orthogonal.com/litescrape/api/google/gemini | 0.000164 | gateway | confirmed | all | Get a completed text reply from Gemini |
| c-48f4a461 | Orthogonal | `POST` https://np.orthogonal.com/olostep/v1/answers | 0.05 | gateway | confirmed | all | The AI will perform actions like searching and browsing web pages to find the answer to the provided task |
| c-e936edb6 | Orthogonal | `POST` https://np.orthogonal.com/tavily/research | 0.5 ⚠ | gateway | confirmed | all | Tavily Research performs comprehensive research on a given topic by conducting multiple searches, analyzing so |
| c-e1c15700 | Orthogonal | `POST` https://np.orthogonal.com/tinyfish-agent/v1/automation/run-research | 0.0 | gateway | confirmed | all | Execute a source-backed research report with SSE streaming |
| c-d5e915c5 | SqueezeOS | `GET` https://squeezeos.scriptmasterlabs.com/v1/odds | 0.001 | vanilla | confirmed | all | Answer a prediction-market odds question |

## Data endpoints (25)

Structured endpoints that a data adapter would map a question onto.

| id | provider | endpoint | price $ | rail | probe | families | description |
|----|----------|----------|---------|------|-------|----------|-------------|
| c-4b93ef59 | LoneStarOracle | `GET` https://brief.lonestaroracle.xyz/brief/macro | 0.05 | vanilla | confirmed | cpi_12m, treasury_10y, fed_funds | US macro brief with Fed, yield curve, inflation, jobs, and credit spreads |
| c-6cdbb4f6 | LoneStarOracle | `GET` https://equity.lonestaroracle.xyz/equity | 0.05 | vanilla | confirmed | tenk_revenue, tenk_net_income | US equity fundamentals, valuation and buy/sell signal |
| c-76096cc4 | LoneStarOracle | `GET` https://macro.lonestaroracle.xyz/macro | 0.05 | vanilla | confirmed | cpi_12m | US macro dashboard (rates, inflation, growth, regime signal) |
| c-354aff6e | LoneStarOracle | `GET` https://rates.lonestaroracle.xyz/rates | 0.05 | vanilla | confirmed | treasury_10y, fed_funds | Interest rate environment (Fed, Treasury curve, real rates) |
| c-cce56e91 | Orthogonal | `POST` https://np.orthogonal.com/anyapi/v1/run/sec.filings | 0.014388 | gateway | confirmed | tenk_filing | List a public company's SEC EDGAR filings - form type, filing date, accession number, and document links - by  |
| c-61a74007 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/filings | 0.025 | gateway | confirmed | tenk_filing | Get SEC filings for a company |
| c-e9d891a1 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/filings/items | 0.025 | gateway | confirmed | tenk_filing | Get the raw text Items from an SEC filing |
| c-e9f4606a | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/financials | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Get all financial statements for a ticker |
| c-21d289d3 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/financials/as-reported | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Get the as-filed hierarchies for income statement, balance sheet, and cash flow statement in a single API call |
| c-80140fc1 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/financials/income-statements | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Get income statements for a ticker |
| c-7f348a66 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/financials/income-statements/as-reported | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Get the as-filed income statement hierarchy |
| c-a0e62b41 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/financials/income-statements/segments | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Get income statement segment breakdowns (revenue, operating income, depreciation) by product and business segm |
| c-241f899d | Orthogonal | `POST` https://np.orthogonal.com/financial-datasets/financials/search/line-items | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Search for specific financial metrics across income statements, balance sheets, and cash flow statements for a |
| c-bc17f47b | Orthogonal | `POST` https://np.orthogonal.com/financial-datasets/financials/search/screener | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Search for stocks by filtering across financial metrics from income statements, balance sheets, and cash flow  |
| c-c377d3be | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/financials/segments | 0.025 | gateway | confirmed | tenk_revenue, tenk_net_income | Get segment breakdowns from all three financial statement types (income statement, balance sheet, cash flow) i |
| c-8ed1ecc8 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/macro/inflation | 0.025 | gateway | confirmed | cpi_12m | Monthly US Consumer Price Index history for one series, newest first, with month-over-month and year-over-year |
| c-e400131b | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/macro/inflation/series | 0.01 | gateway | confirmed | cpi_12m | The CPI series ids and what they are, with each series first available month |
| c-726dc83b | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/macro/inflation/snapshot | 0.025 | gateway | confirmed | cpi_12m | The most recent month of every CPI series (twelve rows), or of one series when series is given, each with the  |
| c-f07da905 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/macro/interest-rates | 0.025 | gateway | confirmed | fed_funds | Historical interest rates for all major central banks in the world |
| c-0cf435ae | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/macro/interest-rates/snapshot | 0.025 | gateway | confirmed | fed_funds | Get the current interest rates from all major central banks in the world |
| c-855c3bfc | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/macro/yield-curve | 0.025 | gateway | confirmed | treasury_10y | The daily US Treasury par yield curve since 1990, one object per business day with one key per tenor (1-month  |
| c-624f3104 | Orthogonal | `GET` https://np.orthogonal.com/financial-datasets/macro/yield-curve/snapshot | 0.025 | gateway | confirmed | treasury_10y | The most recent business day US Treasury par yield curve as one object with one key per tenor |
| c-03cdf0a3 | SqueezeOS | `GET` https://squeezeos.scriptmasterlabs.com/api/fred/series/{series_id} | 0.001 | vanilla | confirmed | cpi_12m, mortgage_30y, treasury_10y, fed_funds | Get the latest value of a FRED economic series |
| c-32987e68 | SqueezeOS | `GET` https://squeezeos.scriptmasterlabs.com/api/ipo/price-range-history | 0.001 | vanilla | confirmed | tenk_filing | Get IPO price-range changes from SEC S-1 filings |
| c-928d3718 | SqueezeOS | `GET` https://squeezeos.scriptmasterlabs.com/api/oracle/latest/{feed} | 0.001 | vanilla | confirmed | tenk_filing | Get the latest SEC 8-K, S-1, FDA or USPTO filing events |
