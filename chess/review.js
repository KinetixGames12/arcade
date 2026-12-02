// Game Review: turns per-position engine results into move classifications,
// accuracy, key moments and plain-English explanations.
// Evals are white-relative: {cp} or {mate} (mate>0 = white mates; ±0.5 = mated on the board).
import { Chess } from './vendor/chess.js?v=2';

export function winPct(ev) {
  if (!ev) return 50;
  if (ev.mate != null) return ev.mate > 0 ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, ev.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}
const forSide = (ev, side) => (side === 'w' ? winPct(ev) : 100 - winPct(ev));
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

export function material(fen) {
  const m = { w: 0, b: 0 };
  for (const ch of fen.split(' ')[0]) {
    const t = ch.toLowerCase();
    if (VAL[t] != null) m[ch === t ? 'b' : 'w'] += VAL[t];
  }
  return m;
}
const net = (fen, side) => { const m = material(fen); return side === 'w' ? m.w - m.b : m.b - m.w; };

// Plays UCI moves from fen; returns {fens, moves} (stops at the first bad move).
export function playLine(fen, ucis, max = 99) {
  const c = new Chess(fen);
  const fens = [fen], moves = [];
  for (const u of (ucis || []).slice(0, max)) {
    let m;
    try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    moves.push(m); fens.push(c.fen());
  }
  return { fens, moves };
}
const sanOf = (fen, uci) => playLine(fen, [uci], 1).moves[0]?.san || uci;

export function fmtEval(ev) {
  if (!ev) return '';
  if (ev.mate != null) {
    if (Math.abs(ev.mate) < 1) return ev.mate > 0 ? '1-0' : '0-1';
    return (ev.mate > 0 ? 'M' : '-M') + Math.abs(ev.mate);
  }
  const v = ev.cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}
function evalWords(ev, side) {
  const w = forSide(ev, side);
  if (ev?.mate != null && Math.abs(ev.mate) >= 1) return (ev.mate > 0) === (side === 'w') ? `a forced mate in ${Math.abs(ev.mate)}` : `getting mated in ${Math.abs(ev.mate)}`;
  if (w > 85) return 'a winning position';
  if (w > 65) return 'a clear advantage';
  if (w > 55) return 'a small edge';
  if (w >= 45) return 'a roughly equal game';
  if (w >= 35) return 'a slightly worse position';
  if (w >= 15) return 'a clearly worse position';
  return 'a losing position';
}

// Per-move accuracy from the drop in win% (0–100).
const moveAcc = (drop) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669));
// Blend of mean and harmonic mean, so one blunder weighs more than in a plain average.
function gameAcc(a) {
  if (!a.length) return 100;
  const mean = a.reduce((s, x) => s + x, 0) / a.length;
  const harm = a.length / a.reduce((s, x) => s + 1 / Math.max(x, 1), 0);
  return (mean + harm) / 2;
}

// Accuracy → rating curve (piecewise linear), fitted to public Lichess
// accuracy-by-rating figures and shifted down ~2 points because book, forced
// and already-decided moves are left out here (they inflate accuracy).
const ACC_ELO = [[43, 200], [58, 500], [66, 800], [71, 1000], [75, 1250], [78, 1500], [81, 1750], [84, 2000], [87, 2250], [90, 2500], [93, 2750], [96, 3000], [100, 3200]];
export function accToRating(acc) {
  if (acc <= ACC_ELO[0][0]) return ACC_ELO[0][1];
  for (let k = 1; k < ACC_ELO.length; k++) {
    const [a1, e1] = ACC_ELO[k], [a0, e0] = ACC_ELO[k - 1];
    if (acc <= a1) return e0 + ((acc - a0) / (a1 - a0)) * (e1 - e0);
  }
  return ACC_ELO[ACC_ELO.length - 1][1];
}
// Average centipawn loss → rating (per-move loss capped at 300 so one blunder
// doesn't swamp the game): ~25 → 2400, ~50 → 1850, ~80 → 1350, ~120 → 900.
const acplToRating = (acpl) => 3150 * Math.exp(-0.0106 * acpl);

// Non-pawn, non-king piece count (both sides) — drives the game-phase split.
const pieceCount = (fen) => [...fen.split(' ')[0]].filter((ch) => 'nbrqNBRQ'.includes(ch)).length;
const clampCp = (ev) => (ev.mate != null ? (ev.mate > 0 ? 1000 : -1000) : Math.max(-1000, Math.min(1000, ev.cp)));

