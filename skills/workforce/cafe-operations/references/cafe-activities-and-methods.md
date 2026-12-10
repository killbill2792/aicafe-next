# Café business activities and applied methods

Reference revision: 2026-12-05. Universal knowledge, not a record of any café. These relationships describe evidence and professional concepts, not an execution sequence or fixed roles.

## Business activities

Selected and adapted occupational activity descriptions from O*NET® OnLine (database release 31.0 at source retrieval). This is a commercially reusable alternative for the small-café scope, not an APQC PCF reproduction. Occupation identifiers are upstream O*NET-SOC codes, not application role IDs.

| Source occupation | Café activity | Evidence and meaningful measures |
| --- | --- | --- |
| [11-9051.00 Food Service Managers](https://www.onetonline.org/link/summary/11-9051.00) | Set service objectives, review quality and resolve complaints | Owner objectives, service observations, customer feedback, resolution evidence |
| 11-9051.00 | Control stock, purchasing, receiving and menu cost | Receipts, counts, recipe yield, unit costs, supplier fulfillment; distinguish ordered from received |
| 11-9051.00 | Coordinate staffing and evaluate service performance | Actual demand, worked hours, loaded labor expense, service quality |
| [11-2021.00 Marketing Managers](https://www.onetonline.org/link/summary/11-2021.00) | Assess demand, pricing, promotion and sales opportunities | Product mix, realized net sales, promotion costs, conversion and incremental contribution |
| [11-3121.00 Human Resources Managers](https://www.onetonline.org/link/summary/11-3121.00) | Support staff development, staffing needs and personnel administration | Availability, schedules, worked hours, training evidence and authorized personnel records |
| [11-3031.00 Financial Managers](https://www.onetonline.org/link/summary/11-3031.00) | Assess liquidity, outstanding amounts and financial performance | Receipts, obligations, budget, recognized expenses, cash balance and timing |
| 11-9051.00 | Review expenditures against authorized budgets; manage required records | Owner authority, applicable budget period, actual commitments, supporting records and due dates |

O*NET® OnLine by the U.S. Department of Labor, Employment and Training Administration (USDOL/ETA), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), [source license](https://www.onetonline.org/help/license). AI Cafe has condensed and adapted selected occupational descriptions for café operations and added its own evidence/metric column; USDOL/ETA has not approved, endorsed or tested these modifications. O*NET® is a trademark of USDOL/ETA. No third-party linked data or APQC content copied.

## Practical relationships and calculations

Adapted from BC Cook Articulation Committee, *Basic Kitchen and Food Service Management*, BCcampus (2015), [CC BY 4.0 except where noted](https://collection.bccampus.ca/textbook/bdJ9dVLm/). The café-specific evidence interpretations below are AI Cafe adaptations, not reproduced tables or a substitute for current authoritative records.

- [Recipe conversion](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/converting-and-adjusting-recipes-and-formulas/) and [yield](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/yield-testing/): scale ingredient quantities by desired yield / original yield in compatible units. Usable yield = usable quantity / purchased quantity. Effective usable unit cost = purchase cost / usable quantity. Do not convert mass to volume without applicable density or verified conversion.
- [Food costing](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/controlling-food-costs/): recipe portion cost is the sum of applicable ingredient quantities times compatible effective unit costs, including evidenced yield losses. Product, variant and substitution identifiers link to the actual applicable recipe, not an internet recipe or generic ontology class. Keep unverified quantities, pack sizes and substitutions unknown.
- [Inventory](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/basic-inventory-procedures/) and [purchasing](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/purchasing/): reconcile opening + received + net transfers - closing, explicitly classifying other movements. Compare with theoretical use from complete applicable sales and recipe/modifier evidence. Difference is unexplained until causes are verified; orders alone cannot establish consumption or waste. Compare supplier prices in like usable units with receiving quality and timing.
- [Menu engineering](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/describe-the-principles-of-menu-engineering/): compare demand and unit contribution (realized item revenue minus applicable incremental costs). A product's contribution is not net profit. Price and promotion evaluation depends on realized prices, refunds, fees, costs, volume and credible comparison; observed campaign sales do not prove causal uplift.
- [Productivity](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/productivity/): compare output per actual worked hour and loaded labor expense relative to aligned sales. Demand, service quality, skill coverage and working conditions matter; scheduled time is not worked time.
- [Operating budgets](https://opentextbc.ca/basickitchenandfoodservicemanagement/chapter/operating-budgets-and-income-statements/): compare recognized revenue and expenses with aligned budget and period; reconcile actual cash separately using opening cash, receipts and disbursements. Outstanding obligations and unsettled payments are not cash outflows until paid. Budget variances require scope and timing checks.

## Relating universal and café knowledge

FoodOn identifiers describe food classes and named relationships. The actual vendor product/variant/modifier identifier, recipe revision, ingredient identifier, amount/unit/yield, supplier item/pack and effective time describe a particular café. Preserve each as evidence with the source identity; a classification is not the factual recipe. Durable café mappings and owner corrections belong to the existing café knowledge contract, private employee experience stays private, and current vendor observations belong to authorized live tools. The same distinction applies to demand and worked shifts, campaign and outcomes, cash and obligations. None of these references conveys authority to make an external commitment.

### Business things and relations

Every café has the same kinds of business things, whatever software holds them. Name them consistently so a café's knowledge can be linked across its systems:

| Thing | Meaning |
| --- | --- |
| Menu item | Something the café sells, with its variants and modifiers |
| Recipe | The applicable quantities, units and yield for a menu item, variant or modifier |
| Ingredient | Something used in recipes, classified with a FoodOn concept where one applies |
| Supplier item | A product and pack a supplier sells, at a price for a period |
| Purchase | An order, delivery, invoice or receipt from a supplier |
| Order | A customer sale, with its items, payments, refunds and voids |
| Shift | Scheduled or worked time of a staff member |
| Staff member | A person who works at the café |
| Source | Where the café keeps a kind of information: a system, file, site or person |

Relations: a menu item *has recipe*; a recipe *uses* an ingredient (quantity, unit); an ingredient *is supplied as* a supplier item; a supplier item *is priced by* a purchase; a menu item *is sold in* an order; a staff member *works* a shift; any thing *is kept in* a source. A link joins the source identifiers of two things (for example a point-of-sale item ID and a spreadsheet row), never a copy of their records.
