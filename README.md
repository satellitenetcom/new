# DSA Management Dashboard – Setup Guide

**Backend:** Google Apps Script with a Google Sheet as the database. Photos go in a private Google Drive folder.
**Frontend:** Static HTML pages hosted on GitHub Pages.

```
backend/
  Code.gs            ← paste into Apps Script
  appsscript.json    ← Apps Script manifest (time zone = Asia/Kolkata)
frontend/            ← upload these to GitHub
  index.html         ← customer form opened by the QR code → https://connect.satellitenetcom.in/
  admin.html         ← staff dashboard (Admin / Back office / Employee) → https://connect.satellitenetcom.in/admin.html
  lead.html          ← redirect only, so posters printed with the old address keep working
  CNAME              ← tells GitHub Pages to serve the site on connect.satellitenetcom.in
  app.js, app.css, config.js, vendor/qrcode.js
```

---

## Step 1: Create the Google Sheet and the backend (10 min)

1. Sign in to Google with the account that should **own the data and send the weekly email**, for example an office Gmail or Workspace account.
2. Create a new blank Google Sheet named **DSA Management – Database**.
3. In the sheet, open **Extensions → Apps Script**.
4. Delete the sample code in `Code.gs`, then paste in the whole of `backend/Code.gs`.
5. Click ⚙ **Project Settings** and tick **Show "appsscript.json" manifest file in editor**. Open `appsscript.json` and replace its contents with `backend/appsscript.json`.
6. Click 💾 **Save**.
7. In the function drop-down at the top, choose **`setup`** and click **▶ Run**.
   Google asks for permissions (Sheets, Drive, send email, triggers). Choose **Advanced → Go to project → Allow**.
   `setup` does the following:
   - creates the tabs: Users, DSAs, Leads, Photos, IncentiveBatches, Settings, AuditLog
   - creates the first login: **username `admin`, password `Admin@12345`**. You must change it the first time you log in.
   - creates a private Drive folder called **DSA Photos**
   - schedules the **weekly incentive email for every Monday, 10–11 AM IST**

## Step 2: Deploy the API

1. In Apps Script, click **Deploy → New deployment**. Next to "Select type", click ⚙ and choose **Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**.
   "Anyone" is needed so customers can submit the form without logging in. Every dashboard action still checks the user's login and role on the server.
3. Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.

> When you change `Code.gs` later, go to **Deploy → Manage deployments → ✏ Edit → Version: New version → Deploy**. This keeps the same URL.

## Step 3: Put the frontend on GitHub Pages, at connect.satellitenetcom.in

1. Open `frontend/config.js` and paste the Web app URL into `API_URL`.
2. Create a GitHub repository, for example `dsa-dashboard`, and upload **everything inside `frontend/`**, including the `vendor` folder and the `CNAME` file.
3. In the repository, open **Settings → Pages → Build and deployment**. Set Source to *Deploy from a branch*, choose `main` / root, and click Save.
4. Under **Settings → Pages → Custom domain**, check that it shows `connect.satellitenetcom.in`. The `CNAME` file fills this in.
5. Ask your IT team or domain vendor to add the DNS record below. Once it is live, usually within 1–24 hours, GitHub shows a green tick. Then tick **Enforce HTTPS**.
6. The customer form is at **https://connect.satellitenetcom.in/** and the staff dashboard is at **https://connect.satellitenetcom.in/admin.html**.

### Message to forward to your IT team / domain vendor
> Please add this DNS record to the **satellitenetcom.in** domain:
>
> | Type | Host / Name | Value / Points to | TTL |
> |---|---|---|---|
> | CNAME | `connect` | `satellitenetcom.github.io` | Default (or 3600) |
>
> The value is exactly `satellitenetcom.github.io`: no repository name, no `https://`, and no trailing path.
>
> **Recommended for security:** verify the domain in GitHub, so no one else can use this subdomain on GitHub Pages. In GitHub, go to **Profile/Organization Settings → Pages → Add a domain → satellitenetcom.in**. GitHub then shows a **TXT** record to add, named like `_github-pages-challenge-satellitenetcom`. Add it as well, then click **Verify**.

**What the customer sees:** when they scan, the phone camera shows **connect.satellitenetcom.in**. Once the form opens, the `?r=…` code is cleared from the address bar, so only **connect.satellitenetcom.in** is visible. The browser tab says **Satellite Netcom – New connection**. The DSA tagging still works, even if the customer refreshes the page.

> A phone always shows the web address inside a QR code; no website can hide it. Using your own subdomain makes that address show your company name.

## Step 4: First login and settings

1. Open **https://connect.satellitenetcom.in/admin.html** and log in as `admin` / `Admin@12345`, then set a new password.
   Until the DNS record is live, use `https://satellitenetcom.github.io/<repo-name>/admin.html`.
2. Go to **Settings** and check these, then click Save:
   - **Customer form address**: `https://connect.satellitenetcom.in/` (already filled in for new setups).
     ⚠ Print posters only **after** the DNS record is live and you have tested a scan on your phone. The QR codes contain this address.
   - **INCENTIVE_EMAIL**: `john@satellitenetcom.in` (already filled in)
   - **HELPLINE**, **PLANS** (your plan names) and **PAYMENT_MODES**
3. Go to **Users** and add your employees (role **Employee**) and back-office staff (role **Back office**). Each person gets a temporary password and must change it at first login.

---

