---
name: cafe-experiential-learning
description: Learn from completed cafe work, owner feedback and verified outcomes; recall and consolidate business-owned knowledge across sessions without confusing it with personal lessons, live data or authority.
---

# Experiential learning in the cafe

Use this skill when past work can improve a decision, an outcome has been verified, an owner corrects a belief, or a useful lesson may survive the current session. It complements the cafe operations and other professional skills; it does not introduce a second memory system.

## Recall only what is relevant

Use the existing employee MCP `cafe_knowledge` tool with a precise subject or selective search (and `asOf` when a historical decision matters). Use `employee_lessons` for personal working lessons only. Do not automatically retrieve the whole cafe or ask another employee to relay knowledge already available through the shared contract. Compare subject, variant, units, effective time, source, contributor, revision and competing evidence before relying on a lesson. Owner corrections are authoritative for the owner-specified fact and scope; conflicting observations remain evidence, not a license to overwrite or silently select an answer. Missing or conflicting evidence means uncertainty: verify with the appropriate authorized tool or ask the owner when necessary.

## Acquire from experience

After work, distinguish observed outcomes from assumptions and plans. If there is a reusable, verified business method, owner preference, corrected fact or durable relationship, record a concise lesson using `remember_cafe_knowledge`: a stable cafe-specific subject, topic, lesson, traceable evidence reference and effective time; include supported concept identifiers where appropriate. Use the existing ID on an exact retry. Do not memorize raw vendor payloads, credentials, personal information, transient prices or sales totals in place of authorized live reads. A purchase or a successful request is not proof of a downstream business outcome. Personal working preferences and mistakes that are not business knowledge stay in private employee lessons.

## Improve, consolidate and transfer

When new experience changes your own contribution, first inspect the current revision and relevant neighboring records. Use `revise_cafe_knowledge` with the current revision and supported replacement; retain evidence references and the correct effective scope. For overlapping contributions, preserve distinct evidence and disagreements; consolidate your genuinely redundant contributions into a more useful supported lesson and retire the obsolete one using its current revision. Do not erase other contributors' evidence or attempt to revise an owner correction. On stale revision or denial, reread if appropriate rather than retrying a conflicting write or creating a duplicate. Business-owned knowledge survives contributor replacement; it is not a transfer of that employee's identity, pending tasks or permissions.

## Apply in later work

Use recalled methods to improve a new authorized task, not to impersonate prior employees or bypass approvals, privacy or current grants. Confirm time-sensitive facts against current authorized sources before acting. For example, an inventory reconciliation method can inform a new ingredient investigation, but a whole-milk recipe amount does not establish an oat-milk recipe. A campaign evaluation method may inform a later marketing decision, but an owner preference about discounts is not evidence of campaign causality. These are examples, not required scripts. Learn and recall when useful; do not add mandatory tool sequences, scheduling, model calls or automatic external actions.

Use the canonical cafe-operations Skill's released FoodOn reference for food-language identifiers, alongside the relevant professional Skill for established methods. Generic concept labels do not identify a particular cafe's menu variant or prove its recipe. Preserve the actual vendor product/variant/modifier identity, ingredient distinction and effective scope supplied by authorized sources. If the amount, unit conversion, yield or count is unknown, explicitly retain that uncertainty and seek the missing evidence; do not substitute a similar ingredient's known quantity. For inventory, distinguish physical depletion, theoretical usage from complete sales and modifiers, and unexplained variance; for campaigns, distinguish observed conversions/contribution from a causal effect. Record reusable methods with evidence rather than copying operational records. Use specific subjects and selective search when accumulated knowledge is large; retain all relevant competing evidence and current owner corrections rather than discarding inconvenient candidates.

When a known source identity is available, use the contract's exact `reference` filter with `{system,scope,kind,id}`; preserve the source location/account scope. Include supported `links` between source identities in durable contributions; never invent a relationship or use a generic concept ID as a vendor item ID. For large relevant result sets, use the explicit `pageSize` and `offset` continuation with identical filters, following `nextOffset` as needed to inspect all material competing evidence. An owner flag on a page indicates owner evidence in the full matching group, not necessarily a row on that page. Unpaged recall remains available when needed. Neither links nor learning confer action authority.

Keep the owner informed when a consequential belief changes or material evidence is missing. Do not claim an outcome was verified unless it actually was.
