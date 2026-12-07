# AI Agents — setup guide

Four automation agents and an AI chatbot, built into ISP-Flow. All agents run every day at **07:00 IST** (`REMINDER_HOUR=7`).

| Agent | What it does |
|---|---|
| Invoice Tracking | Tracks every bill (not submitted, awaiting payment, part paid, overdue, paid). Daily summary. |
| Payment Due Alerts | Every day at 07:00 IST, emails the team 2 days before a due date, on the due date, and when a bill is overdue. One email per bill per type. Failed emails are retried up to 3 times. |
| Payment Records | Payments received vs bills, payments to ISPs, outstanding per customer, possible duplicates, daily and monthly reports. |
| Invoice Send Alerts | 7 days before each site renewal, emails the team to send the renewal invoice to the client. With no response, it emails again every 3 days. It stops when the bill submission is recorded in Billing, or someone clicks **Mark done** (AI Agents → Invoice send alerts). Days are changeable in Settings. |
| Chatbot | Floating button on every page, plus **AI Agents → AI Assistant**. Google Gemini (or Anthropic Claude) answers only from CRM data through read-only tools, checked against the user's role. |

Every alert email names the **client** and the **site** in the subject and the body. Paid, cancelled and not-yet-submitted bills never get a payment reminder. The agents never change amounts, statuses or payments.

## 1. Connect the chatbot to Gemini (in use)

1. Go to **https://aistudio.google.com**, choose **Get API key**, and create a key for the SuperLink project.
2. **Turn on billing for that key's Google Cloud project.** The free tier allows only about 20 requests per day per model. One chat question uses 2–3 requests.
3. Server settings file (`Web/backend/.env` locally, `/opt/isp-flow/.env` on the live server):
   ```
   GEMINI_API_KEY=<your key>
   GEMINI_MODEL=gemini-3.5-flash-lite
   ```
4. Restart the API. **AI Agents → Settings** shows "AI chat: Configured · Google Gemini (...)".

`gemini-3.5-flash-lite` answers in about 2 seconds. `gemini-3.5-flash` gives longer answers but takes 8–15 seconds per step. A quota error in the chat ("quota for this API key is used up") means the daily free limit was reached.

## 1b. Or connect the chatbot to Claude

1. Go to **https://console.anthropic.com** and sign in (or create an account for SuperLink).
2. Add a payment method under **Settings → Billing**. API usage is pay-as-you-go. Set a monthly spend limit there.
3. Open **API Keys → Create Key**, name it `isp-flow`, and copy the key (it starts with `sk-ant-`). It is shown only once.
4. Put it in the server settings file:
   - local / test copy: `Web/backend/.env` → `ANTHROPIC_API_KEY=sk-ant-...`
   - live server (Docker): `/opt/isp-flow/.env` → `ANTHROPIC_API_KEY=sk-ant-...`
5. Restart the API (Docker: `docker compose up -d api`). **AI Agents → Settings** then shows "AI chat: Configured".

Keep the key secret: never commit it to GitHub or send it in chat. If it leaks, delete it in the console and create a new one.

Model: `claude-opus-5-5` by default (override with `ANTHROPIC_MODEL`). Each question makes a few API calls. The chat is limited to 15 questions per user per minute.

## 2. Alert emails (info@udhithtech.com)

Alerts are sent from the `info@udhithtech.com` mailbox. The mail server is `mail.udhithtech.com` (port 465, SSL):

```
SMTP_HOST=mail.udhithtech.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=info@udhithtech.com
SMTP_PASS=<the mailbox password from cPanel → Email Accounts>
MAIL_FROM=SuperLink ISP CRM Automation <info@udhithtech.com>
```

Who receives the alerts is set in **AI Agents → Settings** (company admin only). If `SMTP_HOST` is empty, emails are saved to `uploads/outbox/*.eml` and are not sent.

## 3. Deploy to the live server

1. Merge the `feature/ai-agents` branch and push to GitHub. Jenkins builds and deploys. The database migration `013_ai_agents` runs automatically on start and only **adds** 3 tables.
2. Add the variables above to `/opt/isp-flow/.env` on the server (migrations `014_invoice_send_alerts` and `017_isp_invoice_alerts` also run automatically and each only adds 2 tables). `PUBLIC_URL` (already set for the live CRM) is the link shown in the emails. `docker-compose.yml` already passes them to the API.
3. Open **AI Agents → Settings**, enter the recipients and save, then click **Run checks now** once.

## Tests

```
cd Web/backend
node --test tests/agents.test.js      # uses its own database: isp_flow_agents_test
```

## ISP invoice alerts (renewal invoices from the ISP)

Every day with the other agents, for each live site: 3 days before the renewal date the team gets an email asking whether the ISP's renewal invoice for that site has arrived. It shows the ISP, the client and site, the renewal period, the expected ISP amount (ISP link + static IP for the period, plus GST) and the date the ISP must be paid by (renewal date + the ISP's payment terms). With no update it is repeated every 3 days. It stops by itself when the ISP's bill covering the renewal is recorded under **ISPs & Vendors → the ISP → Record an ISP bill** (for that site, or for all the ISP's sites), or when someone clicks **Mark received** under **AI Agents → ISP invoice alerts**, where they can enter the ISP's invoice number, amount and date. A disconnected site closes its alert. Both numbers of days can be changed in **AI Agents → Settings**.
