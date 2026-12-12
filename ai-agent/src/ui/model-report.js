// "Copy details" for a model: copies its load report (registry.loadReport: what the browser offers, how the load
// went, the engine's log, and why it stopped if it did) and saves it to the Hub, so it can be shared from there too.
import { html } from '../../vendor/preact.mjs';
import { Icon } from './icons.js';
import { toast } from './kit.js';
import { loadReport } from '../models/registry.js';
import * as vfs from '../core/vfs.js';

export async function copyLoadReport(ref) {
  const text = await loadReport(ref);
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch {}
  try { await vfs.write('/logs/model-load.txt', new TextEncoder().encode(text)); } catch {}
  toast(copied ? 'Details copied. Paste them into a message to the developer. Also saved in Hub → logs.' : 'Saved to Hub → logs → model-load.txt.', 'ok', 7000);
}

export const CopyDetails = ({ modelRef }) => modelRef ? html`<button class="btn sm" onClick=${() => copyLoadReport(modelRef)}><${Icon} name="copy" />Copy details</button>` : null;
