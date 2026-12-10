// Asks before loading a local model that is likely too big for the phone (or that crashed the app before).
import { loadRisk, allowLoadAfterCrash } from '../models/registry.js';
import { confirmDialog } from './kit.js';

export async function confirmBigModel(ref) {
  const r = await loadRisk(ref).catch(() => null);
  if (!r || (!r.tooBig && !r.crashed)) return true;
  const need = r.needGB.toFixed(1), usable = Math.round(r.usableGB);
  const again = r.crashes > 1 ? `It has closed the app ${r.crashes} times, so trying again will very likely close it again. ` : '';
  const ok = await confirmDialog({
    title: r.crashed ? (r.crashes > 1 ? `${r.name} closed the app ${r.crashes} times` : `${r.name} closed the app last time`) : `${r.name} may be too big for this phone`,
    message: r.crashReserving
      ? `Last time iOS closed the app ${r.crashWhere}. That's more memory than iOS lets a web app use on this phone, so it will almost certainly close the app again. A smaller file (a 4B model such as Qwen3.5 4B, or a 3-bit file) will work. Try anyway?`
      : r.crashed
      ? `Loading it made iOS close the app${r.crashWhere ? ' ' + r.crashWhere : ''}, most likely for using too much memory (it needs about ${need} GB; a web app gets about ${usable} GB). ${again}A smaller version of this model (a 4B model, or a 3-bit file) will work much better. Try anyway?`
      : `It needs about ${need} GB of memory, and iOS lets a web app use about ${usable} GB. Loading can take several minutes and may fail or make the app restart. A smaller version (a 4B model, or a 3-bit file of this one) runs faster and more reliably. Load anyway?`,
    ok: 'Load anyway', cancel: 'Cancel',
  });
  if (ok && r.crashed) allowLoadAfterCrash(ref);
  return ok;
}
