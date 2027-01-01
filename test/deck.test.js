// The presentation runs on a live cluster, so make sure every slide really
// shows what its words say, on many seeds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '../src/core/world.js';

globalThis.matchMedia ??= () => ({ matches: false });
const { SLIDES } = await import('../web/deck.js');

test('every slide leaves the cluster in the state it talks about', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const world = new World({ seed });
    world.run(4000);
    for (const s of SLIDES) {
      world.act('heal');
      world.run(world.now + 600);
      for (const [, name, arg] of s.acts ?? []) world.act(name, arg);
      if (s.live) assert.equal(typeof s.live(world.view()), 'string');
      world.run(world.now + 4000);
      const line = s.live?.(world.view()) ?? '';
      const where = `seed ${seed}, "${s.title}": ${line}`;
      if (s.acts?.[0][1] === 'killLeader') assert.match(line, /died.*took over/, where);
      if (s.acts?.[0][1] === 'splitBrain') assert.match(line, /Only the side led by/, where);
      assert.equal(world.view().violations, 0, where);
    }
  }
});
