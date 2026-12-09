import shellGames from '../games/shell/games.json' with { type: 'json' };
import festivalsAnswers from '../games/festivals/answers.json' with { type: 'json' };
import festivalsRules from '../games/festivals/rules.js';
import livehousesAnswers from '../games/livehouses/answers.json' with { type: 'json' };
import livehousesRules from '../games/livehouses/rules.js';
import universitiesAnswers from '../games/universities/answers.json' with { type: 'json' };
import universitiesRules from '../games/universities/rules.js';

const SOURCES = {
  universities: { rules: universitiesRules, answers: universitiesAnswers },
  livehouses: { rules: livehousesRules, answers: livehousesAnswers },
  festivals: { rules: festivalsRules, answers: festivalsAnswers },
};

/** The finished games, in the shell's order: [{ key, title, rules, answers }]. */
export const GAMES = Object.freeze(
  shellGames
    .filter((game) => game.ready)
    .map(({ key, title }) => {
      const source = SOURCES[key];
      if (!source) throw new Error(`no rules for the ready game ${key}`);
      return Object.freeze({ key, title, rules: source.rules, answers: source.answers });
    }),
);

export const GAME_KEYS = Object.freeze(GAMES.map((game) => game.key));

export function gameByKey(key) {
  return GAMES.find((game) => game.key === key) ?? null;
}
