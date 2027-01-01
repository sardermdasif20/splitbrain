// Random, rude, and seeded. Always leaves gaps in which the cluster can recover,
// because a cluster that is permanently down never gets a chance to lie.
export class Monkey {
  constructor(rng) {
    this.rng = rng;
    this.nextAt = 0;
  }

  tick(now, arena) {
    if (now < this.nextAt) return;
    this.nextAt = now + this.rng.between(500, 2500);
    const { rng } = this;
    const dead = arena.ids.filter((id) => !arena.nodeStatus(id).alive);
    const roll = rng.next();
    if (dead.length && roll < 0.35) return arena.act('revive', rng.pick(dead));
    if (roll < 0.45) return arena.act('killLeader');
    if (roll < 0.55) return arena.act('toggle', rng.pick(arena.ids));
    if (roll < 0.63) return arena.act('isolateLeader');
    if (roll < 0.71) return arena.act('splitBrain');
    if (roll < 0.8) {
      const a = rng.pick(arena.ids);
      return arena.act('cut', [[a, rng.pick(arena.ids.filter((x) => x !== a))]]);
    }
    if (roll < 0.86) return arena.act('loss', rng.between(0, 0.3));
    if (roll < 0.88) return arena.act('killAll');
    arena.act('heal');
  }
}
