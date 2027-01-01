// A lesson that cannot be finished is worse than no lesson. This plays the
// whole masterclass on many different seeds, using the same "Show me" help the
// page offers, and answers every question.
import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from '../src/core/world.js';
import { LESSONS, Lesson } from '../web/course.js';

const LIMIT = 60000; // virtual ms allowed for one step

for (const lesson of LESSONS) {
  test(`masterclass: "${lesson.title}" can be finished`, async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const world = new World({ seed });
      world.run(4000);
      const run = new Lesson(lesson, {
        act: (name, arg) => world.act(name, arg),
        ask: (op) => new Promise((done) => world.you.queue.push({ op, done })),
      });
      for (run.go(0, world.view()); !run.finished; run.go(run.index + 1, world.view())) {
        const where = `seed ${seed}, step ${run.index + 1}`;
        if (run.kind === 'quiz') {
          assert.equal(run.step.options.length, 3, where);
          run.pick(run.step.answer);
        }
        run.assisting = true;
        const start = world.now;
        while (!run.complete) {
          assert.ok(world.now - start < LIMIT, `${where} is stuck: ${run.step.task}`);
          world.run(world.now + 50);
          run.tick(world.view());
          await null; // let answers arrive
        }
        for (const ids of [run.step.focus, run.step.target]) {
          if (typeof ids === 'function') assert.ok(Array.isArray(ids(world.view(), run.m)), where);
        }
      }
      if (lesson.exam) assert.equal(run.right, lesson.steps.length);
    }
  });
}