## Upgrading from the earlier version
1. In Apps Script, replace all of `Code.gs` with the new file and click Save.
2. Run **`setup`** again. It adds the new columns (`CustomerUserID` in Leads, `ThumbFileID` in Photos) and the sheet-change trigger. Your existing data is kept.
3. Go to **Deploy → Manage deployments → ✏ Edit → Version: New version → Deploy**. The URL stays the same.
4. Upload the new `frontend/` files to GitHub, including `admin.html`, `index.html`, `lead.html` and `CNAME`. Your `config.js` stays as it is.
5. In the dashboard, under **Settings → Customer form address**, enter `https://connect.satellitenetcom.in/`. Existing setups keep the old value until you change it.
6. The staff dashboard has moved to **/admin.html**, so update everyone's bookmarks. Posters already printed with the old `lead.html` address keep working.

## How it works day to day

| Step | Who | What they do in the dashboard |
|---|---|---|
| 1. Identify the DSA | Employee | **DSAs → + Add DSA**: shop name, owner, mobile, address, GPS (📍 button), PAN and bank details. Status: *Identified*. |
| 2. Onboard and register | Employee | Uploads photos (shop front, location, cancelled cheque, PAN, agreement) on the **Photos** tab, then changes status to *Onboarding*. |
| 3. Put up the QR | Employee | **QR code** tab → **Download poster** or **Print**. Each DSA's QR is unique and puts up the poster at the shop. |
| 4. Customer applies | Customer | Scans the QR and fills in the form. The lead is created automatically and tagged to **that DSA and its employee**. |
| 5. Convert the lead | Back office | **Leads** → opens the lead and records Status, Plan name, Plan amount, Total paid, Payment mode and Pending payment. After installation they enter the subscriber's **User ID**. |
| 6. DSA activated | System | At the DSA's first *Connection Done*, the DSA's status changes to **Active** automatically. |
| 7. Pay incentive | System | Every **Monday ~10 AM IST**, the system emails john@satellitenetcom.in. |

### Weekly incentive email: the rules
- A lead is included when **Status = Connection Done**, a **User ID** is entered, and **Pending Payment = 0**. A blank Pending Payment does **not** count as 0.
- **The User ID is the source of truth.** Every connection has its own User ID, and each User ID is paid only once, ever.
- The DSA earns **₹400** and the mapped employee earns **₹100** per lead. You can change these in Settings; leads already sent keep the rate they were paid at.
- **No repeats.** Before the email is sent, each lead in it is locked as `Sent` with a batch ID, such as `INC-20261221`. A lead already marked `Sent` is never included again.
- **No double payment for one User ID.** The dashboard does not let you enter a User ID that is already on another lead. Spaces and upper/lower case are ignored, so `sn 1001` and `SN1001` count as the same User ID. As a second check, if a User ID that was already paid is ever typed into the Sheet by hand, the weekly job skips that lead and marks it *Not Eligible – Duplicate User ID*.
- Once a lead's incentive has been sent, its User ID cannot be changed, not even by an Admin.
- **If sending fails**, the batch shows *Failed* under Incentives. The Admin clicks **Resend email**, which re-sends the same batch without adding new leads.
- If nothing is eligible that week, John gets a short "no new eligible connections" note.
- The email lists the amounts to pay each DSA (with bank account, IFSC and UPI) and each employee, the lead details, and a CSV attachment.
- An Admin can also send the email immediately from the Google Sheet menu: **DSA Admin → Send incentive email now**. It follows the same no-repeat rules.

### Who can see what
- **Admin:** everything, including users, settings, incentive email history, reassigning DSAs, and editing locked leads.
- **Back office:** all leads, adding and updating them; DSAs without bank or PAN details. A lead cannot be edited after its incentive has been sent.
- **Employee:** only their own DSAs and their leads. They add DSAs, upload photos, print QR posters, and see their own incentive.

### Repeat requests and second connections
- **Every scan and submit creates a new lead.** If a mobile already has a request, the customer sees "This has been registered as an additional request" and the new lead is created as usual.
- In **Leads**, such customers show a **"2 requests"** badge. You can filter by *Repeat requests (same mobile)*.
- When the back office opens one of these leads, a yellow box lists the customer's other requests, with each one's status and User ID. The back office calls the customer and then does one of two things:
  - **It's an additional connection:** process it normally. Once installed, it gets its own User ID, and both connections earn an incentive.
  - **It's the same request again:** set Status to **Duplicate Request**. It is closed and never paid.
- The one exception is an accidental double tap. Submitting the same mobile, shop and address twice within 2 minutes is treated as one lead.
- Two DSAs cannot be registered with the same mobile number.

### Speed
- After the first login, the dashboard opens **instantly** from data saved on the device. It then syncs with the server in the background every 45 seconds, and whenever you return to the tab.
- **Saves are instant.** The screen updates at once and the change is sent to the server in the background. The status at the bottom-left of the sidebar shows *Saving…*, then *Up to date*. If the server rejects a change, for example because the User ID is already used, the change is undone on screen and the reason is shown. If the internet drops, the dashboard keeps retrying until the change is saved, and warns you before you close the tab with unsaved changes.
- Data saved on the device is **wiped when you log out**.
- The server keeps a cache of the Sheet, so loads don't wait on Google Sheets. The cache refreshes automatically when anything changes, including edits made directly in the Sheet.
- Photo previews are small, load in one request, and are kept on the device. The full photo loads only when you tap it.
- The customer form appears immediately. The shop name fills in a moment later.
- The very first login on a device still waits for Google, usually 1–3 seconds. After that, nothing waits.
- If a poster is lost or misused, the Admin can **Regenerate QR**, which disables the old code.

### Notes
- Photos are stored **privately** in Drive. They are not public links, and only logged-in users with access to that DSA can view them.
- A login session lasts 12 hours. Five wrong passwords lock that username for 15 minutes.
- Apps Script daily limits on a free Gmail account include 100 emails per day, so one weekly email is well within limits.
- Every change is recorded in the **AuditLog** tab.
- Edit data through the dashboard where possible. If you edit the Sheet directly, keep the header row unchanged.
