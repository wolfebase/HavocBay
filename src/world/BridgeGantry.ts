import * as THREE from 'three';
import { BRIDGE as B } from './IslandLayout';
import { instanced, mat4, canvasTex, hook, baseHook } from './Materials';
import type { RuralCtx } from './RuralWorld';

/**
 * Overhead direction-sign gantries on Fortuna Bridge: galvanised box-truss spanning the deck (legs bolted to the girder
 * fascias, outside the parapets, so nothing stands on the road), with reflective green signs over the lanes they serve.
 * Exactly two, one over each tower (B.towerN / B.towerS) - the single gantry owner. Hangers skip within 8 m of a
 * tower and the main cables run high above the truss, so no cable or hanger crosses a gantry. No spare banners,
 * no approach gantries: the only name sign is BridgePbr's FORTUNA BRIDGE panel at the south anchor, and no toll
 * dressing is built here (the south toll plaza lives in BridgeTollBandit, shown only while a toll run is live).
 * Traffic keeps right: island-bound (+z) runs on x < B.x, city-bound (-z) on x > B.x.
 */
const SIGNS: [string, string, string][] = [
  ['ISLA FORTUNA', 'Puerto  ·  Hotel  ·  Airstrip', '\u2191'],
  ['HAVOC BAY', 'Downtown  ·  Beach  ·  Docks', '\u2191'],
];

export function buildGantries(c: RuralCtx, deckY: (z: number) => number) {
  const steel: THREE.Matrix4[] = [], X = B.x, G = B.girder, span = (G + 0.55) * 2;
  const signs: { z: number; side: number; slot: number }[] = [{ z: B.towerN, side: -1, slot: 0 }, { z: B.towerS, side: 1, slot: 1 }];
  const quads: THREE.BufferGeometry[] = [];
  for (const g of signs) {
    const y = deckY(g.z);
    for (const s of [-1, 1]) {
      steel.push(mat4(X + s * (G + 0.55), y - 2.0, g.z, 0, 0.45, 11.9, 0.45));         // legs (from the girder fascia)
      steel.push(mat4(X + s * (G + 0.3), y - 1.6, g.z, 0, 0.6, 0.5, 1.2));             // fascia brackets
    }
    for (const yy of [6.2, 9.7]) steel.push(mat4(X, y + yy, g.z - 0.35, 0, span, 0.22, 0.22), mat4(X, y + yy, g.z + 0.35, 0, span, 0.22, 0.22));
    for (let t = -span / 2; t <= span / 2 + 0.01; t += span / 10) steel.push(mat4(X + t, y + 6.2, g.z, 0, 0.12, 3.5, 0.8)); // web
    // sign panel (both faces: the sign side + a grey back) over the served carriageway
    const cx = X + g.side * 4.9, face = g.side < 0 ? 0 : Math.PI;                       // island-bound reads from -z, city-bound from +z
    const p = new THREE.PlaneGeometry(9, 3.1), uv = p.getAttribute('uv') as THREE.BufferAttribute;
    for (let v = 0; v < uv.count; v++) uv.setXY(v, uv.getX(v), (uv.getY(v) + (1 - g.slot)) * 0.5);
    p.applyMatrix4(new THREE.Matrix4().makeRotationY(face + Math.PI).setPosition(cx, y + 8.0, g.z + (g.side < 0 ? -0.5 : 0.5)));
    quads.push(p);
    steel.push(mat4(cx, y + 6.4, g.z + (g.side < 0 ? -0.42 : 0.42), 0, 9.1, 3.2, 0.1));    // panel backing
  }
  c.group.add(instanced(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: 0x9aa2a8, metalness: 0.7, roughness: 0.45 }), steel, undefined, 'cast', 'bridge-gantries'));
  const tex = canvasTex(1024, 704, (g) => {
    SIGNS.forEach(([a, b, arrow], i) => {
      const oy = i * 352;
      g.fillStyle = '#0d5a34'; g.fillRect(0, oy, 1024, 352);
      g.strokeStyle = '#f2f2ea'; g.lineWidth = 10; g.strokeRect(14, oy + 14, 996, 324);
      g.fillStyle = '#f2f2ea'; g.textAlign = 'left'; g.textBaseline = 'middle';
      g.font = 'bold 118px "Arial Narrow", Arial, sans-serif'; g.fillText(a, 60, oy + 128, 760);
      g.font = '60px "Arial Narrow", Arial, sans-serif'; g.fillText(b, 64, oy + 252, 780);
      g.font = 'bold 200px Arial, sans-serif'; g.textAlign = 'center'; g.fillText(arrow, 905, oy + 180);
    });
  });
  const geo = mergePlanes(quads);
  const mat = hook(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 }), 'bridge-gantry-sign-v1', baseHook, (s) => {
    // retro-reflective sheeting: picks up headlights / ambient at night
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.22 * uNight;');
  });
  const m = new THREE.Mesh(geo, mat);
  m.name = 'bridge-gantry-signs'; m.matrixAutoUpdate = false;
  c.group.add(m);
}

function mergePlanes(gs: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  for (const g of gs) {
    const b = pos.length / 3;
    pos.push(...(g.getAttribute('position').array as Float32Array)); nor.push(...(g.getAttribute('normal').array as Float32Array));
    uv.push(...(g.getAttribute('uv').array as Float32Array)); for (const i of g.getIndex()!.array) idx.push(b + i);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); out.setIndex(idx); out.computeBoundingSphere();
  return out;
}
