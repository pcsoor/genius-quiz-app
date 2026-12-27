# Kacsagomb

Phone buzzers and a referee for team quiz nights. The questions stay on your cards.
One small Node server, no database, no accounts for players.

## Try it at home first (no hosting)

1. Install Node.js 20 or newer from https://nodejs.org
2. In this folder run `npm ci`, then `npm start`
3. Find your computer's local IP address (for example 192.168.1.20)
4. With every phone on the same Wi-Fi, open `http://192.168.1.20:3000`

Use the IP address on the game master's phone too, not `localhost`, so the QR code works.
Without HTTPS, phones may dim or lock the screen during play. Hosted versions keep it awake.

## Deploy to Hetzner at kviz.pcode.hu

The blog on `pcode.hu` is not touched: the app uses its own subdomain.

1. **DNS:** where `pcode.hu` is managed, add an A record: name `kviz`, value = the server's IPv4 address.
   Add an AAAA record only if the server's IPv6 works.
2. **Server:** any small Ubuntu server is enough. Allow inbound TCP 22, 80 and 443 in the firewall. Install Docker:

       curl -fsSL https://get.docker.com | sh

3. **Start:**

       git clone https://github.com/pcsoor/genius-quiz-app.git
       cd genius-quiz-app
       cp .env.example .env
       docker compose up -d --build

4. Open https://kviz.pcode.hu. The certificate can take a minute on the first start.
   If it doesn't load, look at `docker compose logs caddy`.

For a private repository, `git clone` needs a deploy key or token.

**Update:** `git pull && docker compose up -d --build`. The restart takes a few seconds, and running
matches are restored from the game master's phone.

### If the server already runs a web server

Remove the `COMPOSE_PROFILES` line from `.env`, so only the app starts, on `127.0.0.1:3000`.
Example for nginx (then run `certbot --nginx -d kviz.pcode.hu`):

    server {
        server_name kviz.pcode.hu;
        location / {
            proxy_pass http://127.0.0.1:3000;
            proxy_http_version 1.1;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection "upgrade";
            proxy_set_header Host $host;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_read_timeout 300s;
        }
    }

## Settings

Set by the game master in the lobby and remembered on that phone for the next game.

| Setting | Choices | Default |
|---|---|---|
| Game mode | Topic games on the board and lightning in the app / lightning only / everything in the app | Board + lightning |
| Topics before a round | Random draw / game master picks / none | Random draw |
| Number of topics | 1 to 5 | 3 |
| Topic list | Ten standard topics on or off, plus your own (24 in total) | All ten on |
| Games to win the match | 1 to 5 | 3 |
| Points to win a lightning game | 1 to 30 | 7 |
| Lead needed in lightning | 1 to 3 | 2 |
| Points to win a topic game (app mode) | 1 to 30 | 10 |
| Answer time | none, or 1 to 60 seconds | 5 seconds |
| Starting team in topic games | Game master decides / random, then alternating | Game master decides |
| Wrong lightning answer costs a point | on / off | on |
| Tie margin | 0 to 60 ms | 20 ms |

In board mode, topics are drawn only for lightning games. The board game's own cards handle the rest.

## How a game runs

- The game master opens the site and taps "Új játék indítása". Players scan the QR code.
- Optional: a TV or laptop opens the shared screen from the link in the lobby.
- Games 3, 5, 7 and 9 are lightning games, the others topic games (unless the mode is lightning only).
- Topic game on the board: choose who starts, play it with the cards, then mark who won.
- Topic game in the app: after a miss the other team may steal. A successful steal takes the turn, and
  the team that lost it picks the next topic for them. If both miss, the turn stays.
- Lightning game: the topics are shown, the game master reads a question and opens the buzzers. First press answers.
- Topics don't repeat until all of them have been used.
- "Visszavonás" undoes the last decision, and − / + corrects the score.

## How the buzzer stays fair

Each phone measures its clock difference to the server and sends the moment of the touch.
After the first press arrives the server waits 0.3 seconds for slower phones, then compares touch
times. If two teams are within 20 ms, it calls a tie. The reported lead is an estimate: on an uneven
connection it can be off by several milliseconds, which is why the tie margin exists.

If the server restarts mid-match, the game master's phone restores the match when it reconnects.

## Tests

`npm test`

Font: Baloo 2, SIL Open Font License (see `public/fonts/LICENSE`).
