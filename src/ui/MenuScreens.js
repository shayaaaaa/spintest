import { hasSavedGame } from '../game/GameState.js';

const show = (id, on) => document.getElementById(id).classList.toggle('hidden', !on);

export class MenuScreens {
  constructor({ racesById, portraitOf, onStart, onResume, onSave, onQuit, onPause, onUnpause }) {
    this.raceId = 'cogforge';
    const click = (id, fn) => { document.getElementById(id).onclick = fn; };
    click('startBtn', () => onStart(this.raceId));
    click('resumeBtn', onResume);
    click('creditsBtn', () => { show('mainMenu', false); show('creditsScreen', true); });
    click('creditsBackBtn', () => { show('creditsScreen', false); show('mainMenu', true); });
    click('pauseBtn', () => { if (onPause()) show('pauseMenu', true); });
    click('resumeFromPauseBtn', () => { show('pauseMenu', false); onUnpause(); });
    click('saveBtn', (e) => { const b = e.currentTarget; b.textContent = onSave() ? 'Game Saved' : 'Could Not Save'; setTimeout(() => { b.textContent = 'Save Game'; }, 1500); });
    click('quitBtn', () => { show('pauseMenu', false); onQuit(); });
    click('playAgainBtn', () => { show('gameOverScreen', false); onQuit(); });
    this._raceCards(racesById, portraitOf);
  }

  _raceCards(racesById, portraitOf) {
    const grid = document.getElementById('raceGrid');
    grid.replaceChildren(...Object.values(racesById).map((race) => {
      const card = document.createElement('button');
      card.className = `race-card${race.id === this.raceId ? ' selected' : ''}`;
      card.innerHTML = '<img alt=""><h4></h4><p></p>';
      card.children[0].src = portraitOf(race);
      card.children[1].textContent = race.name;
      card.children[2].textContent = race.desc;
      card.onclick = () => { this.raceId = race.id; for (const c of grid.children) c.classList.toggle('selected', c === card); };
      return card;
    }));
  }

  mainMenu(on) { show('mainMenu', on); if (on) show('resumeBtn', hasSavedGame()); }
  gameOver(title, text) {
    show('pauseMenu', false);
    document.getElementById('gameOverTitle').textContent = title;
    document.getElementById('gameOverText').textContent = text;
    show('gameOverScreen', true);
  }
}