// Estimated performance rating per phase and overall, for each side.
// fens[i] is the position before move i+1; evals[i] its eval; cls[i] the move's class.
// Skipped: book moves, forced moves (one legal reply) and moves played when the
// game was already decided either way — none of them say anything about skill.
// Each estimate blends accuracy and centipawn loss, then is shrunk toward a
// prior by sample size: phases toward the side's whole-game number, the whole
// game toward 1500. So a phase of four easy moves can't read 2800.
// A side with fewer than 4 counted moves (in a phase, or the whole game) gets null.
export function phaseRatings({ fens, evals, cls }) {
  const turn = (f) => f.split(' ')[1];
  const blank = () => ({ w: { acc: [], loss: [] }, b: { acc: [], loss: [] } });
  const by = { opening: blank(), middlegame: blank(), endgame: blank() };
  const all = blank();
  let phase = 'opening';
  for (let i = 0; i < cls.length; i++) {
    const pieces = pieceCount(fens[i]);
    if (phase === 'opening' && cls[i] !== 'book' && (i >= 20 || pieces <= 10)) phase = 'middlegame';
    if (phase !== 'endgame' && pieces <= 6) phase = 'endgame';
    if (cls[i] === 'book' || !evals[i] || !evals[i + 1]) continue;
    const side = turn(fens[i]);
    const wb = forSide(evals[i], side), wa = forSide(evals[i + 1], side);
    if ((wb >= 97 && wa >= 97) || (wb <= 3 && wa <= 3)) continue;
    if (new Chess(fens[i]).moves().length === 1) continue;
    const acc = moveAcc(Math.max(0, wb - wa));
    const loss = Math.min(300, Math.max(0, (side === 'w' ? 1 : -1) * (clampCp(evals[i]) - clampCp(evals[i + 1]))));
    for (const bucket of [by[phase][side], all[side]]) { bucket.acc.push(acc); bucket.loss.push(loss); }
  }
  const raw = (s) => {
    const acpl = s.loss.reduce((t, x) => t + x, 0) / s.loss.length;
    return 0.6 * accToRating(gameAcc(s.acc)) + 0.4 * acplToRating(acpl);
  };
  const shrink = (s, prior, k) => (s.acc.length * raw(s) + k * prior) / (s.acc.length + k);
  const round = (x) => Math.max(100, Math.min(3200, Math.round(x / 50) * 50));
  const out = { overall: {} };
  const base = {};
  for (const side of ['w', 'b']) {
    base[side] = all[side].acc.length ? shrink(all[side], 1500, 4) : null;
    out.overall[side] = all[side].acc.length >= 4 ? round(base[side]) : null;
  }
  for (const p of ['opening', 'middlegame', 'endgame']) {
    out[p] = {};
    for (const side of ['w', 'b']) {
      const s = by[p][side];
      out[p][side] = s.acc.length >= 4 && base[side] != null ? round(shrink(s, base[side], 6)) : null;
    }
  }
  return out;
}

// Move grade from the drop in win% for the mover (chess.com-style bands).
// A big drop in a position that was already lost, or that leaves you still
// clearly winning, doesn't change the result: call it a mistake, not a blunder,
// unless it walks into a forced mate.
function grade(drop, wb, wa, allowsMate, isBest) {
  if (isBest || drop < 1) return 'best';
  if (drop < 2) return 'excellent';
  if (drop < 5) return 'good';
  if (drop < 10) return 'inaccuracy';
  if (drop < 20 || (!allowsMate && (wa >= 70 || wb <= 30))) return 'mistake';
  return 'blunder';
}
const matedAfter = (ev, side) => ev?.mate != null && Math.abs(ev.mate) >= 1 && (ev.mate > 0) !== (side === 'w');

// A real sacrifice: after the move, the engine's line leaves the mover at
// least two points down after the opponent takes, after the mover's next move
// (so not a trade that is simply recaptured) and at the end of the line read.
// Promotions in the line don't count as giving material back.
function isSacrifice(fenBefore, fenAfter, pv, side) {
  const line = playLine(fenAfter, pv || [], 5);
  if (line.fens.length < 3 || line.moves.some((x) => x.promotion)) return false;
  const start = net(fenBefore, side);
  const down = (k) => start - net(line.fens[Math.min(k, line.fens.length - 1)], side) >= 2;
  return down(1) && down(2) && down(4);
}

