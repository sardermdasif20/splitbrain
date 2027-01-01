# SplitBrain

A distributed database built from scratch, and a control room for trying to destroy it.

**[Try the live demo](https://sardermdasif20.github.io/splitbrain/)**. It runs the same consensus code in your browser, on a simulated network. Run it locally to use five real processes.

Five real processes keep one copy of the data using the Raft consensus algorithm. You kill them, cut the network between them, or let a chaos monkey loose. An independent checker watches every answer the clients receive and raises the alarm if the database ever lies.

![The control room: five worlds around a black hole, live packets, and the attack panel](docs/control-room.jpg)

The 3D scene is a readout, not decoration:

- **The sun is the leader.** It lights the other worlds, so an outage is literally dark.
- **A torn sky is a network partition.** Machines that cannot reach each other drift into separate realities.
- **The cubes around each world are its log.** Solid once committed, an outline before that.
- **The black hole is committed history.** Entries fall in once a majority has them, and never come back.

## Present it

Press **Present** for a slide deck that flies through the live scene. Nine slides explain the project in plain words. On two of them a real attack happens while you talk, and the caption reports what the cluster actually did.

![A slide: the network has just been torn in two](docs/present.jpg)

Use the arrow keys or Page Up and Page Down to move, `N` for speaker notes, `F` for full screen and `Esc` to leave. Camera flights, warp and the wireframe construction of each world are in [web/multiverse.js](web/multiverse.js). The turning words and pages are in [web/transitions.js](web/transitions.js).

## Masterclass

Press **Start the masterclass** for a hands-on course built into the page: six lessons and an exam, from leader elections to proving that a database lied. You do each step on a live practice cluster, the page checks it, and **Show me** does it for you if you get stuck.

![A lesson: the leader has been cut off and a second one elected](docs/masterclass.jpg)

Lessons are plain data in [web/course.js](web/course.js). [test/course.test.js](test/course.test.js) plays every lesson on 40 different seeds to prove that none can get stuck.

There are **no dependencies**. Consensus, storage, networking, the consistency checker and the dashboard are all in this repository.

## Run it

You need Node.js 22.2 or newer.

```
npm start
```

Open http://localhost:7100.

- **Click a machine** to kill it (a real `SIGKILL`). Click again to restart it from its disk.
- **Drag across a line** to cut that network link.
- **Plant a bug** in the database, then create the chaos that exposes it.
- **Switch to Simulator** to run the same code in slow motion inside the browser.

The database also speaks HTTP:

```
curl -X PUT -d Tokyo http://localhost:7100/kv/city
curl http://localhost:7100/kv/city
curl -X POST http://localhost:7100/kv/visits     # adds 1, answers with the new count
```

## What is inside

| Part | File | What it does |
| --- | --- | --- |
| Consensus | [raft.js](src/core/raft.js) | Elections with pre-vote, check-quorum, log replication, snapshots, linearizable reads (ReadIndex) |
| State machine | [kv.js](src/core/kv.js) | `get`, `put`, `del`, compare-and-swap, and exactly-once retries |
| Checker | [linearizability.js](src/core/linearizability.js) | Online linearizability checking, with a counterexample when it fails |
| Simulator | [world.js](src/core/world.js) | A whole cluster on a virtual clock. One seed gives one exact history |
| Storage | [wal.js](src/cluster/wal.js) | Write-ahead log with CRCs, fsync, torn-write recovery and atomic compaction |
| Real cluster | [node.js](src/cluster/node.js), [supervisor.js](src/cluster/supervisor.js) | One OS process per node, TCP between them, fault injection, group commit |
| Control room | [web/](web) | Plain JavaScript, fed by server-sent events |
| 3D scene | [web/multiverse.js](web/multiverse.js), [web/shaders.js](web/shaders.js) | Hand-written WebGL2, no engine: a ray-traced black hole, instanced log entries, multisampled HDR and bloom |

The key decision is that `raft.js` has no timers, sockets or files. It takes messages and the time as input, and returns what to save and what to send. That lets **the same code** run in real processes, in the fuzzer and in the browser.

```
             ┌──────────── raft.js (pure logic) ────────────┐
             │                      │                       │
      real processes             fuzzer                  browser
     TCP + fsync + SIGKILL    virtual clock          slow-motion simulator
             └──────────────── auditor ─────────────────────┘
                 checks only what the clients saw
```

## How I know it works

```
npm test                               # 18 tests, about 7 seconds
npm run fuzz -- --seeds 3000           # random chaos on simulated clusters
npm run fuzz -- --seed 42              # replay one run exactly, with its story
npm run fuzz -- --sabotage stale_reads # does the checker notice this bug?
npm run bench                          # speed of the real cluster
```

- **Correct code:** 3,000 seeds covered 1.18 million checked operations, 17,938 elections and 31 simulated hours. No broken promises.
- **Broken code:** five classic distributed-systems bugs can be switched on. The test suite fails unless every one of them is caught.
- **The checker itself** is compared with a brute-force search on 8,000 random histories.

![The checker catching a stale read, with the evidence](docs/caught.jpg)

| Bug you can plant | What goes wrong | How to expose it |
| --- | --- | --- |
| Leader never double-checks reads | Old data is served after a network split | Split the network |
| One copy counts as saved | Confirmed writes disappear | Isolate the leader, then repair |
| Disk lies about saving | Nodes forget votes and writes | Kill everything, then repair |
| Resent writes run twice | An old value comes back | Raise packet loss |
| Machines vote twice | Two leaders in one term | Kill the leader a few times |

## Speed

Measured with `npm run bench` on an 8-core Windows 11 PC. All five processes share one disk, and every write is fsynced on a majority before it is confirmed.

| Load | Throughput | p50 | p99 |
| --- | --- | --- | --- |
| Writes, 1 client | 32 ops/s | 31.3 ms | 33.5 ms |
| Writes, 64 clients | 4,426 ops/s | 14.2 ms | 21.9 ms |
| Reads, 64 clients | 6,748 ops/s | 7.6 ms | 25.0 ms |

One client is slow because it waits for the disks each time. With 64 clients, group commit lets many writes share one fsync.

## Limits

This is for learning and demonstration, not for production data.

- The set of nodes is fixed. Raft membership changes are not implemented.
- The data must fit in memory, and a snapshot is sent as one message.
- Retry protection remembers the latest 5,000 client sessions.
- Traffic between nodes is not encrypted or authenticated. Everything listens on localhost only.
- Fuzzing finds bugs. It does not prove there are none.

## Host the simulator

`npm run build` writes a static, browser-only version to `dist/`, ready for GitHub Pages or any static host.

## Further reading

- Ongaro and Ousterhout, *In Search of an Understandable Consensus Algorithm* (the Raft paper)
- Herlihy and Wing, *Linearizability: A Correctness Condition for Concurrent Objects*
