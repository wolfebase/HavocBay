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

Open **[127.0.0.1:5177](http://127.0.0.1:5177)**. Play is for adults 18+. A second browser profile gives you a separate player for multiplayer testing. Use the same browser profile to return. The guest cookie identifies your player. Clearing it ends access to that guest. Your name, wallet and last safe street checkpoint can return. Chases and active jobs do not resume.

For quick offline client work use `npm run dev` at [127.0.0.1:5176](http://127.0.0.1:5176). Use the built game for mobile streaming and session tests.

## Make your first change

| Choose a brief | Start here | What to test |
| --- | --- | --- |
| `npm run task -- wheel` | [Selector](src/ui/WeaponWheel.ts) | Stable DOM while holding Q |
| `npm run task -- timing` | [Timing bar](src/ui/TapBar.ts) | Feedback on hits and misses |
| `npm run task -- hints` | [Touch hints](src/ui/KeyHint.ts) | Tap, hold and keyboard prompts |

Check [open issues](https://github.com/wolfebase/HavocBay/issues) before picking a task. Copy the brief into the coding assistant you already use or tackle it by hand. Read [the fork workflow](CONTRIBUTING.md) first. No provider account, API key or paid tool is required by this project.

## Inside the city

| Area | Where to look |
| --- | --- |
| World and play | [City](src/world/) · [Activities](src/systems/) · [HUD](src/ui/) |
| Frame budget | [Renderer](src/render/) · [Feature streaming](src/core/FeatureStreamer.ts) |
| Online play | [Wire format](src/net/protocol.ts) · [Lobby](server/lobby.ts) · [Guest tests](tools/qa/net/guest.mjs) |

This is a reviewed source snapshot. An accepted contribution goes through a separate release review. Asset terms are documented in [credits](docs/CREDITS.md) and [radio licenses](public/assets/music/LICENSES.md).
