// Entrypoint for the Dec 14 paper sprint. The vendored shim owns the
// replay wire; strategy.ts makes every trading decision. Paper only.

import { runBot } from './vendor/makefun-bot.ts';
import { SprintBot } from './strategy.ts';

const bot = new SprintBot();

await runBot({
  onBatch(state, batch) {
    return bot.onBatch(state, batch);
  },
});
