# SEO pilot (t39277): three existing pages, qualified enquiries

Started 16 Dec 2026 from t38574's briefing. No spend, no new tracking, no new pages.

## The three pages (checked against Search Console, property sc-domain:automancer.uk, 3 Jul–13 Dec 2026)
1. `/services/` — the page that should answer "AI consultant for small business". It had 133 impressions at average position 8 and 0 clicks, while the case study took the commercial searches.
2. `/work/debiaser-ai-product/` — 201 impressions, 1 click. UK queries: "best small business ai consultant uk" (34 impressions, pos 8.4), "ai consultant for small business" (32, pos 25.8), "small business ai consultant" (10), "how much does ai consultancy cost uk" (8, pos 2.0). Searchers wanted a consultant, not a case study.
3. `/` — 458 impressions, 11 clicks, mostly brand ("automancer"). Only its search description changed.

Baseline (all countries): 15 clicks, 1,395 impressions. UK only: 11 clicks, 508 impressions. Monthly clicks/impressions Jul–Dec: 1/92, 2/143, 4/263, 3/163, 1/467, 4/277. UK query rows are partial (Search Console withholds rare queries).

## Change log (16 Dec 2026)
- `/services/`: title "AI consultant for UK small businesses: prices"; description leads with "Hire an AI consultant for your small business"; intro says "We are an AI consultancy for UK small businesses"; price note links the Debiaser case study ("AI product we built").
- `/work/debiaser-ai-product/`: SEO title/description say "Case study"; new section "Looking for an AI consultant for your own business?" linking to `/services/`. Case study kept; its CTA already opens the contact form on the Audit.
- `/`: meta description now names "AI consultant and automation partner". Visible page unchanged (compare: same at 390 and 1280).
- Dropped: an extra FAQ ("Can you act as our AI consultant?"), because it pushed /services/ over its page-weight budget.
- Contact path: every offer button and the case study CTA open `/contact/#service=…` with the offer picked (unchanged, tested by the journey).

## Qualified enquiry (definition)
A form or email enquiry from a UK business of 1–50 people that names a problem we sell against (an Audit, Sprint, Build or Ops need), judged by Waseem reading it. Spam, vendors, job seekers and students do not count. Attribution is by first-party evidence only: the form's `service` field, and what the sender says they searched. There is no analytics by design, so visits are not measured and "found us through search" is unknown unless the sender says so. Report unknown as unknown.

## Weekly review (Mondays)
Search Console, UK only, excluding brand queries (anything containing "automancer", "automancy", "autoconverse"): impressions, average position and CTR for `/services/`, `/work/debiaser-ai-product/` and `/`; clicks per page; plus a count of enquiries received and how many were qualified, with how many say how they found us. Compare with the same week's baseline above and the previous week.

## Decisions
- Week 8 (about 10 Feb 2027, counted from the production release date): iterate if non-brand UK impressions on `/services/` are up and position is better than 8 but clicks are flat (rewrite snippet); stop and revert titles if clicks or positions fall.
- Week 12 (about 10 Mar 2027): success means at least one qualified enquiry that is plausibly search-sourced, or non-brand UK clicks on `/services/` rising across three consecutive weeks. Impressions alone never count. Otherwise stop, record why, and do not buy tools.

## Launch, measurement gaps and ownership
- Live: 16 Dec 2026 about 19:05 UTC (deploy run 49879518920, merge of PR #416; PR #415 shipped the copy). Week 8 = 10 Feb 2027, week 12 = 10 Mar 2027.
- Verified live: `/services/` title and description, a link from the case study to `/services/`, canonical unchanged, `/contact/` 200.
- Gaps: no analytics by design, so visits are unknown; Search Console withholds rare queries (about 40% of impressions have no query row); a search-sourced enquiry is known only if the sender says so; the contact form's submissions are read by Waseem, not by the lane.
- Owner: the Tracker tasks named on t39277 (weekly review, week-8 decision, week-12 decision). Each weekly run files the next one (time blocker, following Monday 07:00 UTC) until week 12.

## How to run a weekly review (read-only, Executor `google-search-console`, property `sc-domain:automancer.uk`)
`webmasters.searchanalyticsQuery` with `country EQUALS gbr` (operator values are upper case), dimensions `["QUERY","PAGE"]`, last 7 days ending 3 days ago (data lag), then `["PAGE"]`. Drop rows whose query contains automancer, automancy or autoconverse. Report per page: non-brand UK impressions, clicks, CTR, average position, against the baseline above and the previous week. Then ask Waseem's enquiry record (Tracker: search the last 7 days for website enquiries) for the count of enquiries and how many were qualified. Post the result as a comment on the weekly task. Never claim success on impressions alone.
