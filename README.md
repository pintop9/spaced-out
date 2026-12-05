# Spaces

**Spaces** keeps shared to-dos and grocery lists in a few calm, focused places: Home, Work, a trip, or any space you add. The starter runs as a private browser demo with no account or setup. It includes larger task rows, dark mode, priorities, due dates, recurring tasks, a month calendar, `.ics` downloads, an optional private calendar subscription, and the WhatsApp Cloud API webhook.

## Run the demo

Requirements: Node.js 20 or newer.

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Demo data is saved in your browser's local storage and stays on that browser.

## Enable shared lists

The built-in server stores shared data in a JSON file. Set both `APP_ACCESS_CODE` and `SESSION_SECRET` to turn on shared mode; everyone who uses that deployment signs in with the same access code. Use a long, random session secret and a separate access code. Set `DATA_DIR` to a persistent disk location when hosting the app.

Copy `.env.example` to `.env` and set at least:

```dotenv
APP_ACCESS_CODE=choose-a-long-private-code
SESSION_SECRET=replace-with-a-long-random-secret
DATA_DIR=./data
```

Restart the server after changing environment variables. The first shared-mode run creates the spaces and sample lists in `DATA_DIR/lists.json`. Back up that file to preserve the list.

The starter is designed for one server process with a persistent disk. Add a database and per-person accounts before running multiple instances or opening access to a larger group.

## Tasks and calendars

Tasks can have a due date, priority, and repeat rule (daily, weekdays, weekly, or monthly). Completing a recurring task keeps its completed occurrence in history and creates the next occurrence. The month calendar shows due items for the selected space and list type; selecting a day puts that date into the new-task form.

Use **Calendar sync** to download an `.ics` snapshot. For an auto-refreshing subscription, set `CALENDAR_FEED_TOKEN` to a long random value and `PUBLIC_APP_URL` to the public HTTPS URL of the deployment. Sign in to Spaces, copy the private feed link from **Calendar sync**, then add that URL to a calendar app as an internet or subscribed calendar. The feed includes open items with due dates from all spaces, including repeat rules. Keep the URL private: anyone who has it can read those task titles and due dates. Calendar subscriptions are read-only; editing or completing an event in the calendar app will not update Spaces. Refresh timing is controlled by the calendar provider.

The local demo can download an `.ics` snapshot from the current browser data. Subscribable links are available only in shared server mode with `CALENDAR_FEED_TOKEN` configured.

## Connect WhatsApp

This project uses the WhatsApp Business Platform Cloud API. The webhook is `https://YOUR_HOST/api/whatsapp`. In Meta for Developers, configure the WhatsApp webhook with that callback URL and a verify token matching `WHATSAPP_VERIFY_TOKEN`, then subscribe to the `messages` field. Keep the app secret and access token on the server; never place them in the browser.

Set these server environment variables:

```dotenv
WHATSAPP_VERIFY_TOKEN=the-same-value-as-the-meta-webhook-verify-token
WHATSAPP_APP_SECRET=your-meta-app-secret
WHATSAPP_ACCESS_TOKEN=your-whatsapp-cloud-api-access-token
WHATSAPP_PHONE_NUMBER_ID=your-whatsapp-business-phone-number-id
WHATSAPP_API_VERSION=v27.0
WHATSAPP_ALLOWED_NUMBERS=15551234567,447700900123
WHATSAPP_DEFAULT_SPACE_ID=home
# Optional sender-to-space map; the number should also be allowlisted above.
WHATSAPP_SPACE_BY_PHONE=15551234567:home,447700900123:weekend
```

Senders must be allowlisted before their messages can change a list. Phone numbers are written in international format with country code; the server normalizes punctuation. `WHATSAPP_DEFAULT_SPACE_ID` is `home` unless you change it. Spaces created in the app have generated IDs; copy the ID from `data/lists.json` to map a sender to one of those spaces.

### WhatsApp commands

| Message | Action |
| --- | --- |
| `help` | Show command examples |
| `todo` | Show open to-dos in the sender's space |
| `shop` | Show open grocery items |
| `add book a table` | Add a to-do |
| `shop add oat milk` | Add a grocery item |
| `buy apples` | Add a grocery item |
| `done 2` | Complete open to-do #2 |
| `shop done 1` | Complete open grocery #1 |
| `remove 1` | Remove open to-do #1 |

The webhook checks Meta's `X-Hub-Signature-256` against the raw request body, verifies the subscription token, ignores non-allowlisted senders, and records message IDs to avoid applying Meta webhook retries twice. Replies use the Cloud API `/messages` endpoint. Run the app on a public HTTPS host before registering the webhook.

## Project layout

- `public/` — responsive browser app and styles.
- `server.js` — static server, shared-list API, signed session cookie, and WhatsApp webhook.
- `data/lists.json` — created on first shared-mode run; excluded from Git.

## Notes

- The public repository contains starter code only; it does not include Meta credentials or a deployed app.
- In demo mode, list data is local to one browser. WhatsApp integration requires shared mode and server environment variables.
- No license has been selected yet.

## References

- [Meta: Get started with webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
- [Meta: WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview)

