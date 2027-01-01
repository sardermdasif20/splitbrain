// Throws random chaos at simulated clusters, one seed at a time.
//   npm run fuzz                                  500 seeds, correct code
//   npm run fuzz -- --seeds 5000
//   npm run fuzz -- --sabotage weak_quorum        does the checker notice?
//   npm run fuzz -- --seed 42                     replay one seed, with its story
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { SABOTAGE } from '../src/core/arena.js';
import { World } from '../src/core/world.js';
import { makeRng } from '../src/core/rng.js';

export function runSeed(seed, { sabotage = null, chaosMs = 20000 } = {}) {
  const r = makeRng(seed ^ 0x5eed);
  const w = new World({
    seed,
    size: r.pick([3, 5, 5, 7]),
    snapshotEvery: r.pick([15, 60, 400]),
    duplicate: r.pick([0, 0.02, 0.15]),
    sabotage: sabotage ? { [sabotage]: true } : {},
  });
  w.net.delay = r.between(5, 90);
  w.run(1500);
  w.monkeyOn = true;
  while (w.now < 1500 + chaosMs && !w.auditor.violations.length) w.run(w.now + 500);
  w.monkeyOn = false;

  const problems = w.auditor.violations.map((v) => v.text);
  if (!sabotage) {
    // Once the network behaves again, the cluster must recover and agree.
    w.act('heal');
    w.run(w.now + 6000);
    const before = w.auditor.done;
    w.run(w.now + 4000);
    if (w.auditor.done - before < 20) problems.push('The cluster did not recover after everything was repaired.');
    for (const c of w.clients) c.nextOp = null;
    w.run(w.now + 6000);
    const states = new Set(w.ids.map((id) => JSON.stringify(w.nodes[id].kv.snapshot())));
    if (states.size !== 1) problems.push('Nodes ended with different data.');
    problems.push(...w.auditor.violations.slice(problems.length).map((v) => v.text));
  }
  return { seed, world: w, problems };
}

function work({ first, by, seeds, sabotage }) {
  const t = { ops: 0, virtual: 0, elections: 0, failed: [] };
  for (let seed = first; seed <= seeds; seed += by) {
    const { world, problems } = runSeed(seed, { sabotage });
    t.ops += world.auditor.done;
    t.virtual += world.now;
    t.elections += world.auditor.leaders.size;
    if (problems.length) t.failed.push({ seed, problem: problems[0] });
  }
  return t;
}

async function main() {
  const arg = (name) => {
    const i = process.argv.indexOf(`--${name}`);
    return i < 0 ? null : process.argv[i + 1];
  };
  const sabotage = arg('sabotage');
  if (sabotage && !(sabotage in SABOTAGE)) {
    console.error(`Unknown bug "${sabotage}". Choose from: ${Object.keys(SABOTAGE).join(', ')}`);
    process.exit(2);
  }
  if (arg('seed')) {
    const { world, problems } = runSeed(Number(arg('seed')), { sabotage });
    for (const e of world.feed) console.log(`${(e.at / 1000).toFixed(2).padStart(8)}s  ${e.text}`);
    console.log(problems.length ? `\n${problems.join('\n')}` : '\nNo broken promises.');
    process.exit(problems.length ? 1 : 0);
  }
  const seeds = Number(arg('seeds') ?? 500);
  const began = performance.now();
  // Leave two cores free so the machine stays usable.
  const workers = Math.max(1, Math.min(8, os.availableParallelism() - 2));
  const parts = await Promise.all(Array.from({ length: workers }, (_, k) => new Promise((resolve, reject) => {
    new Worker(new URL(import.meta.url), { workerData: { first: k + 1, by: workers, seeds, sabotage } })
      .on('message', resolve).on('error', reject);
  })));
  const sum = (k) => parts.reduce((n, p) => n + p[k], 0);
  const [ops, virtual, elections] = [sum('ops'), sum('virtual'), sum('elections')];
  const failed = parts.flatMap((p) => p.failed).sort((a, b) => a.seed - b.seed);
  for (const f of failed.slice(0, 5)) console.log(`seed ${f.seed}: ${f.problem}`);
  const secs = (performance.now() - began) / 1000;
  console.log(
    `\n${seeds} seeds, ${ops.toLocaleString('en')} operations checked, ${elections.toLocaleString('en')} elections, ` +
    `${(virtual / 3.6e6).toFixed(1)} simulated hours in ${secs.toFixed(1)} s`);
  console.log(failed.length ? `${failed.length} seeds broke a promise.` : 'No broken promises.');
  process.exit(!sabotage && failed.length ? 1 : 0);
}

if (!isMainThread && workerData?.by) parentPort.postMessage(work(workerData));
else if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
