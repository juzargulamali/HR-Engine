// GENERATED from docs/enginious-os/staff-guidance/*.md by scripts/build-jarvis-knowledge.mjs. Do not edit: change the Map and run `npm run build:jarvis-knowledge`.
// Only topics marked "published" are here.
import type { GuidanceEntry } from "../help/guidance";

export const PUBLISHED_GUIDANCE: GuidanceEntry[] = [
  {
    "id": "my-day",
    "area": "general",
    "title": "My Day",
    "keywords": [
      "my day",
      "home page",
      "homepage",
      "what is waiting for me",
      "what do i need to do",
      "dashboard",
      "start page",
      "today",
      "needs me",
      "operations summary",
      "waiting for a decision",
      "most urgent issue",
      "operations on my day"
    ],
    "summary": "My Day is the home page. It shows what needs you today, according to what you have access to. Needs me is one list of what waits for you. A Project Manager sees Review equipment booking there, one line per project. An Operations Manager also sees an Operations card with the number of situations waiting for a decision, the next three installations and the most urgent issue, and a line in Needs me when Sales answers their question. If a part cannot be loaded, the page says so and never shows zero.",
    "steps": [
      "Open the home page of Enginious OS (My Day). The card under your greeting is the one thing to do first; press it to open it.",
      "The buttons under it open Approvals, Submit expense and Request leave. Then read Needs me: each line opens the screen where you act.",
      "Operations Managers: on the Operations card, press the number under Waiting for a decision to open that list in Operations.",
      "Press an installation or the most urgent issue to open that project or record.",
      "The Task & milestone health card counts your live projects as Blocked, At risk or On track from their tasks and milestones only. Press the i beside its title for the rule."
    ],
    "links": [
      {
        "label": "My Day",
        "href": "/"
      },
      {
        "label": "Operations Overview",
        "href": "/operations"
      }
    ],
    "screens": [
      "/"
    ]
  },
  {
    "id": "appearance",
    "area": "general",
    "title": "Change how Enginious OS looks",
    "keywords": [
      "theme",
      "dark mode",
      "light mode",
      "crystal",
      "obsidian",
      "appearance",
      "wallpaper",
      "background",
      "photo",
      "blur",
      "tint",
      "compact",
      "spacing",
      "solid background",
      "display"
    ],
    "summary": "Open Display to choose Crystal or Obsidian. On wider screens, you can also switch at the top. Crystal is the light look and Obsidian the dark one. Display (the sliders button) also sets the background to Glass, Wallpaper or Solid and, on a computer, the spacing. A wallpaper photo of your own stays in that one browser tab: it is not uploaded, other tabs and devices do not show it, and it is gone when you reload the page, close the tab or sign out.",
    "steps": [
      "Press the Display button (the sliders button), or Wallpaper on My Day.",
      "Choose Crystal or Obsidian.",
      "To use your own photo, press Choose wallpaper and pick a JPG, PNG or WebP image under 32 MB. Blur and Theme tint keep the page readable.",
      "Press Remove to take the photo away, or Reset display to go back to the standard look."
    ],
    "links": [
      {
        "label": "My Day",
        "href": "/"
      }
    ],
    "screens": [
      "/"
    ]
  },
  {
    "id": "install-app",
    "area": "general",
    "title": "Install Enginious OS as an app (optional)",
    "keywords": [
      "install",
      "install app",
      "add to home screen",
      "add to dock",
      "app icon",
      "shortcut on my phone",
      "use like an app",
      "pwa",
      "open enginious os like an app",
      "install on my phone",
      "install on my computer"
    ],
    "summary": "Installing is optional: Enginious OS works in your browser exactly as before. Installing adds an icon that opens My Day in its own window, with quick actions on the icon (Clock In / Out, My Work, Approvals, Scan QR) that only open the screen. You still sign in as usual, and you need a connection to use it.",
    "steps": [
      "Open the account menu (your name at the bottom left on a computer; Open menu, then your name, on a phone or tablet) and choose Install Enginious OS.",
      "Read the steps for your device in the sheet, or open Show other devices. If your browser offers it, press Install now.",
      "No button? Edge or Chrome on Windows: Install in the address bar or browser menu. Safari on a Mac: File, then Add to Dock. iPhone or iPad: in Safari, Share, then Add to Home Screen. Chrome on Android: menu, then Install app.",
      "Open Enginious OS from the new icon. Inside the installed app the Install entry is hidden.",
      "If a red bar says you are offline, you can read the page but changes cannot be saved until you reconnect; if a save was cut off, the app first checks what was saved; wait for that, then look at the page before you try again. When \"Refresh when you are ready\" appears, a new version is waiting: nothing reloads by itself. Each time you come back to the app it briefly shows \"Checking your session\" and reloads the page's information before showing it again; anything you were typing is kept."
    ],
    "links": [
      {
        "label": "My Day",
        "href": "/"
      }
    ],
    "screens": []
  },
  {
    "id": "approvals",
    "area": "general",
    "title": "Decisions waiting for you",
    "keywords": [
      "approval",
      "approvals",
      "approve",
      "decision",
      "decisions waiting",
      "waiting for my approval",
      "waiting on me",
      "needs me"
    ],
    "summary": "Decisions that are waiting for you are listed on the Approvals page under For me. My requests shows what you sent that is still waiting, with who has it. Reviewed shows decisions you made on this page's lists; payroll and expense decisions are kept on the record itself. Review next jumps to the first waiting decision.",
    "steps": [
      "Open Approvals from the menu or from My Day.",
      "If the person cancels an expense claim or timesheet before you decide, it leaves your list and your count. If your page was already open and you press Approve or Reject on it, nothing is changed: the list reloads and says the request was cancelled by the person who sent it.",
      "An expense claim with no expense on it cannot be approved: the page says so. Reject it, or ask the person who sent it to cancel it and start a new claim. Expenses waiting for you are listed separately under Expenses: open one to decide it on its own page; returning or rejecting needs a reason.",
      "Under a leave request you may see lines about advance leave, a shortfall, or a balance HR has not confirmed yet. Read them before you decide. A request that includes advance Annual Leave or a Recovery Leave exception says when it is waiting for HR: the manager presses Confirm cover and HR then makes the final decision.",
      "When they concern you, the page also shows balance or attendance corrections to confirm or question, pay terms to authorise (CEO or CTO) and corrected last days. Each change shows the values before and after, and whether it has taken effect. Two more lists can appear on the page: Work recorded on approved leave, where a manager confirms how much of a leave day a team member really worked, and Corrections to a colleague's own record, for an HR or Finance colleague's own correction request. If a list could not load the page says so; that is not the same as nothing waiting."
    ],
    "links": [
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/approvals"
    ]
  },
  {
    "id": "jarvis-about",
    "area": "general",
    "title": "What JARVIS can and cannot do",
    "keywords": [
      "jarvis",
      "assistant",
      "what can you do",
      "what can jarvis do",
      "what are you",
      "can jarvis",
      "ai assistant",
      "chatbot",
      "who are you"
    ],
    "summary": "JARVIS is the Enginious OS assistant. Ask a question, ask for a draft to copy, ask how something works, or ask about your Sales work: follow-ups, open enquiries, what needs your attention, counts for a period. In Sales & CRM it prepares enquiries, updates and meeting notes for you to review; nothing is saved until you confirm, and it never sends messages. It does not read or show saved prices, values or budgets, and does not handle pay, personal or medical details: use the screens.",
    "steps": [
      "Open JARVIS from the button on the right edge.",
      "Type what you need in plain words, or use one of the shortcuts.",
      "Press What can you do? to see the full list."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      },
      {
        "label": "Follow-ups",
        "href": "/sales/follow-ups"
      }
    ],
    "screens": []
  },
  {
    "id": "jarvis-memory",
    "area": "general",
    "title": "What JARVIS remembers",
    "keywords": [
      "jarvis remember",
      "what do you remember",
      "jarvis memory",
      "forget",
      "saved preferences",
      "jarvis preferences",
      "remember that"
    ],
    "summary": "JARVIS can remember a few writing preferences for you, such as short emails or British English. It does not keep your conversations, and it never remembers business records, passwords or personal details. Only you can see your preferences.",
    "steps": [
      "Say, for example, \"Remember that I prefer short emails in British English\".",
      "Open What JARVIS remembers in the JARVIS panel to see, change or delete a preference."
    ],
    "links": [
      {
        "label": "My Day",
        "href": "/"
      }
    ],
    "screens": []
  },
  {
    "id": "jarvis-data-sent",
    "area": "general",
    "title": "What JARVIS sends to Anthropic, and what stays here",
    "keywords": [
      "what does jarvis send",
      "anthropic",
      "data sent",
      "is it private",
      "privacy",
      "does jarvis share",
      "can i paste prices",
      "can i paste a budget",
      "confidential",
      "what stays inside"
    ],
    "summary": "Lookups and plain period counts run inside Enginious OS. Text you type for a draft goes to Anthropic, with any working prices or costs you supply. Explain & suggest on a period summary sends selected Sales facts: the company, the period, the counts and the breakdown labels, which can include recorded lost reasons. An enquiry summary or scope wording sends that enquiry's brief, scope and notes as written, figures included. Never sent: value, budget and payment-terms fields, estimates, files.",
    "steps": [
      "Type working figures yourself when a draft needs them: JARVIS uses them as your assumptions.",
      "For an enquiry's value, budget or estimate, open the enquiry or Proposals & quotes: JARVIS does not read those fields.",
      "Before you press Explain & suggest, read the line above it: it says what that button sends.",
      "Text marked confidential, NDA or internal only is not sent: use the screen instead.",
      "Press What gets shared under the message box in JARVIS to read the full list."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      },
      {
        "label": "Proposals & quotes",
        "href": "/sales/proposals"
      }
    ],
    "screens": []
  },
  {
    "id": "inventory-where",
    "area": "inventory",
    "title": "Warehouse and equipment",
    "keywords": [
      "inventory",
      "warehouse",
      "equipment",
      "stock",
      "request equipment",
      "equipment request",
      "scan",
      "qr",
      "transfer",
      "my equipment",
      "book equipment",
      "return equipment",
      "book inventory",
      "find equipment requests",
      "equipment requests",
      "stock levels"
    ],
    "summary": "Inventory is where equipment is requested, sent out and received back. On Today a request reads ready to send in part while any line is still to reserve, buy or rent; those lines are counted apart and never as reserved. The equipment assigned to you is under My equipment. JARVIS cannot read or change inventory: use the screens.",
    "steps": [
      "Open Today in Inventory for the warehouse's jobs.",
      "Open Requests to prepare, send out and receive back equipment.",
      "Open My equipment to see what is assigned to you."
    ],
    "links": [
      {
        "label": "Inventory",
        "href": "/inventory"
      },
      {
        "label": "Equipment requests",
        "href": "/inventory/requests"
      },
      {
        "label": "My equipment",
        "href": "/inventory/mine"
      }
    ],
    "screens": [
      "/inventory",
      "/inventory/requests",
      "/inventory/mine",
      "/inventory/stock"
    ]
  },
  {
    "id": "inventory-today-jobs",
    "area": "inventory",
    "title": "Today in the warehouse: Do now, Coming up, Waiting on someone else",
    "keywords": [
      "warehouse today",
      "do now",
      "coming up",
      "waiting on someone else",
      "what do I do next",
      "shortage",
      "how many are missing",
      "who acts",
      "choose company",
      "choose warehouse",
      "all companies",
      "held for checking",
      "sales check"
    ],
    "summary": "Today shows the company and the warehouse you are working in, then three lists. Do now is work this warehouse can act on today. Coming up is the same work with a date that has not come. Waiting on someone else is work the warehouse cannot move on by itself: each row says how many are missing and who has to act. Each row is one job, and its button opens the next step. Equipment that is out with no return date is listed under No return date; it is never counted as late.",
    "steps": [
      "Check the company and the warehouse at the top. With more than one company, choose the company first, then its warehouse. All companies only changes what you see.",
      "Under Do now press the button on a job: Prepare equipment, Pick items, Send equipment, Receive return, Receive transfer, Check availability or Inspect.",
      "Read Waiting on someone else: a shortage says how many are missing and who acts; a transfer you sent says which warehouse has to receive it.",
      "Use Scan a label to look a unit up. Scanning never changes stock.",
      "Press Equipment requests beside the Today heading to see the list of all requests."
    ],
    "links": [
      {
        "label": "Today",
        "href": "/inventory"
      }
    ],
    "screens": [
      "/inventory"
    ]
  },
  {
    "id": "inventory-job-pick-send",
    "area": "inventory",
    "title": "Prepare, pick and send a job",
    "keywords": [
      "pick items",
      "picking",
      "send equipment",
      "dispatch",
      "reserve",
      "short",
      "partly reserved",
      "bin",
      "scan a code",
      "wrong item",
      "already scanned",
      "requested reserved picked sent",
      "partial dispatch",
      "check whether it went through"
    ],
    "summary": "The same job is open at every step: Prepare, Pick, Send, Receive. Each item shows Requested, Reserved, Picked and Sent. Reserving holds equipment for the dates; picking records that it was taken off the shelf and moves no stock; sending is what makes it leave. A line that is not fully reserved stays short and is never counted as done.",
    "steps": [
      "Prepare: press Reserve on each line. If not everything is free, choose Need to buy or Need to rent for the rest.",
      "Pick: scan or type each code, or tick the units, using the bin shown; count the picked quantity of counted items. Press Pick items.",
      "A wrong or repeated code is said beside the scan box and is not added. Take a wrong code off the list to continue.",
      "Send: what was picked is already ticked. Correct it if needed, press Send equipment, check the list and confirm.",
      "If a save does not finish in time, press Check whether it went through before trying again. Your list is kept."
    ],
    "links": [
      {
        "label": "Today",
        "href": "/inventory"
      }
    ],
    "screens": [
      "/inventory/requests/[id]"
    ]
  },
  {
    "id": "inventory-job-receive",
    "area": "inventory",
    "title": "Receive a return and inspect it",
    "keywords": [
      "receive return",
      "return equipment",
      "partial return",
      "damaged",
      "held for inspection",
      "still out",
      "condition",
      "available again",
      "inspect",
      "clear a damaged unit",
      "check condition",
      "inspection"
    ],
    "summary": "Receive starts from what was sent and is still out, so nothing is typed again. You record what came back and its condition; what you leave unticked stays out. Good equipment is available again at once. Damaged equipment, or equipment needing a check, is held and cannot be reserved until warehouse staff at that warehouse inspect it and record the check.",
    "steps": [
      "Open the job from Today with Receive return, or open the job and choose Receive.",
      "Tick each unit that is back and choose its condition; type how many counted items came back.",
      "Read the line beside the button, for example 2 returned, 1 available, 1 held for inspection, 1 still out. If a project is archived and equipment is still out, it is listed in the Return form as \"archived, equipment still out\" only for people who can read that project; otherwise receive it from the request in Today, or scan the unit.",
      "Press Receive return, check the list and confirm. When everything sent is back, Still out shows 0. If it was already received on another screen, you are told it has already been returned and nothing is recorded again: reload the page. If the page says the return history or stock could not be loaded, do not assume nothing is out: reload.",
      "To clear a held unit, open it from Today under Do now with Inspect, press Inspect on the unit, and record its condition."
    ],
    "links": [
      {
        "label": "Today",
        "href": "/inventory"
      },
      {
        "label": "Stock",
        "href": "/inventory/stock"
      }
    ],
    "screens": [
      "/inventory/requests/[id]"
    ]
  },
  {
    "id": "inventory-return-elsewhere",
    "area": "inventory",
    "title": "Return equipment to a different warehouse, or with no return date",
    "keywords": [
      "return to another warehouse",
      "received at a different warehouse",
      "home warehouse",
      "no return date",
      "undated return",
      "equipment with no date",
      "missing unit",
      "retire a unit",
      "unit has no warehouse"
    ],
    "summary": "Equipment that is out with no return date is not lost and is never counted as late: Today lists it under No return date, and you receive it the same way as any return. A project's return is received at the warehouse where it physically arrives, even if it left from another one.",
    "steps": [
      "Open the return from Today or from Stock and receive it at the warehouse where it arrived.",
      "It is counted once, at that warehouse. A single unit keeps its original warehouse as its home until someone sends it back with a transfer; counted items are counted where they were received.",
      "A unit marked missing at its home warehouse and then found at another warehouse is recorded as Found there: it is counted once at the warehouse where it is found, its home stays the original warehouse, and the outstanding missing record is cleared once.",
      "A unit that has no warehouse recorded can be marked missing or retired only by a founder. Ask one if you see \"has no warehouse recorded\"."
    ],
    "links": [
      {
        "label": "Today",
        "href": "/inventory"
      },
      {
        "label": "Stock",
        "href": "/inventory/stock"
      }
    ],
    "screens": [
      "/inventory/stock"
    ]
  },
  {
    "id": "inventory-transfer-send",
    "area": "inventory",
    "title": "Send a transfer to another place",
    "keywords": [
      "transfer stock",
      "send to another warehouse",
      "move stock",
      "move equipment between warehouses",
      "transfer to another company",
      "in transit",
      "send to riyadh",
      "send to dubai",
      "which dubai",
      "shipping details",
      "who acts next"
    ],
    "summary": "A transfer moves stock from one warehouse to another. It is in transit, and available at neither warehouse, until the other warehouse receives it. Every warehouse is named with its company, for example Dubai · Enginious UAE, because two companies can each have a warehouse in the same city. A transfer never changes who owns the equipment.",
    "steps": [
      "Open the unit or the item in Stock and press Transfer stock, or press Transfer stock above the list. The warehouse you are working in is already filled in.",
      "Choose Send to. Read the company beside the warehouse name before you choose.",
      "Add what is going: scan or search for units; type the quantity of counted items.",
      "Press Review. Check From, To and Who acts next, then press Confirm and send.",
      "On Today the transfer waits under Waiting on someone else until the other warehouse receives it."
    ],
    "links": [
      {
        "label": "Stock",
        "href": "/inventory/stock"
      },
      {
        "label": "Today",
        "href": "/inventory"
      }
    ],
    "screens": [
      "/inventory/stock"
    ]
  },
  {
    "id": "inventory-transfer-receive",
    "area": "inventory",
    "title": "Receive a transfer",
    "keywords": [
      "receive transfer",
      "transfer arrived",
      "partial receipt",
      "only some arrived",
      "still in transit",
      "outstanding",
      "damaged in transit",
      "transfer from another company",
      "owned by",
      "receive against transfer",
      "open the transfer"
    ],
    "summary": "You receive against the transfer that was sent, so nothing is typed again. The form shows where it came from, where it is received, how many lines were sent, how many were already received and what is still in transit. Nothing is assumed to have arrived: you say whether everything came or only some of it. What you do not receive stays in transit and the transfer stays open.",
    "steps": [
      "On Today press Receive transfer on the row, or open the transfer and press Receive this transfer.",
      "Choose Everything still in transit arrived, or Only some of it arrived. Leaving the list empty is never read as everything: if you choose Only some, list what arrived, and the rest stays in transit on the same transfer until you receive it.",
      "For only some, add each line that came, type the quantity of counted items and choose the condition. The same item, quantity and condition listed twice is refused as a double entry and nothing is received; a different batch or condition is a separate line. Damaged is held for inspection.",
      "Press Review, then Confirm arrival. Read the result, for example 3 received, 1 held for inspection, 2 lines still in transit.",
      "Open the transfer to see what was sent, received and is still in transit, and who acts next."
    ],
    "links": [
      {
        "label": "Today",
        "href": "/inventory"
      },
      {
        "label": "Stock",
        "href": "/inventory/stock"
      }
    ],
    "screens": [
      "/inventory/transfers/[id]"
    ]
  },
  {
    "id": "inventory-receive-stock",
    "area": "inventory",
    "title": "Receive a new delivery, owned or rented",
    "keywords": [
      "receive stock",
      "new stock",
      "delivery arrived",
      "bought equipment",
      "rented equipment",
      "rental",
      "owned or rented",
      "serial numbers",
      "goods in",
      "supplier"
    ],
    "summary": "Receive stock records new equipment on the shelf at one warehouse of one company. Items tracked one by one get their own ID and label; counted items get a quantity. You always say whether it is owned or rented: rented stock goes back to its supplier and never adds to what the company owns.",
    "steps": [
      "Open the item in Stock and press Receive stock: the item and your warehouse are already filled in. Or press Receive stock above the list and search for the item.",
      "Choose Owned or Rented. For rented, add the supplier, its reference and the date it has to go back.",
      "Type how many arrived. Serial numbers, condition and cost are under More details.",
      "Press Review, check the list and confirm. Print the new labels from the item.",
      "If the item is not in the list yet, add the item first, then receive it."
    ],
    "links": [
      {
        "label": "Stock",
        "href": "/inventory/stock"
      }
    ],
    "screens": [
      "/inventory/stock"
    ]
  },
  {
    "id": "inventory-give-return",
    "area": "inventory",
    "title": "With people: give out and receive back",
    "keywords": [
      "give equipment",
      "issue equipment",
      "issue to employee",
      "with people",
      "who has it",
      "receive return from employee",
      "return my equipment",
      "my equipment",
      "equipment assigned to me",
      "employee equipment request",
      "hand back",
      "left the company"
    ],
    "summary": "The warehouse gives equipment to an employee and receives it back; the employee sees it under My equipment. Start from what already knows the most: the unit, the employee's request, or the person's row under With people. A return lists what the person still holds; you add what came back and choose its condition. What you do not add stays with them.",
    "steps": [
      "To give: open the unit in Stock and press Give equipment, or open the employee's request and press Give equipment. Choose the person once.",
      "To receive: open Stock, With people, and press Receive return on the person's row.",
      "Add each item that came back and choose its condition. Damaged is held for inspection.",
      "Press Review and confirm. Read the result, for example 2 returned, 1 available, 1 held for inspection, 1 still out.",
      "Employees: to return something, hand it to the warehouse. It leaves My equipment when the warehouse records it."
    ],
    "links": [
      {
        "label": "Stock",
        "href": "/inventory/stock"
      },
      {
        "label": "My equipment",
        "href": "/inventory/mine"
      },
      {
        "label": "Equipment requests",
        "href": "/inventory/requests"
      }
    ],
    "screens": [
      "/inventory/mine"
    ]
  },
  {
    "id": "inventory-find-equipment",
    "area": "inventory",
    "title": "Where is it, who has it, is it available",
    "keywords": [
      "where is it",
      "who has it",
      "is it available",
      "find a unit",
      "stock list",
      "available here",
      "not available",
      "held or damaged",
      "in transit",
      "out for repair",
      "missing",
      "mark missing",
      "send for repair",
      "kit",
      "pack a kit",
      "unit history"
    ],
    "summary": "Stock lists every item with how many are available at the warehouse you chose. Open an item for its units, or scan a label. A unit says where it is now, who has it, whether it is available and what to do next. Damaged equipment and equipment held for inspection are not available until a warehouse operator inspects them.",
    "steps": [
      "Open Stock and check the company and warehouse at the top.",
      "Search by name, model, serial number or ID, or press Scan a label.",
      "Open the item, then a unit. Read Where is it now, Who has it, Is it available and What to do next.",
      "Use the first button for the next step. Repairs, missing or found equipment, kits and write-offs are under More actions.",
      "A row that says not available: held or damaged has units waiting for Inspect."
    ],
    "links": [
      {
        "label": "Stock",
        "href": "/inventory/stock"
      },
      {
        "label": "Scan",
        "href": "/inventory/scan"
      }
    ],
    "screens": [
      "/inventory/stock"
    ]
  },
  {
    "id": "inventory-history",
    "area": "inventory",
    "title": "History: read what happened and when",
    "keywords": [
      "history",
      "movements",
      "what happened",
      "who moved it",
      "when was it sent",
      "correct a mistake",
      "correction",
      "check a transaction",
      "transfer sent",
      "transfer received",
      "reconcile"
    ],
    "summary": "History lists every movement of stock, newest first: when, what happened, how much, from where to where, who recorded it, and the project, person or request it was for. A transfer shows both warehouses with their companies and links to the transfer. Nothing in History is deleted: a mistake is put right by a new entry that names the one it corrects.",
    "steps": [
      "Open History. Filter by what happened, location, company or dates.",
      "Open a row for its lines, its note and the related request or transfer.",
      "On a transfer row press Open the transfer to see what was sent, received and is still in transit.",
      "To put right a counted quantity recorded by mistake, open its entry and use Correct this entry. People who may confirm stock can do this.",
      "Use Check a transaction when a save may not have gone through."
    ],
    "links": [
      {
        "label": "History",
        "href": "/inventory/history"
      }
    ],
    "screens": [
      "/inventory/history"
    ]
  },
  {
    "id": "inventory-setup",
    "area": "inventory",
    "title": "Warehouses and bins, tracking and getting stock in",
    "keywords": [
      "warehouses and bins",
      "bins",
      "bin",
      "locations",
      "how is it tracked",
      "individual",
      "counted",
      "consumable",
      "categories",
      "opening count",
      "cycle count",
      "sharing between companies",
      "reference code",
      "earlier asset register",
      "administration"
    ],
    "summary": "This screen has four parts, in the order you need them: Warehouses and bins, Items and tracking, Getting stock in, and Administration for things needed now and then. It opens on the company of the warehouse you last worked in. Founders add warehouses; people who manage items add items, categories and bins.",
    "steps": [
      "Warehouses and bins: add a warehouse, then press Add bins on its row.",
      "Items and tracking: press Add item, name it and choose how it is tracked. Only the fields that way needs are shown.",
      "Getting stock in: press Receive stock for new deliveries. It opens with your warehouse filled in.",
      "Administration: the company record, sharing between companies, opening stock and counts, corrections and the earlier asset register.",
      "Each change says what it does before you confirm it."
    ],
    "links": [
      {
        "label": "Setup",
        "href": "/inventory/manage"
      },
      {
        "label": "Stock",
        "href": "/inventory/stock"
      },
      {
        "label": "People & Access",
        "href": "/people-access"
      }
    ],
    "screens": [
      "/inventory/manage"
    ]
  },
  {
    "id": "inventory-labels-scan",
    "area": "inventory",
    "title": "Labels and QR codes",
    "keywords": [
      "print labels",
      "qr label",
      "qr code",
      "scan a label",
      "scan",
      "camera",
      "type the code",
      "bin label",
      "label not found",
      "wrong label",
      "scan several"
    ],
    "summary": "Every unit has a permanent ID and a QR label; counted items can have a label for a bin. Scanning only finds the record: it never changes stock. You can always type the code instead of using the camera. A code that is not an Inventory label, or that is not available to you, is said so and nothing is added.",
    "steps": [
      "Press Scan a label on Today or Stock, or open Scan.",
      "Point the camera at the QR code, or type the code printed on the label.",
      "To handle several, add each code to your list on Scan, then continue to one form for all of them.",
      "To print, open the item or unit in Stock and choose Print label, or Print labels for all units.",
      "Inside a form, scanning adds the item to the list. Counted items still need their quantity typed."
    ],
    "links": [
      {
        "label": "Scan",
        "href": "/inventory/scan"
      },
      {
        "label": "Stock",
        "href": "/inventory/stock"
      }
    ],
    "screens": [
      "/inventory/scan",
      "/inventory/labels"
    ]
  },
  {
    "id": "people-leave",
    "area": "people",
    "title": "Ask for leave and see your balance",
    "keywords": [
      "leave",
      "request leave",
      "came back early",
      "early return",
      "annual leave",
      "holiday request",
      "time off",
      "leave balance",
      "sick leave",
      "new leave request",
      "day off"
    ],
    "summary": "Your own leave balances and requests are on the My Leave page, and a new request starts from there. The Recovery Leave figure is the number of days you can actually use now; a Recovery day past its expiry date is not counted, even if it has not yet been removed from the list. A new rejection always has a reason, typed by the approver for you to read. After a rehire your balances start fresh; HR and Finance handle anything left from before. JARVIS cannot read or change leave: use the screens.",
    "steps": [
      "Open My Leave. Came back early from leave that has started? Use I came back early on that request (in Poland a half day goes to HR to work out the hours): what you have typed stays if you change the status filter, but it is not sent until you send it; your manager confirms, then HR verifies, and only then do the unused days go back. Clocking in alone returns nothing.",
      "Press the button for a new request, choose the type and dates, and read What this request uses before you send it (see What a leave request will use, and advance leave). If the kind of leave you need is not in the list, open Leave type missing? under the list: it names the HR Admins to speak to in private. Do not use Annual Leave instead.",
      "Under a request's status, \"Awaiting approval.\" means it is with an approver now. \"Not confirmed with an approver yet.\" means the page could not confirm that: refresh, and ask HR if it stays that way.",
      "A rejected request shows \"Reason given:\" with the approver's words, or \"No reason was recorded\". An Annual Leave balance below zero is shown as advance leave outstanding.",
      "A waiting request may also say what else it waits for: reassignment (HR names a reviewer and your request is kept), HR agreeing to an advance, or HR deciding a Recovery Leave exception. A line starting \"Next: HR must agree\" or \"Next: Finance must agree\" means that person acts before your reviewer can approve; there is nothing you need to do. The card Your Recovery Leave credits lists each credit with its last usable date."
    ],
    "links": [
      {
        "label": "My Leave",
        "href": "/leave"
      },
      {
        "label": "New leave request",
        "href": "/leave/new"
      }
    ],
    "screens": [
      "/leave",
      "/leave/new"
    ]
  },
  {
    "id": "people-clock",
    "area": "people",
    "title": "Clock in and out",
    "keywords": [
      "clock in",
      "clock out",
      "attendance",
      "check in",
      "check-in",
      "check out",
      "timesheet",
      "working hours"
    ],
    "summary": "Your own clock in and clock out are on My Attendance Clock; your own attendance record is on My Attendance.",
    "steps": [
      "Open My Attendance Clock to clock in or out. It confirms what was recorded and the time. If it says it is checking whether you clocked in or out, wait: it then says what was recorded. Press again only when it says to.",
      "Open My Attendance to see your record.",
      "If either page says \"Could not load\", it is a loading problem, not an empty record or a status of Not clocked in: press Try again before clocking in or out. The clock page says the same when you have an open session whose current work mode it cannot find; if Try again does not clear it, ask HR to check today's session."
    ],
    "links": [
      {
        "label": "My Attendance Clock",
        "href": "/attendance-clock"
      },
      {
        "label": "My Attendance",
        "href": "/attendance"
      }
    ],
    "screens": [
      "/attendance-clock",
      "/attendance"
    ]
  },
  {
    "id": "people-claims",
    "area": "people",
    "title": "Expense claims",
    "keywords": [
      "expense",
      "expenses",
      "reimbursement",
      "reimbursements",
      "claim",
      "claims",
      "receipt",
      "expense claim",
      "refund"
    ],
    "summary": "Your expenses are on the My Reimbursements page. You send one receipt with one Submit, and the line under the form says who receives it.",
    "steps": [
      "Under Add expense choose Internal company or Project (tick The job is not listed if needed), add the receipt, date, amount, currency and what it was for, then press Submit. The line above the button says who gets it. Without a receipt, or for a company card, company bill or cash advance (which pay nothing to you), use More options. The date of a cost must fall within your employment: one from before your last day can be sent later, one dated after it is refused even if your account still works.",
      "For many receipts or a spreadsheet, press Several receipts or a spreadsheet. A name, payment method or file the screen cannot match waits for you to choose it in that row; the other rows can be sent. Send stops and shows you if anything changed since the preview. Files stay on your device, so choose them again if you come back later. An unfinished import is kept; press Discard to give it up (rows already sent stay). If it changed in another tab since the list was shown, nothing is removed: look at the latest version, then discard. If a file was uploaded but no expense uses it, Unused uploads lists it after an hour and removes it only when you press the button.",
      "My expenses shows the status and who it is with. A project cost is checked by the project manager and then Finance; an internal cost by your manager and then Finance. If it is returned, open it, fix what the reason asks and send it again. If someone else entered an expense you paid, open it and confirm it or send it back. A project manager or Finance can also enter a cost for someone who has left, dated while they were employed: under More options, type their exact name or employee number and press Find. Because that person cannot sign in, whoever entered it opens it, checks it with them and records how and when they confirmed; a different Finance person then clears it. Their access is not turned back on. If the date turns out to be outside their employment and neither they nor whoever entered it can act, Finance of the company who had no part in it sees Resolve expense instead: read the date message and, if the recorded dates are right, press Reject expense with a reason. If the dates are wrong, HR corrects them first. Nothing is paid, and the expense, receipt and history are kept. Once an expense is saved as a draft, the person it is for stays fixed: open the saved draft to finish it, or press Start a separate entry for someone else. If a Submit could not be confirmed, press it again: nothing is entered twice, and if what was saved differs or was returned, nothing is changed until you open the saved expense.",
      "A cleared expense says where it stands on payroll, or that it was reimbursed directly with its proof; sent payroll is not proof of payment. Found something later? Use Add new evidence, or on a rejected expense send it again with the new evidence. Withdraw keeps the record. Claims sent before this change keep their old approval and Cancel claim; an older draft must be given a project or Internal company before sending.",
      "If you check or clear expenses: a divided cost shows you only your part. Finance cannot clear an expense they paid, entered, checked, split or converted; HR or Finance can authorise a global CEO or CTO as Finance cover for it. Whoever prepared it can still record or correct the exchange and project rates; it waits under Waiting for you as Record the rate. Outside an approved budget it goes to an authorised approver. If the page says it could not confirm a change, refresh and read the status first. In Reports & Statements, Reimbursements, a manager sees only the part of a divided cost they check, marked your part, and nothing where they check none. Totals keep money on a payroll run apart from direct reimbursements, company card, company bills and cash advances. Project Manager entering final expenses: on a line paid from an advance, Which receipt is this? asks you to pick the receipt entered for that purchase, or None of these for a separate purchase, so the project counts it once. Give each receipt its own line."
    ],
    "links": [
      {
        "label": "My Reimbursements",
        "href": "/reimbursements"
      },
      {
        "label": "Reports & Statements",
        "href": "/reports"
      }
    ],
    "screens": [
      "/reimbursements",
      "/reimbursements/import",
      "/projects/[id]/budget"
    ]
  },
  {
    "id": "people-access",
    "area": "people",
    "title": "Getting access to a module",
    "keywords": [
      "access",
      "no access",
      "permission",
      "can't see",
      "cannot see",
      "give me access",
      "who can give access",
      "module access",
      "grant access",
      "why can't i",
      "not allowed"
    ],
    "summary": "Access to a module (Sales, Projects, Inventory and so on) is given by the people who manage People & Access: a System Administrator, an HR Admin, or a module access manager. If a screen says you do not have access, ask one of them. JARVIS cannot change anyone's access.",
    "steps": [
      "Open People & Access if you manage access, or ask the person who does."
    ],
    "links": [
      {
        "label": "People & Access",
        "href": "/people-access"
      }
    ],
    "screens": [
      "/people-access"
    ]
  },
  {
    "id": "people-country-appointments",
    "area": "people",
    "title": "Appoint or end a country CEO or CTO",
    "keywords": [
      "country ceo",
      "country cto",
      "appoint a ceo",
      "appoint a cto",
      "end an appointment",
      "scoped ceo",
      "ceo of one company",
      "who can appoint",
      "global ceo",
      "global cto",
      "fixed posts"
    ],
    "summary": "The global CEO and global CTO are two fixed posts that nobody can change from Enginious OS. Only the global CEO or CTO can appoint, change or end a country CEO or CTO for one company, and either can do it alone. A System Administrator who is not the CEO or CTO cannot. If the CEO or CTO also holds System Administrator, they can still do it alone.",
    "steps": [
      "Open Country appointments from People & Access (the link is in the page header, or in the sidebar and on a notice if you are a founder without wider People access). If the page says only the CEO and CTO can appoint, ask one of them. Press Back to People & Access to return. If the list says it could not load people, press Try again. The role list on a person's page does not offer CEO or CTO, and a CEO or CTO role there has no revoke button.",
      "Choose the person, choose CEO or CTO of one company, choose the company and press Appoint.",
      "To end one, press End appointment beside it and confirm. The record is kept in the history, and deactivating the person does not remove it. A country appointment gives no global rights and no access to another company.",
      "If a page or an account deletion says a post is fixed, nothing was changed. The owner has a separate, recorded procedure for the rare case where a global post must move."
    ],
    "links": [
      {
        "label": "Country CEO and CTO appointments",
        "href": "/people-access/appointments"
      }
    ],
    "screens": [
      "/people-access/appointments"
    ]
  },
  {
    "id": "people-add-department",
    "area": "people",
    "title": "Add a department and give it to someone",
    "keywords": [
      "department",
      "add department",
      "create department",
      "new department",
      "department list empty",
      "no departments",
      "assign department",
      "change department",
      "job and department",
      "reporting manager"
    ],
    "summary": "An HR Admin adds departments for their own company in People & Access, on a person's Job & department tab. A new department joins that company's list and is selected for the person on screen; it is given to them only when Save job details is pressed. A name already used in the company is refused. If the screen says departments could not be loaded, reload the page; that is not the same as having none. Departments cannot be renamed or removed here yet.",
    "steps": [
      "Open People & Access and choose an employee of your company.",
      "Open the Job & department tab.",
      "Under Add a department, type the name and press Add department.",
      "Check the Department list shows it selected, then press Save job details.",
      "For the next person, choose the department from the list and press Save job details."
    ],
    "links": [
      {
        "label": "People & Access",
        "href": "/people-access"
      }
    ],
    "screens": [
      "/people-access"
    ]
  },
  {
    "id": "people-operations-manager-access",
    "area": "people",
    "title": "Make someone an Operations Manager, or stop it",
    "keywords": [
      "operations manager access",
      "make someone operations manager",
      "who can open operations",
      "remove operations manager",
      "take away operations access",
      "operations manager profile"
    ],
    "summary": "Operations Manager is given per company, inside a person's Projects access, by a Projects founder or someone who manages Projects access. It opens Operations for that company, lets the person assign Project Managers, read every project of the company and use its project chats. It gives nothing in Sales, Finance, HR or the warehouse, and they cannot manage a project or its tasks.",
    "steps": [
      "Open People & Access, find the person and open their Projects access; check Access for company.",
      "Under Working profile choose Operations Manager.",
      "Read Review before saving, then press Save changes. They see Operations on their next page.",
      "To stop it, choose another profile such as Project directory viewer, review and press Save changes.",
      "It ends on their next page: Operations and the company's project chats close for them."
    ],
    "links": [
      {
        "label": "People & Access",
        "href": "/people-access"
      }
    ],
    "screens": [
      "/people-access"
    ]
  },
  {
    "id": "people-add-employee",
    "area": "people",
    "title": "Add an employee",
    "keywords": [
      "add employee",
      "new employee",
      "create employee",
      "new hire",
      "add a person",
      "onboard employee",
      "onboarding",
      "hire",
      "employee number",
      "add staff"
    ],
    "summary": "An HR Admin adds an employee from the Employees list. Choose the company first: its country and currency are used for the new person, so you never type them. You enter the name and hire date once; the employee number is given automatically when you save (the next in one series shared by every company, such as E007, and it stays with the person). You may add the contract and salary now or later. Leave balances are confirmed afterwards, on the Leave tab. Pressing twice never creates a second person.",
    "steps": [
      "Open Employees and press Add employee. A company with no employees yet also has Add employee on its own card on My Day, which opens the form with that company already chosen (you can change it).",
      "Choose the company, then fill in the name and hire date. Do not look for an employee number field: it is assigned when you save.",
      "Add the job, department, manager, contract and salary if you have them; leave the rest for later. Leave balances are confirmed after the person is added.",
      "Press the button at the bottom. The Onboarding page for that person opens (see Finish onboarding a new employee below)."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      },
      {
        "label": "Add employee",
        "href": "/employees/new"
      }
    ],
    "screens": [
      "/employees/new"
    ]
  },
  {
    "id": "people-employee-remaining-steps",
    "area": "people",
    "title": "Finish a new employee's remaining steps",
    "keywords": [
      "finish onboarding",
      "remaining steps",
      "what is left",
      "incomplete employee",
      "resume onboarding",
      "continue adding employee",
      "contract missing",
      "salary missing",
      "opening balances",
      "confirm leave balances",
      "needs attention",
      "what is missing for employee"
    ],
    "summary": "A new employee's profile lists what is still to do: contract, salary, documents, Confirm leave balances (it stays on the list until it is done, but it never stops you adding or setting up the person) and the account invitation. The list is worked out from what is already saved, so you can leave at any point and come back, on any device, to the same person. The Employees list flags the same people under Needs attention.",
    "steps": [
      "Open Employees, find the person by name or employee number, and open them. Rows marked Needs attention are the ones with steps left.",
      "On the Overview, press the button beside a step. The form opens with the person and company already filled in.",
      "Save it; the step is marked done when you return to the Overview.",
      "A step that does not apply to this person says Not applicable."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]"
    ]
  },
  {
    "id": "people-confirm-leave-balances",
    "area": "people",
    "title": "Confirm an employee's leave balances",
    "keywords": [
      "confirm leave balances",
      "confirm balances",
      "opening balance",
      "opening leave balance",
      "leave days remaining",
      "annual leave days left",
      "recovery days left",
      "leave balance pending",
      "balance needs review",
      "correct leave balance",
      "new starter leave",
      "fresh start",
      "imported balance",
      "unclassified recovery"
    ],
    "summary": "An HR Admin confirms, once per person, the Annual Leave balance left and the Recovery Leave days spendable, in two separate groups on one card. Employees shows Pending, Confirmed or Needs review under Leave balances, with a filter. Adding an employee never waits for it.",
    "steps": [
      "From Employees, filter Leave balances to Pending or Needs review and press the status beside the person (or, for a new hire, press Confirm leave balances on their Onboarding page, or open their Leave tab). The status word is a link to that person's card, which sits under the balance summary and shows Annual and Recovery separately with the one that is next. Beside each box, before you type, it shows what the records show. For Annual Leave, type the balance left after leave already taken and before approved future leave: the days credited minus the days already used. Approved leave for later dates is not taken off. It shows that figure as the OS figure to compare, then Already reserved for future approved leave, Available now, and Pending requests (separate, not reserved, not counted). Example: 30 credited, 8 used, 5 approved for later: type 22, available now is 17, and confirming 22 posts nothing. Type another amount and the card shows the exact signed difference that would post. If the records hold no history for the person, the starting figure is unknown: the card suggests no number, so check your own records. Recovery Leave shows the days spendable. The date starts at the one the system suggests: today in the person's own calendar, or the joining date for a first-time confirmation; an earlier date is accepted only when it can be rebuilt reliably. If the balances for a date cannot be loaded, the card says so and shows no figures for that date until you retry.",
      "Type the figures, up to 400 days. An empty box leaves that kind unconfirmed; 0 confirms zero. Confirm 0 and 0 for a new starter appears only while a fresh start is allowed: never after a confirmation was saved, and it never fills a Recovery zero when the person already has Recovery history. If Recovery is higher than the spendable days, give each extra part with its earned or expiry date, adding up exactly (an expired part cannot be added, and the earned date cannot be after the expiry date), or tick that you have no dates and the days stay unclassified for review. A lower Recovery figure is accepted only when it comes off one credit; otherwise the form says what is possible for those days. Some Recovery days have no reduction action in OS: leave the figure and tell the owner.",
      "Press Preview: the balance in the records, your figure, the exact difference, the date and the balance afterwards. What you previewed is exactly what is saved: if you change the date, a figure or the dates, or the result changes, the preview is discarded and you preview again (a preview also expires after 15 minutes). For dated Recovery parts it shows each part's earned and expiry date as the system works them out (an earned date alone takes its expiry from the Recovery window rule); if any part's date, amount or expired state is different when you save, nothing is saved and you preview again. Days already reserved are not subtracted again, and a match posts nothing. Do not approve a real request to test it.",
      "Give a reason when asked (always for a correction), tick the box and press Confirm. If a figure you typed differs from the records, the change is recorded and the employee is told. A figure that adds days is applied by you; one that takes days away waits for the employee to confirm it or for a reviewer (see A leave balance correction and the employee's review). To correct a saved confirmation, open the same card (it says Correct a confirmed balance), type the corrected figures, preview and give a reason. Saving stores a baseline; it does not switch any job on. The card shows, in the system's own words, what each job would do next and whether it is on: some people never confirmed may still be accrued once the owner switches the monthly job on, others are held. JARVIS cannot confirm or change balances: use the screens.",
      "Recovery days without dates show a section on the same card. Enter each part's earned or expiry date and press Preview classification: it shows each part, the spendable Recovery days before and after, and what the later expiry run records. A part that has already expired is not spendable and you must tick that part yourself; nothing is ticked for you. Give the reason and press Classify these days. It happens once and never adds days twice. If the connection drops while saving, press the same button again: a save that already went through comes back as Already saved with the saved figures and posts nothing more; if the card says the request was already used for different figures, open the Leave card to check what was saved before trying again. Annual Leave confirmation stays available meanwhile."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees",
      "/employees/[id]"
    ]
  },
  {
    "id": "people-change-job-or-pay",
    "area": "people",
    "title": "Change someone's job title or pay",
    "keywords": [
      "change salary",
      "raise",
      "pay rise",
      "salary increase",
      "promotion",
      "change job title",
      "new job title",
      "schedule a salary change",
      "change pay",
      "effective date",
      "pay history",
      "scheduled change"
    ],
    "summary": "One form on the Employment tab (Change salary on Compensation opens it too). Today or earlier applies now; a later date is scheduled. Nobody changes their own job or pay. A salary or allowance raise or change first needs a CEO or CTO for all companies to authorise the exact amounts and date on Approvals, then Finance checks and applies it: nothing changes before both, and different amounts need a new authorisation.",
    "steps": [
      "Open the person and go to the Employment tab, or press Change salary on the Compensation tab.",
      "Enter the new job title and/or the new pay, and the date it takes effect.",
      "Read the line beside the button, which says what will happen on save, then save.",
      "Check the Current terms, Scheduled changes and History lists. After the date, the change should be in Current terms.",
      "If the pay you entered was a mistake, do not record a raise: use Correct pay record (see Correct a mistaken pay record below). If a scheduled change says Held for review, pay was changed after it was scheduled and nothing was applied: read the reason, cancel it (HR Admin) and record the change again from the current pay. If it is still under Scheduled changes after its date with no such label, tell your System Administrator."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]"
    ]
  },
  {
    "id": "people-renew-document",
    "area": "people",
    "title": "Add or renew a document",
    "keywords": [
      "add document",
      "renew document",
      "passport expired",
      "visa expiring",
      "document expiry",
      "emirates id",
      "iqama",
      "labor card",
      "upload document",
      "renew passport",
      "expired document",
      "identity document"
    ],
    "summary": "All documents are added in one form on the person's Documents tab. The type you choose decides what is asked: an identity document needs its number, a visa or labor card needs a file and an expiry date. To renew, press Renew beside the expired or expiring document: the form opens with the person and type filled in and the earlier number copied, and the earlier document stays in the history.",
    "steps": [
      "Open the person and go to the Documents tab.",
      "Press Add document (or Renew beside an existing one) and choose the type.",
      "Fill in what the type asks for and attach the file if it is required. A file can be a PDF, JPEG, PNG or WebP of up to 10 MB; the form refuses another type or a bigger file beside the field before anything is sent.",
      "Save. Identity documents are visible only to the person and their HR Admin. If saving fails, read the message under the file field and press the button again: it never creates a second document. If a message beside the file says this file wasn't saved, it names the button to press (for example Press Add document to try again): the other details you entered are still there and the chosen file is sent afresh.",
      "If an identity document shows No file attached, an HR Admin presses Attach file on that row and chooses the scan. It is added to the same document; the number and dates do not change, and a document that already has a file cannot be replaced this way."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]"
    ]
  },
  {
    "id": "people-find-access-record",
    "area": "people",
    "title": "Find someone's account and module access",
    "keywords": [
      "invite employee",
      "employee login",
      "account invitation",
      "no login",
      "link account",
      "give module access",
      "employee access",
      "where do I give access",
      "people and access from profile"
    ],
    "summary": "Employment details and access are kept apart: saving an employee never changes an invitation or what they can open. From the person's profile, the Account, HR roles and module access card opens People & Access on that person, and says which company and modules a change would affect. Only a System Administrator sends invitations; an HR Admin links an account that already exists.",
    "steps": [
      "Open the employee's profile and find Account, HR roles and module access on the Overview.",
      "Press Open People & Access. The person is already chosen.",
      "Read the company and module named on the screen before changing anything, then save there."
    ],
    "links": [
      {
        "label": "People & Access",
        "href": "/people-access"
      },
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/people-access"
    ]
  },
  {
    "id": "people-hr-alerts-queue",
    "area": "people",
    "title": "Work through the HR Alerts queue",
    "keywords": [
      "alerts",
      "hr alerts",
      "hr queue",
      "needs action",
      "due soon",
      "acknowledged",
      "mark as seen",
      "probation due",
      "contract ending",
      "document expiring",
      "document expired",
      "expiry",
      "renew passport",
      "attendance exception"
    ],
    "summary": "Alerts is the HR work queue: contracts ending, probation reviews, document expiries, attendance exceptions, Recovery Leave alerts and AI suggestions waiting for a decision, in three groups: Needs action, Due soon and Acknowledged. Each row names the employee and company, what is wrong, its date and who acts next, with one button that opens the exact record. Mark as seen only records that you looked; the item stays until the record itself is fixed. Ends of employment cannot be marked.",
    "steps": [
      "Open Alerts and narrow it by company or type if you need to.",
      "Press the button on a row. It opens the exact record: the renewal form, the Employment tab, or the register on that day.",
      "Fix the record there (renew the document, record the contract change, correct the attendance day), then use the link at the top of the page to return to the same company and filters.",
      "If it cannot be fixed yet, an HR Admin presses Mark as seen. The item moves to Acknowledged and stays listed, with its link, until the record is fixed."
    ],
    "links": [
      {
        "label": "Alerts",
        "href": "/alerts"
      }
    ],
    "screens": [
      "/alerts"
    ]
  },
  {
    "id": "people-attendance-review",
    "area": "people",
    "title": "Review an attendance day that needs review",
    "keywords": [
      "attendance register",
      "resolve",
      "open session",
      "forgot to clock out",
      "never clocked out",
      "work on leave",
      "needs review",
      "no record",
      "rest day",
      "absent",
      "attendance exception",
      "recovery window",
      "verify recovery window",
      "clock records differ",
      "manual entry differs"
    ],
    "summary": "The attendance register leads with Needs review: days where a manual entry and the clock records differ, a recovery window waits for HR to verify it, or an HR alert is open. A day with nothing recorded says No record on a working day and Rest day on a weekly rest day or public holiday. It says Absent only when the day was recorded as absent. Clock status (Clocked in, Clocked out, Not started) is a separate fact.",
    "steps": [
      "Open the Attendance register, or the Attendance tab on the person's profile.",
      "Choose Open this day on a Needs review row. The register opens on that company and date with the person's row open.",
      "Read the sessions behind the day and use Edit to correct the original record.",
      "Reload the page. A corrected day leaves Needs review, and leaves Alerts too."
    ],
    "links": [
      {
        "label": "Attendance register",
        "href": "/attendance"
      }
    ],
    "screens": [
      "/attendance",
      "/employees/[id]"
    ]
  },
  {
    "id": "people-attendance-manual-correction",
    "area": "people",
    "title": "Change a manual attendance entry",
    "keywords": [
      "manual attendance",
      "manual daily entry",
      "previous register",
      "correct attendance",
      "change attendance entry",
      "attendance correction history",
      "reason for change"
    ],
    "summary": "The manual daily entry is the previous register, opened from the Attendance register for one company and date; HR Admins use it. Changing an entry someone already typed needs a reason. The old and new values, who changed it, when, the reason and any effect on Recovery Leave are kept. Clock corrections are a separate step with their own history. Unsaved rows are kept while you filter; only rows on screen are saved.",
    "steps": [
      "Open the manual daily entry for the date and change only the rows that need it. Rows left as they were are not saved again.",
      "Give each person's own reason where asked. Share one only with Use for these entries.",
      "Press Save all. Corrections for this date, under the list, shows what was changed, by whom and why."
    ],
    "links": [
      {
        "label": "Attendance register",
        "href": "/attendance"
      }
    ],
    "screens": [
      "/attendance"
    ]
  },
  {
    "id": "people-attendance-resolve-open",
    "area": "people",
    "title": "Resolve a clock-in that was never closed",
    "keywords": [
      "resolve",
      "open session",
      "forgot to clock out",
      "never clocked out",
      "still clocked in",
      "missed clock out",
      "close session",
      "overnight"
    ],
    "summary": "A register row whose clock-in started on an earlier day shows \"Since 14 Dec, 9 AM · Open 4d 2h\" and Resolve, even if it was only last night (for example 11:50 PM, seen after midnight). A clock that started today shows only \"since 09:00\". Resolve opens that session on the same screen.",
    "steps": [
      "Choose Resolve (or Resolve the open session on its Alerts row).",
      "The finish date starts on the original day; for overnight work pick the next day. Enter the actual finish time and a reason. Forgot to clock out fills the reason.",
      "Choose Close session, then Done. Later dates with no work, record or leave may be offered: choosing one opens Add missing attendance with that date already selected and the times blank. Enter times only if the person really worked that day. If the clock was closed exactly at midnight, the next day is offered too. Once saved, the optional dates refresh and the Resolve panel says the session is now closed."
    ],
    "links": [
      {
        "label": "Attendance register",
        "href": "/attendance"
      },
      {
        "label": "Alerts",
        "href": "/alerts"
      }
    ],
    "screens": [
      "/attendance",
      "/alerts"
    ]
  },
  {
    "id": "people-attendance-work-on-leave",
    "area": "people",
    "title": "Recorded work on approved leave",
    "keywords": [
      "work on leave",
      "worked on annual leave",
      "recovery leave overlap",
      "recorded work leave day",
      "leave review cue"
    ],
    "summary": "A row can say \"Recorded work (8h 10m) on approved Annual Leave\" (or Recovery Leave) in Needs review. Hours count on each day they fall on; a clock still open is \"Open clock\", never counted; half days are not flagged. HR Admin can open Review (next topic); the manager confirms the work first. A reviewed row shows \"Reviewed: kept (no leave restored)\", \"Reviewed: restored half a day\" or \"Reviewed: restored one day\" and leaves Needs review for that reason; if the status cannot load, the row says so and stays.",
    "steps": [],
    "links": [
      {
        "label": "Attendance register",
        "href": "/attendance"
      }
    ],
    "screens": [
      "/attendance"
    ]
  },
  {
    "id": "people-attendance-review-work-on-leave",
    "area": "people",
    "title": "Review work done on approved leave",
    "keywords": [
      "review work on leave",
      "restore leave",
      "restore half day",
      "restore one day",
      "keep leave charge",
      "worked on approved leave",
      "give back annual leave",
      "leave day review"
    ],
    "summary": "Only an HR Admin of the person's company can do this, never for their own leave. The manager confirms the work first, on Approvals; HR restores at most that. On a register row that says work was recorded on approved leave, choose Review. The panel shows the original charge, how it was paid for, the time recorded on that day and, for information only, any related Recovery Leave window (that time is not proof of an earned credit). Nothing is ever refunded automatically from clocked hours.",
    "steps": [
      "Choose Review and read the facts, including the Manager's confirmation line. If it says the manager has not confirmed yet, ask them to confirm on Approvals first: until then you can only Keep.",
      "If the day can be changed, choose Keep (no leave given back), Restore half (0.5 day) or Restore one day, and enter the reason. The reason is required and kept in the audit history.",
      "Choose Continue, read the sentence, then Confirm. If the day's records changed after you opened it, reload and review again. A decision cannot be changed. Saving the same choice twice records it once. The person is not notified. The row then says Reviewed (kept, restored half a day or restored one day); it stays in Needs review only if a Recovery window for that day still waits for HR to verify it, which is a separate check.",
      "If the panel says \"Review only\", no change can be made there. This covers Recovery Leave, half days, any public holiday (even one that was charged), days paid from more than one source, work that may already be covered by Recovery credit (a window with no credit, request or entitlement does not count), an open clock, overlapping or edited records and requests already adjusted. The panel gives each reason in plain words. Speak to the person and use HR's normal adjustment process.",
      "If the panel says it could not load, try again; do not assume nothing is there."
    ],
    "links": [
      {
        "label": "Attendance register",
        "href": "/attendance"
      }
    ],
    "screens": [
      "/attendance"
    ]
  },
  {
    "id": "people-onboarding",
    "area": "people",
    "title": "Finish onboarding a new employee",
    "keywords": [
      "onboarding",
      "invite employee",
      "send invitation",
      "give access",
      "hr role",
      "assign role",
      "employee role",
      "reporting manager role",
      "module access",
      "review access",
      "resume onboarding",
      "new hire access",
      "who can finish",
      "employee login"
    ],
    "summary": "Onboarding is one page for one person, opened when you add an employee. It lists six steps: Add employee, Complete profile, Invite, HR roles, Module access and Review. Each says if it is done, blocked or waiting, who can finish it and what to do next. An HR Admin of the employee's company can invite the login and give the Employee and Reporting Manager roles. You can leave and come back: nothing is repeated.",
    "steps": [
      "Open the employee's Onboarding page and read the next action at the top.",
      "Enter the work email in the plan and press Invite and link. An existing account is linked; no second invitation is sent.",
      "Choose the roles (Employee, Reporting Manager, or both) and the module access, and save the plan. Saving gives no access by itself.",
      "Open Review, tick the confirmation and apply what you are allowed to apply. HR Admin, Finance, CEO, CTO and System Administrator roles, and module access, are shown with who can apply them.",
      "Come back any time: the employee, invitation, roles and access already given are reused."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]/onboarding",
      "/employees/[id]"
    ]
  },
  {
    "id": "people-correct-pay",
    "area": "people",
    "title": "Correct a mistaken pay record",
    "keywords": [
      "correct pay record",
      "wrong salary",
      "salary entered by mistake",
      "joining date salary",
      "fix opening salary",
      "correct effective date",
      "pay history correction",
      "mistaken pay"
    ],
    "summary": "Use Correct pay record on the Compensation tab's history when an entry was wrong, for example the current salary entered with the joining date. Use Update pay for real raises, promotions and scheduled changes. The correction changes that entry in place; the original values stay in the audit trail with your reason and the date. HR Admin or Finance of the employee's company can correct a record, but never their own.",
    "steps": [
      "Open the person's Compensation tab and find the entry in the history.",
      "Press Correct pay record on that entry and change the amount, the allowances or the effective date.",
      "Read the old and new values, the pay in force today before and after, and any warnings, then enter the reason (5 to 500 characters).",
      "Save. If a scheduled pay change is based on the entry, cancel it first; the page says so.",
      "If the page says an approved payroll run or a final settlement is affected, tell Finance: nothing in payroll was changed and it needs a review."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]"
    ]
  },
  {
    "id": "people-payroll-figures",
    "area": "people",
    "title": "Reading a payroll run",
    "keywords": [
      "payroll figures",
      "net total",
      "hide figures",
      "show figures",
      "totals by currency",
      "partial total",
      "payroll list",
      "breakdown",
      "is an approved run paid",
      "approved or paid",
      "approved sent and paid",
      "figures hidden",
      "button off while figures are hidden"
    ],
    "summary": "Payroll shows a separate net total for each currency, as recorded on the run. Currencies are never added together. A total marked partial is not complete: it leaves out leave encashment that is recorded in days and has no money amount yet. Approving a run, sending it and paying it are separate things: Approved means the figures were agreed, Marked as sent records that the file was passed on, and neither one means anyone has been paid.",
    "steps": [
      "Open Payroll. The newest run shows its totals and where it stands; press Open the run for the lines.",
      "Press Hide figures while someone else can see your screen. Amounts and typed notes are covered in this browser tab only; nothing on the record changes, and it does not change who may see payroll.",
      "Press Show figures before you check a salary, record or replace an amount decision, add or change a line, ask for or decide an exception, forward a run to Finance or approve or return it. Those buttons stay off while figures are hidden. What you had already typed is still there."
    ],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll",
      "/payroll/[id]"
    ]
  },
  {
    "id": "people-payroll-hold",
    "area": "people",
    "title": "A payroll run says it is on hold",
    "keywords": [
      "payroll on hold",
      "payroll hold",
      "leave encashment",
      "days amount pending",
      "cannot submit payroll",
      "cannot approve payroll",
      "cannot mark as sent",
      "re-check for new lines",
      "payroll run cannot be approved"
    ],
    "summary": "A payroll run is held when it has a leave-encashment line, which is a number of days and not money yet, or when an eligible leave-encashment entry for the month has no line on the run. A held run cannot be submitted, approved at either step or marked as sent. The page and the Approvals screen say which case it is. JARVIS cannot change payroll: use the screens.",
    "steps": [
      "Open the run. Days of leave encashment are shown as \"N days - amount pending\" and are left out of every money total; the totals say \"partial\". Re-checking does not turn those days into money.",
      "If the message says a leave entry was added after the run was generated and the run is a draft, press Re-check for new lines. It adds the missing line once. Pressing it again adds nothing.",
      "If the run is already submitted or approved, Re-check is not offered. While it still waits for the Finance check or the final approval, it is returned with a reason so that HR can prepare it again; the leave entry is picked up by the next run for that month. An approved run cannot be rejected from the app: ask the administrator.",
      "The automatic leave-encashment line has no Delete. Do not delete lines or a whole run to clear a hold: the next run regenerates the line and holds again. Rejecting or deleting only restarts the run. The money value of leave encashment needs a separate rule that has not been agreed, so ask the owner.",
      "A run that was already marked as sent stays as history, with its original sent date. Days on it are a quantity, not a payment, and this page does not confirm that anything was paid."
    ],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll/[id]",
      "/approvals"
    ]
  },
  {
    "id": "people-payroll-not-with-approver",
    "area": "people",
    "title": "A payroll run is submitted but Finance does not have it",
    "keywords": [
      "payroll submitted nobody approving",
      "payroll stuck submitted",
      "send to finance",
      "send for approval",
      "payroll not in approvals",
      "payroll run not with finance",
      "finance cannot see payroll run"
    ],
    "summary": "Rarely, a payroll run shows as submitted but never reached Finance, because the connection dropped while it was being submitted. An HR Admin sends it from the run's own page.",
    "steps": [
      "Open Payroll and open the run. Where this run stands says \"With HR (submitted, not yet with Finance)\" and the page shows Send to Finance.",
      "Press Send to Finance once. The run goes to Finance for its check; its lines and amounts are not changed.",
      "If the page says \"We couldn't confirm the change. Refresh to check the status.\", refresh before pressing anything again. Once the run is with Finance the button is no longer shown.",
      "The button is not shown for a run that already has a decision, an approval or a sent date. Ask the administrator about such a run. While a run is on hold for leave encashment the button is shown but cannot be pressed, and the page gives the hold as the one reason."
    ],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll/[id]"
    ]
  },
  {
    "id": "people-leaver-asset-returns",
    "area": "people",
    "title": "Things a leaver has not handed back",
    "keywords": [
      "leaver",
      "outstanding returns",
      "laptop return",
      "final settlement",
      "settlement rate",
      "handed back"
    ],
    "summary": "A laptop, phone or card issued to one person is tracked on the Assets page, which is separate from stock and project equipment. A leaver's profile shows what has not been handed back.",
    "steps": [
      "Open the Assets page: the Outstanding returns card lists people who have left, or are leaving, and still hold something. Open the person's profile to see the same list as a banner; the End of employment card lists it under Next steps.",
      "Press Return when it is handed back. The page reports the result only after it is saved; a refusal is shown as a refusal.",
      "In the final settlement, loans and cash advances stay in the currency they were entered in. If any claim, loan or advance is in a currency other than the salary currency, the page lists each with its own currency and shows \"Total withheld\" instead of one combined total.",
      "The Daily rate entered for exit leave shows who saved it and when; a later rate replaces it and both stay in the audit history. The reviewed statement itself is explained in The final settlement statement."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/assets",
      "/employees/[id]"
    ]
  },
  {
    "id": "people-leave-preview-advance",
    "area": "people",
    "title": "What a leave request will use, and advance leave",
    "keywords": [
      "what will my leave use",
      "days charged",
      "back at work date",
      "leave shortfall",
      "provisional balance",
      "advance leave",
      "not enough leave days",
      "borrow leave",
      "leave before it is earned",
      "notice before leave"
    ],
    "summary": "When you choose the type and dates, the new request page shows What this request uses: the days charged, the day you are back at work, your balance now, what is waiting or booked, what would be left, and who decides first. If HR has not confirmed your balance, the figures say Provisional: you can still send the request and your approver can review it, but the final approval waits until HR confirms the balance.",
    "steps": [
      "Open New leave request and choose the leave type and the dates. The panel fills in by itself. If it says it could not load, press Try again: that is a loading problem, not a zero balance.",
      "If the page shows an advance leave notice, read the figures and tick the box that says you are asking for those days as advance leave. Advance leave stays as a negative balance until you earn it back. It is never turned into unpaid leave or a wage deduction automatically.",
      "If the advance would go above the limit, the page says so with the figures and the request cannot be sent. Shorten it or talk to HR.",
      "A planning reminder may appear for longer leave: 7 days' notice for 3 to 5 days off, 14 for 6 to 14, and 30 for 15 or more. It is advice only; urgent and short-notice requests can still be sent.",
      "If the request is refused or fails, everything you typed is still there. After you send a request with an advance, My Leave shows \"Waiting for HR to agree to the advance\" until an HR Admin agrees; your approver cannot approve it before then. If HR does not agree, the request cannot be approved as it is: cancel it and send a shorter one."
    ],
    "links": [
      {
        "label": "New leave request",
        "href": "/leave/new"
      }
    ],
    "screens": [
      "/leave/new"
    ]
  },
  {
    "id": "people-recovery-leave-days",
    "area": "people",
    "title": "Recovery Leave: which days are charged, and the limit per break",
    "keywords": [
      "recovery leave days charged",
      "recovery leave limit",
      "three days recovery",
      "recovery break",
      "recovery with annual leave",
      "recovery exception",
      "public holidays not entered",
      "holiday calendar missing",
      "rest days recovery"
    ],
    "summary": "Recovery Leave is charged on your scheduled workdays only: rest days and public holidays inside the dates are not charged. One Recovery break on its own can hold up to three working days, half days included. Joined to Annual Leave, the whole break can hold up to ten Recovery days. Requests either side of rest days or public holidays count as one break until you are really back at work. A longer break needs an exception: your manager decides the request and an HR Admin decides the exception.",
    "steps": [
      "Open New leave request, choose Recovery Leave and the dates, and read the days charged in What this request uses.",
      "If the dates hold only rest days or public holidays, the page says there are no days to charge: choose other dates.",
      "If the page says no public holidays have been entered for a year, nothing was sent. An HR Admin enters that year's holidays; until then choose dates in a year that has them, or ask HR.",
      "If the break is over the limit, the page shows the days in the break and the usual limit, with a box Reason for the exception. Shorten the request, or type the reason and send it: the button stays off until a reason is typed.",
      "My Leave then shows \"Waiting for HR to decide the Recovery Leave exception\", and your approver cannot approve the request until HR approves the exception. One request cannot ask for both advance Annual Leave and a Recovery exception: shorten it, or split the dates into two requests."
    ],
    "links": [
      {
        "label": "New leave request",
        "href": "/leave/new"
      },
      {
        "label": "My Leave",
        "href": "/leave"
      }
    ],
    "screens": [
      "/leave/new"
    ]
  },
  {
    "id": "people-leave-waiting-for-hr",
    "area": "people",
    "title": "Leave requests waiting for HR: name a reviewer, agree to an advance, decide a Recovery exception",
    "keywords": [
      "leave requests waiting for HR",
      "name reviewer",
      "name a reviewer for leave",
      "leave request stuck",
      "reviewer left the company",
      "reviewer account not active",
      "waiting for reassignment",
      "agree to the advance",
      "decline the advance",
      "approve the exception",
      "decline the exception",
      "recovery leave exception decision"
    ],
    "summary": "An HR Admin sees Leave requests waiting for HR on Approvals when a leave request in their company cannot move until HR does something. The final decision on advance, probation, late and over-limit Recovery leave is in Leave requests that wait for HR's final decision. HR names a reviewer when the present one cannot act, agrees to or declines advance Annual Leave, and decides a Recovery Leave exception. You cannot do any of these on your own request: another HR Admin does.",
    "steps": [
      "Open Approvals. The section appears only when something is waiting for HR. If it says it could not load, that is a loading problem, not an empty list: try again.",
      "Waiting for reassignment: choose the Reviewer, type Why a reviewer is being named and press Name reviewer. The list holds only people who may already see that person's leave: a CEO or CTO for the company, or someone above the person in the reporting line. You cannot name yourself or the person who sent the request.",
      "If the page says nobody can be named yet, a System Administrator gives the CEO or CTO role in People & Access, or an HR Admin records the person's manager on their profile.",
      "Advance Annual Leave and Recovery Leave exceptions are part of HR's one final decision after the manager confirms cover: there is no separate agreement to click for new requests."
    ],
    "links": [
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/approvals"
    ]
  },
  {
    "id": "people-leave-second-agreement",
    "area": "people",
    "title": "Leave requests that wait for HR's final decision, or Finance's agreement",
    "keywords": [
      "HR final leave decision",
      "waiting for HR",
      "confirm cover",
      "team coverage",
      "leave in probation",
      "late leave request",
      "advance leave decision",
      "recovery exception",
      "leave needs finance",
      "finance must agree",
      "leave after payroll submitted",
      "why can I not approve this leave"
    ],
    "summary": "Advance Annual Leave, leave in probation, leave asked for more than seven days after it started (exactly seven is not late) and Recovery Leave above the usual limit go in two steps: the manager, then one HR decision. Leave in a month whose payroll has left draft also needs Finance's agreement, which approves nothing by itself.",
    "steps": [
      "Manager: open Approvals and press Confirm cover (this approves and deducts nothing), or Reject with a reason the employee will see.",
      "HR: open Approvals. The card names the manager who confirmed and why HR is deciding. Approve or reject once. HR cannot decide before the manager or decide their own request.",
      "If the balance has not been confirmed by HR, or a payroll review is outstanding, the card says so and nothing is decided. Do that first.",
      "Finance: for every month listed, choose what you found and press Agree; to decline, type a note first. If the page says Payroll changed, press Refresh the months.",
      "The employee sees on the request who it is waiting for, by name and role."
    ],
    "links": [
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/approvals"
    ]
  },
  {
    "id": "people-recovery-credit-hold-extend",
    "area": "people",
    "title": "Recovery Leave credits: last usable date, hold, release and extend",
    "keywords": [
      "recovery leave credits",
      "last usable date",
      "recovery credit expiry date",
      "put credit on hold",
      "hold recovery credit",
      "release the hold",
      "extend recovery credit",
      "recovery credit on hold",
      "credits with no last usable date"
    ],
    "summary": "Each Recovery Leave credit that still has days is listed with its last usable date: for yourself on My Leave, under Your Recovery Leave credits, and for an employee on the Leave tab of their profile, under Recovery Leave credits. Credits with no date recorded are listed apart and no date is made up for them. An HR Admin of the company can put a credit on hold while it is reviewed, release the hold, or record an extension, each with a reason. Nobody changes their own credits: another HR Admin does.",
    "steps": [
      "To see your own credits, open My Leave. A credit on hold, or one past its last usable date, says so. If the card says it could not load, that is a loading problem, not an empty list.",
      "HR Admin: open the employee's profile, then the Leave tab, and find the credit under Recovery Leave credits.",
      "Press Put on hold and type why. A credit on hold is not removed by expiry while HR reviews it.",
      "Press Release the hold and type how the review ended.",
      "Press Extend, enter the New expiry date (the first date the credit can no longer be used; the last usable date is the day before) and the reason, naming the document or decision it rests on, then press Record the extension. Extend is not offered for a credit with no date or one whose history needs review."
    ],
    "links": [
      {
        "label": "My Leave",
        "href": "/leave"
      },
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]"
    ]
  },
  {
    "id": "people-work-on-leave-manager-confirm",
    "area": "people",
    "title": "Confirm work a team member did on approved leave",
    "keywords": [
      "work recorded on approved leave",
      "confirm work on leave",
      "team member worked on leave",
      "half a day worked",
      "whole day worked",
      "no work to count",
      "manager confirmation of leave work"
    ],
    "summary": "If someone who reports to you has recorded work on a day of approved Annual Leave, Approvals shows it under Work recorded on approved leave. You say how much of the day was really worked. HR then decides whether to give leave back, and can give back at most what you confirmed. A clock-in alone gives nothing back.",
    "steps": [
      "Open Approvals and find Work recorded on approved leave.",
      "For the day, choose No work to count, Half a day or The whole day.",
      "Write what the work was. It is required and HR sees it.",
      "Press Confirm. It cannot be changed afterwards, so check with the person first if you are unsure.",
      "If the list says it could not load, reload the page; that is not the same as nothing to confirm."
    ],
    "links": [
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/approvals"
    ]
  },
  {
    "id": "people-balance-second-reviewer",
    "area": "people",
    "title": "A leave balance correction and the employee's review",
    "keywords": [
      "correction waiting for my review",
      "confirm or raise a concern",
      "balance correction notice",
      "second reviewer",
      "waiting for a second reviewer",
      "send to a second reviewer",
      "approve balance change",
      "use these figures",
      "return unused days",
      "give back unused leave",
      "leave cut short",
      "balance adjustment approval"
    ],
    "summary": "One HR Admin prepares a manual change to a leave balance, and the employee is told privately who prepared it, the old and new figure, the reason and whether it has been applied. Nobody prepares or posts a change to their own balance.",
    "steps": [
      "HR: on the person's Leave tab, open Confirm leave balances (or Return unused days on a leave that has started), type the figures and the reason and reference, preview and send. The preparer can press Withdraw while it waits.",
      "A change that adds days can be applied by the same HR Admin; the employee can still raise a concern.",
      "A change that takes days away, or whose effect is unknown, waits. The employee opens Approvals and confirms it or raises a concern with facts and a suggestion. Confirming posts nothing: HR then applies it once.",
      "No answer is never agreement. After three working days, or at once on a concern, HR or Finance can refer it to a CEO or CTO who did not prepare it, who decides with a reason.",
      "An employee without a sign-in: HR records their written answer and where it is kept. If the balance changed in the meantime, prepare it again."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]",
      "/approvals"
    ]
  },
  {
    "id": "people-attendance-change-review",
    "area": "people",
    "title": "An attendance change that waits for the employee",
    "keywords": [
      "attendance change held",
      "not applied yet",
      "sent for review",
      "reduce hours",
      "remove attendance record",
      "correct session times",
      "apply the change",
      "withdraw the change",
      "missing attendance reminder"
    ],
    "summary": "A change to recorded attendance that could cost pay or days is not applied at once, and this includes a first entry such as an absence that could cost something. The employee is told who made it, what was recorded, what is proposed and why. An entry or change that takes nothing away is saved straight away.",
    "steps": [
      "HR: make the change on the manual daily entry, the session correction form or the Remove button, and give the reason. The screen says if it was sent for review instead of saved.",
      "The employee opens Approvals, sees who proposed it, the values now and proposed, the reason and whether it is in effect, then confirms or raises a concern. A line manager or Finance can add facts, which decide nothing. A changed proposal needs a new answer.",
      "After confirmation or a review that lets it stand, HR presses Apply the change. While it waits, HR can instead press Withdraw the change. An out-of-date page is refused: press Reload the list.",
      "An answered version stays on record and is not opened again. With new evidence, HR withdraws an unapplied change, or proposes or makes a further correction, which you are asked about again.",
      "No answer is never agreement: after three working days it goes to review. Notices and reminders are listed on Approvals, for you only."
    ],
    "links": [
      {
        "label": "Attendance",
        "href": "/attendance"
      },
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/attendance",
      "/approvals"
    ]
  },
  {
    "id": "people-end-employment",
    "area": "people",
    "title": "End someone's employment",
    "keywords": [
      "end employment",
      "terminate employee",
      "termination",
      "resignation",
      "last day",
      "last working day",
      "employee leaving",
      "offboarding",
      "access cutoff",
      "schedule an exit"
    ],
    "summary": "Employment is ended from a resignation or termination case, then recorded with the last day and the time access ends. A future last day is only scheduled. You cannot end your own employment: another HR Admin does it.",
    "steps": [
      "Make the case ready first. On the person's Overview record a resignation received outside the system, or open a confidential termination (for a fixed-term contract that will not be renewed, use Record that it will not be renewed on the Employment tab). On the case, HR confirms the arrangements; a termination then goes to a CEO or CTO for all companies who did not open or review it, and the person sees nothing until HR records the formal communication. When nothing blocks it, put the end of employment on the record from the case, or find End of employment on the Overview and press End employment (refused until the case is ready).",
      "Enter Last day of employment, the date and time under Access to the system ends (it starts at the end of the last day), and the reason.",
      "Press Review the impact and read What this will do: Recovery Leave that will be lost, the Annual Leave balance, open leave requests, direct reports, things not handed back, and anything that would stop the account being closed.",
      "Confirm. A last day of today or earlier ends employment now; a later one shows as Scheduled.",
      "Afterwards work through Next steps on the same card: the account and roles in People & Access, assets, leave and the Final settlement. Annual or Recovery Leave booked across or after the last day is not cancelled or returned by itself (Recovery days not taken are recorded and not returned). On the person's Compensation tab, under Leave across or after the last day, an HR Admin records for each booking the days actually taken up to and including the last day (0 if none) and what that is based on. A different person in Finance then checks it; only that check returns the difference to the balance. Until then the exit leave figure and the total are withheld and the balance cannot be confirmed. A request still waiting for a decision is approved or rejected first. If the card says days were recorded or checked after your page was opened, reload before correcting. A booking the card says is held stays held until you do what it says."
    ],
    "links": [
      {
        "label": "Resignation & cases",
        "href": "/employment"
      },
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employment",
      "/employees/[id]"
    ]
  },
  {
    "id": "people-scheduled-exit",
    "area": "people",
    "title": "Cancel a scheduled exit, or apply one that is past its date",
    "keywords": [
      "cancel exit",
      "cancel scheduled exit",
      "employee staying after all",
      "withdrew resignation",
      "exit past its date",
      "access cutoff not applied",
      "apply now",
      "ends of employment alert"
    ],
    "summary": "An HR Admin can cancel a scheduled exit until it takes effect: employment continues as before and the record stays in the history as cancelled. If an exit's day has passed and it has not been applied yet, the card shows Overdue or Access cutoff overdue, and Alerts lists it under Ends of employment. Those alerts cannot be marked as seen: they clear when the exit is applied or cancelled.",
    "steps": [
      "Open the person's Overview and find End of employment.",
      "To cancel, press Cancel the scheduled exit, say why, and press Yes, cancel the scheduled exit.",
      "If it is overdue, press Apply now. It is applied once, however many times it is pressed.",
      "If Alerts says the access cutoff is blocked, the account could not be closed because the person is the only holder of something. A System Administrator sorts that out in People & Access.",
      "To change the date of a scheduled exit, cancel it and record it again."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      },
      {
        "label": "Alerts",
        "href": "/alerts"
      }
    ],
    "screens": [
      "/employees/[id]",
      "/alerts"
    ]
  },
  {
    "id": "people-correct-exit-date",
    "area": "people",
    "title": "Correct an exit date that was recorded wrongly",
    "keywords": [
      "correct exit date",
      "wrong last day",
      "wrong termination date",
      "change last day",
      "fix leaving date",
      "exit date correction",
      "correction waiting for review"
    ],
    "summary": "If a leaver's last day was recorded wrongly, an HR Admin asks for a correction and a different person approves it: a CEO or CTO for all companies. The leaver is told privately what would change and can raise a concern. The recorded day changes only on approval, and the original day is kept in the history. The person who asked cannot approve their own correction.",
    "steps": [
      "Open the leaver's Overview, find End of employment and press Correct exit date.",
      "Enter the Corrected last day (a day that has already passed) and the Reason and evidence, then press Review the impact.",
      "Tick that you have read the impact and press Send for review. The card says the correction is waiting for review.",
      "The reviewer opens the same card and approves or rejects it; a note is needed to reject. The person who asked can press Withdraw the correction.",
      "If nobody else in your company can review it, it stays waiting: ask the owner who should review."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]"
    ]
  },
  {
    "id": "people-rehire",
    "area": "people",
    "title": "Rehire someone who left, and review their access",
    "keywords": [
      "rehire",
      "re-hire",
      "returning employee",
      "employee coming back",
      "reinstate employee",
      "new employment period",
      "access review",
      "reactivate account after rehire",
      "cannot reactivate account"
    ],
    "summary": "A returning employee keeps the same record and starts a new employment period. An HR Admin records the rehire on the person's Overview. Nothing comes back by itself: Recovery Leave lost when they left is not returned, and the account stays closed until a System Administrator has reviewed their roles and module access. An account cannot be reactivated for someone whose employment has ended until HR records the rehire.",
    "steps": [
      "HR Admin: open the leaver's Overview, press Rehire this person, enter the New start date and the reason, and press Confirm the rehire.",
      "The new period starts with zero Annual and Recovery Leave, and no probation is set again. An Annual figure left from the earlier period stays on that period, shown as payment not tracked; it does not stop new leave. When HR and Finance have dealt with it, fill in What HR and Finance agreed and press Record the reconciliation; no balance moves. For a person rehired before this change whose figure is still mixed in, press Separate the earlier balance first, oldest period first, even one that ended with no Annual Leave; if asked for a figure, HR decides it and enters the number of that period's days still in the current balance (0 is a figure, empty is not), with the reason. Leave booked across the earlier last day is still recorded on the Compensation tab and checked by Finance.",
      "System Administrator: open the person in People & Access and check their roles and module access. Nothing they held before was restored or removed automatically: change what no longer applies.",
      "On the person's account controls, write What you reviewed and decided and press Record access review. Then reactivate the account.",
      "Record pay, contract and manager for the new period on the Employment and Compensation tabs as usual. A payroll month worked before they left still reaches Finance review: Finance records the amount still due, or why none is."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      },
      {
        "label": "People & Access",
        "href": "/people-access"
      }
    ],
    "screens": [
      "/employees/[id]",
      "/people-access"
    ]
  },
  {
    "id": "people-access-ended",
    "area": "people",
    "title": "When a screen says Your access has ended",
    "keywords": [
      "your access has ended",
      "account can no longer use the system",
      "access ended",
      "locked out after leaving",
      "cannot sign in after leaving",
      "access removed"
    ],
    "summary": "When someone's access ends, at the time HR recorded for the end of their employment or because their account was suspended or deactivated, the next page they open says Your access has ended: This account can no longer use the system, with a Sign out button. No reason or date is shown. Nothing they were working on in that window was saved after access ended. If it looks like a mistake, the person contacts HR or a System Administrator.",
    "steps": [
      "HR Admin: check the End of employment card on the person's profile for the recorded last day and the time access ends.",
      "System Administrator: check the person's account in People & Access.",
      "If the person was rehired, the account is reactivated only after the access review is recorded (see Rehire someone who left, and review their access)."
    ],
    "links": [
      {
        "label": "People & Access",
        "href": "/people-access"
      },
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/people-access"
    ]
  },
  {
    "id": "people-own-correction-request",
    "area": "people",
    "title": "Ask for a correction to your own record (HR and Finance staff)",
    "keywords": [
      "correct my own record",
      "hr own correction",
      "finance own correction",
      "cannot change my own pay",
      "cannot change own record",
      "own salary correction",
      "corrections to a colleague's own record",
      "name reviewer",
      "mark as corrected"
    ],
    "summary": "HR and Finance staff correct other people's records, never their own. If your own attendance, leave balance, employment detail or pay input is wrong, you ask for a correction from your own record. Your current reporting manager decides it, and then a different authorised person makes the correction. Extra roles or temporary cover do not change this.",
    "steps": [
      "On your own record, open the Employment tab and find A correction to your own record. Press Ask for a correction.",
      "Say what it is about, which record, what is recorded now, what it should be, the date it applies from and the reason. Read the effect shown and send it. Withdraw request is available while it waits.",
      "Manager: open Approvals, find Corrections to a colleague's own record, and press Approve, or Decline with a note.",
      "If the person has no manager who can decide, another HR Admin presses Name reviewer and chooses a manager or executive of the company. The HR Admin who names the reviewer does not decide.",
      "After approval, HR (or Finance for a pay case) makes the correction with the usual tool, then presses Mark as corrected and says where it was made."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      },
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/employees/[id]",
      "/approvals"
    ]
  },
  {
    "id": "people-roles-all-companies",
    "area": "people",
    "title": "Giving an HR role: one company, or all companies",
    "keywords": [
      "hr role",
      "assign hr role",
      "all companies role",
      "role for every company",
      "global role",
      "give myself a role",
      "my own role",
      "absence cover role",
      "cover for finance",
      "temporary cover",
      "country only role"
    ],
    "summary": "A System Administrator gives HR roles in People & Access, for a named company. A role for every company is a separate, deliberate choice: you choose All companies and tick a confirmation before the button can be pressed. Nobody can give themselves a role or widen their own: another System Administrator does it. A role that names a country but no company gives no company access until companies are named.",
    "steps": [
      "Open People & Access, choose the person and open HR roles.",
      "Choose the role and the company. A company must be chosen.",
      "Only if the person really needs every company, now and later: choose All companies, tick the confirmation and press the button, which then names all companies.",
      "For cover while someone is away, give the substitute only the role needed, for the one company, on their own account. Set yourself a reminder: the role is not removed automatically. Remove it at handover and check it has gone.",
      "If a save is refused, your choices are kept: read the message before trying again."
    ],
    "links": [
      {
        "label": "People & Access",
        "href": "/people-access"
      }
    ],
    "screens": [
      "/people-access"
    ]
  },
  {
    "id": "people-reporting-line-rules",
    "area": "people",
    "title": "Reporting manager rules",
    "keywords": [
      "change reporting manager",
      "change my own manager",
      "my own manager",
      "reporting circle",
      "circular reporting",
      "manager change",
      "cannot be their own manager"
    ],
    "summary": "An HR Admin sets a person's reporting manager in People & Access, on the Job & department tab. Nobody changes their own manager: another HR Admin does it. A person cannot be their own manager, and a change that would make a circle of managers is refused. The manager on record is the one who decides an HR or Finance colleague's own correction request.",
    "steps": [
      "Open People & Access, choose the employee and open Job & department.",
      "Choose the Reporting manager and press Save job details.",
      "If the page says the chosen manager's reporting line already contains a circle, correct that line first.",
      "If it is your own manager that needs changing, ask another HR Admin.",
      "When a manager is changed, that person's leave requests still waiting with the former manager move to the new manager straight away, and the former manager can no longer decide them. If the new manager cannot decide (no active account, or has left), the request is kept and an HR Admin names a reviewer on Approvals, under Leave requests waiting for HR."
    ],
    "links": [
      {
        "label": "People & Access",
        "href": "/people-access"
      },
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/people-access"
    ]
  },
  {
    "id": "people-leave-pay-differences",
    "area": "people",
    "title": "Leave pay differences: confirm, verify, carry and correct",
    "keywords": [
      "leave pay differences",
      "leave pay difference",
      "pay difference from leave",
      "carried correction",
      "leave pay correction",
      "recovery from pay",
      "owed to the employee",
      "source and correction",
      "withdraw this figure",
      "confirm recorded correctly",
      "payroll on hold leave",
      "release the approved run",
      "request an exception",
      "cannot edit payroll line",
      "cannot delete payroll line"
    ],
    "summary": "When leave changes pay for a month already paid, Finance records its own verified figure and the app carries it once, as a locked line, to the next payroll run. The app works out no amount and deducts nothing by itself. HR confirms the leave record first and sees no amount. A carried line cannot be edited or deleted on the run: a wrong figure is withdrawn with a reason. A recovery needs who authorised it. HR and Finance on one correction are two different people.",
    "steps": [
      "HR Admin: open Approvals, Leave pay differences. Check the leave's type, dates and days, then press Confirm: recorded correctly, or Dispute with a note. You approve no amount.",
      "Finance: in the same section choose What you found, confirm the month was paid, check your figure and press Save. If you confirmed or agreed to that leave as HR, the page says a Finance colleague does this instead.",
      "On the run the line reads Recovery from pay or Owed to the employee, with Source and correction. There is no Edit or Delete.",
      "Wrong figure: Finance presses Withdraw this figure and gives the reason, then records the right one. On an approved run this is refused: enter the correction by hand on the next payroll.",
      "A month on hold: HR and Finance try to settle the difference first, here. If it cannot be settled and Finance still wants to send the unchanged approved amounts, Finance asks for an exception on the run (see Sending an approved payroll run that still has a pay difference). Finance cannot release the month by itself."
    ],
    "links": [
      {
        "label": "Approvals",
        "href": "/approvals"
      },
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/approvals",
      "/payroll/[id]"
    ]
  },
  {
    "id": "people-payroll-send-exception",
    "area": "people",
    "title": "Sending an approved payroll run that still has a pay difference",
    "keywords": [
      "send payroll with difference",
      "exception to send payroll",
      "send as approved",
      "payroll on hold leave difference",
      "request an exception",
      "approve an exception",
      "unchanged approved amounts",
      "payroll hold follow up"
    ],
    "summary": "An approved payroll run that is not yet sent stays on hold while a leave pay difference for its month is known or unclear. HR and Finance settle it first. If it cannot be settled, Finance asks for an exception with a reason, and the CEO or the CTO (only the two who hold the role for all companies and all countries) approves it once; the payroll approval alone is not enough. Approving only allows the unchanged figures to be sent: the difference stays open for HR and Finance to reconcile.",
    "steps": [
      "Finance: on the run page, in Sending this run as approved, type the reason and press Request an exception to send as approved. The card shows the month, who and what is unresolved, and the approved figures. You cannot ask if the finding is about your own leave or you confirmed that leave as HR.",
      "CEO or CTO: open the run (Approvals lists it under Payroll send exceptions), read the card and press Approve the exception, or Decline with a reason. One approval is enough. If the other executive decided first, the page says so and changes nothing.",
      "After a decline the page says to settle it with HR first, or ask again with a new reason. If the run or the findings changed after the request, or the person who asked can no longer ask, the old request is replaced and another Finance person asks again.",
      "After approval, Download reconciliation file and Mark as sent open once nothing else holds the run. If the page says payroll is on hold for a leave request, Finance reviews that request in Approvals first; once it is decided the usual actions return. If a new difference appears first, the page lists it as a new hold: the earlier approval stays as decided and does not cover it, and Finance asks again for the new one. Any underpayment follow-up stays due and a verified correction goes to the next payroll that is eligible. There is no automatic deduction.",
      "If nobody can decide (no CEO or CTO for all companies who is free of a conflict), the hold stays and the page says so; ask the System Administrator to check who holds those roles, or settle the difference with HR. Employees never start this."
    ],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      },
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/payroll/[id]",
      "/approvals"
    ]
  },
  {
    "id": "people-pay-concern",
    "area": "people",
    "title": "If you disagree with a leave pay difference or a pay correction",
    "keywords": [
      "disagree with pay",
      "disagree with deduction",
      "pay correction wrong",
      "leave pay difference wrong",
      "raise a concern about pay",
      "dispute a deduction",
      "who decides a pay dispute",
      "escalate pay concern",
      "take it to the CEO",
      "complain about payroll"
    ],
    "summary": "If you think a leave pay difference or a pay correction is wrong, raise it with HR or Finance in the usual way. HR checks the facts of the leave and Finance checks the calculation. If you still disagree, or the matter is beyond what HR and Finance may decide, HR or Finance takes it to the CEO or the CTO. You do not escalate to an executive yourself, and there is no button for it in the app.",
    "steps": [
      "Tell HR or Finance what you think is wrong and why. Nothing is deducted or paid by the app itself in the meantime.",
      "HR checks how the leave is recorded: its type, dates and days. If the record is wrong, HR disputes it and Finance carries nothing.",
      "Finance checks the figure. A wrong figure is withdrawn with a reason and the right one recorded; approved and sent payroll is not changed.",
      "If you still disagree, say so to HR or Finance. They take it to the CEO or the CTO and tell you the outcome."
    ],
    "links": [
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/approvals"
    ]
  },
  {
    "id": "people-payroll-review",
    "area": "people",
    "title": "Payroll: HR prepares and submits the month",
    "keywords": [
      "payroll run",
      "start a new run",
      "submit to finance",
      "who starts payroll",
      "who submits payroll",
      "HR prepares payroll",
      "generate lines",
      "re-check for new lines",
      "not given a salary line",
      "payroll company",
      "payroll for another company",
      "payroll returned",
      "prepare a replacement"
    ],
    "summary": "Payroll works one company at a time. An HR Admin prepares the month and submits it to Finance. One Finance person checks it and forwards it. The CEO or the CTO gives the one final approval. Finance then has the payment made outside the app and marks the run as sent. HR enters no amounts and approves nothing.",
    "steps": [
      "HR Admin: open Payroll, choose the Company if asked, and under Start a new run press Generate lines. Every employee gets a line or is listed with the reason.",
      "Check the roster, joining and leaving dates, leave and changes. Press Re-check for new lines if records changed since, or if the page says a leave pay correction is due: the run cannot be submitted until you do.",
      "Press Submit to Finance. People listed under Needs Finance review go with the run: Finance decides them. Where this run stands shows who has the run and what happens next.",
      "If nothing was sent because nobody in Finance can check the run, the draft is kept. A System Administrator gives the Finance role for the company to an alternate in People & Access.",
      "If the run comes back, read the reason on the run and press Prepare a replacement. The returned run stays on record and pays nothing."
    ],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll",
      "/payroll/[id]"
    ]
  },
  {
    "id": "people-payroll-check-approve",
    "area": "people",
    "title": "Payroll: the Finance check and the final approval",
    "keywords": [
      "finance check payroll",
      "check and forward payroll",
      "approve payroll",
      "CEO approve payroll",
      "CTO approve payroll",
      "return payroll with a reason",
      "payroll runs in approvals",
      "needs finance review",
      "record the decision",
      "payroll changed after check",
      "mark as sent",
      "cannot approve own payroll"
    ],
    "summary": "After HR submits a payroll run, one Finance person checks it and forwards it, and the CEO or the CTO approves it once. Both executives see the same run; the first decision is the decision. A run is decided on its own page, where the figures are. Nobody checks or approves a run they prepared, submitted or checked, or one that changes their own pay: the page says who else can.",
    "steps": [
      "Open Approvals, find Payroll runs and press Open the run to decide. Read Where this run stands and the totals by currency.",
      "Finance: under Needs Finance review, choose Pay this amount as salary on this run or No salary line on this run for each person, give the reason and press Record the decision. Then press Checked: forward to the CEO or CTO. No second Finance signature is needed. For a person's first payroll after HR records their starting salary, a Finance person other than the one who entered it compares it by hand with the approved terms; the app does not do that comparison. Where one employment ended and the next began inside the same month, the run page's First salary check asks Finance how much of the salary is for the earlier employment (0 if none) and what shows it, even if the person has left and returned again since; each part that still needs a check is then checked against its own terms. The same person rule applies, and the run cannot be approved, sent or downloaded until it is done.",
      "CEO or CTO: press Approve this payroll run. If you recorded how a month divides, checked a first salary or recorded that someone was paid before on this run, another CEO or CTO approves it, even if you also hold Finance; you can still return it. If the figures changed after the Finance check, or Finance recorded a leave pay difference for the month that is not settled, the run cannot be forwarded or approved: return it, or Finance settles the difference in Approvals.",
      "To send it back, press Return with a reason and type the reason. HR reads it and prepares the run again.",
      "After approval, Finance has the payment made outside the app and presses Mark as sent. This stays with Finance even when someone else independently approved a change to that Finance person's own pay; they still may not change or check their own adjustment. Sent is not paid: the app holds no payment confirmation."
    ],
    "links": [
      {
        "label": "Approvals",
        "href": "/approvals"
      },
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll/[id]",
      "/approvals"
    ]
  },
  {
    "id": "people-payroll-reconciliation-file",
    "area": "people",
    "title": "The payroll reconciliation file",
    "keywords": [
      "payroll file",
      "payroll download",
      "reconciliation file",
      "payroll csv",
      "export payroll",
      "bank file",
      "payroll export",
      "proof of payment",
      "mark as sent"
    ],
    "summary": "Once a payroll run is approved, its page offers Download reconciliation file (CSV) to Finance of that company, the CEO and the CTO (the two executives who hold the role for all companies and all countries). An HR Admin, a manager, or a CEO or CTO of one company or one country only can open the run but not download it or read the download history. It lists every line and every person left out, with the reasons. It is not a bank file and does not show that anyone was paid.",
    "steps": [
      "Open the approved or sent run and find Reconciliation file. If you see a note instead of a button, ask Finance or an executive for the file.",
      "Press Download reconciliation file (CSV). Each download is a numbered version, and those who may download also see the versions already downloaded; for others the page says the history is not shown to them.",
      "Before a run is approved there is no file: the page says one becomes available once the run is approved.",
      "To correct something after approval, add a line with a reason on a later run; the approved run stays as it is. If the page says the file is on hold, Finance first settles the leave pay difference in Approvals."
    ],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll/[id]"
    ]
  },
  {
    "id": "people-final-settlement",
    "area": "people",
    "title": "The final settlement statement",
    "keywords": [
      "final settlement statement",
      "end of service",
      "exit leave pay",
      "withheld",
      "total withheld",
      "approve settlement",
      "finance check",
      "settlement version",
      "payment not tracked",
      "approve as liability"
    ],
    "summary": "A leaver's Final settlement card is on their Compensation tab. It is an estimate until three different people have reviewed a saved version: an HR Admin confirms dates and balances, Finance checks it, and a CEO or CTO approves it as an amount owed. A figure that cannot be relied on is shown as Withheld with who resolves it, never as zero. Approval does not record a payment: payment is not tracked in OS.",
    "steps": [
      "HR Admin: under Validated methods, record who validated the calculation for the company and country. Until then exit leave pay and the end-of-service benefit are withheld.",
      "HR Admin: a Difference of 0 does not clear leave booked across or after the last day; that is reconciled on the Leave across or after the last day card above (see End someone's employment). Then resolve what is listed under Withheld until resolved and For HR to reconcile, then press Confirm and save version.",
      "Finance, not the same person: read For Finance to check and the claims lists, then press Record Finance check. A claim on a payroll run that was sent is not proof of payment and is not added again.",
      "CEO or CTO, a third person: tick the sentence and press Approve as liability. It is refused while anything is withheld.",
      "If the record changes afterwards, the card says the version no longer matches: review is reopened and saving makes a new version. Earlier ones stay under Saved versions. Final salary, notice pay and other deductions are worked out by Finance outside OS."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      }
    ],
    "screens": [
      "/employees/[id]"
    ]
  },
  {
    "id": "people-work-company",
    "area": "people",
    "title": "Choose the company on Attendance, Payroll and Letters",
    "keywords": [
      "change company",
      "switch company",
      "which company",
      "wrong company",
      "choose company",
      "attendance company",
      "payroll company",
      "letters company"
    ],
    "summary": "These three pages work in one company at a time and name it on screen. With one company you go straight in. With several, the page starts with the company you chose last since you signed in, or else the company that employs you; if neither applies it asks you once.",
    "steps": [
      "Open Attendance, Payroll or Letters and read the company highlighted beside Company.",
      "To change it, press another company there. The other two pages follow your choice until you sign out. A page you already have open in another tab stays on its own company.",
      "If a saved link names a company you cannot use, the page says so and asks you to choose; nothing is opened or changed for another company."
    ],
    "links": [
      {
        "label": "Attendance",
        "href": "/attendance"
      },
      {
        "label": "Payroll",
        "href": "/payroll"
      },
      {
        "label": "Letters",
        "href": "/letters"
      }
    ],
    "screens": [
      "/payroll",
      "/letters"
    ]
  },
  {
    "id": "people-resignation",
    "area": "people",
    "title": "Resign and check your resignation",
    "keywords": [
      "resign",
      "resignation",
      "notice period",
      "leaving",
      "hand in notice",
      "last working day",
      "withdraw resignation"
    ],
    "summary": "Your resignation goes privately to HR and your direct manager; the CEO and CTO are told only that it was recorded. Your employment does not change until HR confirms the final arrangements. JARVIS cannot send or change anything here.",
    "steps": [
      "Open Resignation & cases from the Me menu, open Send my resignation, give your proposed last day (a reason and letter are optional) and send it.",
      "Read Status and Next on your case. When HR saves the arrangements, check the dates and handover, then press Accept & confirm (needed even when the last day is the one you gave), or write what needs clarifying and press Request clarification. Changed arrangements need your agreement again.",
      "To take it back, use Ask to withdraw my resignation. It is a request: nothing changes until HR answers."
    ],
    "links": [
      {
        "label": "Resignation & cases",
        "href": "/employment"
      }
    ],
    "screens": [
      "/employment"
    ]
  },
  {
    "id": "people-late-leave-pay",
    "area": "people",
    "title": "Leave changed after payroll moved on",
    "keywords": [
      "payroll on hold",
      "late leave change",
      "early return after payroll",
      "cannot approve payroll run",
      "leave changed after payroll"
    ],
    "summary": "If leave is changed after a payroll month has left draft (an early return, or leave across a last day), that month cannot be approved or marked sent until Finance records what it means for pay. No amount is worked out and nothing is paid by this step.",
    "steps": [
      "Finance: open Payroll and find Leave changed after payroll moved on.",
      "Choose the outcome, say what it is based on and press Record the outcome. You cannot record your own.",
      "A difference then appears with leave pay differences on Approvals: prepare the run again, ask the CEO or CTO for an exception, or carry a sent month's difference once."
    ],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll"
    ]
  },
  {
    "id": "people-internships",
    "area": "people",
    "title": "Internships",
    "keywords": [
      "intern",
      "internship",
      "stipend",
      "extend internship",
      "convert intern",
      "internship ended",
      "internship certificate",
      "intern leave",
      "intern loan"
    ],
    "summary": "Add an intern on the New employee screen with This person is joining as an intern ticked: a supervisor and end date are required, and say whether it is paid. An intern has no paid Annual Leave unless a mandatory basis is recorded, and cannot have a salary advance or a loan; business expenses are claimed through Reimbursements as usual. When the end date passes with no decision the intern's own access stops, employment is not ended, and HR is alerted. JARVIS cannot do this: use the screens.",
    "steps": [
      "To extend or change terms, open the person's Overview, find Internship and save the change with its reason. Restoring access after the end date needs its own tick.",
      "The supervisor may recommend an extension or a conversion; nothing changes until HR acts.",
      "To convert, HR prepares the employment terms and an eligible CEO or CTO approves, returns or refuses them. The person keeps the same record and number.",
      "To finish without converting, record the end of employment in the usual way. A certificate can be issued once the internship is completed or converted.",
      "If an approved conversion says it could not be put in force, nothing changed. HR can press Try again, or Return to preparation so it is prepared and approved again. Whether an internship is paid cannot be changed for time already worked."
    ],
    "links": [
      {
        "label": "Employees",
        "href": "/employees"
      },
      {
        "label": "New employee",
        "href": "/employees/new"
      },
      {
        "label": "HR Alerts",
        "href": "/alerts"
      }
    ],
    "screens": [
      "/employees/new",
      "/employees/[id]"
    ]
  },
  {
    "id": "people-reports",
    "area": "people",
    "title": "Reports and statements",
    "keywords": [
      "report",
      "statement",
      "payslip",
      "leave statement",
      "payroll statement",
      "attendance statement",
      "download excel",
      "download pdf",
      "print",
      "reimbursement report",
      "loans report"
    ],
    "summary": "Reports & Statements shows only what your role allows and changes nothing. Choose the report, period and company, and press Show report. Some copies you download or print hold fewer records than the screen: pay, loans and reimbursement files for other people are limited to authorised Finance and the founders. Your payroll statement appears only after Finance releases it. A blank or Not recorded figure means the system does not hold it; it is not zero. JARVIS cannot do this: use the screen.",
    "steps": [],
    "links": [
      {
        "label": "Reports & Statements",
        "href": "/reports"
      }
    ],
    "screens": [
      "/reports",
      "/reports/print"
    ]
  },
  {
    "id": "people-release-statements",
    "area": "people",
    "title": "Release payroll statements to employees",
    "keywords": [
      "release payslip",
      "release statement",
      "employees cannot see pay",
      "publish payroll statement"
    ],
    "summary": "After a run is approved, Finance of that company (or a founder) presses Release statements on the run. Nobody releases their own. Releasing sends nothing and does not mean money was paid. If a line changes later, the employee keeps seeing the released figures until it is released again. A person shown as Held: first salary not checked gets nothing until another Finance person records that check under First salary; then release again.",
    "steps": [],
    "links": [
      {
        "label": "Payroll",
        "href": "/payroll"
      }
    ],
    "screens": [
      "/payroll/[id]"
    ]
  },
  {
    "id": "people-report-missing-attendance",
    "area": "people",
    "title": "Report attendance that was never recorded",
    "keywords": [
      "missing attendance",
      "forgot to clock in",
      "forgot to clock out",
      "no attendance recorded",
      "site attendance missing",
      "report attendance",
      "confirm someone's attendance"
    ],
    "summary": "Report a day with no attendance. The site lead or Project Manager for that work, or your line manager for ordinary work, confirms the facts, then HR records it. Reporting or confirming alone adds no attendance or leave. One shift is recorded once. If the times are already recorded, HR closes the report with Record attendance and nothing is added; it cannot be declined. If a recorded shift only partly matches, HR corrects it first, or declines and says why.",
    "steps": [
      "On the attendance clock, open Report missing attendance, enter the date, start and finish times, the kind of work, the project for site work and what you did, then press Report it.",
      "The screen names who is next. The person asked to confirm opens Approvals and presses Confirm the facts, or says what is different. This gives them no access to the project.",
      "HR opens Approvals and presses Record attendance or Decline, with the reason. While an assigned person can answer, HR cannot do either; if nobody can confirm, HR decides and says so.",
      "Sending the same report again changes nothing. Different details for a day already reported are not saved: your typing stays on the screen, and Open the report you already sent takes you to the first one.",
      "Approvals shows who the report is waiting for. If nobody can be named, it waits for HR."
    ],
    "links": [
      {
        "label": "Attendance clock",
        "href": "/attendance-clock"
      },
      {
        "label": "Approvals",
        "href": "/approvals"
      }
    ],
    "screens": [
      "/attendance-clock"
    ]
  },
  {
    "id": "projects-where",
    "area": "projects",
    "title": "Projects and tasks",
    "keywords": [
      "project",
      "projects",
      "task",
      "tasks",
      "my work",
      "my tasks",
      "milestone",
      "project calendar",
      "project plan",
      "handovers",
      "new project"
    ],
    "summary": "Your own tasks are under My Work; the Projects page lists the projects you can see. A project opens on the Tracker for the people who manage it and on Work for everyone else. Tracker, Work, Timeline, Equipment and Files are the tabs; Team and Feedback & changes are in the project header, and the rest is under Manage project. The project's conversation is its group in Chat. JARVIS cannot read or change projects yet: use the screens.",
    "steps": [
      "Open My Work for your tasks, the reviews waiting for you and the blockers you can clear.",
      "Open Projects for the directory and choose a project. It opens on Work.",
      "Read What needs doing at the top of Work: it lists what needs you and what is waiting on someone else."
    ],
    "links": [
      {
        "label": "My Work",
        "href": "/projects/work"
      },
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "Project calendar",
        "href": "/projects/calendar"
      }
    ],
    "screens": [
      "/projects",
      "/projects/work",
      "/projects/calendar"
    ]
  },
  {
    "id": "projects-my-work",
    "area": "projects",
    "title": "My tasks in projects: My Work",
    "keywords": [
      "my work",
      "my tasks",
      "waiting for my review",
      "review queue",
      "blockers",
      "blocked task",
      "who can unblock",
      "sent for review",
      "overdue task",
      "start a task",
      "submit for review",
      "mark done"
    ],
    "summary": "My Work keeps three things apart: My tasks, Waiting for my review and Blockers I can help clear. Work you sent for review is listed as waiting on someone else. A task that depends on an unfinished task shows \"Waiting on <task>\" until that task is done; it never blocks you. A task opens in a panel beside the list.",
    "steps": [
      "Open My Work and choose My tasks, Waiting for my review or Blockers I can help clear.",
      "Open a task. The top says where it stands, when it is due, what blocks it and who can unblock it.",
      "Use the main button: Start, Send for review or Mark done on your own task; Accept and complete or Request changes on a review.",
      "Add a comment on the task if something needs saying about that task.",
      "Close the panel to return to the same list."
    ],
    "links": [
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/work"
    ]
  },
  {
    "id": "projects-work-page",
    "area": "projects",
    "title": "A project's Work page",
    "keywords": [
      "work page",
      "what needs doing",
      "next action",
      "needs you",
      "waiting on someone else",
      "delivery summary",
      "next milestone",
      "site booking",
      "equipment draft",
      "import failed",
      "waiting for warehouse",
      "recent activity",
      "project manager"
    ],
    "summary": "Work is where a project starts. What needs doing is first: under Needs you are blockers you can clear, reviews, your overdue tasks and, for the Project Manager, overdue milestones and equipment decisions; under Waiting on someone else is everything that is another person's step. Each line shows its owner and due date, or says that none is recorded. The Project Manager also gets a delivery summary: next milestone, next site booking and equipment.",
    "steps": [
      "Open the project. Work is the first tab.",
      "Read Needs you and open a line to go to that task or record.",
      "For equipment, the Project Manager opens Equipment to review a draft and submit it; nothing is submitted for you.",
      "If the line says Import failed, press Import the handover equipment to try again, or open Equipment.",
      "Use Recent activity and Go to for the timeline, files, dependencies and site bookings. Project details shows, from the accepted handover, the agency, the notes for the Project Manager and, for the Project Manager and Operations, the site contact."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-chat",
    "area": "projects",
    "title": "Project chat",
    "keywords": [
      "project chat",
      "project discussion",
      "discussion tab",
      "message the project team",
      "chat group",
      "mention",
      "unread messages",
      "reply to the team",
      "discussion moved to chat"
    ],
    "summary": "Each project has one group in Chat, named by the project's reference and name. It replaces the Discussion tab: the earlier messages are in the group. Everyone on the project's team is in it, and so are the company's Operations Managers, shown with Operations beside their name; nobody else sees it; the project says so. Type @ to mention a team member: they see a red marker on the Chat button. A finished project's conversation can be read but not added to. Comments about one task stay on that task.",
    "steps": [
      "Press the Chat button at the corner of any page and choose the project under Projects.",
      "Or open the project and press Chat in its header.",
      "Write your message; type @ and choose a name to mention someone.",
      "An old Discussion link opens the same group. A completed or archived project's group is under Archived."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work",
      "/projects/[id]/discussion"
    ]
  },
  {
    "id": "projects-working-files",
    "area": "projects",
    "title": "Work on a task's files in English and Arabic",
    "keywords": [
      "working files",
      "english folder",
      "arabic folder",
      "submit for review",
      "protected copy",
      "verified",
      "evidence",
      "file changed",
      "reselect",
      "large file stays in microsoft",
      "open working folder",
      "files from sales",
      "later change from sales"
    ],
    "summary": "Files from Sales (Project Files, Tracker and Work) lists the drawings and brief Sales handed over, with their language. A later drawing shows beside the accepted one with Review this change; until then everyone keeps the accepted file. Only the newest reviewed change is current, in any review order. Your task shows what is needed, the one language that applies and the accepted inputs.",
    "steps": [
      "From My Work open your task and press Open working folder (English folder or Arabic folder when both apply); it opens the folder in Microsoft under your own sign-in in one click. Hardware-only tasks have no folder.",
      "Save your export in that folder in Microsoft or the synced Windows folder; a saved file is never submitted by itself.",
      "Come back to the task tab: the list refreshes once by itself (press Refresh list if you do not see your file), then press Submit for review next to the file you want reviewed, once.",
      "If it says the file changed, select the latest version. Wait for Verified: a reviewer cannot approve a file whose protected copy cannot be checked.",
      "Approving an output approves only the submitted file named on the screen, never a finished video. Files over the size limit and video stay in Microsoft for now. If no folder is ready, ask the Project Manager to press Prepare working folder."
    ],
    "links": [
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/work/tasks/[taskId]"
    ]
  },
  {
    "id": "projects-microsoft-files",
    "area": "projects",
    "title": "Upload, open and submit task files kept in Microsoft",
    "keywords": [
      "upload file",
      "open file",
      "download file",
      "check again",
      "copying",
      "submit again",
      "submit for approval",
      "supported file types",
      "large file phone onedrive",
      "file stays in microsoft",
      "file changed",
      "name already exists",
      "file from sales opens"
    ],
    "summary": "When your company keeps files in Microsoft, the task shows Upload file instead of the older steps; Submit an output points you to it. Files go straight to Microsoft and nothing is copied into the app. Video, audio, images, design, 3D, CAD, documents and archives are accepted; programs and macro files are not, and archives are not checked for harmful content. If a type is refused, ask the owner to add it. A file from Sales opens through Enginious OS, never a SharePoint link.",
    "steps": [
      "Press Upload file under the language and choose one or more files. They upload one after another with progress and a Cancel button. A name already in the folder is never overwritten: upload it as \"name (2)\" or open the one there. If the screen says the upload could not be confirmed, nothing was recorded and nothing was sent again: look in the folder, and if your file is there press This is my file (select the file you uploaded); if it is not, upload it again. The app only records an upload on its own when it can prove it was you, in this folder, and the file is unchanged since it finished; otherwise it never guesses, and you choose the file yourself with This is my file: the screen then lists the files found in the folder, nothing is recorded until you press This is my file, and Check again only looks at the folder (it does not upload again; if the folder could not be read completely it says so and does not say the file is missing). On a phone, for a very large file, use the OneDrive app to save it into the task's folder, then press Refresh.",
      "Press Open to look at a file or Download to save it. The address is made at that moment and is not kept; an address already opened may keep working until it expires, and a file that is no longer the recorded version is not opened.",
      "Press Submit for approval next to the file. The reviewer sees a protected copy, never your working file. While it is being made the row says Copying: wait, then press Check again (it only looks, and works after a reload). The row never says Submitted until the copy is finished. After about ten minutes the button becomes Submit again, which starts a fresh copy.",
      "If the file changes while it copies, or before approval, the screen says it changed: submit the latest version. If it says protected submission is not available yet, the owner has not confirmed the Protected folder or the check has expired: tell your Project Manager.",
      "Anyone with access to the SharePoint site can also add or see files in the working folder directly in Microsoft; the app controls only what it shows and what can be submitted. A Sales file you open from Files from Sales shows as changed if Sales edits it: ask Sales to clear the current version. On the delivery plan, a project kept in Microsoft does not offer Upload here: a note says so and links to Your files for this task, where you upload the file (it goes straight to the project's Microsoft folder); then press Choose an existing file to attach it; it appears there as \"Microsoft: name\" (not confirmed on the live system yet). A Microsoft file can be attached as a reference or as installation evidence only, not as a workshop photo, and only if you are in the Microsoft file pilot for this project; people on the project who are not in the pilot do not see Microsoft attachments on the plan. The plan opens the exact version recorded; if the file was edited in Microsoft since, it is not opened. Submitted outputs, protected copies and restricted files are never offered. A line that belongs to no task has no link: upload in a task's folder first. If the screen says it could not check where files are kept, no upload is offered; reload to try again; if the list of files could not be loaded it says so."
    ],
    "links": [
      {
        "label": "My Work",
        "href": "/projects/work"
      },
      {
        "label": "Handovers",
        "href": "/projects/handovers"
      }
    ],
    "screens": [
      "/projects/[id]/work/tasks/[taskId]"
    ]
  },
  {
    "id": "projects-handover",
    "area": "projects",
    "title": "Accept a Sales handover",
    "keywords": [
      "handover",
      "accept handover",
      "ask sales a question",
      "clarification",
      "delivery brief",
      "project manager",
      "assign project manager",
      "new project from sales",
      "handovers waiting"
    ],
    "summary": "When Sales wins a job, the handover comes to Projects. Handovers waiting on you are listed first, the longest wait at the top, however many older finished ones there are. My Day opens the exact brief. The brief starts with the agreed scope, the site and dates with the agency, the equipment, the dependencies and risks, the site contact Sales chose, and any question you already asked Sales.",
    "steps": [
      "Open the handover from My Day, or open Handovers.",
      "Read the brief.",
      "Press Accept handover to create the project with you as Project Manager; it opens on the project's Tracker, and Sales is told in the app.",
      "Or press Ask Sales a question; the handover goes back to Sales and you are told when they resubmit. While you hold the brief you can also press Withdraw and say why; an accepted handover cannot be withdrawn.",
      "Accepting twice opens the same project: a second one is never created. Under Files from Sales, open the drawings and brief Sales chose for the project and press Mark received for each one you have. Receipt is separate from accepting. If a file is missing or out of date, ask Sales a question. After you accept, everyone assigned to the project can open these files, in any department; someone only booked on a site shift cannot."
    ],
    "links": [
      {
        "label": "Handovers",
        "href": "/projects/handovers"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/handovers"
    ]
  },
  {
    "id": "projects-list-overview",
    "area": "projects",
    "title": "The Projects page: every project you can open",
    "keywords": [
      "project directory",
      "all projects",
      "completed projects",
      "archived projects",
      "next milestone of a project",
      "summary only",
      "who is the project manager"
    ],
    "summary": "The Projects page lists every project you can see, with its Project Manager, status and key dates. Needs you at the top links to what waits for you across projects. A project you work on opens in full; any other project opens a short summary beside the list, because its plans, chat and files are for its team. The Next milestone column is filled only for projects you are part of.",
    "steps": [
      "Open Projects & Tasks, then Projects.",
      "Type in the search box to find a project by name, reference or Project Manager.",
      "Use Show to switch between Ongoing and Completed and archived, and Kind, Status, Company or Event edition to narrow the list. Press Clear to remove the filters.",
      "Click a column heading such as Key dates or Status to sort, or choose Board to see the ongoing projects by status.",
      "Click a project to open it. All projects on the project brings you back to the same list. A project with work packages shows a small count under its name, such as 1/3 work packages, with review beside it when one waits for review. Press it to open them."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects"
    ]
  },
  {
    "id": "projects-new-internal",
    "area": "projects",
    "title": "Start an internal project",
    "keywords": [
      "new internal project",
      "create a project",
      "add a project",
      "internal project",
      "accountable owner",
      "project reference code",
      "set code",
      "ongoing work",
      "showroom project",
      "no client project"
    ],
    "summary": "An internal project is for work with no client and no Sales enquiry, such as showroom technology or maintenance. Only a founder, or someone a founder allowed to assign Project Managers, can create one; everyone else does not see the button. The person you name as accountable owner becomes its Project Manager. Client projects are never created here: they start when a Project Manager accepts a Sales handover. Pressing Create project twice makes two projects, so press it once.",
    "steps": [
      "Open Projects and press New internal project.",
      "Enter the Project name and choose the Accountable owner. With more than one company, choose the Company first.",
      "Open Add more details if you want a Start date, End date, Ongoing work or a Brief.",
      "If the form says the company has no project reference code yet, a founder sets it with Set code first.",
      "Press Create project. The new project opens in Planning."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "New internal project",
        "href": "/projects/new"
      }
    ],
    "screens": [
      "/projects/new",
      "/projects"
    ]
  },
  {
    "id": "projects-status",
    "area": "projects",
    "title": "Put a project on hold, resume it or reopen it",
    "keywords": [
      "put a project on hold",
      "hold a project",
      "resume a project",
      "review date",
      "archive a project",
      "reopen a project",
      "edit project details",
      "manage project"
    ],
    "summary": "The Project Manager, a temporary project leader or a founder moves a project on, holds it or resumes it from Manage project in the project header. The Project Manager or a founder can also drag the project in the Projects card view. One step forward needs nothing more; going back or skipping a step needs a reason; a hold needs a reason and a review date. Completing has its own page, Complete project. Reopening a completed project is only for founders and people a founder allowed to reopen.",
    "steps": [
      "Open the project, press Manage project and choose Change status. Or on Projects choose Board and use Move to on the card.",
      "Choose where it moves under Move to, fill in the Reason, or Why is it on hold? and Review date, and press Save status.",
      "To bring a held project back, choose Resume: it returns to the stage it was held from.",
      "To change the name, dates, location or priority, choose Manage project, then Edit details, and press Save details.",
      "To reopen a completed project, choose Manage project, then Reopen project, say why, and press Reopen."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects",
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-calendar",
    "area": "projects",
    "title": "The project calendar",
    "keywords": [
      "project calendar",
      "my calendar",
      "company calendar",
      "task deadlines",
      "review requests",
      "milestones",
      "site bookings",
      "month view",
      "week view",
      "agenda",
      "time zone",
      "project dates",
      "project spans"
    ],
    "summary": "Calendar has two views. My calendar shows your own task deadlines, the reviews waiting for you, the milestones of projects you are on and the site bookings made for you. Company calendar shows only each project's reference, name, status and start and end dates, never its tasks or bookings. Nothing can be changed here: click an entry to open the project and change it there. Deadlines are plain dates; timed site bookings show the site's own time first.",
    "steps": [
      "Open Projects & Tasks, then Calendar.",
      "Choose My calendar or Company calendar.",
      "The calendar opens on the week. Choose Month, Week or Agenda, and use the arrows or Today to move through time.",
      "On a phone, open the Filters line first. On My calendar, tick what to show under Show only (the chosen ones are filled in), choose a zone under Show times in, and press Apply.",
      "Click an entry to open its project. Press Back to Calendar there to return to the same date, view and filters. A site activity reads the same in Month, Week and Agenda as on the Site schedule: Started only after the Project Manager recorded the start, Finished once it is marked done."
    ],
    "links": [
      {
        "label": "Calendar",
        "href": "/projects/calendar"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/calendar"
    ]
  },
  {
    "id": "projects-add-task",
    "area": "projects",
    "title": "Add a task to a project",
    "keywords": [
      "add task",
      "new task",
      "create a task",
      "assign a task",
      "give someone a task",
      "needs review",
      "depends on",
      "collaborators",
      "task for myself",
      "who can assign tasks"
    ],
    "summary": "Anyone on a project can add a task for themself from the project's Work page. A department head can also give tasks to the people in their team, and the Project Manager to anyone on the project. Three fields are enough: what needs doing, the assignee and the due date. The rest (department, deliverable, milestone, priority, review, dependencies, collaborators) is under Add more details. A person given a task by someone else is told.",
    "steps": [
      "Open Projects, choose the project and stay on Work.",
      "Press Add task in the task list.",
      "Fill in What needs doing, choose the Assignee and set Due.",
      "Open Add more details only if needed. A department head or the Project Manager can tick Needs review so that someone else accepts the work.",
      "Press Add task. It appears in the list as To do."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-task-blocker",
    "area": "projects",
    "title": "Report or clear a blocker on a task",
    "keywords": [
      "blocker",
      "blocked",
      "report a blocker",
      "task is stuck",
      "clear blocker",
      "unblock",
      "who can unblock",
      "cannot mark done",
      "waiting on someone",
      "blocked task"
    ],
    "summary": "When something stops a task, its assignee, the department head or the Project Manager reports a blocker on the task: what is in the way and who is responsible for unblocking it. That person is told, and the Project Manager is told as well when someone else is named. A blocked task shows Blocked in the list and cannot be marked done until the blocker is cleared. The assignee, the department head, the Project Manager or the named person can clear it.",
    "steps": [
      "Open the task from the project's Work page or from My Work.",
      "Press Report a blocker.",
      "Write What is blocking it and check Who is responsible for unblocking it (a person is suggested; change it if someone else can clear it).",
      "Press Report blocker.",
      "To clear it later, open the task, press More, choose Clear blocker, add a note if useful and press Clear blocker."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/work",
      "/projects/[id]/work/tasks/[taskId]"
    ]
  },
  {
    "id": "projects-task-review",
    "area": "projects",
    "title": "Send a task for review and review it",
    "keywords": [
      "send for review",
      "ready for review",
      "review a task",
      "accept and complete",
      "request changes",
      "withdraw from review",
      "waiting for your review",
      "who reviews",
      "needs review",
      "sent back"
    ],
    "summary": "A task marked Needs review is finished by someone other than the person who did it: the head of its department or the Project Manager. The assignee starts it and sends it for review; the reviewer is told and accepts it or asks for changes with a reason; the assignee is told the result. Nobody reviews their own work. A task without Needs review is simply marked done by its owner. A blocked task cannot be accepted until the blocker is cleared.",
    "steps": [
      "Assignee: open the task, press Start, and when the work is finished press Send for review.",
      "Reviewer: open the project's Work page and look under Waiting for your review, or open My Work, then press Review.",
      "Press Accept and complete to finish the task.",
      "Or press Request changes, write what needs changing and confirm. The task returns to In progress.",
      "Assignee, before a decision: open Status on the task and choose Withdraw from review to take it back."
    ],
    "links": [
      {
        "label": "My Work",
        "href": "/projects/work"
      },
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work",
      "/projects/[id]/work/tasks/[taskId]"
    ]
  },
  {
    "id": "projects-task-due-date",
    "area": "projects",
    "title": "Change a task's due date",
    "keywords": [
      "change due date",
      "move a deadline",
      "new due date",
      "reschedule a task",
      "why is the date changing",
      "dependent tasks",
      "deadline changed",
      "overdue task",
      "postpone a task"
    ],
    "summary": "The assignee, the department head or the Project Manager can change the due date of an open task. A reason is asked for and kept in the task's history with the old and new date. Nothing else is moved for you: if other tasks depend on this one and would now start before it finishes, they are listed so you can review them with their owners. When the assignee moves the date, the Project Manager and the department head are told; when one of them moves it, the assignee is told.",
    "steps": [
      "Open the project's Work page (or My Work) and find the task.",
      "Press the pencil beside its due date, in the list or on the task.",
      "Choose the new Due date and fill in Why is the date changing?",
      "If dependent tasks are listed, read them and tick I have seen this and will review them.",
      "Press Save due date."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/work",
      "/projects/[id]/work/tasks/[taskId]"
    ]
  },
  {
    "id": "projects-milestones-deliverables",
    "area": "projects",
    "title": "Milestones and deliverables",
    "keywords": [
      "milestone",
      "add milestone",
      "accept milestone",
      "deliverable",
      "add deliverable",
      "department deliverable",
      "change status",
      "progress",
      "required milestone",
      "reopen milestone",
      "manage milestones"
    ],
    "summary": "Milestones are the points a project is accepted against; deliverables are pieces of work given to one department. The Project Manager adds and changes both. The head of the responsible department can update a deliverable's description, date and status and gives its work out as tasks. Progress counts accepted required milestones only. A milestone is accepted once its deliverables are closed, and a deliverable once its tasks are. Deferring, cancelling or reopening needs a reason.",
    "steps": [
      "Open the project's Work page and open Milestones & deliverables at the bottom (or press Manage milestones).",
      "Project Manager: press Plan in the task list and choose Add milestone or Add deliverable; for a deliverable choose the Department team and the Milestone.",
      "Press Edit to change one. A changed date asks why.",
      "Press Change status, choose the New status, give the reason if asked and press Change status.",
      "To accept, first close what belongs to it: a deliverable's tasks, a milestone's deliverables."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-timeline",
    "area": "projects",
    "title": "The project timeline: Delivery and Site",
    "keywords": [
      "timeline",
      "project timeline",
      "delivery timeline",
      "site timeline",
      "site production timeline",
      "project plan",
      "add timeline item",
      "suggested stages",
      "change a date",
      "timeline bars",
      "plan calendar",
      "project calendar view"
    ],
    "summary": "Timeline is the project's plan. Choose Delivery (the build) or Site (what happens on site) and show it as a List, a Calendar or a Timeline of bars; switching the view never changes a date. The Project Manager, a temporary project leader or a founder changes the plan; everyone else on the project reads it. Nothing reaches the client unless an item is ticked for the client timeline and a version is issued from Files & client plan. A finished project's plan is read-only.",
    "steps": [
      "Open the project and choose Timeline.",
      "Choose Delivery or Site, then List, Calendar or Timeline.",
      "On an empty plan press Create suggested stages to start from the suggestion, or press Add item.",
      "In Add item fill What and choose When: Dates, Date and time at the site, or Not scheduled yet. Then press Add item.",
      "Use Edit to change an item (give a reason when the dates change) or Delete to remove it. An item that a site booking uses cannot be deleted until the booking is cancelled."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "Project calendar",
        "href": "/projects/calendar"
      }
    ],
    "screens": [
      "/projects/[id]/plan"
    ]
  },
  {
    "id": "projects-site-bookings",
    "area": "projects",
    "title": "Book people on site",
    "keywords": [
      "site booking",
      "book someone on site",
      "book a person",
      "on site",
      "double booking",
      "overlap",
      "conflict",
      "check conflicts",
      "confirm booking",
      "tentative booking",
      "cancel booking",
      "travel time",
      "preparation time",
      "who can book"
    ],
    "summary": "A site booking reserves one person at a site, in the site's own time, with preparation and travel time. The Project Manager books anyone on the project; a department head books the people of their own team. A booking starts as tentative. Confirming compares it with the person's confirmed site bookings on every project: an overlap stops it, unless a founder or someone a founder gave site-conflict authority to confirms it with a reason. The person is told when they are booked, changed or cancelled.",
    "steps": [
      "Open the project, choose Timeline, then Site.",
      "Under Site bookings press Add booking. Choose Who is booked, the Site / location, the time zone of the site, Starts and Ends, then press Add booking (tentative).",
      "Press Check conflicts to see the person's overlapping bookings. Projects you cannot see are only counted.",
      "Press Confirm booking. If it is refused for an overlap, change the time or the person, or ask someone with site-conflict authority to use Confirm even if it overlaps (needs a reason).",
      "Use Edit to change a booking (changing who, when or the travel time makes it tentative again) or Cancel booking to cancel it."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "Project calendar",
        "href": "/projects/calendar"
      }
    ],
    "screens": [
      "/projects/[id]/plan"
    ]
  },
  {
    "id": "projects-dependencies",
    "area": "projects",
    "title": "Dependencies on others",
    "keywords": [
      "dependency",
      "dependencies on others",
      "waiting for",
      "standbuilder",
      "power and network",
      "structure ready",
      "site access",
      "access permitted",
      "confirm a dependency",
      "not yet confirmed",
      "expected date",
      "responsible organisation"
    ],
    "summary": "Dependencies on others are things outside the team that must happen first: structure ready, power and network, access, the standbuilder's work. They are on the Site plan and are a record for the team only: nothing is sent to anyone. The Project Manager adds and updates them; everyone on the project can read them. A new dependency always starts as Not yet confirmed: set Confirmed or Not possible with Edit.",
    "steps": [
      "Open the project, choose Timeline, then Site.",
      "Under Dependencies on others press Add dependency.",
      "Fill What are you waiting for, choose the Kind, and add the Expected date and the Responsible organisation. Then press Add dependency.",
      "When the other party confirms, press Edit, set Confirmation to Confirmed and press Save dependency.",
      "Tick Offer this on the client timeline only if the client should see it in the next issued version."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/plan"
    ]
  },
  {
    "id": "projects-files-client-plan",
    "area": "projects",
    "title": "Files and the client plan",
    "keywords": [
      "project files",
      "upload a file",
      "add a link",
      "documents",
      "completion evidence",
      "restricted file",
      "remove a file",
      "client timeline",
      "client plan",
      "issue the timeline",
      "issue a new version",
      "download pdf",
      "record as sent",
      "client acceptance",
      "outdated timeline",
      "out of date"
    ],
    "summary": "Files & client plan holds the project's files and links and the client timeline. Anyone on the project can add and open files and links, and remove what they added; the Project Manager can remove any, and alone sees files marked Restricted. The client timeline shows only what was ticked for the client. Issuing freezes a numbered version and sends nothing; sent and accepted are recorded separately by the Project Manager. If the plan changes later, the latest version is marked Outdated until a new one is issued.",
    "steps": [
      "Open the project and choose the Files tab.",
      "To add a file choose Upload a file, pick the file, choose What is it and press Upload file. For a link choose Add a link and press Add link.",
      "Project Manager: tick what the client sees (individual tasks only one by one), check What would be issued now, then press Issue this timeline (later, Issue a new version).",
      "Press Download PDF and send it to the client yourself. Then press Record as sent and say how and to whom.",
      "When the client agrees, press Record client acceptance and give the date and who accepted."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/documents"
    ]
  },
  {
    "id": "projects-people-access",
    "area": "projects",
    "title": "Add or remove people on a project",
    "keywords": [
      "add someone to a project",
      "remove from project",
      "project members",
      "people and access",
      "department team",
      "department head",
      "temporary leader",
      "acting project manager",
      "change project manager",
      "who is on the project",
      "sales link",
      "project team"
    ],
    "summary": "People & access lists everyone on a project, their role and their department team. The Project Manager, a temporary leader or a founder adds and removes people. Only people who already have Projects access can be added. A removed person loses the project's details, files, notices and Chat group straight away. The Project Manager and a department head cannot be removed until someone else takes that role.",
    "steps": [
      "Open the project and press Team in the project header.",
      "To add someone, choose them under Add a person, pick a department if you want one, and press Add to project.",
      "To remove someone, press Remove on their row, choose who takes over their open tasks if asked, and press Remove.",
      "For a department, press Add department team, name it and choose its head; use Department on a row to move a person.",
      "The Project Manager or a founder can hand over while away: under Temporary project leadership choose a member and a last day, then press Appoint. End now stops it early."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/people"
    ]
  },
  {
    "id": "projects-feedback-scope",
    "area": "projects",
    "title": "Feedback and scope changes on a project",
    "keywords": [
      "project feedback",
      "add feedback",
      "correction",
      "scope change",
      "propose a scope change",
      "approve scope",
      "reject scope change",
      "decide scope",
      "withdraw proposal",
      "change request",
      "extra work"
    ],
    "summary": "Feedback & changes keeps what was asked for after the job was agreed, and every change to the agreed scope. The Project Manager adds feedback as a correction or as a proposed change. Something outside the agreed scope needs a scope change proposal, and only a person with scope approval can approve or reject it, with a reason. Approving replaces the current scope; the original stays on record. No date or cost moves by itself, and a chat message never approves anything.",
    "steps": [
      "Open the project and press Feedback & changes in the project header.",
      "Project Manager: press Record feedback, say who gave it, what was asked and whether it is a correction or a proposed change, then Save feedback.",
      "The person responsible presses Update on the entry to set its status and say how it was resolved, declined or deferred.",
      "Project Manager: press Propose a scope change, write the whole scope as it would read and the effect on dates, then Record proposal.",
      "Scope approver: open the proposal from My Day or on this page, press Decide, choose Approve or Reject, give the reason and press Record decision."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Day",
        "href": "/"
      }
    ],
    "screens": [
      "/projects/[id]/changes",
      "/projects/scope-decisions/[scopeChangeId]"
    ]
  },
  {
    "id": "projects-complete",
    "area": "projects",
    "title": "Complete a project",
    "keywords": [
      "complete project",
      "close a project",
      "finish project",
      "completion",
      "client confirmation",
      "completion evidence",
      "unfinished tasks",
      "cancel or defer",
      "completion note",
      "signed handover",
      "equipment still out"
    ],
    "summary": "Only the Project Manager, a temporary leader or a founder can complete a project. Nothing is marked done for you: every unfinished task, deliverable, milestone, piece of client feedback and upcoming site booking needs your decision and a reason. A client project also needs the client's confirmation. Completing does not return equipment: anything still out stays outstanding until the warehouse records its return. If the page says something could not load, press Retry; what you typed is kept.",
    "steps": [
      "Open the project, press Manage project and choose Complete project.",
      "Under Unfinished work choose Cancel, Defer, Resolve or Decline for each item and write the reason. Apply to all sets a whole group at once.",
      "For a client project choose the Kind of confirmation (E-mail reference, Signed handover or Uploaded confirmation), the date the client confirmed and who confirmed.",
      "Write the completion note.",
      "Press Complete project. The list under Before you can complete the project shows anything still missing."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/complete"
    ]
  },
  {
    "id": "projects-history-reopen",
    "area": "projects",
    "title": "Project history and reopening a project",
    "keywords": [
      "project history",
      "change log",
      "who changed the date",
      "sales handover snapshot",
      "completion record",
      "reopen project",
      "reopen a completed project",
      "closed too early",
      "what was agreed",
      "history tab"
    ],
    "summary": "History shows three things: the Sales handover as it was accepted, every completion with its evidence and the decisions taken, and the change log of dates, status, the Project Manager and people (the latest 100 changes). It is read-only. A founder, or someone a founder allowed to reopen projects, can reopen a finished project with a reason. The earlier completion stays in History, and anything cancelled or deferred at completion stays that way until the Project Manager reinstates it.",
    "steps": [
      "Open the project, press Manage project and choose History.",
      "Read Sales handover for what was agreed, Completion and reopening for each completion, and Change log for who changed what and why.",
      "To reopen a finished project, press Manage project and choose Reopen project. It is offered only to the people who may reopen.",
      "Write why it is being reopened and press Reopen. The project returns to In progress.",
      "The Project Manager then reinstates the cancelled or deferred items that still matter."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/history"
    ]
  },
  {
    "id": "projects-assign-project-manager",
    "area": "projects",
    "title": "Name the Project Manager for a handover",
    "keywords": [
      "assign project manager",
      "name the project manager",
      "change project manager",
      "who assigns the PM",
      "handover waiting for a project manager",
      "founder",
      "PM assignment",
      "choose a PM",
      "handover submitted by sales"
    ],
    "summary": "When Sales submits a handover, a founder, an Operations Manager, or someone a founder gave PM assignment to, names the Project Manager. Those handovers are listed under Waiting for a Project Manager to be named, the longest wait first. Only people with Projects access in that company can be chosen. The person you name is told, and then accepts the handover or asks Sales a question. You can change the Project Manager until the handover is accepted.",
    "steps": [
      "Open Handovers under Projects, or open the handover from My Day.",
      "Read the brief: agreed scope, site and dates, equipment, dependencies and risks.",
      "Choose a person under Project Manager and press Assign Project Manager.",
      "To name someone else later, press Change Project Manager. On a live project it is under Team (People & access) and asks for a reason; both Project Managers are told.",
      "If the person is not in the list, a founder gives them Projects access first."
    ],
    "links": [
      {
        "label": "Handovers",
        "href": "/projects/handovers"
      },
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/handovers"
    ]
  },
  {
    "id": "projects-equipment-request",
    "area": "projects",
    "title": "The Equipment tab of a project",
    "keywords": [
      "equipment for a project",
      "project equipment tab",
      "equipment draft",
      "imported from the sales handover",
      "technology template",
      "substitute",
      "still out"
    ],
    "summary": "The Project Manager asks the warehouse for equipment on the project's Equipment tab. A project that came from Sales starts with a draft marked Imported from the Sales handover. A request is a Draft until you press Send to Warehouse; sending sets nothing aside; the warehouse does that next. Availability check from Sales shows what the warehouse found before the job was won, and says when the project has changed since. Equipment by site run shows each run with its request.",
    "steps": [
      "Open the project, then Equipment. Open the draft, or press New equipment request and Create draft.",
      "Tick the site runs the request serves. Press Use these dates to take the suggested Leaves warehouse and Due back, or type them, then press Save the dates and site runs.",
      "Use Add an item or Add from a technology template; change a line under More.",
      "Press Send to Warehouse. If something is missing, the page says what.",
      "Afterwards watch Reserved and Not covered yet; use Accept or decline for a proposed substitute, and Need to buy or rent for a shortage."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/equipment"
    ]
  },
  {
    "id": "projects-equipment-notes",
    "area": "projects",
    "title": "Dispatch and return notes on a project",
    "keywords": [
      "dispatch note",
      "return checklist",
      "return note",
      "acknowledge",
      "confirm this list",
      "report a difference",
      "dispatch waiting for you",
      "returned please confirm",
      "equipment still out",
      "download PDF",
      "equipment not returned",
      "finished project equipment"
    ],
    "summary": "Where your company uses dispatch notes, each time the warehouse sends equipment to a project or receives it back, a numbered note appears under Dispatch & return notes on the Equipment tab. The Project Manager acknowledges it or reports a difference; nothing waits for the answer and no equipment moves because of it. Equipment still out lists what has not come back. Completing a project does not return equipment: only the warehouse records a return.",
    "steps": [
      "Open the note from My Day, or open the project, then Equipment.",
      "Read the lines. Press Acknowledge for a dispatch, or Confirm this list for a return.",
      "If something differs, press Report a difference, tick the lines, choose what is different and press Send to the warehouse.",
      "The warehouse answers it. Withdraw the report takes your report back.",
      "Use Download PDF or Open to print for a copy of the note."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/equipment"
    ]
  },
  {
    "id": "projects-won-job-to-finished",
    "area": "projects",
    "title": "From a won job to a finished project: who does what",
    "keywords": [
      "who does what",
      "won job",
      "handover to project",
      "project workflow",
      "next step",
      "sales to projects",
      "warehouse",
      "dispatch",
      "returns",
      "complete project",
      "start to finish",
      "whose turn"
    ],
    "summary": "A won job passes from Sales to a founder or Operations Manager, to the Project Manager, to the warehouse and back. Sales submits the handover. A founder or Operations Manager names the Project Manager, who accepts it: that creates the project and opens its Tracker (the Work page is one click away). The Project Manager adds the team, plans the tasks and submits the equipment request. The warehouse reserves, sends out and later records what came back. Completing the project does not return equipment.",
    "steps": [
      "Sales: confirm the enquiry as won, then prepare and submit the handover.",
      "Founder or Operations Manager: open Handovers and press Assign Project Manager.",
      "Project Manager: press Accept handover (it opens the Tracker, where you press Bring in accepted technologies, or Add technology / activation when the handover is a brief with no list of technologies), add people under Team in the project header, and add tasks on Work. Everyone added is in the project's Chat.",
      "Project Manager: on Equipment, check the draft, tick its site runs and press Send to Warehouse; acknowledge the dispatch note when it comes.",
      "Project Manager: use Manage project, Complete project when the work is done. Warehouse: record the returns; the Project Manager confirms the return list."
    ],
    "links": [
      {
        "label": "Handovers",
        "href": "/projects/handovers"
      },
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      },
      {
        "label": "Requests",
        "href": "/inventory/requests"
      }
    ],
    "screens": [
      "/projects/handovers",
      "/projects/[id]/work",
      "/projects/[id]/equipment"
    ]
  },
  {
    "id": "projects-delivery-plan",
    "area": "projects",
    "title": "The Tracker of a project",
    "keywords": [
      "tracker",
      "project tracker",
      "one row per activation",
      "project plan",
      "delivery plan",
      "plan the project",
      "break a technology into requirements",
      "technologies and activations",
      "requirements",
      "summary of what needs attention",
      "next site date",
      "delegate a section",
      "accountable owner",
      "start from a sequence",
      "bring in accepted technologies",
      "raise a correction"
    ],
    "summary": "The Tracker (called the Project Plan until December 2026) is where the Project Manager breaks each technology of an accepted job into what it needs, gives each piece an owner and dates, and sees what holds up delivery. Everyone on the project can read it. Sections: Hardware, Content, Apps, Engineering & integration, Site work; a simple job may use only Hardware and Site work.",
    "steps": [
      "Open the project and choose the Tracker tab (the project opens there for the people who manage it; also the card on Work, and where Accept handover takes you). Each activation is one row: owner, ready-by date, Hardware, Content, other work and the next action; each status is a short phrase with a thin bar (hover it for the full count, for example \"0 of 2 finished · 1 draft\"). Open a row to see its requirements; search, or choose Mine or Needs attention, to narrow the list.",
      "Read the Needs attention line at the top. It keeps the critical items (open blockers, late or overdue work, an activation whose ready-by date has passed) and the next action in view; press it to open the next site date and every item, most urgent first. On a phone the line is short; press it to read the whole next step, and press Details under the project name to see the reference, Team, Feedback & changes, Chat and Manage project. Each item opens its row. Equipment that was only partly sent reads \"Sent 1 of 5, 4 outstanding\", never as delivered, and a requirement that was cancelled or deferred is shown as such, never as finished. A completed or archived project shows its history first and prompts only for equipment still out.",
      "Project Manager: accepting a handover does not add anything to the plan. Press Bring in accepted technologies in the highlighted Next step panel at the top to add what the handover accepted (a manual step; pressing it again never duplicates or overwrites your edits), or press Add technology / activation with a quantity, an accountable owner and a ready-by date. On a plan with nothing in it yet (for example a handover that is a brief only), Add technology / activation and the Excel menu are in the middle of the page.",
      "Open a technology and press Add requirement, or Start from a sequence (Moodboard, Storyboard, First draft and so on, each waiting for the one before; rename, add or remove steps, give each an owner and dates).",
      "Use Who defines each section to hand a section to Engineering, Content, Programming or the Site Lead. Anyone can press Correction if something is wrong."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-plan-hardware-and-release",
    "area": "projects",
    "title": "Hardware and releasing the plan",
    "keywords": [
      "release the plan",
      "release work to the teams",
      "hardware in the plan",
      "supply route",
      "manual hardware line",
      "needs stock match",
      "specification pending",
      "needs sourcing",
      "rent",
      "buy",
      "client supplied",
      "review and send to warehouse",
      "draft equipment request"
    ],
    "summary": "Release gives the work to the teams: each work requirement becomes one task for its owner, and each hardware line matched to Inventory goes on the project's draft equipment request. Releasing again, or at the same time, never creates anything twice.",
    "steps": [
      "Hardware: choose how it is supplied: From stock, Buy, Rent or Client supplied. For From stock choose the stock item. If it is not there yet, save the line: it stays in the plan as Needs stock match or Specification pending while everything else is released.",
      "Bought, rented or client-supplied hardware is followed in the plan with its owner and expected date and is never sent to the warehouse.",
      "Project Manager: press Release plan. Read what it will create first, then confirm.",
      "Press Review and send to Warehouse on a hardware line to open the draft request, and submit it on the Equipment tab.",
      "Later, press Match to stock on that line, choose the stock item and release again: it is added once, and its description and quantity are not typed again."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-plan-same-requirement",
    "area": "projects",
    "title": "Two plan lines for one handover requirement: Same requirement",
    "keywords": [
      "same requirement",
      "doubled equipment",
      "duplicate equipment line",
      "twelve instead of six",
      "ambiguous hardware",
      "could not pair",
      "handover and plan both list it",
      "release did not guess"
    ],
    "summary": "When the handover already asked for an item and the plan has more than one hardware line that could be the same requirement, the release does not guess. It keeps every line, says which lines it could not pair, and releases each as its own requirement, so nothing is lost and nothing is merged by itself.",
    "steps": [
      "Open the project's Delivery plan as the Project Manager or a founder and read which hardware lines were not paired.",
      "On the plan line that really is the handover's requirement, press Same requirement.",
      "Read both lines and the quantity you will end up with, then confirm. If someone changed the plan or the request after you opened the page, nothing is changed and the page asks you to refresh and read both lines again. Pressing Same requirement twice for the same pair is harmless.",
      "The duplicate request line is cancelled and kept in the history, never deleted. If the warehouse already has the request, this step cannot change its quantity."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-plan-after-release",
    "area": "projects",
    "title": "Follow the Project Plan after release",
    "keywords": [
      "timeline of the plan",
      "breakdown and timeline",
      "milestone n of m complete",
      "ready for mockup",
      "propose change to released work",
      "task update pending",
      "resolve task update",
      "late dependency",
      "unscheduled work"
    ],
    "summary": "After release the task is the record: the person doing it updates it once in My Work, and the Tracker, its Timeline and the milestone show the same status. Dates and owners change by proposal.",
    "steps": [
      "Press Timeline beside Breakdown to see the same work with dates across; work with no dates is listed under the chart and a late predecessor is shown against the work that waits for it.",
      "A milestone shows how many of its tasks are complete and which are outstanding. All tasks complete means ready to confirm; confirming the milestone is a separate step on Work.",
      "To change something released, press Edit, then Propose change. The Project Manager approves or rejects it.",
      "When a new owner, date or milestone is approved, or an old one is cleared, the task is updated to match. If the task cannot take it, the requirement says Task update pending.",
      "Project Manager: press Resolve, then Retry the update, or Keep the task as it is."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-delivery-plan-excel",
    "area": "projects",
    "title": "Fill the Tracker from Excel",
    "keywords": [
      "project plan excel",
      "delivery plan excel",
      "download template",
      "import excel",
      "export excel",
      "project plan workbook",
      "deliverables sheet",
      "breakdown sheet",
      "reimport the plan"
    ],
    "summary": "You can prepare the plan in Excel (the Excel menu on the Tracker). Download template gives a workbook with a Deliverables sheet and an optional Breakdown sheet; a simple job needs only Deliverables. Export Excel gives the current plan with its IDs, so you can edit and import it again without making duplicates. Importing shows a preview first and changes nothing until you confirm; it never releases anything. Planned start dates, supply routes, details, milestones and waits-for are set on screen, not in the workbook.",
    "steps": [
      "On the Tracker open the Excel menu and press Download template, or Export Excel to edit the current plan (Export Excel is offered once the plan has at least one row).",
      "Fill one row per technology. Keep the ID columns as they are; leave them empty for new rows.",
      "Press Import Excel and upload the file. Read the preview: Add, Update, Unchanged, Needs attention.",
      "Answer anything under Needs attention, such as a name that matches two people, then press Import.",
      "Back on the Tracker, the Project Manager presses Release plan when the work should go to the teams."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery/import"
    ]
  },
  {
    "id": "projects-closeout-report",
    "area": "projects",
    "title": "The closeout report of a project",
    "keywords": [
      "closeout report",
      "generate closeout report",
      "project closeout",
      "review data to be sent",
      "facts-only draft",
      "approve the report",
      "download the closeout report",
      "lessons for the next project",
      "client sign-off not recorded"
    ],
    "summary": "The closeout report is an internal report about one project, prepared by its Project Manager from the project's own records. You first see exactly what would be used; written text such as scope wording and client words is left out unless you tick it. Writing with the AI model sends only that reviewed content to Anthropic; a facts-only draft sends nothing. The report always states recorded facts such as client sign-off and equipment still out. Nothing goes to the client, and the project is not completed by it.",
    "steps": [
      "Open the project, press Manage project and choose Closeout report.",
      "Read Review data to be sent. Tick only the written text you want included.",
      "Press Send to Anthropic and write the draft, or Write a facts-only draft.",
      "Check each paragraph against its sources, edit it, then press Save edits.",
      "Press Approve version, then Download PDF on the approved version."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/closeout"
    ]
  },
  {
    "id": "operations-upcoming-work",
    "area": "projects",
    "title": "Operations: Upcoming Work",
    "keywords": [
      "upcoming work",
      "flagged enquiries",
      "operations planning",
      "provisional project manager",
      "capacity conflict",
      "ask sales to confirm",
      "next step with",
      "tentative job",
      "plan a job before it is won",
      "next unresolved item",
      "expected decision",
      "tentative dates"
    ],
    "summary": "Upcoming Work is for Operations Managers. It lists the enquiries Sales flagged for one company. Each card is headed by the event and venue and shows four things: the dates (installation, show and dismantling, marked tentative until confirmed), the expected decision, the provisional Project Manager and the next unresolved item. Press More for teams, equipment, risk and questions. It never shows prices, quotes or Sales notes. Nothing is booked until the enquiry is won and its handover is accepted.",
    "steps": [
      "Open Operations, then Upcoming Work. Choose the company if you have more than one.",
      "Use the search, Stage and Next step with to narrow the list.",
      "Press Plan on an enquiry. Choose a Provisional Project Manager, set Operational risk, tick Capacity conflict if it clashes, or write under Ask Sales to confirm.",
      "Press Save planning. Sales reads it on the enquiry; no separate notice is sent.",
      "Once the handover is submitted, press Assign a Project Manager."
    ],
    "links": [
      {
        "label": "Upcoming Work",
        "href": "/operations/upcoming"
      },
      {
        "label": "Overview",
        "href": "/operations"
      }
    ],
    "screens": [
      "/operations/upcoming"
    ]
  },
  {
    "id": "operations-overview-decisions",
    "area": "projects",
    "title": "Operations Overview: what needs you first",
    "keywords": [
      "operations overview",
      "booked twice",
      "crew overlap",
      "double booked",
      "needs my decision",
      "handover stalled",
      "installation at risk",
      "blocker not resolved",
      "summary cards",
      "delivery timeline",
      "next installations",
      "equipment issues",
      "partly dispatched",
      "event edition",
      "delivery by week",
      "equipment lines ready",
      "team pressure"
    ],
    "summary": "The Overview is for Operations Managers. Four cards at the top give the counts and open their lists: Needs my decision, Installations in the next 14 days, Equipment issues and Upcoming Sales work. Needs my decision names who each item is with, since when and why, with one button. Beside it is the delivery timeline for the next 30 days; enquiry dates are marked Tentative until won. Below are delivery by week, equipment issues, equipment by site run and project health. Operations changes no task, booking or stock.",
    "steps": [
      "Open Operations, then Overview. Choose the company if you have more than one.",
      "Press a card at the top to jump to its list.",
      "Start with Needs my decision. For Project Manager not assigned press Assign a Project Manager, choose the person and press Assign Project Manager. They accept it; you cannot accept for them.",
      "For other items press the button on the item and speak to the person named under With.",
      "Under Next installations read the label, the event edition and how many equipment lines are ready. Under Equipment issues, Partly dispatched shows how many lines have gone out; press the project to open its Equipment tab. Decisions assigned to me and follow-ups (with the person each waits on) come first, then Next on site. Each dated site activity appears once, with a link to its row on the Site schedule; a date from the project header is labelled, and a date from Sales before handover is labelled tentative. A date that has passed reads start unconfirmed until the Project Manager records the start. Press a request code to open that equipment request and its next action. Under Team pressure read who is booked on two confirmed site assignments that overlap: both assignments are listed with their times at each site and a link to each. An assignment in a company you do not manage shows its time only."
    ],
    "links": [
      {
        "label": "Overview",
        "href": "/operations"
      },
      {
        "label": "Handovers",
        "href": "/projects/handovers"
      }
    ],
    "screens": [
      "/operations"
    ]
  },
  {
    "id": "operations-project-health",
    "area": "projects",
    "title": "Project health labels in Operations",
    "keywords": [
      "project health",
      "health label",
      "on track",
      "needs attention",
      "at risk",
      "not enough information",
      "how the label is decided",
      "is a project at risk",
      "why is a project at risk"
    ],
    "summary": "Each live project on the Operations Overview has one label, taken from the records. At risk: it starts within 14 days or is under way and has a shortage, an unsent equipment list, a blocked or overdue task, an overdue milestone or unreleased Delivery plan lines; or equipment is overdue back. Needs attention: a blocked or overdue task or a shortage further ahead, no Project Manager, or a booking to review. Not enough information: no date recorded. On track: dates recorded and nothing against it. It is not a score.",
    "steps": [
      "Open Operations, then Overview, and scroll to Project health.",
      "Read the reasons under the label. Each one opens the screen where it is dealt with.",
      "Open the ⓘ beside Project health to read how the label is decided.",
      "The label follows the records. To change it, speak to the Project Manager or the warehouse named on the item."
    ],
    "links": [
      {
        "label": "Overview",
        "href": "/operations"
      }
    ],
    "screens": [
      "/operations"
    ]
  },
  {
    "id": "projects-equipment-booking-review",
    "area": "projects",
    "title": "After a date change: mark as reviewed",
    "keywords": [
      "project date changed",
      "installation date brought forward",
      "mark as reviewed",
      "date change review",
      "reviewed after a date change"
    ],
    "summary": "When a project's installation or event dates change after its list was sent to the warehouse, Review equipment booking appears on the project's Equipment tab, on its Work page and, for the warehouse, on the same list in Inventory. It shows what the date was and is, and who changed it. Nothing is moved for you: the warehouse changes the dates itself, where clashes are checked. If the date is changed back, the review closes by itself.",
    "steps": [
      "Project Manager: open the project, then Equipment, and read Review equipment booking.",
      "Agree with the warehouse whether the dates must move.",
      "Warehouse: press the Open request link in the review and change the planning dates there if needed.",
      "Project Manager or warehouse: add a note if useful and press Mark as reviewed.",
      "Mark as reviewed only records that someone looked. It moves nothing."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/equipment"
    ]
  },
  {
    "id": "projects-chat-archived",
    "area": "projects",
    "title": "Archived conversations in Chat",
    "keywords": [
      "archived chats",
      "archived project chat",
      "old project conversation",
      "where did the project chat go",
      "chat missing after archive",
      "archived section in chat",
      "completed project chat",
      "finished project chat",
      "chat gone after completing a project"
    ],
    "summary": "When a project is completed or archived, its group moves in Chat to a closed section called Archived, below Sales and Projects, with the number of groups beside it. Nothing is lost: the messages can be read but not added to, and unread messages still count on the heading. A link to the conversation still opens it. If the project is reopened or restored, its group returns to Projects. The project itself is not changed by this.",
    "steps": [
      "Press the Chat button at the corner of any page.",
      "Scroll to Archived at the bottom of the list and press it to open the section.",
      "Choose the project to read its conversation.",
      "Or type the project's name or reference in the search box, if you have one: it finds finished groups too."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects"
    ]
  },
  {
    "id": "projects-plan-quick-add-and-order",
    "area": "projects",
    "title": "Add several requirements at once and put them in order",
    "keywords": [
      "quick add",
      "add several requirements",
      "paste a list",
      "reorder requirements"
    ],
    "summary": "Quick add saves a whole list of requirements for one technology in one go, and saving it again never adds a row twice. Rows can be put in order by dragging or with the arrow buttons; the order is saved.",
    "steps": [
      "Open the activation's row on the Tracker and press Quick add. Choose the section if you are offered more than one.",
      "Type the rows, or press Paste a list, put one requirement on each line (a quantity can follow a tab, or be written like Batak unit x 4), and press Put these in the rows below. Add an owner and dates to any row.",
      "Press Add rows. Rows that are already in the plan are left as they are and the message says so. If a row is refused, nothing is added and the message names the row.",
      "To change the order, drag the grip at the start of a row, or press the up or down arrow beside it (Tab to the button, then Enter). The order is saved as you go and is the same for everyone.",
      "Only the Project Manager, or the person a section is delegated to, sees these controls for that section."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-task-expected-output",
    "area": "projects",
    "title": "Say what a task must produce",
    "keywords": [
      "expected output",
      "what a task must produce",
      "required output",
      "deliverable on a task"
    ],
    "summary": "A task can name the thing it must produce, for example a moodboard, and say whether it is required. A required output stops the task being sent for review or finished until it is added.",
    "steps": [
      "Open the task from the project's Work page.",
      "Press Set expected output (or Edit expected output). Type the name, a quantity if there is more than one, and tick Required if the task cannot be finished without it.",
      "The person doing the task sees what is expected and what is missing right beside their action.",
      "Only the Project Manager, or the head of the task's team, can set or change this."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-task-submit-output",
    "area": "projects",
    "title": "Hand in a version of a task's output",
    "keywords": [
      "submit output",
      "add a version",
      "attach a file to a task",
      "version 2",
      "hand in work"
    ],
    "summary": "Each time you hand work in, it becomes a new version. Earlier versions and the feedback on them stay available.",
    "steps": [
      "Open your task and press Submit output (or Submit version 2, and so on).",
      "Choose Upload a file, Choose a project file, or Add a link, and add a note for the reviewer if you like.",
      "A link to a document that can change later is marked so; add a snapshot or a link to one exact version if the reviewer needs it.",
      "Press the submit button once. Pressing it again by mistake does not make a second version.",
      "A file marked as restricted can only be chosen by the Project Manager."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-task-review-output",
    "area": "projects",
    "title": "Review one version of a task's output",
    "keywords": [
      "review output",
      "approve a version",
      "request changes on a version",
      "changes requested"
    ],
    "summary": "Your decision applies to the one version you are looking at. If a newer version arrives while your screen is open, you are told and nothing is approved by mistake.",
    "steps": [
      "Open the task and press Review.",
      "Choose Approve, or Request changes and write what needs changing.",
      "If you are told a newer version exists, reload and review that one.",
      "The time it was handed in and the time it was approved appear separately, in the project's time zone.",
      "You cannot review your own work."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-deliverables-register",
    "area": "projects",
    "title": "Deliverables view and register export",
    "keywords": [
      "deliverables view",
      "register of outputs",
      "export deliverables",
      "missing outputs"
    ],
    "summary": "The Deliverables view on the Tracker gathers the expected outputs of a project, grouped by activation, with the current version, status and times.",
    "steps": [
      "Open the project, go to Tracker, then Deliverables.",
      "Use Missing, Awaiting review, Changes requested or Approved to narrow the list.",
      "Open a row's Version history to see earlier versions and decisions.",
      "Press Export register (CSV) for a spreadsheet. It holds only what you can see on the screen: a restricted file appears as restricted."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-site-schedule",
    "area": "projects",
    "title": "Plan the installation and dismantling on site",
    "keywords": [
      "site schedule",
      "installation and dismantling",
      "second installation",
      "tentative or confirmed",
      "run on site"
    ],
    "summary": "The Site schedule is what happens at the venue. It is separate from the Tracker's work schedule, which is the tasks. A plan with gaps still saves, and the gaps are listed with a link to fix each.",
    "steps": [
      "Open the project, go to Tracker, then press Site schedule in the Views menu.",
      "Press Add activity, or Quick add to enter several runs in one go (for example installation 11 Nov, the live days 12 to 13 Nov, dismantling).",
      "Give each run an owner, a place, the date or time window and its time zone, and mark it Tentative or Confirmed.",
      "Changing the date of a Confirmed run asks you for a reason. Only the Project Manager can add or change site activities."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/plan"
    ]
  },
  {
    "id": "projects-site-crew-shipments",
    "area": "projects",
    "title": "Add crew and shipments to the site schedule",
    "keywords": [
      "site crew",
      "standby crew",
      "shipment arrival",
      "equipment arriving late"
    ],
    "summary": "Each run can have a crew by role. A shipment records when it leaves, when it should arrive and when it comes back, and warns you if it arrives after the installation it is for.",
    "steps": [
      "On the Site schedule press Assign crew on a run and add people as installation, standby, backup or dismantling.",
      "Press Add shipment, enter each leg with its own time zone, and say which installation it supports.",
      "If the shipment is linked to an equipment request, its reservation, dispatch and return state comes from Inventory. Change that in Inventory, not here.",
      "A red warning means the shipment arrives after the installation starts.",
      "Under each run, Still missing from the briefing lists what the crew still lacks (see the crew card topic)."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/plan"
    ]
  },
  {
    "id": "projects-crew-card-briefing",
    "area": "projects",
    "title": "Make the crew card complete: venue, date, call time and readiness",
    "keywords": [
      "crew card",
      "call time",
      "use the activity start",
      "project date",
      "which run",
      "hardware ready",
      "not applicable",
      "not recorded",
      "my site assignment is empty",
      "venue missing",
      "briefing"
    ],
    "summary": "The crew card says where, when and what is ready, from the project's own records, so nothing is typed twice. The venue is the activity's own, else the project's, and says so. The date is the activity's own, else the project's installation or event date, only when the project has exactly one activity of that kind; with several runs nothing is guessed. A call time is personal: until the Project Manager sets it, the card says Not set yet.",
    "steps": [
      "Project Manager: open the Tracker, then Site schedule, and read Still missing from the briefing under each run.",
      "If it says to choose which run a project date belongs to, press This run on the right one. Only that run gets the date.",
      "Press Crew (or Set call times), and beside a person's call time press Use the activity start. It needs a start time on the activity.",
      "Press Brief to set Hardware, Content and App by hand. Leave Not recorded to use the Tracker; choose Not applicable when it does not apply.",
      "Anyone assigned opens My site assignments to read their card. Not applicable and Not recorded mean different things."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "My site assignments",
        "href": "/site-assignments"
      }
    ],
    "screens": [
      "/projects/[id]/plan",
      "/site-assignments"
    ]
  },
  {
    "id": "projects-help-buttons",
    "area": "projects",
    "title": "The ⓘ help buttons",
    "keywords": [
      "info button",
      "help icon",
      "ⓘ",
      "explanation",
      "where did the explanation go",
      "hover help",
      "more about"
    ],
    "summary": "Longer explanations, examples and rules sit behind a small ⓘ next to the heading or field they explain. Warnings, errors, what blocks you, who acts next and what submitting, approving or publishing will do stay on the page.",
    "steps": [
      "Move the pointer over the ⓘ, or tab to it, or tap it on a phone.",
      "Read the note. Press Escape, move away or tap elsewhere to close it."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "Operations",
        "href": "/operations"
      }
    ],
    "screens": [
      "/projects",
      "/operations"
    ]
  },
  {
    "id": "projects-work-overview",
    "area": "projects",
    "title": "What is next on site and what needs attention",
    "keywords": [
      "work overview",
      "next on site",
      "needs attention",
      "recent changes on a project",
      "recent activity on a project",
      "handover brief",
      "sales enquiry of a project"
    ],
    "summary": "The top of a project's Work page lists the next thing happening on site and what is missing or waiting, with who can act on it. The latest changes are in one Recent activity list beside the tasks.",
    "steps": [
      "Open the project's Work page.",
      "Next on site gives the next activity with its time, place, owner and whether it is confirmed.",
      "Needs attention lists missing outputs, changes requested, reviews waiting, gaps in the site plan and late shipments. Press a line to go to the record that fixes it.",
      "Recent activity lists the latest changes to dates, status and people together with new output versions, review decisions and site changes, newest first. Full history opens History."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-team-setup",
    "area": "projects",
    "title": "Choose the project teams and their leads",
    "keywords": [
      "project team",
      "project teams",
      "team lead",
      "lead needed",
      "manage team",
      "programming lead",
      "content team",
      "engineering team",
      "installation team",
      "add custom team",
      "who leads"
    ],
    "summary": "A new project's Work page opens with Set up your project team. Choose teams from Content, Programming, Engineering and Site / Installation, or Add custom team, and pick a lead for each. You can save before every lead is known: that team is flagged Lead needed. A lead new to the project is added to it, so you confirm that first. Saving twice never duplicates a team or replaces a lead. Site / Installation never enrols technicians. Manage team reopens it.",
    "steps": [
      "Open the project's Work page and press Set up your project team.",
      "Tick the teams you need, or press Add custom team and type a name.",
      "Choose a lead for each team, or leave it for later.",
      "Read which people will be added to the project and tick the confirmation.",
      "Press save. Press Manage team on Work to name a missing lead later."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-site-only-technicians",
    "area": "projects",
    "title": "Assign technicians who are not on the project",
    "keywords": [
      "site only technician",
      "my site assignments",
      "call time",
      "crew instructions",
      "technician assignment",
      "installation crew",
      "readiness",
      "hardware ready",
      "content ready",
      "app ready"
    ],
    "summary": "The Project Manager can put a company employee on an installation activity without adding them to the project; they are labelled site-only. In Assign crew choose the role, call time and instructions; Brief records hardware, content and app readiness. A site-only technician sees only their own assignment under My site assignments: activity, role, venue, call time and instructions. They cannot open Project Chat, tasks, files or exports. Access ends when they are removed, or the activity or project ends.",
    "steps": [
      "Open the Tracker and choose Site schedule in the Views menu.",
      "Press Assign crew on the activity and choose people, roles, call times and instructions.",
      "Press Brief to record Hardware, Content and App readiness.",
      "Read the warning if a person is already committed at that time, or give the reason for the override.",
      "Technicians open My site assignments to read their own assignment."
    ],
    "links": [
      {
        "label": "My site assignments",
        "href": "/site-assignments"
      },
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/plan",
      "/site-assignments"
    ]
  },
  {
    "id": "projects-operations-review",
    "area": "projects",
    "title": "Output the Project Manager hands in: Operations review",
    "keywords": [
      "operations review",
      "awaiting operations review",
      "needs an operations reviewer",
      "assign reviewer",
      "operations manager review",
      "project manager output",
      "review of my own output"
    ],
    "summary": "When the Project Manager hands in a version of a task's output, even on someone else's task, an Operations Manager reviews it, not the team lead. It says Awaiting Operations review with the reviewer's name. The person who handed it in and the task's assignee can never approve it, even with the Operations role. With no eligible reviewer it says Needs an Operations reviewer, and the Project Manager or an Operations Manager presses Assign reviewer. Each new version gets its own review.",
    "steps": [
      "Open the task from the link on Operations or My Day.",
      "Check the version number and read the evidence within the files you may open.",
      "Press Approve this version or Request changes.",
      "If the version says Needs an Operations reviewer, press Assign reviewer and choose an Operations Manager.",
      "A version the Project Manager handed in before this rule, still waiting for the team, shows Send to Operations review for the Project Manager and Operations. Press it: nothing is uploaded again. A restricted file must be made unrestricted first."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "Operations",
        "href": "/operations"
      }
    ],
    "screens": [
      "/projects/[id]/work",
      "/operations"
    ]
  },
  {
    "id": "projects-work-schedule",
    "area": "projects",
    "title": "The Work schedule chart",
    "keywords": [
      "work schedule",
      "timeline renamed",
      "project plan chart",
      "day view",
      "week view",
      "today marker",
      "chart scroll",
      "chart tooltip",
      "schedule bars"
    ],
    "summary": "The Tracker view once called Timeline is now Work schedule: each activation and requirement as a bar by its dates. Installation, dismantling, crew and shipments stay under Site schedule. A week fits a normal desktop window; nine or thirty days scroll sideways inside the chart while the page stays still. Names and the date header stay pinned, Today is marked and rows print exact dates. Choose Day or Week, press Today, and hover, focus or tap a bar for details. Bars are read only.",
    "steps": [
      "Open the project and choose Tracker, then Work schedule.",
      "Scroll the chart sideways, or press Today. On a phone the chart scrolls inside itself and the page stays still.",
      "Choose Day or Week.",
      "Hover, focus or tap a bar for its details."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-work-summary",
    "area": "projects",
    "title": "Work packages and the Work page summary",
    "keywords": [
      "work packages",
      "milestones summary",
      "task outputs summary",
      "deliverables renamed",
      "activation removed",
      "feedback link"
    ],
    "summary": "Work lists the real task outputs with their review state and a link to each version, and shows milestone progress: accepted of total, next, overdue. With no milestones the Project Manager sees a small Add milestone button; tasks never need one. The older team-level deliverables are now Work packages, in a collapsed section that appears only when some exist. Feedback linked to a removed activation says Activation removed.",
    "steps": [
      "Open the project's Work page and read Milestones and Task outputs.",
      "Press a count to open the matching Deliverables list.",
      "Open the collapsed Work packages section, when it is there, to see what each team was given."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work",
      "/projects/[id]/changes"
    ]
  },
  {
    "id": "projects-site-started",
    "area": "projects",
    "title": "Say whether work on site has started",
    "keywords": [
      "record started",
      "clear start record",
      "installation started",
      "date passed",
      "start unconfirmed",
      "tentative date",
      "project header date",
      "no date",
      "choose which run",
      "site phase"
    ],
    "summary": "Every screen words a site activity the same way. A date from the project header reads Tentative, from the project header: a suggestion. A passed date with no recorded start reads Scheduled installation date passed, start unconfirmed. Started appears only when the Project Manager recorded it; a passed date never means the work began.",
    "steps": [
      "Project Manager: open the Tracker, then Site schedule, and find the activity.",
      "When the crew actually begin, press Record started, add a note if useful, and press Record that work began.",
      "If it was recorded by mistake, press Clear start record. The activity goes back to its schedule wording.",
      "Technicians, Work, Calendar and Operations all read the same wording from that one record."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/plan",
      "/site-assignments"
    ]
  },
  {
    "id": "projects-preview-briefing",
    "area": "projects",
    "title": "Preview a crew briefing before the crew read it",
    "keywords": [
      "preview briefing",
      "as the technician sees it",
      "crew briefing",
      "missing date",
      "missing venue",
      "call time",
      "provisional date passed",
      "phone view"
    ],
    "summary": "Preview briefing lets the Project Manager read exactly what one crew member will read, in a phone-sized frame: reporting status, call time, venue and the named contact first, then instructions and readiness. Anything missing is listed with a shortcut. The call time belongs to each person and is not the activity start.",
    "steps": [
      "Open the Tracker, then Site schedule, and press Preview briefing beside Crew on the activity.",
      "Choose the crew member at the top of the preview.",
      "Use the shortcuts to add the date, the venue or a call time, then press Refresh in the preview.",
      "Readiness appears for this run and, on its own line, as Project-wide readiness from the Tracker. A finished task alone never marks an output approved or equipment ready."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/plan",
      "/site-assignments"
    ]
  },
  {
    "id": "projects-crew-change-notices",
    "area": "projects",
    "title": "What crew are told when a date, venue or call time changes",
    "keywords": [
      "crew notice",
      "date changed",
      "venue changed",
      "call time changed",
      "changed briefing",
      "notification",
      "site assignment changed"
    ],
    "summary": "When a confirmed activity moves to another date or venue, or a person's own call time or its zone changes, the people assigned get one notice with the previous and new values and a link to their briefing. The same happens when the project's own venue, dates or zone change under an activity that uses them. Only affected assignments are told. My Day shows the change on On site next, and opening the briefing does not mark the notice read.",
    "steps": [
      "Open the notice, My Day (On site next) or My site assignments.",
      "Find the card with Changed: the field, the old value and the new value.",
      "Check call time, venue and the named contact, and ask the contact if anything is unclear."
    ],
    "links": [
      {
        "label": "My site assignments",
        "href": "/site-assignments"
      }
    ],
    "screens": [
      "/site-assignments"
    ]
  },
  {
    "id": "projects-review-waiting",
    "area": "projects",
    "title": "See who a review is waiting on",
    "keywords": [
      "waiting on someone else",
      "needs you",
      "outputs awaiting approval",
      "tasks in review",
      "operations review",
      "reviewer",
      "changes requested",
      "do next",
      "waiting for my review",
      "exact version"
    ],
    "summary": "On a project's Work page, Needs you, Waiting on someone else and Next on site come first. An output waiting for Operations review names its reviewer (or Operations) and links the exact version. The person who submitted or owns the work cannot review it. Counters read Tasks in review and Outputs awaiting approval.",
    "steps": [
      "Open the project's Work page and read the three blocks at the top.",
      "Press the version link on a line to open that exact version.",
      "Reviewers: open My Work, press Waiting for my review, open the version and decide.",
      "After changes are requested, the assignee finds it under Changes requested and Do next in My Work, with the earlier feedback beside the new version."
    ],
    "links": [
      {
        "label": "My Work",
        "href": "/projects/work"
      },
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/work",
      "/projects/[id]/work",
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-client-timeline-choice",
    "area": "projects",
    "title": "Choose what the client sees on the timeline",
    "keywords": [
      "client timeline",
      "choose what the client sees",
      "client facing",
      "issue preview",
      "issued versions",
      "milestones",
      "project files",
      "tasks on the client timeline",
      "show a task to the client",
      "title the client sees"
    ],
    "summary": "Files and client plan reads in three steps: Choose what the client sees, Preview, and Issued versions. Tick the milestones and timeline activities for the next issued client timeline. The Project Manager can also add individual tasks, one by one; of a task the client sees only the title you give it, its dates and its status in plain words. Issued versions are frozen: changing the ticks never alters one already issued.",
    "steps": [
      "Open the project's Files and client plan.",
      "Tick or untick items under Choose what the client sees and press Save what the client sees.",
      "Under Individual tasks tick each task the client should see, check or reword Title the client sees, and press Save the chosen tasks.",
      "Read the Preview: it is exactly what would be issued. Then issue a version when it is right. If something changed after you opened the page, nothing is issued and you are asked to check the Preview again.",
      "Open any earlier issued version from the list; it stays as it was issued."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/documents"
    ]
  },
  {
    "id": "projects-office-board-add-display",
    "area": "projects",
    "title": "Add an office TV display",
    "keywords": [
      "office screen",
      "office tv",
      "operations screen",
      "add a display",
      "tv sign-in",
      "display password",
      "wall screen",
      "operations tv"
    ],
    "summary": "The office screen is a read-only screen for the office TV. It needs its own sign-in, made by an Operations Manager (or a founder) for one company. The sign-in can open the screen and nothing else.",
    "steps": [
      "Open Operations, then Office board, and choose the company.",
      "Press Add a display. Enter a name such as Office TV, an e-mail address that nobody else uses for signing in, and the office time zone.",
      "Press Create display. The e-mail and a long password appear once. Copy the password now: it cannot be looked up later, and it must not be pasted into chat or a ticket.",
      "On the TV's browser, open the app's sign-in page and sign in with that e-mail and password. It goes straight to the screen. Bookmark the screen and set the browser to open it when it starts.",
      "Back on Office board, the display is listed as Active with the time it was last seen."
    ],
    "links": [
      {
        "label": "Office board",
        "href": "/operations/office-board"
      },
      {
        "label": "Operations Overview",
        "href": "/operations"
      }
    ],
    "screens": [
      "/operations"
    ]
  },
  {
    "id": "projects-office-board-revoke-display",
    "area": "projects",
    "title": "Take an office TV display out of service",
    "keywords": [
      "revoke display",
      "office screen",
      "office tv lost",
      "stop the tv",
      "display password reset",
      "remove tv sign-in",
      "operations tv"
    ],
    "summary": "Revoking a display stops it at once. The screen clears on the TV within about a minute and says why. A revoked display cannot be switched back on.",
    "steps": [
      "Open Operations, then Office board, and go to the display's row.",
      "Press Revoke and confirm. The row now reads Revoked.",
      "If the page says the sign-in could not be blocked, press Retry sign-in block. The screen is already refused in the meantime.",
      "For a new password, or a new TV, revoke the old display and add a new one: there is no password reset for a display."
    ],
    "links": [
      {
        "label": "Office board",
        "href": "/operations/office-board"
      }
    ],
    "screens": [
      "/operations"
    ]
  },
  {
    "id": "projects-office-board-read",
    "area": "projects",
    "title": "Read the office TV screen",
    "keywords": [
      "office tv",
      "operations tv",
      "wall screen",
      "next on site",
      "who is going",
      "what could hold it up",
      "crew missing",
      "call time pending",
      "shipment arrival after setup",
      "start unconfirmed",
      "stale"
    ],
    "summary": "The office screen answers three questions at a glance: what is happening on site next, who is going, and what could hold it up. It only reads what the team already recorded; nothing on it can be changed.",
    "steps": [
      "The dark column on the left, Next on site, covers installation, event and dismantle days and key shipments in date order: the date and time first, then the venue and who is going, then what could hold it up. It stays in place while the projects rotate.",
      "The light table, Active projects, has a row for each project with its next runs (Run 1, Run 2 and so on), the venue and the people going, and the most important blocker. A project with nothing booked says No scheduled site work. Handovers waiting for a Project Manager to accept sit in a small group underneath.",
      "Amber with words means attention: Crew missing (nobody is assigned to the run), Call time pending (someone has no call time), Shipment arrival after setup (the equipment arrives after setup starts), Start unconfirmed (the date passed and nobody recorded that work began), Not ready, Readiness not recorded. Teal marks the next activity. Started appears only when the Project Manager recorded the start.",
      "Last updated gives the time the screen was read. If it could not refresh, a Stale bar keeps the last good screen and says as of when. If the sign-in ends or is revoked, the screen clears and says why.",
      "On a phone the same information is a vertical agenda with project cards, and it scrolls at your own pace; the pages do not rotate."
    ],
    "links": [
      {
        "label": "Operations Overview",
        "href": "/operations"
      },
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/operations"
    ]
  },
  {
    "id": "projects-office-board-change",
    "area": "projects",
    "title": "Change something that appears on the office TV screen",
    "keywords": [
      "office screen",
      "update the screen",
      "change a date",
      "crew assignment",
      "equipment request",
      "refresh",
      "tv not updated"
    ],
    "summary": "Nothing is typed into the screen. A Project Manager changes the date, the crew or the equipment request once, in the place they already use, and the screen picks it up on its next refresh, within about a minute.",
    "steps": [
      "Open the project and its Site schedule. Change the date or time with Edit, or press Crew to assign people and set each call time.",
      "To record that work began, press Record started on the activity. Until then a passed date reads Start unconfirmed.",
      "For equipment, open the project's Equipment tab and progress the request there. The screen reports the request's own state.",
      "Wait about a minute. Last updated on the screen advances and the change appears under the same run.",
      "If it does not appear, make sure that the screen is not marked Stale, and that the change was saved on the project."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      },
      {
        "label": "Operations Overview",
        "href": "/operations"
      }
    ],
    "screens": [
      "/operations"
    ]
  },
  {
    "id": "projects-tracker-fast-entry",
    "area": "projects",
    "title": "Build a project fast on the Tracker: group technologies, paste rows and use the Sheet",
    "keywords": [
      "group technologies under one activation",
      "accepted handover technologies",
      "paste from Excel",
      "paste rows from a spreadsheet",
      "the Sheet",
      "edit many requirements at once",
      "fill down",
      "filter Arabic",
      "filter hardware",
      "copy structure of an activation"
    ],
    "summary": "The Project Manager can turn an accepted handover into a plan quickly and check it in the Tracker or in the Sheet, which is the same plan drawn as a spreadsheet. Nothing is released by any of these steps.",
    "steps": [
      "Open the project's Tracker. In Accepted handover (one line once the plan has activations: press Review or group technologies to open it), tick the technologies that belong to one screen or activation, choose New activation (type its name) or an existing one, press Review grouping and check the list, then press Confirm grouping. Pressing it again changes nothing. Technologies already grouped no longer appear in Bring in accepted technologies.",
      "Open an activation and press Quick add, then Paste from a spreadsheet. Paste cells copied from Excel or Google Sheets (a header row with Requirement, Quantity, Section, Supply, Notes, Language, Assigned to, Start and Needed by is read when present; otherwise choose each column). Press Preview: it shows how many are new, already in the plan, repeated, unusable or not allowed, and adds nothing. Press Confirm to add only the new ones; pasting the same list again adds nothing.",
      "To edit many requirements together, open Views and choose Sheet. Choose a tab (Hardware, Content, Apps, Engineering & integration, Site work), change cells, then press Save once. If someone else changed the same cell first, your change is kept and shown beside theirs so you can choose. A requirement that is already released is read-only there; use Correction on the Tracker for that. You can only change the sections you are allowed to edit.",
      "Use the chips Hardware, Arabic and Client inputs in either view to see the same activations or rows. On a phone the Sheet is a list of cards, each with its own edit action. Press Copy structure on an activation to start another with the same requirements as drafts (no dates, owners, files or tasks are copied).",
      "If a list says it could not load, it is a loading problem, not an empty plan: reload, and tell an administrator if it keeps happening."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-tracker-languages-inputs-files",
    "area": "projects",
    "title": "Track Arabic and English content, client inputs and files on the Tracker",
    "keywords": [
      "Arabic version of a video",
      "English and Arabic content",
      "arabic revision",
      "client inputs",
      "missing asset from the agency",
      "request an input",
      "record what was received",
      "reopen an input",
      "attach photo to a requirement",
      "workshop photo",
      "installation evidence",
      "mark verified on the device"
    ],
    "summary": "Each language of a piece of content is its own requirement, so asking for an Arabic revision never changes the approved English version. The same activation also keeps what you are waiting for from the client or an agency, and the photos that prove the work.",
    "steps": [
      "Open an activation and look at Languages. Each requirement shows five answers: received, produced, submitted, approved and verified. Use Set language to mark a requirement English or Arabic. A language an activation does not need can be marked not applicable.",
      "When Arabic needs a change after English was approved, ask for the revision on the Arabic requirement only. Its own version history shows the change request; the English approval stays as it was.",
      "Press Mark verified (device test) after the content was played on the real device. Verified is kept apart from approved; only the Project Manager withdraws it, and when a newer version replaces the approved one you verify the new version on a device again. For something you are waiting for (a logo, a script, an access letter), open Views, choose Client inputs and press Request input: say what is needed, who provides it (client, agency or internal), the format, the follow-up owner and the deadline. The card says what is missing and who acts next.",
      "When it arrives, press Record received (choose the file, or write a note), then Decide: accept it, reject it with a reason, ask a question, or Reopen: ask for it again. It stays one record with its whole history. If someone else saved the same input first, your save is not made: what you typed stays on screen, so press Show the saved version, compare, then press I have checked it, let me save.",
      "To attach evidence such as a fabrication photo, use Choose an existing file or Upload here on the activation, the requirement or the input, and pick its role. Opening a file checks your access first; a file you may not open is never named to you. Only the Project Manager and the delegate of the section can change these; others on the project can read them, and a finished project is read-only."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-job-folder",
    "area": "projects",
    "title": "The project's job folder",
    "keywords": [
      "job folder",
      "project folder",
      "microsoft folder",
      "prepare job folder",
      "project folder not ready",
      "try again folder",
      "prepare folders",
      "activation folders",
      "folder renamed",
      "folder moved",
      "folder missing",
      "project section folders"
    ],
    "summary": "When job folders are on, accepting the handover adds a Project folder to the same Microsoft job folder the enquiry already has: sections 00 Brief to 10 Completion. Projects that already had a working folder keep it unchanged. The app cannot stop anyone changing things directly in Microsoft.",
    "steps": [
      "Open the project's Tracker, Documents or Work page and find Job folder. Being prepared means Microsoft has not confirmed the folder yet: the handover is not undone. The Project Manager presses Try again after the time shown. If it says \"This record has no job folder yet\" (or the Project folder is not set up), the Project Manager presses Prepare job folder: it makes or completes the one job folder with separate Sales and Project folders, and pressing it twice makes nothing new.",
      "On the Tracker the Project Manager presses Prepare folders on a confirmed activation to make only its relevant folders (English and Arabic only where the language applies). Existing folders are never overwritten; one that no longer fits the plan is kept and listed. Uploads still go to the task's own folder.",
      "Needs a manager's review means the folder was renamed, moved, not found, refused or unreadable (a different sentence for each). File actions on this job pause; nothing was changed. The Project Manager or a founder presses Review this folder.",
      "Open folder appears only when who can open the folder has been confirmed (the owner approved the audience and the app has just read it). Otherwise the page says a direct address is not given, or that direct folder access has not been confirmed: nothing was changed or granted; use the files listed on the page.",
      "If the panel says the job folder could not load, or \"could not be checked just now\", the app could not tell whether this project uses a job folder: nothing was created or changed. Refresh and try again."
    ],
    "links": [
      {
        "label": "Project Tracker",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/delivery",
      "/projects/[id]/documents",
      "/projects/[id]/work"
    ]
  },
  {
    "id": "projects-required-files",
    "area": "projects",
    "title": "Who is responsible for each required project file",
    "keywords": [
      "required project files",
      "who is responsible for the file",
      "file due date",
      "files that need attention",
      "my work files",
      "not applicable file",
      "confirmed missing",
      "ask for exception",
      "what this does",
      "extension",
      "marketing review",
      "hand files to marketing"
    ],
    "summary": "When file accountability is on, Required project files lists each file the project needs with a responsible person, a due date, a stage and a status. My Work shows Files that need attention for you. It sends no notification, and it does not read e-mail or WhatsApp.",
    "steps": [
      "Open the project's Documents or Tracker page. The Project Manager presses Add the standard list, then Owner and date to choose an active project member and a due date, and Attach file to link a project file.",
      "Status is Pending, Waiting for the client, Received, Not applicable or Missing (only after a person confirms). What Microsoft shows is a separate File check: Changed, Not found or Not checked. Press Check files now to refresh it.",
      "The Project Manager (or a manager who is not responsible for it) uses Record outcome with a reason. The person responsible uses Ask for an exception instead; a manager who is neither the requester nor the person responsible decides it. Nothing approves itself. Before you ask or decide, \"What this does\" is shown: an exception to go ahead without a file leaves it shown as Missing and it still blocks completion until the owner decides otherwise. If that text cannot be shown the exception is not offered.",
      "The Project Manager can press Hand files to marketing review to give chosen cleared files to a named project member. No notice is sent.",
      "If the screen says the item was changed by someone else, it has refreshed: look again. The list says \"Showing N of M, most urgent first\"; press Show more for the next page. Files that need attention counts only project files and links each one to its Job folder when that is ready."
    ],
    "links": [
      {
        "label": "Project Tracker",
        "href": "/projects"
      },
      {
        "label": "My Work",
        "href": "/projects/work"
      }
    ],
    "screens": [
      "/projects/[id]/documents",
      "/projects/[id]/delivery",
      "/projects/work"
    ]
  },
  {
    "id": "projects-complete-and-move-folder",
    "area": "projects",
    "title": "Moving a finished project's folder to Completed Projects",
    "keywords": [
      "move to completed projects",
      "completed projects folder",
      "complete with open files",
      "readiness to move",
      "delivery documentation readiness",
      "return after reopen",
      "move folder back",
      "open files before completing"
    ],
    "summary": "Completing a project and moving its folder are separate steps. After the project is completed, the Complete page shows Delivery, Documentation and Readiness to move as three separate answers. The move changes the Microsoft folder only: it is not a backup and not an archive.",
    "steps": [
      "Open the project's Complete page. Read each answer. One that could not load says so; it is never shown as done.",
      "Anything still outstanding is listed in plain words (open file work, files still required). The Documentation line starts with Blocked, Not yet checked or Clear, and the move uses the same answer. Blocked means a required file is genuinely missing, not received, changed after it was received, or an exception is waiting for a manager. A required file marked Missing, even one accepted as missing by an exception, still blocks the move for now. Not yet checked means nothing is known to be missing but some received files were not checked in Microsoft, or could not be opened or read: it is not the same as Missing, and you then confirm the documents yourself after looking. An upload that has started and not finished, from any window, also holds the move back.",
      "Press Move to Completed Projects, tick each confirmation (nobody is editing a file from a synced computer, linked media was checked, who can open the folder) and press Confirm and move. It goes to Completed Projects under the year of completion.",
      "If it says the move is not confirmed, press Check and retry: it checks where the folder really is first and never moves twice. A folder that was moved or renamed outside the app needs a manager's review. A move is refused when who can open the folders could not be established (\"Current access to the folders could not be established, so nothing was moved\"), or when the audience is not the one the owner approved. Nothing is changed or granted and the folder is not moved: ask the owner to review who can see these folders.",
      "After a reopen, the same panel offers the move back to Projects in Progress with the same confirmations."
    ],
    "links": [
      {
        "label": "Project Tracker",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/complete"
    ]
  },
  {
    "id": "projects-review-newer-working-file",
    "area": "projects",
    "title": "A newer working file exists while you review",
    "keywords": [
      "newer working file",
      "reviewing submitted copy",
      "working file changed after submission",
      "review newer revision",
      "approve submitted version",
      "file changed after submit"
    ],
    "summary": "While you review a submitted version of a Protected output, a note appears if a newer working file was seen after it was submitted. Ordinary submissions show no note. It is information only: you are reviewing the submitted copy, it has not changed, and your decision applies to that copy.",
    "steps": [
      "Open the task or the Tracker and look at the version awaiting your decision. A note says Working has a newer observed revision and when it was seen, or that this could not be checked or is not known.",
      "Decide on the submitted version as usual (approve, reject or ask a question). The note changes nothing and does not block the decision.",
      "To see a fresher reading, press Check now on the files, then reload. If the newer file should be reviewed, ask for it to be submitted as a new version."
    ],
    "links": [
      {
        "label": "Project Tracker",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/work/tasks/[taskId]",
      "/projects/[id]/delivery"
    ]
  },
  {
    "id": "projects-files-colleagues",
    "area": "projects",
    "title": "Let a colleague from another company work on a project's files",
    "keywords": [
      "colleague from another company",
      "share project files with a colleague",
      "add someone to project files",
      "let someone open project files",
      "file access another company",
      "stop someone working on files"
    ],
    "summary": "The project's manager can let an active colleague from any company open and add working files for this project. It gives no other access: the colleague does not see the team, tasks, budget or chat. The colleague finds the project's files on My Day under Files shared with you. They press Open to view a file, and Add from the working folder to put a file they saved there into the project. They cannot remove or restore files.",
    "steps": [
      "Open the project, then the Documents tab.",
      "In Colleagues working on files, type at least two letters of the colleague's name under Add a colleague and press Find. The list shows each match with their company.",
      "Press Add beside the right person.",
      "To stop them, press Stop beside their name. They can no longer open the files from their next click. On a finished project you can still stop someone, but not add anyone."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/documents",
      "/"
    ]
  },
  {
    "id": "projects-files-remove-restore",
    "area": "projects",
    "title": "Remove a project file and bring it back",
    "keywords": [
      "remove a project file",
      "delete a project file",
      "restore a removed file",
      "bring back a file",
      "removed files",
      "cannot remove file",
      "file is in use"
    ],
    "summary": "Only the project's manager removes files. Press Remove on a file: the page first checks what it is used for. A file used by a plan or as completion evidence cannot be removed and the page says what uses it. A removed file is kept and appears under Removed files, where the manager can press Restore while the project is open.",
    "steps": [
      "Open the project's Documents tab and press Remove beside the file.",
      "Read what the page says, then press Confirm remove, or Keep to leave it.",
      "To bring a file back, press Restore under Removed files. If the file is gone or has moved in Microsoft 365, the page says so and nothing is restored."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/documents"
    ]
  },
  {
    "id": "projects-files-site-technician",
    "area": "projects",
    "title": "Choose the files a site-only technician can open",
    "keywords": [
      "site only technician files",
      "which files can the technician open",
      "site crew files",
      "technician view only",
      "site file access expires"
    ],
    "summary": "A site-only technician opens only the working files the project's manager picks for that assignment. They can view them, not change or remove them. Access starts when the assignment starts (not when you press Save) and ends when it ends, or earlier if you withdraw it.",
    "steps": [
      "Open the project's Plan and find the site activity with the crew.",
      "Press Files for site-only crew, tick up to 20 files for each person and press Save.",
      "The technician sees the short list on My Day under Files shared with you once the assignment has started, each with the time access ends. Before the start, or if the start time is not known, nothing is shown.",
      "To take a file away, untick it and save. Saving never changes when the other files end: each keeps its own end time (an ended one stays ended). If someone took a file away in another tab, your Save says the files changed since the screen was opened: reload and choose again. On a finished project you can only take files away. A file withdrawn or expired does not come back when the project is reopened."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/plan",
      "/site-assignments",
      "/"
    ]
  },
  {
    "id": "projects-files-share-outside",
    "area": "projects",
    "title": "Share a file with someone outside the company",
    "keywords": [
      "share a file outside the company",
      "send a file to a client",
      "external sharing",
      "end sharing",
      "link for a client"
    ],
    "summary": "Outside sharing is off unless the company has switched it on, and only the project's manager, or a Sales employee the manager has allowed, sees it. One file goes to one named person, view only, for 7 days, as a copy of the version saved at that moment.",
    "steps": [
      "Open the project's Documents tab, choose the file under Share a file outside the company and type the person's e-mail address.",
      "Press Review, read who can open what and until when, then press Share. The link is shown once: send it to that person. If that person can already view this same version, the page says so with the date it ends and sends nothing new; the link is not shown again, and the end date is not moved.",
      "If the page says it could not confirm whether the file was shared, press Try again. It finishes or removes what was started and never sends a second invitation.",
      "To stop sharing, press End sharing beside the entry in the history. The message says when the same person still has another link to this file, because ending one link does not end the others: end each one to stop all of their access. An entry that says the link removal is waiting has ended here, but Microsoft has not confirmed the removal yet. A file can have up to ten current shares; ended or expired ones do not count."
    ],
    "links": [
      {
        "label": "Projects",
        "href": "/projects"
      }
    ],
    "screens": [
      "/projects/[id]/documents"
    ]
  },
  {
    "id": "sales-overview",
    "area": "sales",
    "title": "How Sales & CRM works",
    "keywords": [
      "sales crm",
      "sales and crm",
      "how does sales work",
      "how sales works",
      "sales module",
      "sales process",
      "sales overview",
      "explain sales",
      "what is sales",
      "sales workflow",
      "enquiry process",
      "enquiry to handover",
      "how does the crm work"
    ],
    "summary": "Sales & CRM follows each enquiry from the first message to the handover. An enquiry moves through the stages New enquiry, Qualified, Proposal preparation, Proposal sent, Quote sent and Negotiation, and ends as Won or Lost. Sending an estimate is recorded on the enquiry and is not a stage. Every open enquiry keeps one next action, so Follow-ups always shows what to do next. A won enquiry is handed over to the project team; winning it does not by itself mean the project was delivered.",
    "steps": [
      "Add the enquiry in Enquiries (title, source, agency or end client, and the next action with its date).",
      "Work it from Follow-ups: log each call, email or meeting on the enquiry and plan the next step.",
      "Move it to the next stage as it progresses. Proposal sent needs a proposal recorded as sent; Quote sent needs the Zoho Books quote reference. An estimate recorded as sent counts for neither.",
      "Build the estimate from the enquiry when a price is needed. Prices stay in the Estimate screen. After you send it to the client, record it as sent on the Estimates tab. That records the revision and the date; the stage stays where it is.",
      "Mark it Won or Lost from the enquiry page, then complete the handover for a won enquiry. Reports shows the pipeline and results for your company."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      },
      {
        "label": "Follow-ups",
        "href": "/sales/follow-ups"
      },
      {
        "label": "Clients & Agencies",
        "href": "/sales/accounts"
      },
      {
        "label": "Reports",
        "href": "/sales/reports"
      }
    ],
    "screens": [
      "/sales"
    ]
  },
  {
    "id": "sales-awaiting-first-response",
    "area": "sales",
    "title": "Open the enquiries still awaiting a first response",
    "keywords": [
      "awaiting first response",
      "no first response",
      "not responded",
      "unanswered enquiries",
      "my day enquiries"
    ],
    "summary": "My Day shows how many of your own open enquiries are still awaiting a first response, across all your companies.",
    "steps": [
      "On My Day, in the Sales pipeline card, press the line \"awaiting a first response\".",
      "Enquiries opens showing only those: your own, open, awaiting a first response. The filters are shown above the list and can be removed.",
      "An enquiry leaves the list once a first call, email or meeting is logged on it. \"Nothing matches\" means none is waiting now."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities"
    ]
  },
  {
    "id": "sales-overdue-follow-ups",
    "area": "sales",
    "title": "See your overdue follow-ups",
    "keywords": [
      "overdue follow-ups",
      "overdue follow ups",
      "overdue followups",
      "my overdue",
      "late follow-ups",
      "what is overdue",
      "overdue actions"
    ],
    "summary": "A follow-up is overdue once its due time has passed and it is still open. The Follow-ups page counts them on the Overdue card and lists them first. Due times are on the clock of the company the follow-up belongs to, with the place written after the time. In JARVIS you can also type \"Show my overdue Sales follow-ups\" to list your own for the selected company, or \"What needs my attention today?\" for everything.",
    "steps": [
      "Open Follow-ups in Sales and press the Overdue card to see only what is overdue. Show all to-do brings the whole list back.",
      "Do the work, then press Complete on the row to record what happened and plan the next action.",
      "If it only needs a new date, press Reschedule and choose Tomorrow, In 2 days, Next week or your own date. The new due date is shown before you save."
    ],
    "links": [
      {
        "label": "Follow-ups",
        "href": "/sales/follow-ups"
      }
    ],
    "screens": [
      "/sales/follow-ups"
    ]
  },
  {
    "id": "sales-jarvis-lookups",
    "area": "sales",
    "title": "Ask JARVIS about your follow-ups and enquiries",
    "keywords": [
      "what needs my attention",
      "attention today",
      "my priorities",
      "follow-ups due today",
      "upcoming follow-ups",
      "my open enquiries",
      "open enquiries for a client",
      "enquiries with no activity",
      "quiet enquiries",
      "status of an enquiry",
      "ask jarvis about enquiries"
    ],
    "summary": "In JARVIS you can ask about your Sales work for the selected company: what needs your attention today, follow-ups due today or coming up, your open enquiries (or everyone's), open enquiries for a client, agency or event, enquiries with no recorded activity, and the status of one enquiry. The answer shows whose records, the filters, the time and the exact total. It stays inside Enginious OS and never shows values or budgets.",
    "steps": [
      "Open JARVIS and choose the company at the top of the panel.",
      "Type the question, for example \"What needs my attention today?\" or \"Open enquiries for\" and the client's name.",
      "Refine it in a few words: \"the whole company instead\", \"only Negotiation\", \"make it 30 days\".",
      "Open a record from its link to act on it."
    ],
    "links": [
      {
        "label": "Follow-ups",
        "href": "/sales/follow-ups"
      },
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": []
  },
  {
    "id": "sales-jarvis-summaries",
    "area": "sales",
    "title": "Ask JARVIS for a Sales summary",
    "keywords": [
      "summarise enquiries",
      "summary of this month",
      "how many enquiries",
      "how many did we win",
      "won and lost",
      "win rate",
      "which events have the most enquiries",
      "compare with last month",
      "what changed",
      "summarise this enquiry",
      "next steps for an enquiry",
      "trends"
    ],
    "summary": "JARVIS counts enquiries for a period inside Enginious OS: created, won, lost, share won, by event, by source and recorded lost reasons. Counts only, no values. Explain & suggest sends the company, the period, the counts and the breakdown labels (lost reasons included) to Anthropic: Enginious OS writes the factual sentences and Anthropic adds suggestions. For one enquiry, the AI model summarises its notes; check it against the record. A won enquiry is not a delivered project.",
    "steps": [
      "Ask, for example, \"How many enquiries did we win or lose last month?\" or \"Summarise this month's enquiries\".",
      "Change it in a few words (\"show last month instead\") or press Compare periods.",
      "Press Explain & suggest, or ask it to \"summarise\", only if you want suggestions from Anthropic; a plain count stays inside Enginious OS.",
      "For one enquiry, ask \"Summarise\" with its reference to get its facts and suggested next steps.",
      "Open Reports for values and the full report."
    ],
    "links": [
      {
        "label": "Reports",
        "href": "/sales/reports"
      },
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": []
  },
  {
    "id": "sales-jarvis-scope-draft",
    "area": "sales",
    "title": "Draft the scope wording for an estimate with JARVIS",
    "keywords": [
      "estimate scope",
      "scope of work",
      "draft estimate lines",
      "line descriptions",
      "estimate wording",
      "deliverables for an estimate",
      "quotation scope",
      "help with an estimate"
    ],
    "summary": "JARVIS can draft the scope wording for an estimate: line descriptions, quantities, what the client supplies, dependencies, exclusions and questions to ask. It is a draft to copy. It has no prices, reads no saved estimate or price, and does not create, approve or send an estimate: you enter amounts in the Estimate screen.",
    "steps": [
      "Ask \"Draft the estimate scope for\" and the enquiry's reference, or paste the requirements.",
      "Check the draft and the questions, then press Copy.",
      "Open the enquiry's estimate and paste the lines you want.",
      "Enter quantities and prices there and finish the estimate as usual."
    ],
    "links": [
      {
        "label": "Proposals & quotes",
        "href": "/sales/proposals"
      },
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": []
  },
  {
    "id": "sales-add-enquiry",
    "area": "sales",
    "title": "Add an enquiry",
    "keywords": [
      "add enquiry",
      "new enquiry",
      "create enquiry",
      "add an enquiry",
      "create an enquiry",
      "log an enquiry",
      "new inquiry",
      "add inquiry",
      "create inquiry",
      "quick add",
      "enter a lead",
      "new lead",
      "event not listed",
      "create event or edition",
      "add a missing event"
    ],
    "summary": "Enquiries live in Sales. The quick form needs the company, What is the enquiry?, where it came from, an agency or an end client (or both) and the next action with its date. It starts in the company you are working in; if you have several and none can be assumed, choose one first. The line Saving to shows the company and currency before you save. If a save seems to hang, press it again: the same form never makes a second enquiry, it opens the one already saved and says so.",
    "steps": [
      "Open Enquiries in Sales.",
      "Press Add enquiry and check the company.",
      "Fill in What is the enquiry?, the source, the agency and/or end client, and what happens next and when. Open the full form keeps what you typed.",
      "If the enquiry is for a show, choose it in Event / Exhibition: the event start and end are filled from that edition and you can still change them. Dates you typed first are kept. If the show or its edition is not listed, press Create event or edition under the field; what you have typed stays as it is.",
      "Save. You return to the list you started from with the new enquiry open beside it; the full form opens the enquiry's own page."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      },
      {
        "label": "Full new-enquiry form",
        "href": "/sales/new"
      }
    ],
    "screens": [
      "/sales/opportunities",
      "/sales/new"
    ]
  },
  {
    "id": "sales-follow-ups",
    "area": "sales",
    "title": "See and plan follow-ups",
    "keywords": [
      "follow-up",
      "follow up",
      "followup",
      "next action",
      "to-do",
      "todo",
      "reminder",
      "overdue",
      "due today",
      "schedule next action",
      "add follow-up",
      "add a follow-up",
      "log a follow-up",
      "dismiss handover accepted",
      "handover accepted notice",
      "remove handover accepted"
    ],
    "summary": "The Follow-ups page lists what you need to do next. The Overdue, Today and Upcoming cards narrow the list when pressed. Every enquiry still being worked needs one open next action, so the only one cannot be cancelled: complete it with a new one, or put the enquiry on hold. Dismiss clears a reminder. Times are on the clock of the follow-up's company (Dubai, Riyadh or Warsaw), with the place after them,. Today is that company's day. Older deadlines keep their moment: 10:00 Dubai reads 07:00 (Warsaw) in winter.",
    "steps": [
      "Open Follow-ups in Sales. Press a card to see one group, or Everyone to see the team's.",
      "Press Complete to record what happened and plan the next action, or Reschedule to move the due time.",
      "To add one, open the enquiry and use Add follow-up, then choose what to do, the date and who it is for.",
      "A Handover accepted line is news only: Dismiss takes it off your own list and My Day. A line under Questions from Operations opens the question on the enquiry; it goes when you answer.",
      "Still on Dubai time for every company: the reminder for a hold's review date, the daily reminder for an enquiry with no next action, the dates in Sales reports, and anything JARVIS saves or lists."
    ],
    "links": [
      {
        "label": "Follow-ups",
        "href": "/sales/follow-ups"
      },
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/follow-ups"
    ]
  },
  {
    "id": "sales-log-update",
    "area": "sales",
    "title": "Log a call, email or meeting on an enquiry",
    "keywords": [
      "log a call",
      "log call",
      "log an email",
      "log a meeting",
      "add update",
      "add an update",
      "log activity button",
      "main button on an enquiry",
      "more menu",
      "activity",
      "record a call",
      "note on an enquiry",
      "meeting notes",
      "add a note",
      "timeline",
      "log activity",
      "history",
      "comments",
      "comment history",
      "what happened",
      "first response",
      "pick up an enquiry",
      "where does it stand"
    ],
    "summary": "Activities are the enquiry's diary. Log one after a call, an email or a meeting; you can plan the next step in the same box. The first call, email or meeting you log is recorded as the first response. Logging only records it: nothing is sent to the client. To pick up someone else's enquiry, read the summary at the top: the next action, the one main button, what is in the way, and where it stands.",
    "steps": [
      "Open the enquiry.",
      "Press Log activity at the top.",
      "Choose the kind (call, email, meeting, note or client response) and write what happened. If it was one of the planned follow-ups, choose it and your words become its outcome.",
      "Turn on Plan the next step if you want a follow-up created at the same time.",
      "To read what happened, open Activity & history. All shows everything; People's updates shows what people wrote; System shows what the app recorded. A completed follow-up appears once."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-edit-details",
    "area": "sales",
    "title": "Edit an enquiry's details",
    "keywords": [
      "edit enquiry",
      "edit an enquiry",
      "change enquiry",
      "edit details",
      "change the title",
      "change the location",
      "change the dates",
      "update enquiry",
      "amend enquiry",
      "change the event date"
    ],
    "summary": "The enquiry's owner, or a Sales founder, can edit its details while it is open. Once it is Won only a founder can change the value, and a Lost enquiry cannot be edited.",
    "steps": [
      "Open the enquiry.",
      "Open More at the top and choose Edit details, or use Edit details on the Scope & dates tab.",
      "Change what you need and save. If someone else changed it first you will be asked to reload. Changing the dates, technologies or quantities means the equipment availability check must be repeated. A recorded check reads Availability checked, stock not reserved, with the warehouse and the dates it covered.",
      "Choosing a different Event / Exhibition fills a show date that is empty; a date already on the enquiry is kept, and Use edition dates replaces it if you want. A date you empty on purpose stays empty. Create event or edition is under that field here too."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-move-stage",
    "area": "sales",
    "title": "Change an enquiry's stage",
    "keywords": [
      "change stage",
      "move stage",
      "change status",
      "move to",
      "stage",
      "status of an enquiry",
      "pipeline",
      "board",
      "qualified",
      "negotiation",
      "proposal sent",
      "estimate sent",
      "quote sent",
      "on hold",
      "put on hold",
      "resume"
    ],
    "summary": "The enquiry's owner or a Sales founder moves it: one step back, or any step forward. Proposal sent needs a proposal recorded as sent, and Quote sent needs the Zoho Books quote reference. Estimate sent is no longer a stage: record an estimate as sent on the Estimates tab, and the stage stays where it is. If an enquiry still shows \"Estimate sent (stage no longer used)\", its owner or a founder chooses its stage with Move stage. Won, Lost and On hold have their own forms.",
    "steps": [
      "Open the enquiry (or use the Board view of Enquiries).",
      "Open More at the top, choose Move to another stage and pick the stage. Put on hold, Resume and Reopen are in the same menu.",
      "If the stage needs something first, the screen says what. On the Board the card stays where it was and shows a link to the tab where you record it."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      },
      {
        "label": "Board view",
        "href": "/sales/opportunities?view=board"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]",
      "/sales/pipeline"
    ]
  },
  {
    "id": "sales-close-handover",
    "area": "sales",
    "title": "Mark an enquiry won or lost, and hand it over",
    "keywords": [
      "mark won",
      "mark as won",
      "won",
      "lost",
      "mark lost",
      "close an enquiry",
      "close enquiry",
      "handover",
      "hand over",
      "hand-over",
      "reopen",
      "re-open",
      "track a handover",
      "handover status",
      "project created",
      "open project",
      "pm asked a question"
    ],
    "summary": "Won and Lost are closed on their own form, which asks for the evidence or the reason. After Won, the top of the enquiry shows where the delivery handover stands and who has it next. The handover page says Ready for handover or Not ready, what the project will receive and what is not copied. The project receives the agency (or that the job is direct), the site contact you choose and your notes. Prices, files and other contacts stay in Sales. JARVIS does not close, reopen or hand over enquiries.",
    "steps": [
      "Open the enquiry.",
      "Open More at the top, choose Close as won or Close as lost, and fill in the form.",
      "After Won, press the main button to prepare the handover. Write the scope of work: the brief cannot be submitted without it. Check the agency, and choose the Site contact from the enquiry's contacts (add the person under Contacts first if needed).",
      "Submit it, or answer the Project Manager's question and resubmit. When the project exists, Open project takes you to it if you have access.",
      "The chip My won: handover open on the Enquiries list finds your won enquiries whose handover is not accepted yet. Under Files for delivery on the handover page, choose the drawings and the client brief the project team needs. Upload a separately prepared technical copy first if the original carries prices. Nothing is chosen for you; tick the confirmation for each file (everyone assigned to the project can see it) and press Share with project. Priced orders, quotations and authorising emails cannot be shared this way. A changed drawing is a new file and needs a new choice; if the file it was meant to replace was withdrawn meanwhile, refresh the page and choose the file that is current now. Withdraw stops new access at once, but a file already opened or downloaded cannot be taken back."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-clients-agencies",
    "area": "sales",
    "title": "Find or add a client or agency",
    "keywords": [
      "add a client",
      "add client",
      "new client",
      "add an agency",
      "add agency",
      "new agency",
      "register",
      "client or agency",
      "clients and agencies",
      "organisation",
      "organization",
      "account",
      "duplicate client",
      "import clients",
      "excel import"
    ],
    "summary": "Clients & Agencies holds every organisation. Search first so you do not add the same one twice. An organisation can be an agency, a direct client, an end client or a technology company, and an enquiry's agency and end-client boxes offer only organisations with the matching role.",
    "steps": [
      "Open Clients & Agencies and check the company named above the list: owners and enquiry figures are shown for that company. Search by name; More filters holds country, lead source and exhibition.",
      "The list shows 100 accounts a page; use Next page for more.",
      "If it is not there, press Add account and give its roles (and country and website if you know them).",
      "To add many at once, open Import and export and choose Import from Excel. The preview says what will be created, updated and skipped before you confirm."
    ],
    "links": [
      {
        "label": "Clients & Agencies",
        "href": "/sales/accounts"
      },
      {
        "label": "Import from Excel",
        "href": "/sales/accounts/import"
      }
    ],
    "screens": [
      "/sales/accounts",
      "/sales/accounts/import",
      "/sales/clients"
    ]
  },
  {
    "id": "sales-by-agency",
    "area": "sales",
    "title": "See enquiries grouped by agency",
    "keywords": [
      "by agency",
      "group by agency",
      "enquiries by agency",
      "agency view",
      "which agency",
      "direct client enquiries",
      "agencies bidding",
      "two agencies same event"
    ],
    "summary": "By agency lists the enquiries on the page under the agency each came through. Enquiries with no agency are under Direct client. Two agencies bidding for the same client and event stay separate, each with its own enquiry. Job folders are named by reference, client and event, never by agency.",
    "steps": [
      "Open Enquiries and set any search or filters you want; the groups follow them.",
      "Press By agency. Each group shows its enquiries with client, stage and owner.",
      "If a line says Showing some of the enquiries, narrow the list or use the page links: the groups cover this page only.",
      "Press Plain list to go back to the table."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities"
    ]
  },
  {
    "id": "sales-estimates",
    "area": "sales",
    "title": "Build an estimate",
    "keywords": [
      "estimate",
      "estimates",
      "quotation",
      "quote",
      "boq",
      "price an enquiry",
      "pricing",
      "vat",
      "revision",
      "pdf of the estimate",
      "excel of the estimate",
      "record estimate as sent",
      "estimate sent",
      "sent the estimate"
    ],
    "summary": "Estimates are built on the enquiry's Estimates tab in three steps: details, items, then preview and finalise. An estimate is budgetary; official quotations go through the Zoho Books workflow. Finalising or downloading an estimate does not send it and does not record it as sent: you send it yourself, then record that here.",
    "steps": [
      "Open the enquiry and go to the Estimates tab.",
      "Create an estimate and fill in the details and the items.",
      "Preview, then finalise. A finalised estimate is frozen; make a revision to change it.",
      "After you have sent it to the client, press Record estimate as sent on that revision and confirm the date it went out. The row then shows the sent date, when it was recorded and by whom. The enquiry's stage does not change.",
      "A revision of a quotation issued before estimates replaced quotations shows the terms it carried over. Read them, then press Replace with the current estimate format and confirm. Until you do, that draft cannot be finalised or sent for approval; if you try, you are told to replace the terms carried over into the draft first. The earlier revision and its files stay as issued. If a draft changes after approval was requested, request approval again: the earlier request is withdrawn then, and the Activity tab records that once, with why and who."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/proposals"
    ]
  },
  {
    "id": "sales-events",
    "area": "sales",
    "title": "Events & Exhibitions",
    "keywords": [
      "events and exhibitions",
      "exhibitions",
      "trade shows",
      "trade fair",
      "expo",
      "upcoming shows",
      "event calendar",
      "calendar view",
      "month view",
      "add an event",
      "add an edition",
      "first edition",
      "which shows are coming",
      "conference"
    ],
    "summary": "Events & Exhibitions is the shared calendar of shows, one row per edition, with how many enquiries are linked to each. It opens on upcoming editions; you can filter by name, country and dates, or switch to past editions. Everyone in Sales sees the same calendar; the enquiry figures count only the enquiries you can see. It helps you see which shows are coming up, how much business each one has brought, and which to prepare for.",
    "steps": [
      "Open Events & Exhibitions in Sales.",
      "Search or choose a filter to find a show: the list changes as soon as you choose, and Clear removes the filters. Open a show to see its editions, who exhibited and the agencies to contact.",
      "Press Add event for a show that is not listed. One form takes the name, the type and the first edition's dates and place, and one save adds both. If the name already exists, the form shows that event and offers to add the edition to it instead.",
      "Press Add edition for the next year of a show that is already listed.",
      "Switch from List to Calendar to see the shows by month (Previous, Next and Today move between months; a show's name is on each of its days and opens that edition). To add many shows at once, use Import events with the template."
    ],
    "links": [
      {
        "label": "Events & Exhibitions",
        "href": "/sales/events"
      },
      {
        "label": "Import events",
        "href": "/sales/events/import"
      }
    ],
    "screens": [
      "/sales/events"
    ]
  },
  {
    "id": "sales-event-page",
    "area": "sales",
    "title": "Work one event: who exhibited, agencies to contact, observations",
    "keywords": [
      "record an observation",
      "who exhibited",
      "which agency built the stand",
      "agencies to contact",
      "exhibitor history",
      "stand builder",
      "event page",
      "add first edition",
      "add next edition",
      "archive an event",
      "outreach priority"
    ],
    "summary": "An event page shows the same show across its editions: who exhibited each year and with which agency, the agencies worth contacting for the next edition (highest outreach priority first), and the enquiries linked to it. At the show you can record what you see on your phone without creating an enquiry.",
    "steps": [
      "Press Record an observation, choose the edition and the exhibitor, then the agency (or Agency unknown).",
      "Read Who exhibited, and with which agency to compare the years.",
      "Under Agencies to contact, set the outreach priority and open the account to start outreach or a follow-up.",
      "Press Add first edition on an event that has none yet, or Add next edition when the next dates are known: it starts with the last place and you enter the dates. Edit and Archive are under More; archiving keeps the history and deletes nothing."
    ],
    "links": [
      {
        "label": "Events & Exhibitions",
        "href": "/sales/events"
      },
      {
        "label": "Clients & Agencies",
        "href": "/sales/accounts"
      }
    ],
    "screens": [
      "/sales/events/[id]"
    ]
  },
  {
    "id": "sales-events-import",
    "area": "sales",
    "title": "Import events from a spreadsheet",
    "keywords": [
      "import events",
      "upload events",
      "bulk add events",
      "events spreadsheet",
      "events template",
      "excel events",
      "csv events"
    ],
    "summary": "Import events adds many shows and editions to the shared calendar from one file. Each row is one edition and needs the event name, country, start date and end date. Nothing is saved until you confirm the preview.",
    "steps": [
      "Download the template and fill one row per edition (dates as YYYY-MM-DD).",
      "Upload the file and read the preview: each row is marked new, adds an edition, already present or needs correction.",
      "Correct any row that needs it and upload again.",
      "Press Confirm. All rows are saved together or none."
    ],
    "links": [
      {
        "label": "Import events",
        "href": "/sales/events/import"
      },
      {
        "label": "Events & Exhibitions",
        "href": "/sales/events"
      }
    ],
    "screens": [
      "/sales/events/import"
    ]
  },
  {
    "id": "sales-outreach",
    "area": "sales",
    "title": "Outreach: accounts assigned to you to approach",
    "keywords": [
      "outreach",
      "my outreach",
      "prospects",
      "prospecting",
      "accounts to approach",
      "assigned accounts",
      "log outreach",
      "cold approach",
      "re-engage a client",
      "assign outreach"
    ],
    "summary": "Outreach is your list of accounts to approach before any enquiry exists. Each row shows the account, its contact, the owner, the next action with its due date, and where it stands in words: overdue, due today, waiting for reply or enquiry raised. Logging an activity only records it; nothing is sent to the client. It never creates an enquiry by itself.",
    "steps": [
      "Open Outreach in Sales and check the company named above the list.",
      "Press the button on a row: Log activity after a call, email or meeting, or Set next action when nothing is planned.",
      "Choose a status or tick Overdue only to decide what to do first.",
      "On the account, choose the Contact for this outreach. When the client is ready, press Create enquiry: the form opens with the account, that contact, the source Outreach and your notes; check it and save. One outreach raises one enquiry: a second try opens the first.",
      "Accounts are assigned from Clients & Agencies by the people who manage Sales assignments."
    ],
    "links": [
      {
        "label": "Outreach",
        "href": "/sales/outreach"
      },
      {
        "label": "Clients & Agencies",
        "href": "/sales/accounts"
      }
    ],
    "screens": [
      "/sales/outreach"
    ]
  },
  {
    "id": "sales-reports",
    "area": "sales",
    "title": "Sales reports",
    "keywords": [
      "report",
      "reports",
      "sales report",
      "enquiries by source",
      "pipeline value",
      "kpi",
      "response time",
      "statistics"
    ],
    "summary": "Sales reports are read-only figures in two groups. Current pipeline and follow-ups is as of now and does not change with the dates. Results for the selected period counts only what was logged or closed between the dates. Under each title a line says how many records, which company and which period the figure rests on. If a card cannot be loaded it says so instead of showing zero.",
    "steps": [
      "Open Reports in Sales.",
      "Choose the company above the report (or All my companies), then the period.",
      "Press the i beside a title for its definition. A number that is a link opens exactly those enquiries."
    ],
    "links": [
      {
        "label": "Sales reports",
        "href": "/sales/reports"
      }
    ],
    "screens": [
      "/sales/reports"
    ]
  },
  {
    "id": "sales-settings",
    "area": "sales",
    "title": "Sales settings",
    "keywords": [
      "sales settings",
      "reference code",
      "response target",
      "working calendar",
      "duplicate window",
      "approval policy",
      "vat choices",
      "settings"
    ],
    "summary": "Sales settings are shown for one company at a time: Response targets, Commercial approval, Estimates & VAT with the VAT choices, and the Follow-up time zone, the clock that company's follow-up times are typed and shown on. Anything that stops work is listed first, for example a missing reference code and currency, which stops enquiries being recorded. Founders and people who manage Sales settings can change them; others can read them.",
    "steps": [
      "Open Settings in Sales (under Manage in the menu) and choose the company above the page.",
      "Follow a link in the list at the top to the setting that needs filling in.",
      "Change a part and press its save button. Parts with changes say Changes not saved yet, and the page asks before you leave with unsaved changes.",
      "To change the Follow-up time zone, choose the zone by name and press Save time zone. No existing follow-up moves: each keeps its exact moment and is then shown on the new clock, so tell the team first.",
      "The UAE company uses Dubai time, the Saudi company Riyadh time and the Polish company Warsaw time. Hold review reminders, the no next action reminder, report dates and JARVIS stay on Dubai time for every company."
    ],
    "links": [
      {
        "label": "Sales settings",
        "href": "/sales/settings"
      }
    ],
    "screens": [
      "/sales/settings"
    ]
  },
  {
    "id": "sales-operations-planning",
    "area": "sales",
    "title": "Flag an enquiry for Operations planning",
    "keywords": [
      "flag for operations planning",
      "operations planning",
      "tentative dates",
      "dates are tentative",
      "tell operations about a job",
      "provisional project manager",
      "question from operations",
      "answer operations",
      "remove from operations planning",
      "dismantling date"
    ],
    "summary": "The owner of an enquiry, or a Sales founder, can flag it so Operations can plan early. Operations then sees its dates, place, technologies, event and your planning notes, never prices, quotes or Sales notes. Tentative means the client has not confirmed the dates; once the enquiry is won it reads as confirmed. Nothing is booked, and a provisional Project Manager named by Operations is only a note. When Operations asks a question, the enquiry's owner gets one notice on Follow-ups and My Day that opens the question.",
    "steps": [
      "Open the enquiry. On Overview find Operations planning and press Flag for Operations planning.",
      "Fill Expected decision date, Dismantling date, Expected teams, Still to confirm and Note for Operations. Leave Dates are tentative ticked until the client confirms.",
      "Press Flag for Operations planning. Use Edit planning details to change it later.",
      "Read From Operations. If there is a question, write Your answer and press Send answer to Operations.",
      "Remove from Operations planning hides the enquiry from Operations again."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-company",
    "area": "sales",
    "title": "The company you are working in, in Sales",
    "keywords": [
      "which company",
      "wrong company",
      "change company in sales",
      "choose a company",
      "all my companies",
      "company bar",
      "sales company",
      "switch company",
      "why this company"
    ],
    "summary": "Sales pages and the Add enquiry forms work in one company, named above each page. It is the company of what you have open, else the one you used last in Sales, else the company you are employed by. If you have several and none of these applies, the page asks you to choose and shows nothing until you do. Follow-ups, Enquiries, Events and Reports can also show All my companies.",
    "steps": [
      "Look at Company above the list. Press the i beside it to see why that company is shown.",
      "Press another company to change it. The next Sales page and Add enquiry open in the company you chose.",
      "If the page says Choose a company, press one to see its records."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      },
      {
        "label": "Reports",
        "href": "/sales/reports"
      }
    ],
    "screens": [
      "/sales/reports"
    ]
  },
  {
    "id": "sales-proposal-version",
    "area": "sales",
    "title": "Add a proposal version",
    "keywords": [
      "add proposal",
      "proposal version",
      "upload a proposal",
      "proposal document",
      "record proposal as sent",
      "proposal accepted",
      "proposals and quotes",
      "proposal register",
      "new version of a proposal"
    ],
    "summary": "A proposal is made outside Enginious OS and kept on the enquiry as a file or link, one version at a time. The owner of the enquiry or a Sales founder adds versions. Sent is a date you record after sending it yourself; it is not an approval, and Accepted is not a win. Proposals & quotes lists every version across enquiries with its next action.",
    "steps": [
      "Open the enquiry and go to Proposals & files.",
      "Under Add version, write what changed and choose Upload a new file, Use a file already added or No document yet.",
      "Press Add version as a draft. If the file went up but the version did not, press Retry: the file is not uploaded again.",
      "After you send it to the client, press Record as sent on that version; record it as accepted when the client accepts it."
    ],
    "links": [
      {
        "label": "Proposals & quotes",
        "href": "/sales/proposals"
      },
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/proposals"
    ]
  },
  {
    "id": "sales-microsoft-files",
    "area": "sales",
    "title": "Upload and open files kept in Microsoft on an enquiry",
    "keywords": [
      "upload file",
      "open file",
      "download file",
      "supported file types",
      "large file phone onedrive",
      "file stays in microsoft",
      "name already exists",
      "brief",
      "drawing",
      "purchase order upload"
    ],
    "summary": "When Microsoft folders are on for your company and the enquiry, Attach file on a Documents to collect row offers Upload file. The file goes straight to the enquiry's Microsoft folder and nothing is copied into the app. Only briefs, drawings, photos and other non-commercial files are kept there: the purchase order, proposals, authorising e-mails and quotations never are.",
    "steps": [
      "On the row press Attach file, then Upload file and choose one or more files; they upload one after another with progress and Cancel, and the row is filled in once the upload is confirmed. The Add file button on the Files panel does the same for a brief or other file: it goes to Microsoft too. If the screen says the upload could not be confirmed, nothing was recorded and nothing was sent again: look in the folder, and if your file is there press This is my file (select the file you uploaded); otherwise upload again. The app records an upload on its own only when it can prove it was you, in this enquiry's folder, and the file is unchanged since it finished; otherwise it never guesses and you choose the file yourself with This is my file. A row holds one file: choosing or dropping several files at once is refused before anything is sent, and a row that already holds a file offers no upload (to replace it, see step 3). If the screen lists the files found in the folder after an upload that could not be proved (also on the Add a file or link form), nothing has been recorded yet and no row has been marked Received: press This is my file next to yours. Check again only looks at the folder (it never uploads again and never asks the same unprovable question twice); if the folder could not be read completely the screen says so and does not say the file is missing.",
      "A name already in the folder is never overwritten: upload it as \"name (2)\" or open the one there. Programs and macro files are refused, and archives are not checked for harmful content. On a phone, for a very large file, use the OneDrive app to save it into the folder, then choose the file here.",
      "Press Open to look at a file or Download to save it; the address is made at that moment and is not kept. Open folder opens the enquiry's folder in Microsoft. A file on Files and links that is not on a checklist row opens the latest saved version, even if someone edited it in Microsoft; the line under it says a newer version was saved. A client brief or a checklist document opens only the version recorded for it: if it was edited in Microsoft, press Check now (it lists the files that need attention and points to the note beside each file). For a document that a Received row holds, the owner or a founder is told to use Add latest file on its row, which attaches the exact new version (the earlier version stays in the file list); anyone else is told to ask the enquiry owner or a founder to review the change, and is never pointed at a control they do not have. A changed client brief says \"The client brief changed in Microsoft. The recorded brief hasn't changed.\" and, to the owner or a founder, \"Review the new version in Microsoft\" (to anyone else, ask the enquiry owner or a founder to review the new version); it never mentions a checklist row, Add latest file or another upload. A document on a row that is not marked Received, and any file on a closed enquiry, just say it opens only as recorded. If Open or Download refuses a changed file, nothing was opened: press Check now to update the note beside the file. Missing in Microsoft appears only after a check found the file gone. \"Has not been checked in Microsoft yet\" is neither a change nor a deletion: press Check now. If the status could not be loaded the screen says so. If the screen cannot confirm how a file is used (the checklist or the file type could not be read), it says \"We couldn't check how this file is used. Reload the page to try again.\" beside the file and keeps only what it knows (for example that the file changed in Microsoft). It then says nothing about which version will open, because the server decides that on its own: an ordinary file may still open its latest version, and a client brief or checklist document still opens only as recorded. Reloading clears the message. The screen never says a file has no row, or has a row, when it could not read the checklist. If someone else saved the row first, your file stays in the enquiry's file list (it is not deleted) but is not linked to the row; the screen says so.",
      "For the purchase order, proposal or authorising e-mail, use the normal Upload; it stays on the usual path, and the normal upload of a brief is refused for a Microsoft enquiry.",
      "If you choose a file that is already recorded on this enquiry as another technical file for the Client brief row, the screen refuses (the file was not changed and its type was not changed): attach it to a Technical drawing, Site photos or Other row, or upload a copy under a new name as the client brief. A file is never promoted to a client brief by choosing it. Anyone with access to the SharePoint site can also place or see files in the enquiry's folder directly in Microsoft."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-commercial-access",
    "area": "sales",
    "title": "Who can see an enquiry's value, files and quotations",
    "keywords": [
      "who can see the value",
      "enquiry value",
      "po not visible",
      "files visible",
      "commercial detail",
      "who can see quotations",
      "purchase order access",
      "priced documents",
      "colleague enquiry",
      "reassigned enquiry",
      "can i edit a colleague's enquiry"
    ],
    "summary": "Everyone with Sales access in your company can view the company's enquiries, including value, files, proposals and quotations, whoever owns them. Viewing is all it gives: only the owner (or a founder) changes an enquiry, adds its files, chooses files for the project or approves, and only someone allowed to assign owners can reassign it. People outside Sales do not see this detail through their own roles. The audit history needs its own permission.",
    "steps": [
      "To change something on a colleague's enquiry, ask the owner or a founder.",
      "To hand ownership over, a founder or someone with the assign-owner permission uses Assign owner. The former owner can still view it afterwards.",
      "Priced orders, quotations, proposals and anything linked to a proposal are never shared with the project, even if tagged as a brief.",
      "Do not type prices into activity notes or chat for the project team to read."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-file-checklist",
    "area": "sales",
    "title": "Collect the client's documents on an enquiry",
    "keywords": [
      "documents to collect",
      "checklist",
      "client brief",
      "drawing",
      "site photos",
      "chase client",
      "waiting for the client",
      "needs revision",
      "working folder",
      "open folder",
      "check now",
      "choose existing",
      "add file",
      "missing"
    ],
    "summary": "On the enquiry's Proposals tab, Documents to collect shows what is missing and what has arrived, with a short status beside each document. When Microsoft folders are switched on for your company, Open working folder opens the enquiry's folder in Microsoft under your own sign-in (one click, no sharing link) and Check now is an optional refresh that only looks; neither appears when it is off.",
    "steps": [
      "Add each document you need under Documents to collect (Add to checklist, with who chases it; this only records the need and sends the client nothing). A name that is already on the list is refused (\"This document is already on the list\"), whatever its capital letters, and the existing row, with its file, owner and type, is left as it is.",
      "For a missing document press Attach file, then upload the file, choose one already on the enquiry, or (when Microsoft folders are on) choose a file you saved in the enquiry's Microsoft folder. The list updates by itself: there is no second upload and no separate Mark received. If a file you attached from Microsoft later changes there, the row says so (or says it is missing if it was moved or deleted) and offers Add latest file; choose the latest file yourself. The copy already attached stays until you choose, and nothing is replaced for you.",
      "If it is wrong, press Needs revision; if it is not needed, press Not needed. A file that was added as the client brief cannot also be the purchase order: add the purchase order as its own file.",
      "Only the owner or a founder changes the list; everyone in Sales can read it. If two people change the same document at once, the second change is refused with \"This document was changed by someone else\" (or \"removed from the list by someone else\") and the page shows the latest version: check it and, if you still need to, make your change again. Changing only who chases a document never undoes a file someone just added.",
      "File history under a document shows which file was on it, who added or removed it and when, from when this history began. If the connection drops while you save, what you typed stays: check the list before adding it again."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-job-folder",
    "area": "sales",
    "title": "The job folder of an enquiry",
    "keywords": [
      "job folder",
      "enquiry folder",
      "microsoft folder",
      "where is the folder",
      "prepare job folder",
      "folder being prepared",
      "folder needs review",
      "folder was renamed",
      "folder was moved",
      "folder missing",
      "move to projects in progress"
    ],
    "summary": "When job folders are switched on for your company, a new enquiry gets one Microsoft job folder that stays with the job from enquiry to completion. The Job folder panel on the enquiry shows where it is and whether it is ready. Enquiries that already had a working folder keep it unchanged. The app cannot stop anyone from deleting or renaming things directly in Microsoft; it only notices and asks a manager to look.",
    "steps": [
      "Open the enquiry and find Job folder under Documents to collect. Being prepared means the folder is saved in the app but Microsoft has not confirmed it yet: your enquiry is not affected; press Try again once the time shown has passed. If it says \"This record has no job folder yet\", a person who can set up job folders presses Prepare job folder (one folder for the whole job, with its own Sales and Project folders; pressing it twice makes nothing new; nothing is moved or shared).",
      "When it says Ready, press Open folder. If Open folder is not shown or says \"A direct folder address is not given because who can open this folder could not be confirmed\", use the files listed on the enquiry: nothing was changed or granted.",
      "Needs a manager's review means the folder was renamed, moved, not found, refused or could not be read (a different sentence for each). File actions on this job stay paused until a manager (the enquiry owner, a founder or the project manager) uses Review this folder.",
      "After the win is confirmed the panel offers the move to Projects in Progress as a separate step: read what is outstanding, tick the confirmations and press Confirm and move. It is refused, with nothing changed or granted, if who can open the folders could not be established (\"Current access to the folders could not be established\"), or while an upload is unfinished (try again when it finishes). If the move is not confirmed, press Check and retry; do not start it again.",
      "If the panel says the job folder could not load, or \"could not be checked just now\", the app could not tell whether this enquiry uses a job folder: nothing was created or changed. Refresh and try again; tell your manager if it stays."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  },
  {
    "id": "sales-required-files",
    "area": "sales",
    "title": "Who is responsible for each required file on an enquiry",
    "keywords": [
      "required files",
      "who is responsible for the file",
      "file owner",
      "file due date",
      "missing file",
      "not applicable",
      "ask for exception",
      "what this does",
      "extension",
      "add the standard list",
      "show more",
      "files that need attention",
      "waiting for the client"
    ],
    "summary": "When file accountability is switched on, the enquiry shows Required files: each document to collect has a responsible person, a due date, a status and a separate line for what was seen in Microsoft. It adds no notification and does not read e-mail or WhatsApp.",
    "steps": [
      "Open the enquiry. Add the standard list adds only the missing standard rows. Press Owner and date on a row to choose the responsible person (they must be active and have Sales access) and the due date. A manager does this.",
      "A row is Waiting for the client or Pending until a file is attached with Attach file; it is shown Missing only when a person confirmed it. Overdue, Nobody is responsible yet and Not checked in Microsoft are listed under Files that need attention. Press Check files now to refresh what Microsoft shows.",
      "A manager who is not responsible for the file uses Record outcome for Not applicable or Confirmed missing, with a reason. The person responsible cannot do this for their own file: use Ask for an exception (not needed, go ahead without it, or more time) with a reason.",
      "A manager who is neither the person asking nor the person responsible decides with Decide exception. With nobody to decide, the request stays waiting for review and nothing is approved by itself. Before you ask or decide, the box shows \"What this does\". An exception to go ahead without a file leaves the file shown as Missing and it still blocks completion until the owner decides otherwise. If that text cannot be shown, the exception is not offered and nothing is changed.",
      "If the screen says the item was changed by someone else, it has refreshed: look again and repeat. The list says \"Showing N of M, most urgent first\". Press Show more to load the next page; a long list is never cut off. If more could not load it says so and nothing was changed: try again."
    ],
    "links": [
      {
        "label": "Enquiries",
        "href": "/sales/opportunities"
      }
    ],
    "screens": [
      "/sales/opportunities/[id]"
    ]
  }
];
