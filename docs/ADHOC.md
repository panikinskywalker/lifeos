# Ad-hoc list — discussed, not built yet

Things we've talked about and parked. Nothing here gets built until we go
through the list together and pick what to push at once (one build where a
build is needed). Newest discussion first within each group. Keep this file
current: add as we talk, move items out when they ship.

## Plotline on the Travel board (asked 20 Dec, preparing)

Rutvij asked for everything Plotline (iPhone, "Plot trips & places from posts", v1.3.5) does, on
the Travel board, for one person. We build its features in the Noir kit, not its look, name or
copy. Read from its App Store listing and screensdesign's screen library on 20 Dec.

**What Plotline does, and where it lands here**

| Plotline | LifeOS (personal) | Have now |
|---|---|---|
| Save from anywhere: share a Reel, TikTok, YouTube Short, Google Maps link or blog to the app; it pulls place, photos, details | Share → LifeOS on a link, screenshot or note files every place in it as a **saved place** (a Place, plus a Thing to do when a trip covers that city). Only the shared post goes to Claude, because Rutvij pressed share | Share sheet opens Dump (`app/_layout.tsx`); no place reading |
| Each place keeps the creator's tip: what to order, why it matters, a link back to the video | Fields on the saved place: tip, what to order, source link, the post's photo | Place has name, pin, about |
| Screenshot or pasted note: finds every place in it | Same, through the same reader | Receipt photo reader is the pattern |
| Pending imports, "unplotted" spots | **To check**: places it could not pin wait there to fix | To check exists |
| Fix any place's name, category or pin | Edit form on the place | Place edit exists |
| Your map: saved spots by city, filter eat · brew · sip · vibe · explore · go, visited vs to-do | Saved places map and list by city, those six kinds as a closed list, Been / Want | Trip Map screen; Thing status idea · want · planned · done |
| Collections by trip, city or theme; favourites; personal notes | Collections (a list Object or a tag; to decide), a favourite flag, notes | Notes on records |
| Trips: new trip by destination and days, day cards, add day, move to day, unplotted tab, open route in Maps, weather per day | Drop a saved place on a trip day; the rest is Plan, Day and Map already | Plan, Day, stops, weather |
| Save an itinerary seen in a post as a day-by-day plan | Share it; the reader makes the days with their places, offered, never added on its own | Copilot plans |
| Auto plan from saves (where, how long, vibe) | Copilot builds days from saved places in that city | Copilot |
| Sidequests: pick a city, swipe spots yes/no, get a route for a day or an evening | Swipe through a city's saved places, then a walking order on the map | none |
| Ask Plotline: search by vibe ("cozy cafe to work from"), pinned with why it matched | Search saved places by vibe, from your saves only, with the reason | Trip search |
| Filter by popularity and opening hours; Google ratings | Opening hours and rating on a place when read from Maps | none |
| Wrapped: your travel year | A year card on Travel, kept on the phone | Travel home has year totals |

**How Plotline does it** (from its privacy policy, terms, FAQ and blog, 20 Dec; its own words,
not checked): the share sheet sends only the link to its servers; an unnamed scraping service
fetches the post's caption, thumbnail and video data; Google Gemini (Claude as the fallback) names
every place in it (3.85 a post on average), with the creator's tip; an unnamed maps service pins
each one and adds hours, price, photos and rating; nine kinds (eat, brew, sip, explore, vibe, stay,
shop, go, party). An Instagram account (@plotline.app) takes Reels by DM, because carousels carry no
link. Places found also go into its shared database for everyone.

**How LifeOS would do it, with no server:** Share → LifeOS gives the link; the phone fetches the
post's public page for its caption (and the thumbnail); Claude names the places and the tip; the
places module pins them; anything unsure goes to To check. Only that one post goes to Claude, on
Rutvij's share. Still to test on a real Reel link: whether Instagram's public page or its embed
page gives the caption without a login. If not, a screenshot of the Reel does the same job.

