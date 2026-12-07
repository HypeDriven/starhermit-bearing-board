const scores = globalThis.game;

globalThis.game = {
  tickRateHz: 1,
  persistent: true,
  queues: [{ key: 'duel', teams: 2, teamSize: 1 }],

  createSession(ctx) {
    const humans = ctx.players.filter((person) => !person.ai);
    if (!ctx.room && !ctx.matchmaking && humans.length < 2) return scores.createSession(ctx);
    if (!ctx.room && humans.length !== 2) return { ok: false, error: 'Two players required' };
    return Online.startOnlineTable(ctx);
  },

  onPlayerMessage(ctx) {
    return ctx.sessionState?.mode === 'bearing' ? Online.onlineCommand(ctx) : scores.onPlayerMessage(ctx);
  },

  onTick(ctx) {
    return ctx.sessionState?.mode === 'bearing' ? Online.onlineTick(ctx) : scores.onTick(ctx);
  },
};
