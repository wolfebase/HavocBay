import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { globalUniforms } from './Gfx';
import { Rain } from './Rain';
import { paintCityGlow } from './CityGlow';
import { NightLights } from './DynLight';
import { ocean } from './Ocean';
import { ripple } from './Ripples';
import { Lightning } from './Lightning';

export type WeatherName = 'clear' | 'overcast' | 'rain' | 'storm' | 'fog';
export const WEATHERS: WeatherName[] = ['clear', 'overcast', 'rain', 'storm', 'fog'];

/** Atmosphere parameters (0..1) blended between states. */
export interface WxParams { cloud: number; overcast: number; rain: number; fog: number; storm: number; wind: number; }

const STATES: Record<WeatherName, WxParams> = {
  clear: { cloud: 0.32, overcast: 0, rain: 0, fog: 0, storm: 0, wind: 0.15 },
  overcast: { cloud: 0.82, overcast: 0.7, rain: 0, fog: 0.2, storm: 0, wind: 0.35 },
  rain: { cloud: 0.95, overcast: 0.88, rain: 0.75, fog: 0.4, storm: 0, wind: 0.45 },
  storm: { cloud: 1, overcast: 1, rain: 1, fog: 0.5, storm: 1, wind: 1 },
  fog: { cloud: 0.55, overcast: 0.55, rain: 0, fog: 1, storm: 0, wind: 0.05 },
};
const KEYS = Object.keys(STATES.clear) as (keyof WxParams)[];

/**
 * Weather: smooth 20-40 s transitions between clear / overcast / rain / storm / fog, a random scheduler (mostly clear),
 * GPU rain + ground ripples, wetness (globalUniforms.uWet), wind, and storm lightning with scene flashes and `thunder`
 * bus events. Writes its blended parameters into `game.gfx.wx`, which Gfx turns into fog / light / grade / sky changes.
 * Key O cycles the weather (testing). Exposed as `(game as any).weather`.
 */
export class Weather implements System {
  name: WeatherName = 'clear';
  /** current blended parameters */
  cur: WxParams = { ...STATES.clear };
  /** wind velocity (m/s, world space) for rain, particles, trees */
  wind = new THREE.Vector3(1.5, 0, 0.8);
  /** wetness 0..1 (mirrors globalUniforms.uWet) */
  wet = 0;
  /** set false to stop the random scheduler */
  auto = true;
  rain: Rain;
  lightning: Lightning;
  private target: WxParams = STATES.clear;
  private transDur = 30;
  private nextChange: number;
  private boltT = 6;
  private thunderQ: { t: number; distance: number; pos: THREE.Vector3 }[] = [];
  private windAng = Math.random() * Math.PI * 2;
  private time = 0;
  private light = new THREE.Color();
  nightLights: NightLights;

  constructor(private game: Game) {
    game.gfx.post.watchdog.sink = game.errors;
    game.gfx.hitch.attach(game);
    this.rain = new Rain(game.gfx.scene);
    this.lightning = new Lightning(game.gfx.scene);
    this.nextChange = 360 + Math.random() * 240; // first change 6-10 min after boot (boot = clear golden hour)
    (game as any).weather = this;
    this.nightLights = new NightLights(game.gfx.scene, [game.city?.group, game.gfx.sky].filter(Boolean) as THREE.Object3D[]);
    // light-spill map from lamps + neon (must happen before the first frame compiles the lit materials)
    try { paintCityGlow(game.city?.lamps ?? [], game.city?.group ?? game.gfx.scene, (game.city as any)?.plan); } catch (e) { console.warn('[Weather] city glow paint failed', e); }
  }

  /** Change the weather; transitions over 20-40 s unless immediate. */
  setWeather(name: WeatherName, immediate = false) {
    if (!(name in STATES)) return;
    this.name = name;
    this.target = STATES[name];
    this.transDur = 20 + Math.random() * 20;
    if (immediate) {
      this.cur = { ...this.target };
      if (name === 'rain' || name === 'storm') this.wet = Math.max(this.wet, 0.8);
    }
  }

