![Havoc Bay at dusk. A coastal skyline, the bridge and a speedboat.](docs/bay.svg)

# Havoc Bay

**One coastal city. Bring a friend or build a piece of it.** Drive the waterfront, pick up jobs and explore on foot. The browser client runs on desktop and touch screens. A single Node process serves the city and hosts multiplayer.

[**Play Havoc Bay · 18+**](https://gtac.twolfe.io/) · [Contributor board](https://wolfebase.github.io/HavocBay/) · [Playtest reports](https://github.com/wolfebase/HavocBay/issues) · [Contributing](CONTRIBUTING.md) · [Private reports](SECURITY.md) · [Art & audio](docs/CREDITS.md)

## Play locally

Use Node.js 24 and Git. From a clone of this repository run

```sh
npm ci --ignore-scripts
npm ci --prefix server --ignore-scripts
npm run verify
npm run play
```

Open **[127.0.0.1:5177](http://127.0.0.1:5177)**. Play is for adults 18+. A second browser profile gives you a separate player for multiplayer testing. Guests can return in the same browser. Clearing the cookie ends guest access. Create an optional account to keep that player across devices. Store your single-use recovery code privately. Signing in on a second device replaces the active session. A returning player can recover their name, wallet and last safe street checkpoint. A chase or active job ends when you leave.

Chat includes automatic moderation. You can mute, block or report another player. Send private concerns to the [report address](SECURITY.md).

For quick offline client work use `npm run dev` at [127.0.0.1:5176](http://127.0.0.1:5176). Use the built game for mobile streaming and session tests.

## Make your first change

| Choose a brief | Start here | What to test |
| --- | --- | --- |
| `npm run task -- wheel` | [Selector](src/ui/WeaponWheel.ts) | Stable DOM while holding Q |
| `npm run task -- timing` | [Timing bar](src/ui/TapBar.ts) | Feedback on hits and misses |
| `npm run task -- hints` | [Bus route](src/systems/BusNetwork.ts) | Boarding prompts on touch and desktop |
| `npm run task -- shelter` | [Night shelter](src/world/RoomNightShelter.ts) | Texture coordinates and return visits |
| `npm run task -- docks` | [Domino docks](src/systems/PalmDominoDocks.ts) | Geometry counts over three rounds |
| `npm run task -- relay` | [Getaway relay](src/systems/EscapeBikeRelay.ts) | A rolling handoff with a time penalty for missing |

Check [open issues](https://github.com/wolfebase/HavocBay/issues) before picking a task. Copy the brief into the coding assistant you already use or tackle it by hand. Read [the fork workflow](CONTRIBUTING.md) first. No provider account, API key or paid tool is required by this project.

### Give your assistant the right source

Run `npm run --silent task -- wheel --context` in a trusted Git clone. You’ll see the task and just the selected source from the current commit. Choose the interface that fits your workflow.

- **Editor** — open your fork and paste the brief from the [contributor board](https://wolfebase.github.io/HavocBay/#wheel).
- **Chat subscription** — run `npm run --silent task -- wheel --file`, inspect the Markdown file in `.local/`, then attach it yourself.
- **CLI or local model** — [use standard input or a loopback model](CONTRIBUTING.md#bring-your-own-assistant). The bridge prints suggestions and leaves your files untouched unless you explicitly request a brief file.

## Inside the city

| Area | Where to look |
| --- | --- |
| World and play | [City](src/world/) · [Activities](src/systems/) · [HUD](src/ui/) |
| Frame budget | [Renderer](src/render/) · [Feature streaming](src/core/FeatureStreamer.ts) |
| Online play | [Wire format](src/net/protocol.ts) · [Lobby](server/lobby.ts) · [Guest tests](tools/qa/net/guest.mjs) |

This is a reviewed source snapshot. An accepted contribution goes through a separate release review. Asset terms are documented in [credits](docs/CREDITS.md) and [radio licenses](public/assets/music/LICENSES.md).
