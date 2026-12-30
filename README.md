# Spaced Out

**Spaced Out** keeps to-dos and grocery lists in separate spaces. Everyone has an account with a private space of their own; shared spaces are for the whole household, and each item shows who added it. Spaces can last or be put away at midnight (and brought back later). There are priorities, due dates, repeating tasks, a month calendar, `.ics` downloads and a Telegram bot API.

## Run it

Requirements: Node.js 20 or newer, and Postgres with pgvector for accounts.

```dotenv
APP_ACCESS_CODE=choose-a-long-private-code
SESSION_SECRET=replace-with-a-long-random-secret
DATABASE_URL=postgres://user:password@localhost:5432/spacedout
```

```bash
npm install && npm start
```

Open the app and pick **New account**: a name, a password and the access code. The access code only lets someone create an account; it opens no lists.

- A new account gets a private "My space" and joins every shared space.
- A new space is either **Just me** or **Shared** (everyone who is in Home).
- Only the person who made a space can delete it. Home can't be deleted.

Without `DATABASE_URL`, or with `USER_ACCOUNTS=off`, there are no accounts: everyone signs in with the access code and sees every space. Lists are then kept in `DATA_DIR/lists.json` when there is no database.

## Tasks and calendars

Tasks can have due dates, priorities, and repeat rules (daily, weekdays, weekly, or monthly). Completing a recurring task keeps its completed occurrence in history and creates the next occurrence. The month calendar shows due items for the selected space and list type.

Your account button has a calendar download (`.ics`) with your own dates. The subscription link (`CALENDAR_FEED_TOKEN`) works only without accounts, because it holds every space.

## Connect a Telegram bot

Create a bot with Telegram's [@BotFather](https://t.me/BotFather), deploy Spaced Out to a public HTTPS host, then set:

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

The website uses the same authenticated JSON API under `/api`: `GET /api/sync` (your spaces and their items), `GET /api/spaces`, `GET /api/items?spaceId=home`, `POST /api/items`, `PATCH /api/items/:id`, and `DELETE /api/items/:id`. In shared mode, API requests use the signed-in session cookie. Telegram webhook events are handled at `POST /api/telegram` and use the bot token to send replies and change notifications.

## Project layout

- `public/` — responsive browser app and styles.
- `server.js` — static server, shared-list API, signed session cookie, and Telegram webhook/bot API.
- `data/lists.json` — created on first shared-mode run; excluded from Git.

The public repository contains starter code only; it does not include Telegram credentials or a deployed app. Telegram integration requires shared mode and a public HTTPS deployment. No license has been selected yet.

## Reference

- [Telegram Bot API](https://core.telegram.org/bots/api)

