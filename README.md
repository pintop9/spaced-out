# Spaces

**Spaces** keeps shared to-dos and grocery lists in a few calm, focused places: Home, Work, a trip, or any tab you add. Tabs can last indefinitely or expire at the end of the day; expired tabs move to **Past day tabs** and can be restored with their lists intact. The app includes dark mode, priorities, due dates, recurring tasks, a month calendar, `.ics` downloads, an optional private calendar subscription, and a Telegram bot API for list commands and updates.

## Run the demo

Requirements: Node.js 20 or newer.

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Demo data is saved in your browser's local storage and stays on that browser.

## Enable shared lists

The built-in server stores shared data in a JSON file. Set both `APP_ACCESS_CODE` and `SESSION_SECRET` to turn on shared mode; everyone who uses that deployment signs in with the same access code. Use a long, random session secret and a separate access code. Set `DATA_DIR` to a persistent disk location when hosting the app.

```dotenv
APP_ACCESS_CODE=choose-a-long-private-code
SESSION_SECRET=replace-with-a-long-random-secret
DATA_DIR=./data
```

The first shared-mode run creates spaces and sample lists in `DATA_DIR/lists.json`. Back up that file to preserve the list. This starter is designed for one server process with persistent disk storage.

## Tasks and calendars

Tasks can have due dates, priorities, and repeat rules (daily, weekdays, weekly, or monthly). Completing a recurring task keeps its completed occurrence in history and creates the next occurrence. The month calendar shows due items for the selected space and list type.

Use **Calendar sync** to download an `.ics` snapshot. For an auto-refreshing subscription, set `CALENDAR_FEED_TOKEN` to a long random value and `PUBLIC_APP_URL` to the public HTTPS URL of the deployment. Sign in, copy the private feed link from **Calendar sync**, and add it to a calendar app. The feed is read-only and includes open items with due dates from all spaces.

## Connect a Telegram bot

Create a bot with Telegram's [@BotFather](https://t.me/BotFather), deploy Spaces to a public HTTPS host, then set:

```dotenv
TELEGRAM_BOT_TOKEN=token-from-BotFather
TELEGRAM_WEBHOOK_SECRET=use-a-random-secret-of-at-least-32-characters
# Each listed chat is authorized and mapped to one space.
TELEGRAM_SPACE_BY_CHAT=123456789:home,-1001234567890:weekend
```

Find a private chat ID by messaging the bot and inspecting `message.chat.id` in the Telegram `getUpdates` response. Add it to `TELEGRAM_SPACE_BY_CHAT` with the space ID from `data/lists.json`. Register the webhook (URL encode the values):

```bash
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -d "url=${PUBLIC_APP_URL}/api/telegram" \
  -d "secret_token=${TELEGRAM_WEBHOOK_SECRET}"
```

The webhook is `https://YOUR_HOST/api/telegram`. Telegram requests are verified with Telegram's secret header. Only mapped chats can read or change their assigned space. The bot replies to commands and sends updates when people add, edit, complete, or remove tasks on the website. Keep the bot token on the server; never put it in browser code or commit it.

### Bot commands

| Message | Action |
| --- | --- |
| `/start` or `help` | Show command examples |
| `todo` | Show open to-dos |
| `shop` | Show open grocery items |
| `add book a table` | Add a to-do |
| `shop add oat milk` | Add a grocery item |
| `buy apples` | Add a grocery item |
| `done 2` | Complete open to-do #2 |
| `shop done 1` | Complete open grocery #1 |

## API

The website uses the same authenticated JSON API under `/api`: `GET /api/spaces`, `GET /api/items?spaceId=home`, `POST /api/items`, `PATCH /api/items/:id`, and `DELETE /api/items/:id`. In shared mode, API requests use the signed-in session cookie. Telegram webhook events are handled at `POST /api/telegram` and use the bot token to send replies and change notifications.

## Project layout

- `public/` — responsive browser app and styles.
- `server.js` — static server, shared-list API, signed session cookie, and Telegram webhook/bot API.
- `data/lists.json` — created on first shared-mode run; excluded from Git.

The public repository contains starter code only; it does not include Telegram credentials or a deployed app. In demo mode, list data is local to one browser. Telegram integration requires shared mode and a public HTTPS deployment. No license has been selected yet.

## Reference

- [Telegram Bot API](https://core.telegram.org/bots/api)

