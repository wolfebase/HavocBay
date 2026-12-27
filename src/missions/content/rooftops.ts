import * as THREE from 'three';
import { O } from '../Objectives';
import { dismount } from '../Craft';
import type { MissionDef, Objective, Run } from '../types';
import type { Game } from '../../core/Game';
import { roofRoutes } from '../../world/RoofRoutes';
import { CharacterModel, MODELS } from '../../entities/CharacterModel';
import { roofPlan, type RoofPlan, type RoofWp } from './roofPath';

/**
 * ROOFTOPS — three on-foot trials over the world lane's fire-escape + plank parkour routes (RoofRoutes.ts), one per
 * route (street feet sampled offline: (-196.4, 49.0), (-39.8, 193.7), (-190.4, -67.8)):
 *   roof-runner  (VEX)  — climb, four roofs, finish beacon on the last roof. Pure time trial.
 *   cat-burglar  (LUX)  — a cat burglar with Lux's earrings waits on the first roof and bolts when you top the
 *                         fire escape: catch him before he drops off the far side.
 *   house-calls  (DOC)  — a parcel at the stair door of every roof (stand still a second), then you're done.
 * The run follows roofPath.ts waypoints (escape flights, line-up points on each plank / stair axis, bulkhead detours);
 * fall off the roofs and the run is over. Medal times from the offline plan lengths (126 / 128 / 137 m).
 */
const VEX = '#ff3df0', LUX = '#4dd8ff', DOC = '#5dff8f';
const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/** the route whose street foot is nearest the sampled one (routes exist once the City is built) */
function routeAt(x: number, z: number) {
  let best: ReturnType<typeof roofRoutes>[number] | null = null, bd = 30;
  for (const r of roofRoutes()) { const d = Math.hypot(r.start[0] - x, r.start[2] - z); if (d < bd) { bd = d; best = r; } }
  return best;
}
function planFor(g: Game, foot: { x: number; z: number }, drops = false): RoofPlan | null {
  const r = routeAt(foot.x, foot.z);
  return r ? roofPlan(r, g.city.plan.parts, { drops }) : null;
}
const closed = (why: string): Objective[] => [O.custom(why, () => why)];

function wpText(p: RoofPlan, w: RoofWp): string {
  const link = w.roof >= 0 ? p.roofs[w.roof].link : null;
  switch (w.tag) {
    case 'start': return 'Run to the fire escape';
    case 'esc': return 'Up the fire escape';
    case 'entry': return 'Over the top onto the roof';
    case 'align': case 'edge': return link === 'plank' ? 'Line up with the plank' : link === 'stair' ? 'Line up with the stairs' : 'To the roof edge';
    case 'plank': return link === 'plank' ? 'Across the plank — careful' : 'Take the stairs — careful';
    case 'land': return `Onto roof ${w.roof + 1}`;
    case 'detour': return 'Around the stair hut';
    case 'drop': return 'Parcel to the stair door — stand still';
    case 'finish': return w.hold ? 'Last parcel to the stair door — stand still' : 'Hit the finish beacon';
  }
}
const GATE = new Set(['entry', 'land', 'drop', 'finish']);

interface ChaseState { pos: THREE.Vector3; done: boolean }
/**
 * Run the plan's waypoints in order (reaching any of the next few counts, so corners can be cut, but never past an
 * unheld drop). Beam on the next gate; pointer on the next waypoint. `chase` turns it into a catch.
 */