// positions[p] = { eval, best, pv, second: {eval, uci} | null } for the position before move p+1.
export function buildReview({ startFen, moves, positions, depth, isBook = () => false, openingOf = () => null }) {
  const fens = [startFen, ...moves.map((m) => m.fen)];
  const turn = (f) => f.split(' ')[1];
  const cls = [], accs = { w: [], b: [] }, losses = { w: [], b: [] }, notes = [], swings = [];
  let inBook = true;
  moves.forEach((m, i) => {
    const side = turn(fens[i]);
    const P = positions[i], A = positions[i + 1];
    const before = P.eval, after = A.eval;
    const wb = forSide(before, side), wa = forSide(after, side);
    const drop = Math.max(0, wb - wa);
    accs[side].push(moveAcc(drop));
    const cp = (ev) => (ev.mate != null ? (ev.mate > 0 ? 1000 : -1000) : Math.max(-1000, Math.min(1000, ev.cp)));
    losses[side].push(Math.max(0, (side === 'w' ? 1 : -1) * (cp(before) - cp(after))));
    swings.push({ ply: i + 1, swing: Math.abs(winPct(after) - winPct(before)) });

    let c;
    const isBest = m.uci === P.best;
    if (inBook && i < 30 && isBook(m.fen)) c = 'book';
    else {
      inBook = false;
      c = grade(drop, wb, wa, matedAfter(A.eval, side), isBest);
      if (c === 'best') {
        const gap = P.second ? wb - forSide(P.second.eval, side) : 0;
        if (isBest && isSacrifice(fens[i], m.fen, A.pv, side) && wb < 90 && wa >= 45) c = 'brilliant';
        else if (isBest && gap >= 15 && wb > 3 && wb < 97) c = 'great';
      }
      // Miss: the opponent just erred and this move let the chance go.
      if (['inaccuracy', 'mistake', 'blunder'].includes(c) && i > 0) {
        const prior = forSide(positions[i - 1].eval, side);
        if (wb - prior >= 10 && wa >= prior - 5) c = 'miss';
      }
    }
    cls.push(c);
    notes.push(explain({ c, i, side, fen: fens[i], after: m.fen, move: m, P, A, wb, wa, openingOf }));
  });
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const moments = swings.filter((s) => s.swing >= 12 || ['brilliant', 'great', 'blunder', 'miss'].includes(cls[s.ply - 1]))
    .sort((a, b) => b.swing - a.swing).slice(0, 6).map((s) => s.ply).sort((a, b) => a - b);
  return {
    v: 3, depth,
    evals: positions.map((p) => p.eval), best: positions.map((p) => p.best), pv: positions.map((p) => (p.pv || []).slice(0, 10)),
    second: positions.map((p) => p.second?.uci || null),
    cls, notes, moments,
    acc: { w: gameAcc(accs.w), b: gameAcc(accs.b) }, acpl: { w: avg(losses.w), b: avg(losses.b) },
    opening: openingOf(fens),
  };
}

// One or two plain sentences about a move.
function explain({ c, side, fen, after, move, P, A, wb, wa, openingOf }) {
  const san = move.san;
  const best = P.best ? sanOf(fen, P.best) : null;
  const reply = A.best ? playLine(after, [A.best], 1).moves[0] : null;
  if (new Chess(after).isCheckmate()) return `${san} is checkmate. Game over!`;
  if (c === 'book') { const o = openingOf([after]); return `${san} is a book move${o ? ` (${o.name})` : ''}.`; }
  if (c === 'brilliant') return `${san}!! gives up material, but the engine shows it wins: ${evalWords(A.eval, side)}.`;
  if (c === 'great') return `${san}! is the only good move here; anything else lets the advantage slip.`;
  if (c === 'best') return `${san} is the best move, keeping ${evalWords(A.eval, side)}.`;
  if (c === 'excellent' || c === 'good') return `${san} is ${c === 'excellent' ? 'excellent' : 'fine'}. ${best && best !== san ? `${best} was a little more precise.` : ''}`.trim();
  const parts = [];
  // Allows mate?
  if (A.eval?.mate != null && Math.abs(A.eval.mate) >= 1 && (A.eval.mate > 0) !== (side === 'w')) {
    parts.push(`${san} allows a forced mate in ${Math.abs(A.eval.mate)}${reply ? `, starting with ${reply.san}` : ''}.`);
  } else if (reply?.captured) {
    // Hangs material: the reply wins more than we get back over the next two moves.
    const line = playLine(after, A.pv || [], 3);
    const lost = net(after, side) - net(line.fens[Math.min(line.fens.length - 1, 2)], side);
    if (lost >= 2) parts.push(`${san} leaves your ${NAME[reply.captured]} on ${reply.to} hanging: ${reply.san} wins it.`);
  }
  // Missed tactic?
  if (P.best && !parts.length) {
    const line = playLine(fen, P.pv || [P.best], 4);
    const gain = net(line.fens[Math.min(line.fens.length - 1, 3)], side) - net(fen, side);
    if (P.eval?.mate != null && (P.eval.mate > 0) === (side === 'w') && Math.abs(P.eval.mate) >= 1) parts.push(`You had mate in ${Math.abs(P.eval.mate)} starting with ${best}.`);
    else if (gain >= 2) {
      const cap = line.moves.find((x, k) => k % 2 === 0 && x.captured);
      parts.push(`${best} would have won ${cap ? `a ${NAME[cap.captured]}` : 'material'}.`);
    }
  }
  if (!parts.length) parts.push(`${san} gives away part of your advantage.`);
  if (best && !parts.some((p) => p.includes(best))) parts.push(`Best was ${best}, keeping ${evalWords(P.eval, side)}.`);
  else parts.push(`You now have ${evalWords(A.eval, side)}.`);
  return parts.join(' ');
}

// Quick verdict on a single move for the in-game coach.
// P/A: {eval, best, pv} before and after the move (best/pv may be missing).
export function coachNote(fenBefore, move, P, A) {
  const side = fenBefore.split(' ')[1];
  const wb = forSide(P.eval, side), wa = forSide(A.eval, side);
  const drop = Math.max(0, wb - wa);
  const c = grade(drop, wb, wa, matedAfter(A.eval, side), move.uci === P.best);
  return { cls: c, text: explain({ c, side, fen: fenBefore, after: move.fen, move, P, A, wb, wa, openingOf: () => null }) };
}
