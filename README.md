# Friends Poker Club

Private poker rooms for a group of friends, played on phones and computers through an invitation link. Chips are virtual. The app never takes, holds or pays out money.

## Games

| Game | Private cards | Shared cards | Most players |
| --- | --- | --- | --- |
| Texas Hold'em | 2 | 5 | 9 |
| Pot-Limit Omaha | 4, exactly 2 play | 5 | 9 |
| 2-2 Texas | 6: two each for Omaha 1, Omaha 2 and Texas | two Omaha boards of 5, and a Texas board of 5 only if it is needed | 4, or 5 with one burn per street, or 6 with no burn cards |
| World Cup | 7: two for Omaha, two for Closest To, three for Teen Patti | 5 Omaha, 1 target, 2 jokers | 5, or 6 with no burn cards |
| 3 Poker Lines | 6: two for each line | three boards of 5, one for each line | 4, or 5 with one burn per street, or 6 with no burn cards |

Every game uses one 52-card deck, one pot and one betting round per street. Every pot goes to the player with the most points.

### Locking cards

After the river betting, everyone still in the hand reviews their cards and locks them. The showdown starts when all of them have locked.

- **Hold'em** locks by itself.
- **Omaha**: each player chooses the two cards that play. The best two are marked to begin with.
- **2-2 Texas, World Cup and 3 Poker Lines**: players swap cards between games or lines at any time from the deal until they lock.
- The room sets the time to lock, 30 seconds unless changed. When it runs out, each player's last arrangement is locked as it stands. That covers players who have lost their connection.
- The server checks every arrangement and only accepts one from the player who holds the cards. Admins have no way to change or see them.
- `poker.hand_players` keeps the locked cards, the time and what locked them. `poker.card_allocations` keeps every change and lock, and its rows cannot be edited or deleted.

### Rules the app applies

- **Points.** Winning a game, board or line is worth 1 point. A tie shares the point equally: 0.5 each for two players, 0.33 each for three. At the showdown each player's points are added up. The highest total takes the whole pot, and players level on the highest total split it. Hold'em and Omaha have one board, so there the best hand wins as usual.
- **Side pots.** Each side pot is settled the same way, with points counted again among only the players who are in it.
- **Rounding.** Chips are whole numbers. When a pot does not divide between tied players, the spare chips go to the winners nearest the dealer's left.
- **2-2 Texas.** Both Omaha boards are dealt together, street by street, with one betting round per street. After the lock:
  1. Each Omaha board is worth a point. Whoever is ahead takes the pot, and no third board is dealt.
  2. Players level at the top play a third round. A Texas board is dealt with no betting, for one more point, using their last two cards. A tie there splits the pot.
  3. One third board serves every pot that needs one.
- **3 Poker Lines.** Three boards are dealt together. Each line plays its own two cards on its own board.
- **Two plus three.** In both games every hand uses exactly two private cards and three from the board, the Texas one included.
- **Closest To.** The target card is the first digit and the two private cards fill the other two in the best order. Ace is 1. Ten, jack, queen and king are 0, so a ten as the target is 000.
- **Teen Patti.** Trail, pure sequence, sequence, color, pair, high card. A-K-Q is the best sequence, then A-2-3. Any card with the rank of a joker is wild.
- **Short all-ins.** An all-in smaller than a full raise does not let players who already acted raise again.

## Run it

Needs Node 22.18 or newer.

```bash
npm ci
npm run build
npm start          # http://localhost:3000
```

With no `DATABASE_URL`, it keeps its data in `./data` using a PostgreSQL built into the process. For development, run `npm run dev` and `npm run dev:client` side by side.

## Host it on Render and Supabase

1. In Supabase, open **Connect**, choose **Session pooler**, and copy the connection string with your database password filled in.
2. In Render, create a web service from this repository (or a Blueprint from `render.yaml`): build `npm ci && npm run build`, start `npm start`, health check `/healthz`.
3. Add `DATABASE_URL` with that string under **Environment**. The tables are created on the first start.

Use the session pooler on port 5432, not the transaction pooler, and keep it to **one instance**. Live tables run inside the server, and a database lock makes sure only one server runs them, including while a new version takes over from the old one.

## How it is built

- `server/src/engine` is the poker engine: cards, hand ranking, betting, pots. It has no network or database code.
- `server/src/table.ts` runs a live table. It decides everything and sends each person only what they may see.
- `server/src/ledger.ts`, `stats.ts` and `reports.ts` cover money records, leaderboards, and the Excel and PDF reports.
- `server/src/db/schema.sql` is the database. Ledger and audit rows cannot be changed or deleted; corrections are new rows.
- `client` is the React and Tailwind interface.

Shuffles use the operating system's secure random numbers. The table is saved after every action, so a restart carries on mid-hand. The tables live in a `poker` schema with row level security on and no policies, which keeps them out of Supabase's public API.

## Tests

```bash
npm test           # engine and multi-player tests
npm run typecheck
```

The multi-player tests start a real server and play every format with four separate connections. Set `TEST_DATABASE_URL` to run them on PostgreSQL.