function trail(p: RoofPlan, color: string, chase?: { st: ChaseState; label: string }): Objective {
  let i = 0, held = 0, mk = -1, mkAt = -1, hint = '', drops = 0;
  const W = p.wps, nDrops = W.filter((w) => w.tag === 'drop' || (w.tag === 'finish' && w.hold)).length;
  const near = (pp: THREE.Vector3, w: RoofWp) => Math.hypot(pp.x - w.x, pp.z - w.z) < w.r && Math.abs(pp.y - w.y) < 1.9;
  const nextGate = () => { for (let j = i; j < W.length; j++) if (GATE.has(W[j].tag)) return j; return W.length - 1; };
  return {
    text: () => {
      const w = W[Math.min(i, W.length - 1)], roof = w.roof >= 0 ? `Roof ${w.roof + 1}/${p.roofs.length} · ` : '';
      const head = chase ? `${chase.label} — ` : nDrops ? `Parcels ${drops}/${nDrops} · ` : '';
      return `${head}${roof}${wpText(p, w)}${hint ? `  ·  ${hint}` : ''}`;
    },
    start() { i = 0; held = 0; drops = 0; mkAt = -1; mk = -1; },
    update(r, dt) {
      const g = r.game, pl = g.player, pp = pl.position;
      hint = '';
      if (chase?.st.done) return true;
      if (pl.vehicle) { hint = 'on foot (F)'; return false; }
      if (i > p.entry && i < W.length) {
        const floor = Math.min(W[i - 1].y, W[i].y);
        if (pp.y < floor - 3.5) return 'You came off the roofs';
      }
      // advance: the furthest of the next 3 waypoints in reach, never skipping an unheld drop
      let reach = -1;
      for (let j = i; j < Math.min(W.length, i + 4); j++) {
        if (near(pp, W[j])) reach = j;
        if (W[j].hold && j >= i) break;
      }
      if (reach >= 0) {
        const w = W[reach];
        if (w.hold) {
          held += dt;
          hint = `hold ${Math.max(0, w.hold - held).toFixed(1)}`;
          if (held >= w.hold) { held = 0; drops++; r.toast('PARCEL LEFT', `${drops} / ${nDrops}`); g.bus.emit('mission', { kind: 'checkpoint', id: r.def.id }); i = reach + 1; }
          else i = reach;
        } else { held = 0; if (GATE.has(w.tag) && w.tag !== 'finish' && reach >= i) g.bus.emit('mission', { kind: 'checkpoint', id: r.def.id }); i = reach + 1; }
      } else held = 0;
      if (i >= W.length) return !chase; // a chase only ends by catching him (his escape fails it elsewhere)
      const gi = nextGate();
      if (gi !== mkAt) {
        if (mk >= 0) r.markers.remove(mk);
        const w = W[gi];
        mk = r.markers.add(w.x, w.z, { color, height: w.tag === 'finish' ? 14 : 7, radius: Math.max(0.9, w.r * 0.7), y: w.y });
        mkAt = gi;
      }
      return false;
    },
    end(r) { if (mk >= 0) r.markers.remove(mk); mk = -1; mkAt = -1; },
    target: () => (i < W.length ? W[i] : null),
    meter: () => ({ v: Math.min(1, i / W.length), label: chase ? 'ROOFTOPS' : 'ROUTE' }),
  };
}

/** street → mark at the escape foot (on foot, camera up the first flight) */
function toFoot(g: Game, p: RoofPlan) {
  dismount(g);
  const s = p.wps[0], f = p.wps[1];
  g.player.teleport(new THREE.Vector3(s.x, s.y + 0.1, s.z));
  g.camYaw = Math.atan2(-(f.x - s.x), -(f.z - s.z));
}
const course = (foot: { x: number; z: number }, drops = false) => (g: Game) => {
  const p = planFor(g, foot, drops);
  if (!p) return null;
  const skip: number[] = [];
  // landing hops between switchback lanes (1.2 m sideways on the grating) are shorter than the sweep box
  p.wps.forEach((w, i) => { if (i && w.tag === 'esc' && p.wps[i - 1].tag === 'esc' && Math.abs(w.y - p.wps[i - 1].y) < 0.1) skip.push(i); });
  return { kind: 'air' as const, pts: p.wps.map((w) => ({ x: w.x, y: w.y + 1.3, z: w.z })), half: 0.3, hy: 0.45, skip };
};

