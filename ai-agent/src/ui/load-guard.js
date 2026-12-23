// Asks before loading a local model that is likely too big for the phone (or that crashed the app before).
import { loadRisk, allowLoadAfterCrash } from '../models/registry.js';
import { confirmDialog } from './kit.js';

export async function confirmBigModel(ref) {
  const r = await loadRisk(ref).catch(() => null);
  if (!r || (!r.tooBig && !r.crashed)) return true;
  const need = r.needGB.toFixed(1), usable = r.usableGB.toFixed(1) + ' GB' + (r.measured ? ' (measured)' : '');
  const measure = r.measured ? '' : 'The memory test in Studio → Memory can measure what this phone really allows. ';
  const again = r.crashes > 1 ? `It has closed the app ${r.crashes} times, so trying again will very likely close it again. ` : '';
  const smaller = (how) => r.suggest ? `A smaller model such as ${r.suggest} ${how}. ` : '';
  const ctx = r.fitsAt ? `With a ${Math.round(r.fitsAt.context / 1024)}K context (its Context button in Studio → Models) it needs about ${r.fitsAt.needGB.toFixed(1)} GB, which fits. ` : '';
  const ok = await confirmDialog({
    title: r.crashed ? (r.crashes > 1 ? `${r.name} closed the app ${r.crashes} times` : `${r.name} closed the app last time`) : `${r.name} may be too big for this phone`,
    message: r.crashReserving
      ? `Last time iOS closed the app ${r.crashWhere}. That's more memory than iOS lets a web app use on this phone, so it will almost certainly close the app again. ${smaller('will work')}Try anyway?`
      : r.crashed
      ? `Loading it made iOS close the app${r.crashWhere ? ' ' + r.crashWhere : ''}, most likely for using too much memory (it needs about ${need} GB; this phone lets a web app use about ${usable}). ${again}${smaller('will work much better')}${measure}Try anyway?`
      : `It needs about ${need} GB of memory, and this phone lets a web app use about ${usable}, so loading it will most likely fail or make the app restart. ${ctx}${smaller('runs reliably')}${measure}Load anyway?`,
    ok: 'Load anyway', cancel: 'Cancel',
  });
  if (ok && r.crashed) allowLoadAfterCrash(ref);
  return ok;
}
