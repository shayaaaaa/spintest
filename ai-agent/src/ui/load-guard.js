// Asks before loading a local model that is likely too big for the phone (or that crashed the app last time).
import { loadRisk } from '../models/registry.js';
import { confirmDialog } from './kit.js';

export async function confirmBigModel(ref) {
  const r = await loadRisk(ref).catch(() => null);
  if (!r || (!r.tooBig && !r.crashed)) return true;
  const need = r.needGB.toFixed(1), usable = Math.round(r.usableGB);
  return confirmDialog({
    title: r.crashed ? `${r.name} closed the app last time` : `${r.name} may be too big for this phone`,
    message: r.crashed
      ? `Loading it last time made iOS close the app, most likely for using too much memory (it needs about ${need} GB; a web app gets about ${usable} GB). A smaller version of this model (a 4B model, or a 3-bit file) will work much better. Try anyway?`
      : `It needs about ${need} GB of memory, and iOS lets a web app use about ${usable} GB. Loading can take several minutes and may fail or make the app restart. A smaller version (a 4B model, or a 3-bit file of this one) runs faster and more reliably. Load anyway?`,
    ok: 'Load anyway', cancel: 'Cancel',
  });
}