// ---------------------------------------------------------------- roof-runner (VEX)
const RUN_FOOT = { x: -196.4, z: 49.0 };
function roofRunner(): MissionDef {
  return {
    id: 'roof-runner', title: 'Roof Runner', tag: 'ROOFTOPS', kind: 'trial', contact: 'vex', giver: RUN_FOOT, requires: ['test-drive'],
    blurb: 'Up the fire escape, across four roofs on planks and stairs, finish on the last one. Vex is timing.', reward: { cash: 1800, respect: 90 },
    medals: { gold: 34, silver: 42, bronze: 58, unit: 's', lower: true },
    intro: ['The Strip kids say nobody does the Calder roofs under forty. Prove them wrong.', 'Fire escape, planks, stairs, beacon. Fall off and I never saw you.'],
    travel: () => RUN_FOOT,
    course: course(RUN_FOOT),
    build(r) {
      const p = planFor(r.game, RUN_FOOT);
      if (!p) return closed('The fire escape is chained shut');
      return [
        O.call((r) => toFoot(r.game, p)),
        trail(p, VEX),
        O.call((r) => { r.vars.score = r.t; r.say(r.t < 40 ? 'Under forty. The Strip owes me twenty bucks each.' : 'Done. Now do it faster.'); }),
      ];
    },
  };
}

// ---------------------------------------------------------------- cat-burglar (LUX)
const CAT_FOOT = { x: -39.8, z: 193.7 };
let burglar: CharacterModel | null = null;
function burglarModel(): CharacterModel {
  if (!burglar) {
    const ph = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.1, 4, 8).translate(0, 0.85, 0), new THREE.MeshStandardMaterial({ color: 0x1a1a22 }));
    burglar = new CharacterModel(MODELS.xbot ?? Object.values(MODELS)[0], ph);
    burglar.setTint(0x22242c);
  }
  return burglar;
}
/** the burglar: waits on roof 1, bolts when you top the escape (or get close), runs the rest of the line */
function runner(p: RoofPlan, st: ChaseState): Objective {
  const W = p.wps, m = burglarModel(), o = m.object;
  let k = 0, u = 0, go = false, panic = 0, mk = -1;
  const pos = st.pos;
  /** first waypoint about `ahead` metres past the roof entry */
  const startAt = (ahead: number) => { let d = 0; for (let j = p.entry + 1; j < W.length - 2; j++) { d += Math.hypot(W[j].x - W[j - 1].x, W[j].z - W[j - 1].z); if (d >= ahead) return j; } return p.entry + 1; };
  // he jogs (a sprinting player gains ~3.5 m/s on him) and is timid on planks and stairs; a scare buys him a burst
  const speed = (a: RoofWp, b: RoofWp) => (a.tag === 'plank' || b.tag === 'plank' ? 2.4 : b.tag === 'edge' ? 3.0 : panic > 0 ? 5.8 : 4.8);
  return {
    text: '', bg: true,
    start(r) {
      k = startAt(10); u = 0; go = false; panic = 0; st.done = false;
      pos.set(W[k].x, W[k].y, W[k].z);
      o.position.copy(pos); o.rotation.set(0, Math.atan2(W[k + 1].x - W[k].x, W[k + 1].z - W[k].z), 0);
      o.visible = true; r.game.gfx.scene.add(o); m.play('idle', 0);
      mk = r.markers.add(pos.x, pos.z, { color: LUX, height: 3.2, radius: 0.6, y: pos.y + 2.1, follow: () => ({ x: pos.x, y: pos.y + 2.1, z: pos.z }) });
    },
    update(r, dt) {
      const pp = r.game.player.position, d = Math.hypot(pp.x - pos.x, pp.z - pos.z), dy = Math.abs(pp.y - pos.y);
      if (d < 2.0 && dy < 1.6) {
        st.done = true; m.locomote(0); m.update(dt);
        r.toast('GOTCHA', 'The earrings are back in the velvet box');
        return true;
      }
      if (!go && (pp.y > W[p.entry].y - 1.2 && Math.hypot(pp.x - W[p.entry].x, pp.z - W[p.entry].z) < 4 || (d < 9 && dy < 2))) { go = true; r.toast('', 'He\'s running!'); }
      let v = 0;
      if (go) {
        if (d < 5 && panic <= 0 && !st.done) panic = 1.5; else panic = Math.max(-4, panic - dt); // a burst, then 4 s before the next one
        let step = 0;
        if (k < W.length - 1) {
          const a = W[k], b = W[k + 1], L = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 1e-3;
          v = speed(a, b); step = v * dt; u += step / L;
          if (u >= 1) { k++; u = 0; }
          const a2 = W[k], b2 = W[Math.min(W.length - 1, k + 1)];
          pos.set(a2.x + (b2.x - a2.x) * u, a2.y + (b2.y - a2.y) * u, a2.z + (b2.z - a2.z) * u);
          if (b2 !== a2) o.rotation.y = Math.atan2(b2.x - a2.x, b2.z - a2.z);
        }
        if (k >= W.length - 1) return 'He slipped down a drainpipe with the earrings';
      }
      o.position.copy(pos);
      m.locomote(v); m.update(dt);
      return false;
    },
    end(r) { r.game.gfx.scene.remove(o); r.markers.remove(mk); mk = -1; },
  };
}
function catBurglar(): MissionDef {
  return {
    id: 'cat-burglar', title: 'Cat Burglar', tag: 'ROOFTOPS', kind: 'trial', contact: 'lux', giver: CAT_FOOT, requires: ['test-drive'],
    blurb: 'A cat burglar lifted Madame Lux\'s earrings and is waiting out the police on a roof. Climb, chase, catch.', reward: { cash: 2400, respect: 100 },
    medals: { gold: 22, silver: 28, bronze: 38, unit: 's', lower: true },
    intro: ['Someone climbed into my dressing room and left with my grandmother\'s earrings, darling.', 'He\'s on the roofs above Pell Street, waiting for the sirens to pass. Be quicker than the sirens.'],
    travel: () => CAT_FOOT,
    course: course(CAT_FOOT),
    build(r) {
      const p = planFor(r.game, CAT_FOOT);
      if (!p) return closed('The fire escape is chained shut');
      const st: ChaseState = { pos: new THREE.Vector3(), done: false };
      return [
        O.call((r) => toFoot(r.game, p)),
        O.all([trail(p, LUX, { st, label: 'Catch the cat burglar' }), runner(p, st)]),
        O.call((r) => { r.vars.score = r.t; r.say('Darling, you\'re a marvel. Keep the box.', 'lux'); }),
      ];
    },
  };
}

