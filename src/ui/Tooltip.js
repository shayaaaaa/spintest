// The description box: above the command card for orders, by the finger for
// things on the battlefield.
export class Tooltip {
  constructor(icons) { this.el = document.getElementById('tooltipCard'); this.icons = icons; }

  place(right, bottom) { this.anchor = { right, bottom }; }

  command({ name, desc, cost, food, locked }) {
    const price = [['materials', 'gold'], ['lumber', 'lumber']].filter(([k]) => cost?.[k]).map(([k, icon]) => `<span><img alt="" src="${this.icons.get(icon).url}">${cost[k]}</span>`);
    if (food) price.push(`<span><img alt="" src="${this.icons.get('food').url}">${food}</span>`);
    this._show(`<h4></h4>${price.length ? `<div class="price">${price.join('')}</div>` : ''}<p></p>${locked ? '<p class="warn"></p>' : ''}`, [name, desc, locked]);
    Object.assign(this.el.style, { left: 'auto', top: 'auto', right: `${this.anchor.right}px`, bottom: `${this.anchor.bottom}px` });
  }

  entity(e, at) {
    const what = e.kind === 'resourceNode' ? (e.resourceType === 'lumber' ? 'Tree' : 'Gold Mine') : e.name;
    const how = e.kind === 'resourceNode' ? `${Math.ceil(e.amount)} ${e.resourceType === 'lumber' ? 'lumber' : 'gold'} left` : `${Math.ceil(e.hp)} / ${e.maxHp} hit points`;
    this._show('<h4></h4><p></p>', [what, how]);
    const w = this.el.offsetWidth;
    Object.assign(this.el.style, { right: 'auto', bottom: 'auto', left: `${Math.min(Math.max(6, at.x - w / 2), innerWidth - w - 6)}px`, top: `${Math.max(40, at.y - 96)}px` });
  }

  _show(html, texts) {
    this.el.innerHTML = html;
    const slots = [...this.el.querySelectorAll('h4, p')];
    slots.forEach((s, i) => { s.textContent = texts[i] || ''; if (!texts[i]) s.remove(); });
    this.el.classList.add('visible');
  }
  hide() { this.el.classList.remove('visible'); }
}
