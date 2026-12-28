// Small pictures and text helpers shared by the menus, Horde mode and PvP.
import { ZOMBIES } from './data.js';

export const num = n => n.toLocaleString('en-US');
export const BRAIN = '<svg viewBox="0 0 24 24"><path d="M10.5 4.5a3 3 0 0 0-4.6 1.6A3.2 3.2 0 0 0 3.5 10a3.3 3.3 0 0 0 .6 4.5 3.2 3.2 0 0 0 3 4 3 3 0 0 0 3.4 1.2V4.5zm3 0a3 3 0 0 1 4.6 1.6A3.2 3.2 0 0 1 20.5 10a3.3 3.3 0 0 1-.6 4.5 3.2 3.2 0 0 1-3 4 3 3 0 0 1-3.4 1.2V4.5z" fill="#f29bb0" stroke="#8a3a52" stroke-width="1.4"/></svg>';
// Little zombie portraits for the Horde cards and the Lab.
const ZLOOK = { walker: ['#8fb36a', '#7a4b3a', '#ffe14a'], runner: ['#8fb36a', '#a33a32', '#ff5a3a'], soldier: ['#8fb36a', '#5d6b3e', '#ffe14a'],
  bloater: ['#a9b860', '#7a7a50', '#d8ff3a'], brute: ['#7d9a5e', '#8a8a7a', '#ffe14a'], boss: ['#9a8a72', '#5a4a44', '#ff2a1a'] };
export function zicon(key) {
  const [skin, shirt, eye] = ZLOOK[key];
  const bw = key === 'brute' || key === 'boss' || key === 'bloater' ? 28 : key === 'runner' ? 14 : 19;
  let s = `<svg class="z" viewBox="0 0 40 40"><rect x="${20 - bw / 2}" y="24" width="${bw}" height="15" rx="2" fill="${shirt}"/>`;
  if (key === 'boss') s += '<rect x="14" y="26" width="12" height="13" fill="#cfc6b0"/><path d="M5 26l3-6 3 6zM29 26l3-6 3 6z" fill="#e6dcc0"/>';
  if (key === 'bloater') s += '<circle cx="13" cy="31" r="2.2" fill="#d8ff3a"/><circle cx="25" cy="29" r="1.8" fill="#d8ff3a"/><circle cx="21" cy="35" r="1.5" fill="#d8ff3a"/>';
  s += `<rect x="10" y="5" width="20" height="19" rx="2" fill="${skin}"/><rect x="13" y="12" width="5" height="3" fill="${eye}"/><rect x="22" y="12" width="5" height="3" fill="${eye}"/><rect x="15" y="18" width="10" height="2" fill="#3a1414"/>`;
  if (key === 'soldier') s += '<rect x="9" y="3" width="22" height="7" rx="2" fill="#4e5a39"/>';
  return s + '</svg>';
}
export const UNIT_NAME = key => key === 'boss' ? 'Butcher' : ZOMBIES[key].name;
export const AICON = {
  fog: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 10h11M7 14h13M3 18h12M9 6h8"/></svg>',
  roar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>',
  decoy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="9" r="4"/><path d="M3 20c0-4 3-6 6-6s6 2 6 6"/><path d="M16 5.5a4 4 0 0 1 0 7M18 14.5c2 .8 3 2.6 3 5.5" stroke-dasharray="2 2.5"/></svg>',
  burrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 16h18M6 20h12"/><path d="M12 3v9M8 8l4 4 4-4"/></svg>',
};