**Left out because the app is personal:** trending and community tips (other people's saves),
followers, public profiles, Plot Cred and Taste cards, collaborative live editing, the Instagram DM
bot, onboarding quizzes and the paywall.

**To decide before building**
1. ~~Where saved places live~~ Rutvij, 20 Dec: every LifeOS trip is a Plotline trip, and a shared
   Reel saves its place to Travel. So: a Place, filed into the trip whose city it is in (a Thing to
   do there), else kept by city for a later trip.
2. Collections: their own Object, or a tag on Places?
3. Which comes first: share-to-save and the saved places map, then sidequests and vibe search?
4. Reading a TikTok or Reel needs the post's caption and frames; the share sheet gives only the
   link. Check what the link alone yields before promising "every place in the video".

## To fix on Wednesday 18 Nov

- **Split a receipt reads nothing.** Every receipt photo is refused by the Claude API: the receipt
  question's answer format (`receiptQuestion` in `src/modules/finance/bills.ts`) leaves its objects
  open, and structured answers need `additionalProperties: false` with every field required (as
  Snap the fridge's has). A fix is parked in a git stash on `claude/serene-edison-o0lpvy` ("receipt
  scanner fix"): the closed format, a longer answer (4,000 tokens) for long receipts, and the reason
  shown when a read fails. Still to do: test it, check that "From photos" is not stopped by a
  photo-library permission Android does not need, publish.
- **Settle up does not match the trip app after importing.** Importing the trip should leave who owes
  whom in LifeOS equal to the trip app's own Settle up; it does not. To check: how the importer maps
  each expense's payers and shares (paid for someone else, settlements' direction, the rupee value of
  yen spends), pair by pair against simplified debts, and finance's older splits (Debts) counted on
  top. First ask which "actual app" is meant: the trip app's balances, or Splitwise itself (LifeOS has
  no Splitwise connector; it is under *Offered* below).
- **Moving between trip pages feels like separate apps.** Pages swap in with no motion: the trip
  bar replaces one route with the next (`router.replace` in `TripBar`, `src/boards/travel/jp/shell.tsx`),
  so the header and bar redraw and the content jumps. Make it one app: the header and trip bar stay put
  while the section underneath moves (a short crossfade or slide in the direction of the tab),
  pushes into a stop, day, booking or spend slide in and back out, sheets (Log a spend, Pay back,
  Split a receipt) rise from the bottom, and the artboards' entrance motion runs once per visit, not on
  every swap. Check the navigator's per-screen animation options (expo-router stack) before adding
  anything; no new native packages.

## Agreed in principle

### Nightly leftovers loop (via Gmail) — 28 Sep
What the app couldn't handle goes through a nightly Claude run and comes back filed.
- **Leftovers list in the app:** dumps not (fully) filed, texts / notifications / emails set aside as "didn't understand", anything marked "redo this".
- **~11 pm, phone:** emails the day's leftovers to yourself (same Gmail app password, over SMTP), plus context (people, places, categories, trackers). Locked with a passphrase only the app and the Mac job know.
- **~2 am, Mac:** a scheduled Claude session (Claude desktop scheduled task; Mac must be awake) reads that email, decides what to file, and emails back a results file: the same actions the app's own filing uses (create person, log spend, record event, tick habit, "nothing to file"…), each tied to its leftover, plus a short note of what it did.
- **Morning, phone:** Gmail sync picks up the results mail and runs each action through normal filing — deduped, linked, in To check as "From your review" with Undo; leftovers marked done; running the same file twice changes nothing. The morning brief says what came in.
- Needs: a build (sending mail is native). Manual fallback: export / import the same files by hand.

### Import file — 28 Sep
A friendly "LifeOS import" file (records + links, not raw backup rows) that goes through normal filing, opened via Share → LifeOS or the file picker. The results file above is a superset; build them together.

## Offered, waiting on a decision
- **Splitwise's group screens in LifeOS** (17 Nov, Rutvij: "we will find a way to integrate this in the future"): groups, members and their balances as Splitwise shows them, beyond what Who owes whom, Turf and trips cover. Needs its own design.

