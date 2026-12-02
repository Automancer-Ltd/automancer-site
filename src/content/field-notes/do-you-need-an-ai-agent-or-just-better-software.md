---
title: "Do you need an AI agent, or just better software?"
description: "Automation follows fixed rules. An agent judges where the input varies. Two real builds show which is which, and a two-question test you can use."
date: 2026-12-02
sector: "General"
tags: ["ai-agents", "rules-engines", "scoping", "small-business", "automation"]
draft: false
author: "Waseem Ilyas"
---

Most of the work people bring us does not need an AI agent. It needs a rule, written down once, and software that follows it every time.

An agent is the right tool when the input changes shape and somebody still has to judge it. Reaching for one when a rule would do costs more, and it adds a kind of wrong answer a rule cannot make.

Here is the difference, from two pieces of work we have actually shipped, and a test you can run on your own problem before you buy either.

## What is the difference between an AI agent and ordinary automation?

Ordinary automation follows a fixed rule. The same input produces the same result, and you can point at the rule when someone asks why.

An AI agent reads something whose shape varies, makes a judgement, and drafts an answer. You use one when no fixed rule covers the input, and you keep a person on anything that leaves the building.

If you can write the rule on a whiteboard, you do not have an agent problem. You have a software problem, which is the cheaper and more reliable of the two.

## When is a rules engine the whole job?

A UK plastics manufacturer and trade supplier was taking orders by phone and email. The price a customer paid lived in someone's head. It worked until that person was off, or a quote went out wrong and ate the margin.

What they needed was not a model that guesses a price. It was a rule. Each trade account has its own prices. Products are sold in feet, metres, square feet, square metres or each. Bulk quantities change the rate. Ireland is a different case from the rest.

That is a pricing engine. Same customer, same product, same quantity, same answer, every time. [Phase 1 of the trade portal is signed off](/work/manufacturer-trade-portal/#source-manufacturer-portal-phase-status): account-specific pricing, the catalogue, ordering, production records, dispatch and an invoice draft, in one workflow. The demo was loaded from their own price list, about [74 customers, 888 products and 1,263 price rules](/work/manufacturer-trade-portal/#source-manufacturer-portal-demo-seed-data). Deeper accounting and full invoicing sit in Phase 2, on purpose.

Nobody in that build is asked to "understand" an order. The rule computes it. Calling that an AI agent would have been a more expensive way to get a less predictable price. The [trade portal case study](/work/manufacturer-trade-portal/) has the rest.

## When does the work actually need an agent?

A diversity & inclusion consultancy reviews workplace documents for bias: job descriptions, policies, performance frameworks. A consultant used to do it at [£100–200 an hour](/work/debiaser-ai-product/#source-debiaser-hourly-rate-range), roughly [£300–400 for one engagement](/work/debiaser-ai-product/#source-debiaser-per-engagement-cost), over a real chunk of a day.

There is no whiteboard rule for that. Two job descriptions can hide the same problem in completely different sentences. Someone, or something, has to read the words and judge them.

The product does. A customer uploads the documents and sees a transparent price before a single AI call runs. Back comes a redline-style report, findings marked by severity with the evidence quoted, plus a revised file in the original format. It has been [live in production since 12 June 2026](/work/debiaser-ai-product/#source-debiaser-live-since), and a review now costs the customer [£10–80](/work/debiaser-ai-product/#source-debiaser-self-service-cost) and finishes in minutes.

The judgement is the part that needed an agent. Everything around it is ordinary product work: a price shown first, a report you can check, payments, and uploads that delete themselves after seven days. The [case study](/work/debiaser-ai-product/) is anonymised the same way, as a diversity & inclusion consultancy.

## How do I tell which one I have?

Ask two questions.

1. **Can you write the rule?** If a competent person with a whiteboard could state it so that two colleagues would reach the same answer, build the rule. A pricing matrix, an approval route, a "when this happens, do that". An agent here is a liability: it will sometimes be interestingly wrong, and you will not be able to say why.
2. **Does the input vary too much for a rule, and can you show the working afterwards?** Then an agent can earn its place, provided the output quotes its evidence and a person can overrule it. If you cannot show the working, you do not have a product yet. You have a demo.

A third, cheaper check: if the painful part is re-keying the same fields between two systems, that is neither. It is plumbing, and it should be priced like plumbing.

## What would I do with a real problem?

Write the whiteboard rule first. If it survives an argument with the person who does the job, you want software, not an agent. If the rule collapses because every case is worded differently, then look at an agent, and insist on quoted evidence and a human who can say no.

If you want that sorted out before anyone builds the wrong thing, an [Audit from £450](/services/) maps how the work actually runs and hands you a costed plan. The fee comes straight off the price of any Sprint or Build you go on to do with us. Waseem reads every enquiry himself, and we promise a meeting within one week of first contact. The offers, and the difference between a Sprint and a Build, are on the [services page](/services/).
