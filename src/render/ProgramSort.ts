import * as THREE from 'three';
import { instIdle } from './InstIdle';
import { installVariants, singlePass, variantOf } from './MatVariants';

/**
 * Opaque render-list order: groupOrder, renderOrder, then SHADER PROGRAM, then material, then front-to-back. three's
 * stock order is material.id then z, which interleaves programs (every MeshStandardMaterial instance with the same
 * defines shares one program, but material ids are allocation order) - each program switch re-binds the program and
 * re-checks / re-uploads its light + camera uniforms. Within one material the front-to-back order is unchanged, so
 * early-z behaves as before.
 */
export const programSort = {
  enabled: true,
  /** the draw list a scene used last (three keeps one per nesting depth: after a render that threw, depth 0 is never used again) */
  lists: new WeakMap<object, { opaque: Item[]; transmissive: Item[]; transparent: Item[] }>(), depth: 0,
};
(globalThis as any).__programSort = programSort; // tools/qa: the rig does not draw in its fast mode and fills in the list itself

interface Item { object: THREE.Object3D; groupOrder: number; renderOrder: number; material: THREE.Material; materialVariant?: number; z: number; id: number; hbProg?: number }

function byProgram(a: Item, b: Item): number {
  if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
  if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
  if (a.hbProg !== b.hbProg) return a.hbProg! - b.hbProg!;
  if (a.material.id !== b.material.id) return a.material.id - b.material.id;
  if (a.materialVariant !== b.materialVariant) return (a.materialVariant ?? 0) - (b.materialVariant ?? 0);
  if (a.z !== b.z) return a.z - b.z;
  return a.id - b.id;
}

export function installProgramSort(renderer: THREE.WebGLRenderer) {
  const R = renderer as any;
  installVariants(renderer);
  const props = R.properties as { get(o: object): { currentProgram?: { id: number } } };
  const lists = R.renderLists;
  const lg = lists.get;
  const done = new WeakSet<object>();
  const tag = (arr: Item[]) => { for (let i = 0; i < arr.length; i++) { const it = arr[i]; it.hbProg = props.get(variantOf(it.material, it.object)).currentProgram?.id ?? 1e6; } };
  lists.get = function (...a: unknown[]) {
    const l = lg.apply(this, a);
    if (!done.has(l)) {
      done.add(l);
      const so = l.sort, outer = a[1] === 0;
      l.sort = function (opaqueSort: unknown, transparentSort: unknown) {
        if (a[0]) { programSort.lists.set(a[0] as object, l); if ((a[0] as THREE.Scene).children?.length > 50) programSort.depth = a[1] as number; }
        if (outer) instIdle.drop?.(l, a[0]);
        singlePass(l.transparent);
        if (programSort.enabled && !opaqueSort) {
          tag(l.opaque); tag(l.transmissive);
          return so.call(this, byProgram, transparentSort);
        }
        return so.call(this, opaqueSort, transparentSort);
      };
    }
    return l;
  };
}