// ---------------------------------------------------------------- house-calls (DOC)
const DOC_FOOT = { x: -190.4, z: -67.8 };
function houseCalls(): MissionDef {
  return {
    id: 'house-calls', title: 'House Calls', tag: 'ROOFTOPS', kind: 'trial', contact: 'doc', giver: DOC_FOOT, requires: ['test-drive'],
    blurb: 'Four patients who don\'t use the front door. A parcel at the stair door of every roof, against the clock.', reward: { cash: 2000, respect: 90 },
    medals: { gold: 40, silver: 50, bronze: 68, unit: 's', lower: true },
    intro: ['Four regulars, four roofs, four parcels. They leave the stair doors unlocked for me.', 'Stand still at each door a second so they can grab it. Don\'t drop anything off the edge — including you.'],
    travel: () => DOC_FOOT,
    course: course(DOC_FOOT, true),
    build(r) {
      const p = planFor(r.game, DOC_FOOT, true);
      if (!p) return closed('The fire escape is chained shut');
      return [
        O.call((r) => toFoot(r.game, p)),
        trail(p, DOC),
        O.call((r) => { r.vars.score = r.t; r.say(`All four in ${clock(r.t)}. You'd make a decent nurse.`, 'doc'); }),
      ];
    },
  };
}

export const ROOF_TRIALS: MissionDef[] = [roofRunner(), catBurglar(), houseCalls()];
