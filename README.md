# Foodie

A food delivery web app for Pereira, Colombia, built as a course project. Users sign up, find restaurants near them, browse menus, pay with an internal credit system and follow a simulated delivery on a live map.

The app is built from the customer's perspective only: restaurants are fixed seed data (fictional names at real locations in Pereira) and drivers are simulated.

## Tech stack

- **Next.js 16** (App Router) with **React 19** and **TypeScript**
- **Tailwind CSS 4**
- **Oracle Database XE**, accessed with **node-oracledb** in thin mode
- **bcrypt** for password hashing
- **Leaflet** with OpenStreetMap tiles for the maps, and **OSRM** for road routes
- **Discord** (OAuth2 and a bot) for notifications

## Prerequisites

- Windows with **WSL2** running Ubuntu
- **Node.js 24**, installed inside Ubuntu through nvm
- **Oracle Database XE** and **SQL Developer**, installed on Windows
- **Git**, with an SSH key added to your GitHub account

## Setup

### 1. Clone and install

In Ubuntu:

```bash
git clone git@github.com:TheGnominator-glitch/Food-Delivery-Project.git foodie
cd foodie
npm install
```

### 2. Create the Oracle user

In SQL Developer, connected as `SYSTEM`:

```sql
CREATE USER C##foodie IDENTIFIED BY "your_password";
GRANT CONNECT, RESOURCE TO C##foodie;
ALTER USER C##foodie QUOTA UNLIMITED ON USERS;
```

### 3. Create the tables

In SQL Developer, connect as `C##foodie`, open `database/foodie_schema.sql` and run it as a script (F5). It creates 18 tables.

**Schema changes.** Later changes to the tables come as numbered files in `database/` (for example `002_cart_quantity_check.sql`). A database created from the current `foodie_schema.sql` already includes them all. A database created earlier needs each new file run once, as `C##foodie`, in number order.

### 4. Let WSL reach Oracle

Ubuntu reaches Oracle on Windows over port 1521, which Windows Firewall blocks by default. In PowerShell, run as Administrator:

```powershell
New-NetFirewallRule -DisplayName "Oracle WSL Access" -Direction Inbound -Protocol TCP -LocalPort 1521 -Action Allow -Profile Any
```

### 5. Configure the environment

```bash
cp .env.example .env.local
```

Put your Oracle password in `.env.local`, keeping the quotes. Then fill in the Windows host IP:

```bash
npx tsx scripts/ip_update.ts
```

WSL can change that IP after a reboot. If the database connection times out, run `ip_update.ts` again.

### 6. Check the connection

```bash
npx tsx scripts/connection_test.ts
```

It should print `Connected` and the 18 table names.

### 7. Load the seed data

```bash
npx tsx scripts/seed.ts
```

It adds 6 categories, 8 restaurants and 33 menu items. Re-running it is safe.

### 8. Run the app

```bash
npm run dev
```

Open http://localhost:3000 and sign up.

### 9. Run the order timer

Orders move through their statuses, and the driver moves along the route, only while the timer runs. Start it in a second terminal, next to `npm run dev`:

```bash
npx tsx worker/timer.ts
```

`Ctrl+C` stops it. `SIMULATION_SPEED` in `.env.local` sets how fast an order plays out (`10` is ten times faster than real time; leave it out for real time). **Stop the timer while running the test suites**, so it does not move their test orders.

On every tick the timer also sends the queued Discord notifications. Without the Discord settings below it says "Discord notifications: off" and messages simply wait in the queue; everything else works the same.

### 10. Discord setup (notifications)