- **Ideas from broke** (15 Nov; an open-source Rocket Money clone, github.com/nextwork-projects/broke, read only, nothing copied):
  - *Suggested budget:* from your history, a limit per category and "this leaves ₹X to save" against your usual income; one tap **Use these**. Ours has targets and a monthly line but no suggestion.
  - *One privacy gate for every AI path:* a cloud model gets a summary (rounded amounts, names as tokens); full detail only to a model on the device; answers can never change data. Ours sends Ask Money's query results (exact totals, payee names) as records.
  - *Statement import:* CSV, OFX, QIF or PDF with column mapping and a preview count, plus **Clear my data** to redo it. Ours has neither import nor CSV export (also in `docs/research/money-basics.md`).
  - *OpenRouter in one tap:* OAuth PKCE sign-in instead of pasting a key; or use an AI app already on your computer.

- **Notion connector** (28 Sep): internal-integration token pasted once; you share pages / databases with it. Could bring pages in as searchable notes linked to people / projects, a task database as tasks, a journal onto the Time view. *24 Oct: the People CRM part is pushed as R2b (MODEL layer 4, *Notion*); notes, tasks and the journal stay open.*
- **Other token connectors:** GitHub (commits → an Activity tracker "days coded"), Todoist / Linear (tasks), Splitwise (shared expenses). Strava / Spotify need a sign-in flow like Google.
- **Missing-keys warning** (27 Sep): "Your AI keys are missing — add them in You › Agent" instead of dumps quietly waiting.
- **Automatic encrypted backups** to a folder you pick (e.g. Drive).
- **"Replace everything" restore** (restore today only adds / updates).
- **Cloud sync** (backlog) — also enables a web / iPhone client.
- **Activity goals:** "at least 4 days a week" / "at most 2", weeks met / missed, streak of weeks.

## Parked by the 2 Nov milestones (from their hand-overs)

Not built; each hand-over in `docs/handover/` has the detail.
- **Dumps deleted, not only cleared** (R15): after 15 days a dump leaves the
  Dump list and search but its row stays. Deleting rows needs a migration
  replacing the `dumps_never_deleted` trigger, and would empty On this day's
  dumps and "Dumps that mention it".
- **The Talk tools renamed to the vocabulary** (R12, carried from R0):
  `create_entity`, `connections`… with the golden fixtures re-recorded.
- **One retry on the Mac** before the cloud (R12): saves cloud tokens, doubles
  the wait on a bad reply.
- **Automations** (R10): a *wait* step (the scheduler holds a run), real
  branches beyond Continue only if, a budget of their own, by-hand buttons as
  a Today tile, and "No automation called …" when "run …" matches nothing.
- **Links** (R11): guessed Links with Right / Not this on the Links card; tap a
  day on an Activity grid to see what made it count; a search on Browse ›
  Links.
- **Health** (R6): custom metrics with their own name; a sentence rule for
  "weighed 72"; screen time as Measurement records (today it stays in core's
  usage tables).
- **Deliveries** (R7b): Swiggy and Zomato food orders; finance's notifications
  source naming deliveries in its `modules` list.
- **Travel** (R7d): the airlines' web check-in deep links (once checked on the
  phone); payments made in the trip's city linked on their own.
- **Second Brain** (R7f): `[[` suggestions while typing; notes re-linked when a
  record with a mentioned name is made later; Notion's facts editable here or
  only in Notion.
- **The brain** (slices 4 and 6): a category's month over its target as a
  nudge; a floor for renewal heads-ups (say ₹500); calendar Events with
  attendees or a place counting as "needs you".

## Still to check on the phone

- Everything merged on 2 Nov (v0.0.18 to v0.0.27): the list is in
  `docs/handover/merge-r5-r15.md`.
- Gmail accounts (first real run), app lock (after the build), Today cold-start time on the S22.
- Tick M4.2b contacts / calendar / call log once checked on the device.
- Emails in unknown formats are skipped for now (the nightly loop above would pick them up).
