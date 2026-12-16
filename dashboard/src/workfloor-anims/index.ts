/**
 * Workfloor station FX registry: 6 spawn animations (agent added) and 6 despawn
 * animations (agent removed), ported from sketches/workfloor/29 and 30.
 *
 * Each module owns its own TSX + CSS and expects the host to put the class
 * `wf-anim-<key>` on the `.station` button and render its default component
 * inside `.station > .stage` until `meta.durationMs` has elapsed.
 */
import type { ComponentType } from "react";
import type { WorkfloorCard } from "../workfloor-model";

import AddedBeam, {meta as addedBeamMeta} from "./added-beam";
import AddedCrt, {meta as addedCrtMeta} from "./added-crt";
import AddedPrint, {meta as addedPrintMeta} from "./added-print";
import AddedHex, {meta as addedHexMeta} from "./added-hex";
import AddedRain, {meta as addedRainMeta} from "./added-rain";
import AddedSwarm, {meta as addedSwarmMeta} from "./added-swarm";
import DeletedCrt, {meta as deletedCrtMeta} from "./deleted-crt";
import DeletedDissolve, {meta as deletedDissolveMeta} from "./deleted-dissolve";
import DeletedBeam, {meta as deletedBeamMeta} from "./deleted-beam";
import DeletedVhs, {meta as deletedVhsMeta} from "./deleted-vhs";
import DeletedPacket, {meta as deletedPacketMeta} from "./deleted-packet";
import DeletedPortal, {meta as deletedPortalMeta} from "./deleted-portal";

export type WorkfloorAnimKind = "added" | "deleted";

export type WorkfloorAnimMeta = {
  key: string;
  kind: WorkfloorAnimKind;
  durationMs: number;
  label: string;
};

export type WorkfloorAnimFx = ComponentType<{card: WorkfloorCard}>;

export type WorkfloorAnim = {
  meta: WorkfloorAnimMeta;
  Fx: WorkfloorAnimFx;
};

/** The 6 spawn animations (sketch 29 minus the pod doorway). */
export const WORKFLOOR_ADDED_ANIMS: readonly WorkfloorAnim[] = [
  {meta: addedBeamMeta, Fx: AddedBeam},
  {meta: addedCrtMeta, Fx: AddedCrt},
  {meta: addedPrintMeta, Fx: AddedPrint},
  {meta: addedHexMeta, Fx: AddedHex},
  {meta: addedRainMeta, Fx: AddedRain},
  {meta: addedSwarmMeta, Fx: AddedSwarm},
];

/** The 6 despawn animations (sketch 30 minus the pod exit). */
export const WORKFLOOR_DELETED_ANIMS: readonly WorkfloorAnim[] = [
  {meta: deletedCrtMeta, Fx: DeletedCrt},
  {meta: deletedDissolveMeta, Fx: DeletedDissolve},
  {meta: deletedBeamMeta, Fx: DeletedBeam},
  {meta: deletedVhsMeta, Fx: DeletedVhs},
  {meta: deletedPacketMeta, Fx: DeletedPacket},
  {meta: deletedPortalMeta, Fx: DeletedPortal},
];

const BY_KEY: Record<string, WorkfloorAnim> = {};
for (const anim of [...WORKFLOOR_ADDED_ANIMS, ...WORKFLOOR_DELETED_ANIMS]) {
  BY_KEY[anim.meta.key] = anim;
}

export function animByKey(key: string | null | undefined): WorkfloorAnim | null {
  return key ? BY_KEY[key] ?? null : null;
}

/** Stable FNV-1a hash so a given agent id always gets the same animation. */
export function workfloorAnimHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Pick one of the 6 animations for a kind from a stable seed (agent id). */
export function pickWorkfloorAnim(kind: WorkfloorAnimKind, seed: string): WorkfloorAnim {
  const list = kind === "added" ? WORKFLOOR_ADDED_ANIMS : WORKFLOOR_DELETED_ANIMS;
  return list[workfloorAnimHash(`${kind}:${seed}`) % list.length];
}

export function animClassName(meta: Pick<WorkfloorAnimMeta, "key">): string {
  return `wf-anim-${meta.key}`;
}