Users who opt in connect their Discord account from Signup or the Account page; a bot then sends them their signup and login confirmations and order updates by direct message. A bot can only message people who share a server with it, so connecting also adds the user to a Foodie server. One-time setup, in the Discord app and the [Developer Portal](https://discord.com/developers/applications):

1. **Create the application.** New Application, named `Foodie`. On **OAuth2**, copy the **Client ID**, then **Reset Secret** and copy the **Client Secret**. Under **Redirects**, add `http://localhost:3000/api/discord/callback` and save.
2. **Create the bot.** On **Bot**, **Reset Token** and copy the token. No privileged intents are needed.
3. **Create the server.** In the Discord app, add a server named `Foodie`. Turn on Developer Mode (User Settings → Advanced), then right-click the server and **Copy Server ID**. Leave membership screening off.
4. **Invite the bot.** On **OAuth2 → URL Generator**, tick the `bot` scope and the **Create Instant Invite** permission, open the generated link and add the bot to the `Foodie` server.
5. **Fill in `.env.local`** with `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` (the server ID) and `DISCORD_REDIRECT_URI` (as in `.env.example`), then restart `npm run dev` and the timer.

The secret and the token are passwords: they live only in `.env.local`, which is never committed. A user who has turned off "Allow direct messages from server members" in their Discord privacy settings will not receive messages; those are retried 3 times and then marked failed.

## Scripts

Run every script from the project root.

| Command | What it does |
|---|---|
| `npm run dev` | Starts the development server |
| `npx tsx scripts/ip_update.ts` | Writes the Windows host IP into `.env.local` |
| `npx tsx scripts/connection_test.ts` | Checks the Oracle connection and lists the tables |
| `npx tsx scripts/hash_test.ts` | Checks that bcrypt works |
| `npx tsx scripts/seed.ts` | Loads the development seed data |

## Tests

Each module has a black-box suite and a white-box suite. Both need the dev server running, and the restaurant and menu suites also need the seed loaded. The control flow graph for each white-box suite is in `diagrams/cfg/`.

| Module | Requirements | Black-box | White-box |
|---|---|---|---|
| Signup | FR1, FR2, FR34, FR35 | `npx tsx scripts/signup_blackbox.ts` | `npx tsx scripts/signup_whitebox.ts` |
| Login | FR3 | `npx tsx scripts/login_blackbox.ts` | `npx tsx scripts/login_whitebox.ts` |
| Session and logout | FR5, FR7 | `npx tsx scripts/session_blackbox.ts` | `npx tsx scripts/session_whitebox.ts` |
| Restaurant discovery | FR8–FR11 | `npx tsx scripts/restaurants_blackbox.ts` | `npx tsx scripts/restaurants_whitebox.ts` |
| Menu | FR12, FR13 | `npx tsx scripts/menu_blackbox.ts` | `npx tsx scripts/menu_whitebox.ts` |
| Cart | FR14–FR17 | `npx tsx scripts/cart_blackbox.ts` | `npx tsx scripts/cart_whitebox.ts` |
| Credits | FR21, FR22, FR25 | `npx tsx scripts/credits_blackbox.ts` | `npx tsx scripts/credits_whitebox.ts` |
| Checkout | FR18–FR20, FR23, FR25, FR28 | `npx tsx scripts/checkout_blackbox.ts` | `npx tsx scripts/checkout_whitebox.ts` |
| Order tracking | FR26–FR31 | `npx tsx scripts/tracking_blackbox.ts` | `npx tsx scripts/tracking_whitebox.ts` |
| Account | FR6, FR32, FR33, FR36 | `npx tsx scripts/account_blackbox.ts` | `npx tsx scripts/account_whitebox.ts` |
| Notifications | FR4, FR24, FR27, FR34, FR35 | `npx tsx scripts/notify_blackbox.ts` | `npx tsx scripts/notify_whitebox.ts` |

The tracking suites run the timer's tick themselves, so **stop the order timer** first; they refuse to run while any of your own orders are still in progress, since the tick would move those too. A fake OSRM server inside the suites stands in for the real one. The account suites also need the timer stopped, since they create test orders that are not yet Delivered. The notification suites never reach the real Discord: a fake Discord server inside the suites (`scripts/fakeDiscord.ts`) takes its place. They refuse to run while a real user has a message waiting to be sent; start the timer for a few seconds to send it, then stop it again.

White-box paths that only a database failure can reach are checked separately: stop the `OracleServiceXE` service in Windows, run `npx tsx scripts/outage_check.ts` with the dev server running, then start the service again.

The tests create accounts whose IDs start with `TST` (and, for the menu, a temporary restaurant named `TST…`) and delete them, with their carts, when they finish. If a run is ever interrupted, run the same suite again: it clears the leftovers first. Test orders can only be cleared by the checkout, tracking and account suites, so if one of those is interrupted, re-run it before any other suite.

## Project structure

```
app/          pages (page.tsx) and API endpoints (api/**/route.ts)
lib/          database access, sessions, rate limiting and the order simulation
worker/       the order timer (a separate process)
hooks/        shared React hooks
database/     schema and seed data
scripts/      tests and utilities
diagrams/     design diagrams, and control flow graphs in diagrams/cfg/
```

Every block of code carries a comment with the requirement it implements, for example `// FR3: ...`.
