# M14 stage S4 – browser evidence (synthetic data only)

Captured 2026-11-30 against the local stack (`next dev` on 127.0.0.1, disposable PostgreSQL 18.6 `ppms_local_s4`, synthetic `*@example.invalid` accounts). No real person, credential or production system. The database was deleted afterwards.

| File | What it shows |
|---|---|
| `01-desktop-1280-ist-notice-and-next-days.jpg` | 1280×800: the IST notice ("All times are in India Standard Time (IST, Asia/Kolkata)"), the appointment type with its length, the server-computed "Next available days" buttons with their counts of times (Tuesday and Wednesday show fewer because earlier test bookings took some), the selected day highlighted, and the allowed date range text. |
| `02-mobile-375-top.jpg` | 375×812: the same page at phone width, single column, no horizontal scrolling. |
| `03-mobile-375-time-selected.jpg` | 375×812: the time list as a two-column radio group with the chosen time highlighted; every button 44 px tall. |
| `04-before-fix-browse-limit-message.jpg` | **A defect found during these checks, captured before the fix:** "Please wait a little while before trying again." appeared under "Next available days" because browsing shared the booking-mutation limit (20 per 15 minutes). Fixed by giving read-only browsing its own limit (45 per 15 minutes). |

Checks recorded as text (no screenshot): keyboard Tab order and arrow-key selection with a visible focus ring; a time taken in another tab gives "Sorry, this time is no longer available. Please choose another time. We have refreshed the list of times." with the list shrinking from 26 to 21 times and the selection cleared; choosing another time then succeeds (fresh idempotency key); three rapid clicks on the submit button created exactly one appointment; closed day, past date and beyond-window messages; notice 3 days and window 7 days changing the picker to 3–7 December and the next-days buttons to Thu, Fri, Mon; "Online booking is not open yet" page with links to the enquiry form and "My appointments" when no hours are active.