  update(dt: number) {
    const g = this.game;
    const rdt = Math.min(dt, 0.1);
    this.time += rdt;
    if (g.input.pressed('KeyO')) {
      const next = WEATHERS[(WEATHERS.indexOf(this.name) + 1) % WEATHERS.length];
      this.setWeather(next, g.input.down('ShiftLeft'));
      this.nextChange = this.time + 240;
      g.bus.emit('toast', { big: 'WEATHER', small: next.toUpperCase() });
    }
    // ---- scheduler: mostly clear; an event every ~6-10 min lasting 2-4 min
    if (this.auto && this.time > this.nextChange) {
      if (this.name === 'clear') {
        const r = Math.random();
        this.setWeather(r < 0.5 ? 'rain' : r < 0.68 ? 'overcast' : r < 0.85 ? 'storm' : 'fog');
        this.nextChange = this.time + 120 + Math.random() * 120;
      } else {
        this.setWeather('clear');
        this.nextChange = this.time + 360 + Math.random() * 240;
      }
    }
    // ---- blend towards target (linear ramp: reaches the target in ~transDur)
    const step = rdt / this.transDur;
    for (const k of KEYS) {
      const d = this.target[k] - this.cur[k];
      this.cur[k] += Math.sign(d) * Math.min(Math.abs(d), step);
    }
    const c = this.cur;
    // ---- wetness: soaks in ~30 s of rain, dries over a few minutes
    if (c.rain > 0.08) this.wet = Math.min(1, this.wet + rdt * c.rain / 28);
    else this.wet = Math.max(0, this.wet - rdt / 170);
    globalUniforms.uWet.value = this.wet;
    // ---- wind: slowly veering direction + gusts
    this.windAng += rdt * 0.01;
    const gust = 0.75 + 0.25 * Math.sin(this.time * 0.37) * Math.sin(this.time * 1.13 + 1.7);
    const ws = (1.2 + 9 * c.wind) * gust;
    this.wind.set(Math.cos(this.windAng) * ws, 0, Math.sin(this.windAng) * ws);
    // ---- lightning
    const L = this.lightning;
    if (c.storm > 0.6) {
      this.boltT -= rdt;
      if (this.boltT <= 0 && !L.active) {
        const d = L.strike(g.gfx.camera);
        this.thunderQ.push({ t: this.time + Math.min(4, d / 343), distance: d, pos: L.pos.clone() });
        this.boltT = 4 + Math.random() * 11;
      }
    }
    L.update(rdt);
    for (let i = this.thunderQ.length - 1; i >= 0; i--) {
      const q = this.thunderQ[i];
      if (this.time >= q.t) { g.bus.emit('thunder', { distance: q.distance, position: q.pos }); this.thunderQ.splice(i, 1); }
    }
    // ---- feed Gfx
    const wx = g.gfx.wx;
    wx.cloud = c.cloud; wx.overcast = c.overcast; wx.rain = c.rain; wx.fog = c.fog; wx.flash = L.flash;
    wx.windX = this.wind.x; wx.windZ = this.wind.z;
    g.gfx.speed = Math.abs(g.player.vehicle?.speed ?? 0);
    const fl = g.gfx.flashLight;
    fl.intensity = L.flash * 5;
    fl.position.copy(L.pos).sub(g.gfx.camera.position).setY(420).normalize();
    // ---- rain
    const gh = g.gfx.hemi, gs = g.gfx.sun;
    const sk = gs.intensity * 0.08;
    this.light.copy(gh.color).multiplyScalar(gh.intensity * 0.55);
    this.light.r += gs.color.r * sk; this.light.g += gs.color.g * sk; this.light.b += gs.color.b * sk;
    this.light.r += L.flash * 1.5; this.light.g += L.flash * 1.6; this.light.b += L.flash * 2;
    this.rain.amount = c.rain;
    this.rain.update(rdt, g.gfx.camera, this.wind, this.light, g.city.lamps, g.gfx.night, g.gfx.rainQuality);
    // sea state follows the weather (clear: gentle swell <= ~0.35 m; storm: ~2 m swell with whitecaps)
    ocean.amp.value = (0.32 + 0.5 * this.cur.wind + 1.4 * this.cur.storm) * g.gfx.seaScale;
    ocean.dark.value = g.gfx.dark;
    ripple.x = g.gfx.fxRipples ? this.cur.rain * Math.min(1, globalUniforms.uWet.value) : 0; ripple.y = globalUniforms.uTime.value;
    { const e = Math.min(1, Math.max(0, (g.gfx.elev - 0.04) / 0.21)); ocean.day.value = e * e * (3 - 2 * e); }
    ocean.foam.value = Math.min(1, Math.max(0, this.cur.wind - 0.2) * 0.8 + this.cur.storm * 0.7);
    this.nightLights.update(g.gfx.camera, g.city.lamps, g.gfx.night, g.gfx, (g as any).player?.vehicle ?? null);
  }
}
