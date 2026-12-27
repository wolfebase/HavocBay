import * as THREE from 'three';
import { HAIR_SHELL } from './HairShellData';

/** The medium and far hair of a style as a closed shell (null: no shell for this layer). Everything hangs on the head bone. */
export function hairShell(layer: number, lod: number, slot: number, head: number): THREE.BufferGeometry | null {
  const d = HAIR_SHELL[layer]?.[lod]; if (!d) return null;
  const n = d[0], raw = atob(d[1]), bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const a = new Int16Array(bytes.buffer), pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n * 3; i++) { pos[i] = a[i] * 1e-5 + (i % 3 === 1 ? 1.6 : 0); nor[i] = a[n * 3 + i] / 32767; }
  for (let i = 0; i < n; i++) { si[i * 4] = head; sw[i * 4] = 1; }
  const g = new THREE.BufferGeometry(), set = (k: string, v: THREE.TypedArray, s: number) => g.setAttribute(k, new THREE.BufferAttribute(v, s));
  set('position', pos, 3); set('normal', nor, 3); set('uv', new Float32Array(n * 2), 2); set('skinWeight', sw, 4); set('skinIndex', si, 4);
  // a little darker low down, as the strands shade each other there
  const ao = new Float32Array(n); for (let i = 0; i < n; i++) ao[i] = 0.78 + 0.22 * THREE.MathUtils.smoothstep(pos[i * 3 + 1], 1.54, 1.7); set('aAO', ao, 1);
  set('aSlot', new Float32Array(n).fill(slot), 1); set('aLayer', new Float32Array(n).fill(layer), 1);
  g.setIndex(new THREE.BufferAttribute(Uint32Array.from(a.subarray(n * 6)), 1)); return g;
}
