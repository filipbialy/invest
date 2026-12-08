# The Snowflake Fund: pitch-day investment game

A small live game for online project presentations. After each 3-minute pitch,
students use their phones to invest imaginary coins. At the end, a podium shows
the top 3 projects and the best investor.

It runs as a static site (works on GitHub Pages). Live messages between your
laptop and the phones go through a free public MQTT relay (HiveMQ by default,
with EMQX as a backup), so no server or account is needed.

## Pages

| Page | Who | What |
|---|---|---|
| `host.html` | You only | Choose projects, run the rounds, see all amounts, export results |
| `screen.html` | Shared in Zoom | QR code, pitch timer, who has invested, podium |
| `index.html` | Students' phones | Join, invest, pick a favourite |

## Rules built in

- Every investor (each person, team members too) starts with **100 coins**.
- After each pitch: invest **1–25 coins** or pass. Every investment is final.
- Nobody can invest in their own project: students choose their project when they join.
- Amounts stay hidden until the podium. The big screen only shows *who* invested.
- Unspent coins are lost. In the favourite round, everyone gives **25 bonus coins** to one project (not their own).
- A project's score = all coins it received.
- **Best investor:** each project gets a multiplier = its score ÷ the average score.
  An investor's portfolio value = Σ (coins invested × multiplier).

## Look

The game uses the **Midnight Frost** look: deep navy, ice blue and gold, fairy lights and falling snow.

Fonts are bundled in `fonts/` (SIL Open Font License), so the pages make no calls to Google Fonts.

## Publish on GitHub Pages

1. Create a new repository on GitHub (it can be public).
2. Upload everything in this folder (`index.html`, `host.html`, `screen.html`, `css/`, `js/`, `fonts/`, `vendor/`).
3. Go to **Settings → Pages**. Under "Build and deployment", choose **Deploy from a branch**, branch `main`, folder `/ (root)`, then **Save**.
4. After a minute the site is at `https://<your-username>.github.io/<repo-name>/`.
   Your console is `…/host.html`.

**Don't upload `projects.json`:** it has student names, and GitHub Pages repositories are public.
Load it from your computer on the host page instead. It is stored only in that browser.

## Running the session

1. Open `host.html`, click **Load projects.json…**, tick the projects that will pitch, set the order with the arrows, and click **Open the lobby**.
2. Click **Open big screen ↗**. Share **that** window in Zoom when it's not a student's turn to share.
3. Paste the join link into the Zoom chat (**Copy link** button), or let students scan the QR code.
4. For each project: **Start pitch (3:00)** → the student shares their screen and pitches → **Open investing** → **Close investing**.
5. **Open favourite round** → **Close favourite round** → **Finish & show podium**.
6. **Download results (CSV)** for your records.

If you reload the host page, the game continues where it was. **New game** starts again with a new code.

## If phones can't connect

Some networks block the default relay. Before opening the lobby, switch **Message relay** to EMQX on the host page.
Do a 2-minute test with your own phone before the session.
