// The masterclass: lessons as data, plus the engine that runs them. Nothing
// here touches the page, so test/course.test.js can play every lesson through
// on the simulator and prove that each one can be finished.

const leader = (v) => v.nodes.filter((n) => n.role === 'leader').sort((a, b) => b.term - a.term)[0];
const dead = (v) => v.nodes.filter((n) => !n.alive);
const followers = (v) => v.nodes.filter((n) => n.alive && n.role !== 'leader');
const quiet = (v) => v.now - v.stats.lastDone;
const healthy = (v) => dead(v).length === 0 && v.blocked.length === 0 && Boolean(leader(v)) && quiet(v) < 400;
const node = (v, id) => v.nodes.find((n) => n.id === id);
const sun = (v) => (leader(v) ? [leader(v).id] : []);
const REPAIR = { label: 'Repair everything', act: 'heal' };

// Steps:
//   read  { text, focus }
//   do    { task, check, done, actions, assist, target, enter, setup, pace, hold }
//         `hold` all but stops time once done, so the next step can be watched
//   quiz  { ask, options: [[text, why], ...], answer }
// `m` is the lesson's notebook; `focus` and `target` return machine ids.
export const LESSONS = [
  {
    title: 'One machine has to lead',
    goal: 'Elections, heartbeats and terms',
    line: 'One leader orders every change. If its heartbeats stop, a follower starts a new term and needs votes from a majority to take over.',
    steps: [
      { text: 'Five machines hold the same data. If each accepted changes on its own, their copies would soon disagree.\n\nSo they elect one leader. Here it is the sun. Every change goes through it, and it tells the other four what to write down.', focus: sun },
      { text: 'Look at the stream of messages leaving the sun. When there is nothing new to say it still sends one every 100 milliseconds. That is a heartbeat, and it means “I am still here”.\n\nEach follower runs a timer of 400 to 800 milliseconds. Every heartbeat starts it again.', focus: sun },
      {
        task: 'Kill the leader. Click the sun.', hold: true,
        enter: (v, m) => Boolean(m.old = leader(v)),
        check: (v, m) => node(v, m.old.id).alive === false,
        target: sun, focus: sun,
        assist: () => ({ act: 'killLeader' }),
        done: (v, m) => `${m.old.id} is gone, and nobody has been told. The others only notice that the heartbeats stopped.`,
      },
      {
        task: 'Watch the election.', pace: 0.12,
        text: 'The first follower whose timer runs out asks the others for their vote. Votes are the orange diamonds. Three out of five wins.',
        check: (v, m) => leader(v)?.term > m.old.term,
        done: (v) => `${leader(v).id} won. Its term number is ${leader(v).term}: every election raises that number, so anyone can tell a new leader from an old one.`,
      },
      {
        task: 'Revive the old leader. Click the dead world.',
        check: (v, m) => node(v, m.old.id).role === 'follower',
        target: (v) => dead(v).map((n) => n.id), focus: (v) => dead(v).map((n) => n.id),
        assist: (v) => (dead(v).length ? { act: 'reviveAll' } : null),
        done: (v, m) => `${m.old.id} came back as a follower. It saw a higher term than its own, so it knew its time as leader was over.`,
      },
      {
        ask: 'Why does each follower wait a random time before it asks for votes?',
        options: [
          ['To keep the network less busy', 'Votes are tiny and rare. Traffic is not the problem here.'],
          ['So that one usually asks first and wins', 'Right. If they all asked at the same moment, each would vote for itself and nobody would reach three.'],
          ['So that the fastest machine always wins', 'Speed does not decide it. The random timer does, along with having an up-to-date log.'],
        ],
        answer: 1,
      },
    ],
  },
  {
    title: 'When is a write really safe?',
    goal: 'Majorities and commitment',
    line: 'A write counts once a majority has it on disk. Five machines survive two failures, because three are still a majority.',
    steps: [
      { text: 'The cubes circling each world are its log: the list of changes, in order.\n\nA new cube starts as an outline. It turns solid when the machine knows that three of the five have that entry on disk. From then on it is committed, and nothing can undo it.', focus: sun },
      {
        task: 'Store a value.',
        actions: [{ label: 'Send city = Tokyo', ask: { op: 'put', key: 'city', value: 'Tokyo' } }],
        check: (v, m, answers) => answers.some((a) => a.result),
        focus: sun,
        assist: () => ({ ask: { op: 'put', key: 'city', value: 'Tokyo' } }),
        done: () => 'Saved. The answer came back only after three machines had it on disk. The other two catch up in their own time.',
      },
      {
        task: 'Kill any two worlds.',
        actions: [REPAIR],
        check: (v) => dead(v).length === 2 && Boolean(leader(v)),
        target: (v) => (dead(v).length < 2 ? followers(v).slice(0, 2 - dead(v).length).map((n) => n.id) : []),
        assist: (v) => (dead(v).length < 2 ? { act: 'kill', arg: followers(v)[0]?.id } : dead(v).length > 2 ? { act: 'revive', arg: dead(v)[0].id } : null),
        done: () => 'Two of five are gone. Three are left, and three is still a majority.',
      },
      {
        task: 'Store another value.',
        actions: [{ label: 'Send city = Paris', ask: { op: 'put', key: 'city', value: 'Paris' } }],
        check: (v, m, answers) => answers.some((a) => a.result),
        assist: () => ({ ask: { op: 'put', key: 'city', value: 'Paris' } }),
        done: () => 'It still works. With 40% of the machines down, a client would hardly notice.',
      },
      {
        task: 'Kill one more.',
        check: (v) => dead(v).length >= 3 && quiet(v) > 1500,
        target: (v) => (dead(v).length < 3 ? followers(v).slice(0, 1).map((n) => n.id) : []),
        assist: (v) => (dead(v).length < 3 ? { act: 'kill', arg: followers(v)[0]?.id } : null),
        done: () => 'Now it refuses to answer. That is deliberate: the two survivors cannot know what the other three agreed on, so they stay silent rather than guess.',
      },
      {
        task: 'Bring everything back.',
        actions: [REPAIR], check: healthy, assist: (v) => (dead(v).length ? { act: 'heal' } : null),
        done: () => 'With a majority back, it picks up exactly where it stopped.',
      },
      {
        ask: 'A cluster has seven machines. How many can fail before it stops?',
        options: [
          ['Three', 'Right. Four of seven is a majority, so it can lose three.'],
          ['Two', 'That is the answer for five machines. Seven can lose one more.'],
          ['Four', 'Then only three would be left, and three of seven is not a majority.'],
        ],
        answer: 0,
      },
    ],
  },
  {
    title: 'When the network splits',
    goal: 'Partitions, and why two leaders cannot both win',
    line: 'Two leaders can exist for a moment, but never in the same term. Any two majorities share a machine, so only one of them can commit.',
    steps: [
      { text: 'A crash is the easy case. Worse is a machine that is perfectly healthy but cannot be reached. From outside, the two look exactly the same.', focus: null },
      {
        task: 'Cut the leader off from everyone.',
        text: 'Slash through its four cables, or use the button.',
        actions: [{ label: 'Isolate the leader', act: 'isolateLeader' }],
        enter: (v, m) => Boolean(m.old = leader(v)),
        check: (v, m) => leader(v)?.term > m.old.term && v.blocked.length >= 4,
        target: (v) => (v.blocked.length ? [] : sun(v)),
        assist: (v) => (v.blocked.length ? null : { act: 'isolateLeader' }),
        done: (v, m) => `The sky tore. The four connected worlds elected ${leader(v).id} in term ${leader(v).term}. ${m.old.id} is alive and alone. It cannot reach a majority, so it cannot confirm a single write.`,
      },
      { text: 'Look at the lonely world. Any entries it accepted after the cut are still outlines. It never told a client they were saved, so no promise has been broken.', focus: (v, m) => [m.old.id] },
      {
        task: 'Repair the network.',
        actions: [REPAIR],
        check: (v, m) => healthy(v) && node(v, m.old.id).role === 'follower',
        assist: (v) => (v.blocked.length ? { act: 'heal' } : null),
        done: (v, m) => `One sky again. ${m.old.id} saw the higher term, became a follower, and replaced any unconfirmed entries with the real history.`,
      },
      {
        task: 'Cut every link.',
        actions: [{ label: 'Cut every link', act: 'shatter' }],
        check: (v) => v.blocked.length === 10 && quiet(v) > 1500,
        assist: (v) => (v.blocked.length < 10 ? { act: 'shatter' } : null),
        done: () => 'Five healthy machines, five realities, no answers. This is the trade named by the CAP theorem: during a split you keep either availability or consistency. This database keeps consistency.',
      },
      {
        ask: 'Why can two leaders never both commit a write?',
        options: [
          ['Their clocks are kept in sync', 'Nothing here relies on clocks agreeing. That is one of its strengths.'],
          ['The older one asks the newer one first', 'They may be unable to reach each other at all. That is the whole problem.'],
          ['Any two majorities of five share a machine', 'Right. Three plus three is more than five. The shared machine has seen the newer term and refuses the older leader.'],
        ],
        answer: 2,
      },
    ],
  },
  {
    title: 'Surviving a total blackout',
    goal: 'Disks, and what “saved” has to mean',
    line: 'Votes and log entries reach the disk before any message that depends on them is sent. That is why losing power everywhere loses nothing.',
    steps: [
      {
        task: 'Store something you would hate to lose.',
        actions: [{ label: 'Send city = Oslo', ask: { op: 'put', key: 'city', value: 'Oslo' } }],
        check: (v, m, answers) => answers.some((a) => a.result),
        assist: () => ({ ask: { op: 'put', key: 'city', value: 'Oslo' } }),
        done: () => 'Saved on a majority of disks.',
      },
      {
        task: 'Kill everything.',
        actions: [{ label: 'Kill everything', act: 'killAll' }],
        check: (v) => dead(v).length === 5, assist: () => ({ act: 'killAll' }),
        done: () => 'All five are dead. Everything they held in memory is gone.',
      },
      {
        task: 'Restore the power, then read the value.',
        actions: [REPAIR, { label: 'Read city', ask: { op: 'get', key: 'city' } }],
        check: (v, m, answers) => answers.some((a) => a.result?.value === 'Oslo'),
        assist: (v) => (dead(v).length ? { act: 'heal' } : { ask: { op: 'get', key: 'city' } }),
        done: () => 'Oslo. Each machine replayed its disk, they elected a leader, and carried on.',
      },
      {
        task: 'Now with a disk that lies. Kill everything, then repair it.',
        text: 'I planted a bug: the disk says “saved” before it has saved anything. Real hardware has done this. If nobody notices the first time, do it again.',
        setup: [['sabotage', 'amnesia']], verdict: true,
        actions: [{ label: 'Kill everything', act: 'killAll' }, REPAIR],
        check: (v) => v.violations > 0,
        assist: (v) => (dead(v).length ? { act: 'heal' } : healthy(v) && v.stats.done > 30 ? { act: 'killAll' } : null),
        done: (v) => `Caught. ${v.violation.text} A write was confirmed, and then it was gone.`,
      },
      {
        ask: 'When may a machine say “I have saved this entry”?',
        options: [
          ['As soon as it is in memory', 'Then a power cut can erase something it already promised to keep.'],
          ['Once it is safely on disk', 'Right. Disk first, message second. The same goes for votes, or a restarted machine could vote twice.'],
          ['Once the leader confirms it is committed', 'That is backwards. The leader needs these replies to know that it is committed.'],
        ],
        answer: 1,
      },
    ],
  },
  {
    title: 'Proving a database lied',
    goal: 'Linearizability and stale reads',
    line: 'I check linearizability: some single order of operations must explain every answer. A leader confirms that it still leads before it serves a read.',
    steps: [
      { text: 'How do you test a promise like “never a wrong answer”?\n\nA judge watches what clients ask and what they are told. It knows nothing about the machines. It looks for one single order of events that would explain every answer. If there is none, the database lied.\n\nThis property is called linearizability.', focus: 'hole', verdict: true },
      {
        task: 'Split the network.',
        text: 'I planted a bug: the leader answers reads from its own memory, without checking that it is still the leader. If it is not caught within a few seconds, repair and split again.',
        setup: [['sabotage', 'stale_reads']], verdict: true,
        actions: [{ label: 'Split the network', act: 'splitBrain' }, REPAIR],
        check: (v) => v.violations > 0,
        enter: (v, m) => { m.cutAt = null; },
        assist: (v, m) => {
          if (!v.blocked.length) {
            if (!healthy(v) || v.stats.done < 20) return null;
            m.cutAt = v.now;
            return { act: 'splitBrain' };
          }
          return v.now - m.cutAt > 3000 ? { act: 'heal' } : null;
        },
        done: () => 'The judge caught it. The evidence is in the orange panel.',
      },
      { text: (v) => `${v.violation?.text ?? ''}\n\nEach bar in the orange panel is one request, from the moment it was asked to the moment it was answered. The last row is the impossible one.\n\nIt came from the old leader. The other side had already moved on, and the old leader did not know.`, verdict: true, focus: null },
      {
        ask: 'What is the right fix?',
        options: [
          ['Confirm with a majority before answering a read', 'Right. This is called ReadIndex. One quick round of heartbeats proves that no newer leader has taken over.'],
          ['Let every machine answer reads', 'That makes it worse. Followers can be even further behind than an old leader.'],
          ['Give the leader a faster disk', 'The read never touched a disk. The problem is who is answering, not how fast.'],
        ],
        answer: 0,
      },
    ],
  },
  {
    title: 'A network you cannot trust',
    goal: 'Lost messages, retries and exactly-once',
    line: 'After a timeout a client cannot know whether its write happened. It resends with the same number, and the database applies that number only once.',
    steps: [
      {
        task: 'Lose a third of all messages.',
        setup: [['sabotage', null]], verdict: true,
        actions: [{ label: 'Lose 33% of messages', act: 'loss', arg: 0.33 }],
        check: (v) => v.net.loss >= 0.3, assist: () => ({ act: 'loss', arg: 0.33 }),
        done: () => 'One in three messages now vanishes. Messages that fade out halfway are the lost ones.',
      },
      {
        task: 'Let it answer 40 more requests.',
        text: 'Nothing for you to do. Clients and machines simply send again until they get through. Time runs faster here.',
        verdict: true, pace: 1,
        enter: (v, m) => { m.from = v.stats.checked; },
        check: (v, m) => v.stats.checked >= m.from + 40,
        done: (v) => `Slower, but ${v.violations === 0 ? 'still no broken promise' : 'something broke'}. That is harder than it looks, because a lost reply looks the same as a lost request.`,
      },
      { text: 'Think about a lost reply. The write happened, but the client never heard. It sends the same write again. If the database applied it twice, a value that had since been overwritten could come back from the dead.\n\nSo each client numbers its requests. The database remembers the last number from each client and never applies one twice.', verdict: true, focus: sun },
      {
        ask: 'A client sends a write and gets no answer. Did the write happen?',
        options: [
          ['No, or it would have been answered', 'The reply itself may have been lost after the write succeeded.'],
          ['Yes, the database will finish it', 'The request may never have arrived at all.'],
          ['There is no way to tell yet', 'Right. So the client asks again with the same number, and it is safe either way.'],
        ],
        answer: 2,
      },
    ],
  },
  {
    title: 'Final exam',
    goal: 'Six questions of the kind interviewers ask',
    exam: true,
    steps: [
      {
        ask: 'Would four machines be safer than three?',
        options: [
          ['Yes, it can survive two failures', 'Four need three for a majority, so only one may fail.'],
          ['No, it still survives only one failure', 'Right. Four need three votes, so one failure is the limit, the same as with three. That is why clusters use odd numbers.'],
          ['Yes, it answers writes faster', 'It has to wait for one more machine, so if anything it is slower.'],
        ],
        answer: 1,
      },
      {
        ask: 'An entry is on two of five disks when the leader dies. What happens to it?',
        options: [
          ['It may survive or it may be replaced', 'Right. It was never confirmed to a client, so either outcome keeps every promise.'],
          ['It is always kept', 'Three machines do not have it, and they can elect a leader that does not have it either.'],
          ['It is always deleted', 'If one of the two that have it wins the election, it is kept and finished.'],
        ],
        answer: 0,
      },
      {
        ask: 'A machine with an out-of-date log asks for votes. What do the others do?',
        options: [
          ['Vote for it if it asked first', 'Asking first is not enough. Its log must also be recent enough.'],
          ['Send it their logs, then vote', 'Only a leader sends log entries, and there is none yet.'],
          ['Refuse if their own log is newer', 'Right. This keeps committed entries safe: a machine that misses one cannot collect three votes.'],
        ],
        answer: 2,
      },
      {
        ask: 'The network splits three against two. What does a client connected to the two see?',
        options: [
          ['Old values, clearly marked as old', 'Some databases offer that. This one does not answer at all.'],
          ['No answer until the network heals', 'Right. It gives up availability on the small side to stay correct.'],
          ['Normal service', 'Two of five cannot commit, or prove that their data is current.'],
        ],
        answer: 1,
      },
      {
        ask: 'Why confirm leadership before answering a read, when nothing is being changed?',
        options: [
          ['A newer leader may have accepted writes', 'Right. Without the check, a replaced leader serves old data as if it were current.'],
          ['To save the read to disk', 'Reads do not need to be stored.'],
          ['To spread the work over all machines', 'It adds a little work. It is there for correctness.'],
        ],
        answer: 0,
      },
      {
        ask: 'Why test a database like this in a simulator with a fixed seed?',
        options: [
          ['It uses less electricity', 'Perhaps, but that is not why it matters.'],
          ['It proves that no bugs exist', 'Testing can show that bugs exist. It can never prove that there are none.'],
          ['A rare failure can be replayed exactly', 'Right. The same seed gives the same crashes and the same message order, so a one-in-a-thousand bug can be studied.'],
        ],
        answer: 2,
      },
    ],
  },
];

