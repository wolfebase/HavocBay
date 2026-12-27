// The phone's Game. In dev and for tsc this is simply the full Game (Game.addSystem still skips everything that is not
// in MOBILE_KEEP at runtime). In the deployed build, vite.deploy.config.ts replaces this module with a copy of Game.ts
// that has every non-MOBILE_KEEP addSystem line (and the imports only they used) removed, so a phone downloads and
// parses only the core game. main.ts imports this module only when TIER === 'mobile'.
export { Game } from './Game';
