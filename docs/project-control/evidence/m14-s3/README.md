# M14 stage S3 – browser evidence (synthetic data only)

Captured 2026-11-30 against the local stack (`next dev` on 127.0.0.1, disposable PostgreSQL 18.6 `ppms_local_s3`, accounts `*@example.invalid`). No real person, credential or production system is shown. The database was deleted afterwards.

| File | What it shows |
|---|---|
| `01-desktop-page-top.jpg` | The Availability page for the signed-in psychologist, with the new "Availability" navigation link (pane width, single column). |
| `02-impact-preview-conflict.jpg` | "Check impact first" on Tuesday after narrowing the hours to 10:00–10:30: the affected appointment `APT-2P8EHHPZ` (10:15) is listed, "Nothing has been changed", and the form now offers "Confirm and save" or "Cancel". |
| `03-second-tab-after-save.jpg` | The **second tab** after the first tab saved. Its Tuesday "Closes" field still shows the value typed into that tab (04:00 PM) but the save was refused ("This was changed elsewhere. Please reload the page and try again."); the database kept the first tab's 10:30 value. |
| `04-desktop-1280-add-exception-and-rules.jpg` | 1280×800: the "Add a date off or special hours" form, the saved closure above it, and the booking-rules form. |
| `05-mobile-375-validation-message.jpg` | 375×812: a validation message ("Some values are not valid… Check: Breaks.") when a break lay outside the working hours; 44 px buttons, no horizontal scrolling. |
| `06-mobile-375-conflict-panel.jpg` | 375×812: the conflict panel listing the affected appointment with "Confirm and save" / "Cancel". |

Numbers measured in the browser: no horizontal overflow at 375 px or 1280 px; all buttons ≥ 44 px tall; 67 form controls all labelled; 12 of 12 fieldsets have legends; 15 `aria-live` status regions; one `<h1>`; no duplicate ids.
