/* ============================================================
   engine.js — pure functions. No DOM, no storage.
   Turns chapter statuses into effort in 50-minute units, then
   into a daily quota and an honest verdict about the deadline.
   ============================================================ */
window.OS = window.OS || {};

(function () {
  const C = OS.CONFIG;

  const DAY = 86400000;
  function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }

  /* Whole calendar days from today until the exam. Exam day itself
     does not count as study time — you are sitting the paper. */
  function daysUntil(dateStr) {
    if (!dateStr) return null;
    const target = startOfDay(new Date(dateStr + 'T00:00:00'));
    if (isNaN(target)) return null;
    return Math.round((target - startOfDay(new Date())) / DAY);
  }

  function fmtDate(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d)) return '—';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  /* Remaining pomodoros for a single chapter/book cell. */
  function cellRemaining(cell) {
    if (!cell) return 0;
    const st = C.STATUS_BY_KEY[cell.s];
    if (!st) return 0;
    return Math.round(cell.e * st.left * 10) / 10;
  }

  /* Rolled-up totals for a set of chapters, optionally limited to
     a subset of books. */
  function tally(chapters, bookKeys) {
    const books = bookKeys || OS.liveBooks();
    const out = {
      counts: { Completed: 0, 'In Progress': 0, Doubts: 0, NYS: 0 },
      cells: 0,
      estTotal: 0,
      remaining: 0,
      done: 0,
      perBook: {},
      perSubject: {}
    };
    books.forEach(b => {
      out.perBook[b] = { counts: { Completed: 0, 'In Progress': 0, Doubts: 0, NYS: 0 }, cells: 0, estTotal: 0, remaining: 0 };
    });

    chapters.forEach(ch => {
      const sub = out.perSubject[ch.subject] || (out.perSubject[ch.subject] = { cells: 0, estTotal: 0, remaining: 0, done: 0 });
      books.forEach(b => {
        const cell = ch.books[b];
        if (!cell) return;
        const rem = cellRemaining(cell);
        out.counts[cell.s]++; out.cells++; out.estTotal += cell.e; out.remaining += rem;
        if (cell.s === 'Completed') out.done++;
        const pb = out.perBook[b];
        pb.counts[cell.s]++; pb.cells++; pb.estTotal += cell.e; pb.remaining += rem;
        sub.cells++; sub.estTotal += cell.e; sub.remaining += rem;
        if (cell.s === 'Completed') sub.done++;
      });
    });

    out.remaining = Math.round(out.remaining);
    Object.values(out.perBook).forEach(p => { p.remaining = Math.round(p.remaining); });
    Object.values(out.perSubject).forEach(p => { p.remaining = Math.round(p.remaining); });
    out.pctDone = out.estTotal ? Math.round((1 - out.remaining / out.estTotal) * 100) : 0;
    return out;
  }

  /* How urgently does this cell want attention? Bigger is louder. */
  function priority(ch, bookKey) {
    const cell = ch.books[bookKey];
    if (!cell || cell.s === 'Completed') return 0;
    const W = C.WEIGHT;
    let score = 0;
    if (cell.s === 'Doubts') score = W.doubt;
    else if (cell.s === 'In Progress') score = W.wip;
    else score = (ch.School === 'Completed' || ch.Coaching === 'Completed') ? W.taught : W.untaught;

    /* A chapter you have nearly closed out in other books is cheap to
       finish — nudge it up. Heavy chapters get a small bump too. */
    const sibling = Object.entries(ch.books)
      .filter(([k]) => k !== bookKey)
      .reduce((n, [, c]) => n + (c.s === 'Completed' ? 1 : 0), 0);
    score += sibling * 3;
    score += (ch.w - 1) * 4;
    return score;
  }

  /* Ordered work queue, richest signal first. */
  function actionQueue(chapters, bookKeys, limit) {
    const books = bookKeys || OS.liveBooks();
    const items = [];
    chapters.forEach(ch => books.forEach(b => {
      const cell = ch.books[b];
      if (!cell || cell.s === 'Completed') return;
      const p = priority(ch, b);
      if (!p) return;
      items.push({ ch, book: b, status: cell.s, cost: cellRemaining(cell), score: p });
    }));
    items.sort((a, b) => b.score - a.score || b.cost - a.cost || a.ch.name.localeCompare(b.ch.name));
    return limit ? items.slice(0, limit) : items;
  }

  /* Split queue into the three named lanes the dashboard shows. */
  function lanes(chapters, bookKeys) {
    const all = actionQueue(chapters, bookKeys);
    return {
      doubts: all.filter(i => i.status === 'Doubts'),
      open: all.filter(i => i.status === 'In Progress'),
      ready: all.filter(i => i.status === 'NYS' && (i.ch.School === 'Completed' || i.ch.Coaching === 'Completed'))
    };
  }

  /* --- the pace projection ------------------------------------- */
  function pace(store, remaining) {
    const s = store.state.settings;
    const target = store.activeTarget();
    const days = target ? daysUntil(target.date) : null;
    const capacity = Math.max(1, s.capacity || C.DEFAULT_CAPACITY);
    const loggedToday = store.loggedToday();

    /* Rolling average over the last 7 days that have actually passed. */
    const hist = history(store, 7);
    const activeDays = hist.filter(d => d.count > 0).length;
    const sum = hist.reduce((n, d) => n + d.count, 0);
    const avg7 = Math.round((sum / 7) * 10) / 10;

    const usableDays = days === null ? null : Math.max(0, days);
    const required = usableDays ? Math.ceil(remaining / usableDays) : null;
    const requiredExact = usableDays ? remaining / usableDays : null;

    /* What today still owes, after what has been logged. */
    const todayLeft = required === null ? null : Math.max(0, required - loggedToday);

    /* Where does the current pace actually land you? */
    const paceRate = avg7 > 0 ? avg7 : null;
    let finishDays = null, finishDate = null;
    if (paceRate && remaining > 0) {
      finishDays = Math.ceil(remaining / paceRate);
      finishDate = new Date(Date.now() + finishDays * DAY);
    }
    const slipDays = (finishDays !== null && usableDays !== null) ? finishDays - usableDays : null;

    let verdict = 'unknown';
    if (remaining === 0) verdict = 'done';
    else if (usableDays === 0) verdict = 'behind';
    else if (required !== null) {
      if (required > capacity * 1.15) verdict = 'behind';
      else if (required > capacity * 0.85) verdict = 'tight';
      else verdict = 'ahead';
    }

    /* Hours, because pomodoros are abstract at 3am. */
    const minutes = s.minutes || C.DEFAULT_MINUTES;
    const hoursLeft = Math.round(remaining * minutes / 60);

    return {
      days, usableDays, target, capacity, required, requiredExact, todayLeft,
      loggedToday, avg7, activeDays, sum7: sum, finishDays, finishDate, slipDays,
      verdict, hoursLeft, minutes,
      capacityGap: required === null ? null : required - capacity
    };
  }

  /* Last n days of logged effort, oldest first. */
  function history(store, n) {
    const out = [];
    const base = new Date(); base.setHours(0, 0, 0, 0);
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(base.getTime() - i * DAY);
      const key = d.toLocaleDateString('en-CA');
      out.push({
        key,
        date: d,
        label: d.toLocaleDateString(undefined, { weekday: 'narrow' }),
        dayNum: d.getDate(),
        count: store.state.log[key] || 0,
        isToday: i === 0
      });
    }
    return out;
  }

  /* Consecutive days ending today (or yesterday) with any effort logged. */
  function streak(store) {
    let n = 0;
    const base = new Date(); base.setHours(0, 0, 0, 0);
    for (let i = 0; i < 400; i++) {
      const key = new Date(base.getTime() - i * DAY).toLocaleDateString('en-CA');
      const c = store.state.log[key] || 0;
      if (c > 0) n++;
      else if (i === 0) continue;   // today not started yet — streak survives
      else break;
    }
    return n;
  }

  /* ---------- who did what, most recent first ----------
     Assembled from the timestamps already on every field, so it costs
     no extra storage. The honest limitation: only the *latest* change
     to a cell is kept, so this is a picture of recent activity, not a
     full audit trail. Marking a chapter and then unmarking it shows up
     once, as the unmark. */
  function activity(store, limit) {
    const items = [];
    const label = n => (n && String(n).trim()) || 'Someone';

    store.state.chapters.forEach(ch => {
      Object.entries(ch.books).forEach(([book, cell]) => {
        if (!cell.t) return;
        items.push({
          when: cell.t, who: label(cell.by), kind: 'mark',
          chapter: ch, book, status: cell.s
        });
      });
      if (ch.tS) items.push({ when: ch.tS, who: label(ch.bS), kind: 'cover', chapter: ch, book: 'School', status: ch.School });
      if (ch.tC) items.push({ when: ch.tC, who: label(ch.bC), kind: 'cover', chapter: ch, book: 'Coaching', status: ch.Coaching });
      if (ch.del && ch.dt) items.push({ when: ch.dt, who: label(ch.by), kind: 'del', chapter: ch });
    });

    store.sessionsLive().forEach(s => {
      const when = s.ms || Date.parse(s.at);
      if (!when) return;
      items.push({
        when, who: label(s.by), kind: 'pomo',
        chapter: s.chapterId ? store.chapter(s.chapterId) : null,
        book: s.book, minutes: s.minutes
      });
    });

    items.sort((a, b) => b.when - a.when);
    return limit ? items.slice(0, limit) : items;
  }

  /* Pomodoros logged per person on a given day, from the session
     records rather than the shared daily counter. */
  function effortByPerson(store, dateStr) {
    const day = dateStr || new Date().toLocaleDateString('en-CA');
    const out = {};
    store.sessionsLive().forEach(s => {
      const when = s.ms || Date.parse(s.at);
      if (!when) return;
      if (new Date(when).toLocaleDateString('en-CA') !== day) return;
      const name = (s.by && String(s.by).trim()) || 'Someone';
      out[name] = (out[name] || 0) + 1;
    });
    return out;
  }

  /* ---------- PYQ tracker ----------
     Everything here is derived from the day-by-day log, so there is one
     source of truth and no running total that can drift.

     The plan is a straight line from `start` to `cutoff`. "Days ahead"
     compares what is done with where that line stood at the end of
     yesterday, measured in days of average pace. The floor is what is
     left divided by the days left: the least that still finishes on
     time. It is never a ceiling, so nothing here ever says "done for
     today". */
  function pyqStats(store, todayStr) {
    const P = OS.CONFIG.PYQ;
    const day = todayStr || new Date().toLocaleDateString('en-CA');
    const log = store.state.pyq || {};
    const dnum = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    const totalDays = dnum(P.cutoff) - dnum(P.start) + 1;
    const elapsed = clamp(dnum(day) - dnum(P.start), 0, totalDays);   // full days before today
    const daysLeft = clamp(dnum(P.cutoff) - dnum(day) + 1, 0, totalDays);

    const sec = {};
    P.SECTIONS.forEach(s => { sec[s.id] = { id: s.id, name: s.name, subject: s.subject, target: s.target, done: 0, wrong: 0, today: 0, todayWrong: 0 }; });

    const perDay = {};
    Object.keys(log).forEach(d => {
      Object.entries(log[d] || {}).forEach(([id, c]) => {
        if (!sec[id] || !c) return;
        const done = c.d || 0, wrong = Math.min(done, c.w || 0);
        sec[id].done += done; sec[id].wrong += wrong;
        if (d === day) { sec[id].today += done; sec[id].todayWrong += wrong; }
        perDay[d] = (perDay[d] || 0) + done;
      });
    });

    const list = P.SECTIONS.map(s => {
      const x = sec[s.id];
      x.capped = Math.min(x.done, x.target);
      x.beyond = Math.max(0, x.done - x.target);
      x.pct = x.target ? Math.min(1, x.done / x.target) : 0;
      x.acc = x.done ? (x.done - x.wrong) / x.done : null;
      return x;
    });

    /* Questions beyond a section's target are a win, but they do not
       pay off another section's debt, so the overall figure counts each
       section only up to its own target. */
    const target = list.reduce((a, x) => a + x.target, 0);
    const counted = list.reduce((a, x) => a + x.capped, 0);
    const done = list.reduce((a, x) => a + x.done, 0);
    const wrong = list.reduce((a, x) => a + x.wrong, 0);
    const doneToday = perDay[day] || 0;
    const countedBeforeToday = list.reduce((a, x) => a + Math.min(x.target, x.done - x.today), 0);

    const rate = target / totalDays;                       // plan questions per day
    const expected = Math.min(target, rate * elapsed);     // where the line stood last night
    const daysAhead = rate ? (counted - expected) / rate : 0;
    const floor = daysLeft ? Math.ceil(Math.max(0, target - countedBeforeToday) / daysLeft) : 0;

    let best = 0, bestDay = null;
    Object.entries(perDay).forEach(([d, n]) => { if (n > best) { best = n; bestDay = d; } });

    let sum7 = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(dnum(day) * 864e5 - i * 864e5).toISOString().slice(0, 10);
      sum7 += perDay[d] || 0;
    }

    const rated = list.filter(x => x.done >= P.MIN_FOR_ACCURACY);
    const weakest = rated.length ? rated.slice().sort((a, b) => a.acc - b.acc)[0] : null;

    return {
      list, target, counted, done, wrong, doneToday, floor, daysLeft, totalDays,
      daysAhead, expected, best, bestDay, avg7: sum7 / 7,
      acc: done ? (done - wrong) / done : null,
      weakest, cleared: counted >= target
    };
  }

  OS.Engine = {
    daysUntil, fmtDate, cellRemaining, tally, priority,
    actionQueue, lanes, pace, history, streak, activity, effortByPerson, pyqStats
  };
})();
