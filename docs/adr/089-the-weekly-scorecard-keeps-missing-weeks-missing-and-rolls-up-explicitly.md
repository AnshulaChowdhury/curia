# ADR-089: The weekly scorecard keeps missing weeks missing and rolls up explicitly

Date: 2026-12-02
Status: Accepted

## Context

Each business needs a handful of numbers it watches every week, each with a target and an owner, so that a slipping number
is seen in the week it slips. The numbers will later come from QuickBooks, the businesses' own systems and other sources;
for now the owner types them in. Businesses nest, so a company should be able to see its trade names' numbers added up.

Two things go wrong easily with such a table. A week with no number is shown as zero, which reads as a failure or, summed, as
a smaller total than the truth. And a roll-up quietly adds a partial set, or the same number twice through two roads.

## Decision

- **`venture_measurables`**, **`venture_rollup_members`** and **`venture_metric_values`** (migration 153). A measurable has a
  unit (money, count, percent, hours, number; money carries its currency), a direction and target (at least, at most, or
  between two), an owner, whether it can be added to others, and how weeks combine into a longer period (for the planning
  step). Measurables are **archived, never deleted**, and keep their numbers.
- **A week runs Monday to Sunday and is named by its Monday**, as a plain date. Only "which week is it now" depends on the
  business's timezone. Numbers can be entered for the current week and the 104 before it.
- **A week with no number is missing, never zero.** Zero is a number the owner typed. Clearing a week leaves it missing.
- **The target in force when a number was entered is kept with it**, so changing a target later does not repaint history.
  Whether a week is on track is decided against that kept target.
- **Typed-in numbers are stored as `override_value`**, the column later pipelines will leave alone: they will fill a separate
  computed value beside it, and an owner's number always wins.
- **Roll-ups are explicit.** A roll-up names the measurables it adds up. Each must be in a business strictly below the roll-up's
  own, live, of the same unit and currency, and allowed to be added (a count or money is; a percentage or a rate is not unless
  the owner says so). A member may itself be a roll-up. A roll-up is worked out on every read from the typed-in numbers it
  finally rests on; none may be reached twice, so nothing counts twice, and sitting above what it adds up means no loop can
  be made. A roll-up takes no typed-in numbers of its own.
- **A roll-up with any number missing is missing**, shown as "2 of 3 reported", never a partial total.
- **A measurable that a live roll-up adds up cannot be archived or made un-addable**, and a roll-up cannot be brought back while
  something it adds up is archived. A unit cannot change once there are numbers or a roll-up.
- **A week that missed its target can raise an issue** (ADR-088) with the scorecard as its source; one issue per measurable
  and week stays open at a time.
- 40 measurables per business. Owner-only routes under `/api/ventures`; no agent reaches any of it.

## Consequences

- A total that is missing a number says so instead of looking like a bad week, at the cost of showing nothing until every
  business has reported.
- Reading a roll-up costs a few queries per read, which is fine at this size; it never goes stale, because nothing is stored.
- Changing a target does not change what was said about the weeks before it. Correcting a typo in an old week means entering
  the number again, which keeps the target in force now.
- The data pipelines that will fill numbers automatically (QuickBooks, the businesses' systems, and others) add computed values
  beside the typed-in ones and need no change to how roll-ups or targets work.
