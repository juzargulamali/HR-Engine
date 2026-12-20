# Staff guidance: Enginious OS in general

Approved, staff-facing guidance. JARVIS answers "how do I" questions from the topics below that are marked `published` (see [README](./README.md)).

## My Day
- id: my-day
- area: general
- status: published
- keywords: my day; home page; homepage; what is waiting for me; what do i need to do; dashboard; start page; today; needs me; operations summary; waiting for a decision; most urgent issue; operations on my day
- links: My Day -> /; Operations Overview -> /operations
- screens: /

My Day is the home page. It shows what needs you today, according to what you have access to. Needs me is one list of what waits for you. A Project Manager sees Review equipment booking there, one line per project. An Operations Manager also sees an Operations card with the number of situations waiting for a decision, the next three installations and the most urgent issue, and a line in Needs me when Sales answers their question. If a part cannot be loaded, the page says so and never shows zero.

1. Open the home page of Enginious OS (My Day).
2. Read Needs me first. Each line opens the screen where you act.
3. Operations Managers: on the Operations card, press the number under Waiting for a decision to open that list in Operations.
4. Press an installation or the most urgent issue to open that project or record.
5. The Task & milestone health card counts your live projects as Blocked, At risk or On track from their tasks and milestones only. Press the i beside its title for the rule.

## Decisions waiting for you
- id: approvals
- area: general
- status: published
- keywords: approval; approvals; approve; decision; decisions waiting; waiting for my approval; waiting on me; needs me
- links: Approvals -> /approvals
- screens: /approvals

Decisions that are waiting for you are listed on the Approvals page. The page is empty when nothing is waiting.

1. Open Approvals from the menu or from My Day.
2. If the person cancels an expense claim or timesheet before you decide, it leaves your list and your count. If your page was already open and you press Approve or Reject on it, nothing is changed: the list reloads and says the request was cancelled by the person who sent it.
3. An expense claim with no expense on it cannot be approved: the page says so. Reject it, or ask the person who sent it to cancel it and start a new claim.

## What JARVIS can and cannot do
- id: jarvis-about
- area: general
- status: published
- keywords: jarvis; assistant; what can you do; what can jarvis do; what are you; can jarvis; ai assistant; chatbot; who are you
- links: Enquiries -> /sales/opportunities; Follow-ups -> /sales/follow-ups

JARVIS is the Enginious OS assistant. Ask a question, ask for a draft to copy, ask how something works, or ask about your Sales work: follow-ups, open enquiries, what needs your attention, counts for a period. In Sales & CRM it prepares enquiries, updates and meeting notes for you to review; nothing is saved until you confirm, and it never sends messages. It does not read or show saved prices, values or budgets, and does not handle pay, personal or medical details: use the screens.

1. Open JARVIS from the button on the right edge.
2. Type what you need in plain words, or use one of the shortcuts.
3. Press What can you do? to see the full list.

## What JARVIS remembers
- id: jarvis-memory
- area: general
- status: published
- keywords: jarvis remember; what do you remember; jarvis memory; forget; saved preferences; jarvis preferences; remember that
- links: My Day -> /

JARVIS can remember a few writing preferences for you, such as short emails or British English. It does not keep your conversations, and it never remembers business records, passwords or personal details. Only you can see your preferences.

1. Say, for example, "Remember that I prefer short emails in British English".
2. Open What JARVIS remembers in the JARVIS panel to see, change or delete a preference.

## What JARVIS sends to Anthropic, and what stays here
- id: jarvis-data-sent
- area: general
- status: published
- keywords: what does jarvis send; anthropic; data sent; is it private; privacy; does jarvis share; can i paste prices; can i paste a budget; confidential; what stays inside
- links: Enquiries -> /sales/opportunities; Proposals & quotes -> /sales/proposals

Lookups and plain period counts run inside Enginious OS. Text you type for a draft goes to Anthropic, with any working prices or costs you supply. Explain & suggest on a period summary sends selected Sales facts: the company, the period, the counts and the breakdown labels, which can include recorded lost reasons. An enquiry summary or scope wording sends that enquiry's brief, scope and notes as written, figures included. Never sent: value, budget and payment-terms fields, estimates, files.

1. Type working figures yourself when a draft needs them: JARVIS uses them as your assumptions.
2. For an enquiry's value, budget or estimate, open the enquiry or Proposals & quotes: JARVIS does not read those fields.
3. Before you press Explain & suggest, read the line above it: it says what that button sends.
4. Text marked confidential, NDA or internal only is not sent: use the screen instead.
5. Press What gets shared under the message box in JARVIS to read the full list.
