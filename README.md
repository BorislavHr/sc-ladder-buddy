# SC Ladder buddy

A small Windows app for your second screen. When a StarCraft: Remastered ladder game starts loading, it shows who you are about to play.

![The card of an opponent, with made-up players](docs/card.png)

*Made-up players.*

- Every ID on your opponent's Battle.net account, with ranks for this season and last
- Their record in this matchup and on this map, and your record against them
- How often they dodge, and whether their games are short or long
- A picture of the map
- Their nickname, if they are one of your Known Players

It shows nothing about build orders, on purpose: that would be an unfair advantage.

Made by **Grast** (Borislav Christov) for the Brood War community.

## Download

Get `SC-Ladder-buddy-Setup-<version>.exe` from the [Releases page](../../releases/latest). You need Windows 10 or 11 (64-bit) and StarCraft: Remastered.

The installer is not code-signed, so Windows SmartScreen warns about an unknown publisher. To check that your file is the real one, run this in your Downloads folder and compare the result with the SHA-256 on the release page:

```text
certutil -hashfile SC-Ladder-buddy-Setup-<version>.exe SHA256
```

If they match, choose **More info**, then **Run anyway**.

## Use

1. Start SC Ladder buddy and StarCraft: Remastered, in any order, and log in to Battle.net in the game.
2. Play ladder. The opponent appears by themselves, about 10 seconds before the game starts.

At the first start the app asks **Who are you?** Open the ranked matchmaking screen in StarCraft and your account is filled in. You can also type your IDs, or press **Later**.

Only 1v1 ladder games are shown.

**Games don't show up?** Close StarCraft, press **Help**, then **Repair cache**, and start StarCraft again. The old cache folder is renamed, not deleted.

### Settings

- **Beep when the opponent is ready** (on): a short beep, once per game.
- **Open when StarCraft starts** (off): the app starts with Windows and waits beside the clock. When StarCraft starts, the window opens without taking the focus from the game. To quit, right-click the icon beside the clock.

### Known Players

**Known Players** ties the IDs people play on to the person behind them. When one of them is your opponent, the card shows who it is, with your note and their other names.

- To add someone you just met, press **Add to Known Players** on their card. Every ID on their Battle.net account is added, except barcodes (names made of only I, l and 1).
- Players are recognized by name, and servers are not compared. Someone with the same name on another server can be taken for them.
- Lists of Korean progamers and foreigner players come with the app. Remove them under **Lists & groups** if you don't want them.

### Together with the Repalyzer

The [Repalyzer](https://starkraftika.com/repalyzer) is my free app for going through your own replays. If you have it, you can open a finished game in it from the card, keep the Known Players of both apps the same, and see there who was behind a barcode you played. Turn this off with **Work with the Repalyzer** under **Settings**. The Repalyzer is a separate app and its code is not part of this project.

## What it reads, sends and keeps

- **Reads** what StarCraft saved on your PC: its browser cache (`%TEMP%\blizzard_browser_cache`) and the ladder maps in your Documents. It asks StarCraft itself, through the local connection the game opens on your PC, for profiles and match history.
- **Does not touch the game**: it does not read the game's memory, change its files or press anything for you.
- **Downloads** your opponent's recent ladder replays through the links StarCraft gives, reads only how long each was and who played, and keeps no replay.
- **Sends nothing** about you anywhere. There is no account, tracking or server of mine.
- **Keeps** its settings, your Known Players, logs, the length and players of replays it has read, and who was behind the barcodes you met, all in `%LOCALAPPDATA%\SC Ladder buddy`.

## Want to be left out of the lists?

The player lists that come with the app hold nicknames and in-game IDs only. If you are on one and don't want to be, [open an issue](../../issues) and I'll remove you.

## For developers

Needs Windows, Node.js 24 and `npm install`.

| Command | What it does |
| --- | --- |
| `npm run dev` | Builds and starts the app |
| `npm run demo` | The app with a stand-in StarCraft and made-up players: a game loads after a few seconds |
| `npm test` | Unit tests |
| `npm run test:ui` | Walks the real window through a made-up game, hidden; pictures go to `.tmp/ui` |
| `npm run desktop:make` | Builds the installer into `out/` |

- `src/buddy.ts`: the app without its window. Once a second it looks for a game, works out who you are, and starts the scout.
- `src/live/`: finding the game in the cache, the map's name and picture, and the scout card.
- `src/starcraft/`: the game's local connection. `src/replays/`: reading a replay's header.
- `src/known-players/`: the saved list, and finding a player in it. `data/`: the lists that come with the app.
- `src/repalyzer/`: finding and opening the Repalyzer, and sharing the player list with it.
- `src/desktop/`: the window. `public/`: the page, which only draws what `src/buddy.ts` sends.

Bug reports and fixes are welcome. Please open an issue before a larger change. Anything that shows build orders will not be added.

## Licence

[MIT](LICENSE). The bundled programs and fonts keep their own licences, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

SC Ladder buddy is an unofficial fan project and is not affiliated with, endorsed by, or sponsored by Blizzard Entertainment. StarCraft and Brood War are trademarks or registered trademarks of Blizzard Entertainment, Inc.