/** Runs one lesson. `host` offers act(name, arg) and ask(op) -> promise. */
export class Lesson {
  constructor(lesson, host) {
    this.lesson = lesson;
    this.host = host;
    this.m = {};
    this.index = -1;
    this.right = 0; // answered correctly at the first try
  }

  get step() {
    return this.lesson.steps[this.index];
  }
  get kind() {
    return this.step.ask ? 'quiz' : this.step.task ? 'do' : 'read';
  }
  get finished() {
    return this.index >= this.lesson.steps.length;
  }

  go(index, view) {
    this.index = index;
    this.answers = [];
    this.pending = 0;
    this.assisting = false;
    this.lastAssist = -Infinity;
    this.picks = [];
    this.result = null;
    this.complete = false;
    if (this.finished) return;
    for (const [name, arg] of this.step.setup ?? []) this.host.act(name, arg);
    this.entered = false;
    this.complete = this.kind === 'read';
  }

  do({ act, arg, ask }) {
    if (!ask) return this.host.act(act, arg);
    const at = this.index;
    this.pending++;
    this.host.ask(ask).then((r) => {
      if (this.index !== at) return;
      this.pending--;
      this.answers.push(r);
    });
  }

  pick(i) {
    if (this.complete || this.picks.includes(i)) return;
    this.picks.push(i);
    if (i !== this.step.answer) return;
    this.complete = true;
    if (this.picks.length === 1) this.right++;
  }

  tick(view) {
    if (this.finished || this.complete || this.kind !== 'do') return;
    // `enter` may need a leader to exist first; keep trying until it does.
    this.entered ||= this.step.enter?.(view, this.m) !== false;
    if (!this.entered) return;
    if (this.step.check(view, this.m, this.answers)) {
      this.complete = true;
      this.result = this.step.done(view, this.m);
      return;
    }
    if (!this.assisting || this.pending || view.now - this.lastAssist < 500) return;
    const help = this.step.assist?.(view, this.m);
    if (!help) return;
    this.lastAssist = view.now;
    this.do(help);
  }
}
