# Interaction gaps: design critique, 8 Dec 2026

A heuristic walkthrough of every board, read from the code at v0.0.162 (716d5c4). For each Object: can you add one, edit every Field, pick a linked record, create the linked record there, and delete or archive with Undo? Nothing was run on the phone; every finding cites the code.

**Fixed so far.** 1, 13 (Archive) in v0.0.165. 2, 3, 4, 5, 8, 9, 10 and Turf's part of 12 on 27 Dec 2026, with three differences: deleting a Turf match asks first and has no Undo, because Turf web deletes it for good, and is refused while the match holds money; a player who has matches can't be removed, because Turf web deletes their matches with them; documents' dates could already be cleared, only assets' couldn't.

## Overall impression

Adding a thing is mostly fine: almost every board has a + or an empty state with an add action. What breaks is the second step. **A form can only point at things that already exist.** The shared link picker never offers "Add “…”", so a payee, a bank, a person on a debt, a city, a member or a space has to be made somewhere else first, and leaving the form loses what you typed. A few Objects also have no screen at all for editing or deleting them.

## Usability

| # | Finding | Severity | Recommendation |
|---|---|---|---|
| 1 | **The shared link picker cannot create.** `EntityPicker` never passes `onCreate`, though the kit `PickerSheet` supports "Add “…”" (`src/ui/components/fields.tsx:146-185`, `src/ui/kit/fields.tsx:272,289`). Every link Field in every New or Edit form is pick-only: payee, institution, debt person, split people, trip, project, event people, document links, place In, org At, group members. | 🔴 Critical | Give `EntityPicker` an "Add “name”" row that creates a record of the target Object (asking which one when the Field links to several, e.g. Organisation or Person) and selects it, without leaving the form. |
| 2 | **Organisations have no home.** Places home shows only a count of organisations; there is no list and no "Add organisation" (`src/boards/places/screens.tsx:52`). The only ways in are Search after typing, the person form's Works at, or Link to…. | 🔴 Critical | An Organisations section on Places home with its list and an add action. |
| 3 | **A trip cannot be edited or deleted.** `TripPage` ignores the record controls and the trip header has no Edit or More (`src/boards/travel/trip.tsx:22`, `jp/shell.tsx:149-175`); the edit form exists but nothing opens it (`travel/form.tsx:188`). | 🔴 Critical | Edit and More (Archive, Delete with Undo) on the trip header. |
| 4 | **A Space cannot be added, renamed or deleted** from any screen; `addSpace` is only called by the filer (`src/modules/inventory/stock.ts:112`, `fold.ts:36`). Stock and Asset "Kept in" depend on it. | 🔴 Critical | Add, rename and delete on Home's spaces, and "New space" in the Kept in picker. |
| 5 | **A Turf match cannot be cancelled or deleted** (`src/boards/turf/game.tsx`, `match.tsx`). | 🔴 Critical | Cancel match on the match page, with Undo, sent to Turf web. |
| 6 | **Quick add never links a payee.** "Paid to" text is saved as `merchant` only (`src/modules/finance/quickAdd.ts:107`, `AddSheet.tsx:180`). | 🟡 High | Match the typed name to an existing payee, else offer to make one. |
| 7 | **The Account picker on a payment has no add**, and is an empty list when there are no accounts (`src/boards/finance/transactionForm.tsx:275`). | 🟡 High | "Add account" in that picker. |
| 8 | **Turf "Add a player" always makes a new Person** (`src/boards/turf/player.tsx:1217`), though `createPlayer` takes a `personId`; players cannot be removed or retired. | 🟡 High | Pick an existing person first; Retire player. |
| 9 | **Places: "Add a place" disappears once one place exists** (`screens.tsx:61`). | 🟡 High | Keep a + in the header. |
| 10 | **A date cannot be cleared on the phone** in the board forms (`src/boards/assets/parts.tsx:311-313`); a wrong Expires keeps its Renew reminder. | 🟡 Moderate | A clear (×) on every date that is not required. |
| 11 | **Changing a chosen link means remove, then pick again** (`transactionForm.tsx:171-177`). | 🟡 Moderate | Tap the chip to change it. |
| 12 | **Empty states with no action:** Spend (`spendScreen.tsx:212`), Udhari (`udhari/home.tsx:125,212,227`), Turf New match with nothing synced (`turf/match.tsx:169-173`). | 🟡 Moderate | Each offers its add. |
| 13 | **Archive has no Undo** (`src/ui/screens/RecordScreen.tsx:165`); Automation rules and Activity trackers delete behind a confirm with no Undo. | 🟢 Low | Undo toast, as Delete has. |
| 14 | **Fields with no control:** a payment's refund and share, a stock's order, a delivery's payment, a task's trip. Stock's shop is a fixed list, a document's issuer is text, not an Organisation. | 🟢 Low | Add them to their forms; link shop and issuer to Organisations. |

## Consistency

| Element | Issue | Recommendation |
|---|---|---|
| Create from a picker | Four places already do it, each its own way: person form Works at and Lives in (`crm/form.tsx:198-215`), assets Vendor and deliveries Shop (create on save), Splitwise and ExpenseSheet people. | One behaviour, in the kit, used everywhere. |
| Record controls | Full-screen record pages (trip, Turf match) drop Edit and More that every other record has. | Full-screen pages keep Edit and More in their own header. |
| Undo | Delete has Undo; Archive, mark paid on Turf, rule and tracker delete do not. | Every reversible change gets the same Undo toast. |

## What works well

- Nearly every board and list has a + and an empty state that offers it (Assets, Documents, Journal, Health, Home, Deliveries, Projects, Automation, Activity, People, Turf lists).
- Categories create inline, and the person form already creates an organisation or place inline: the pattern to copy exists.
- Delete has Undo everywhere it goes through the record menu.

## Priority recommendations

1. **Create from the picker, once, in the kit.** Fixes finding 1 and most of 6, 7 and the people pickers on every board.
2. **Give organisations a place to live** (Places home list and add), so a payee or a bank can also be made on purpose.
3. **Edit and delete for trips, spaces and Turf matches**: the Objects with no way to change or remove them.
