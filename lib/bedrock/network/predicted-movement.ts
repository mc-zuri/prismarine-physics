// How the client follows an entity the server moves (a boat, a minecart, a mob), with its predicted-movement service
// on: every move, motion and spawn of the entity goes into a history stamped with the client's steady clock, and each
// tick the entity is lerped towards the point of that history a window behind the tick's clock (the window grows with
// the measured gap between moves), then stepped a third of the way there.
import { f } from '../math/float.ts';
import type { Vec3Like } from '../math/rotation.ts';

const NS_PER_MS = 1_000_000;

// An entity's rotation, degrees: x the pitch, y the yaw.
export interface Rot2 {
  x: number;
  y: number;
}

// One history item: a MoveHistoryItem (a move, a spawn's position) or a MotionHistoryItem (a motion, a spawn's
// velocity, a motion hint).
export interface HistoryItem {
  // the stamp (never earlier than the item before it), and the sequence id from the counter every item takes one of
  time: number;
  seq: number;
  motion: boolean;
  // the stamp it was given went back from the item before it
  wentBackwards: boolean;
  // what the item reads as: a move its own position and rotation; a motion the move before it (zero without one)
  pos: Vec3Like;
  rot: Rot2;
  headYaw: number;
  // the move asks to be reached in full (its force-completion bit), or the motion was on the ground: the lerp lands on
  // the item rather than between it and the one before
  full: boolean;
  // the item came from a spawn (AddActor): the first lerp to it puts the entity on its position
  addedActor: boolean;
  // it may start a lerp (a move always; a motion when a move came before it)
  validStart: boolean;
  // a motion's velocity plus the previous motion's when that came after the last move
  totalMotion?: Vec3Like;
}

// A lerped interval: when its value changes it lerps from the old one to the new over three ticks.
export interface LerpedInterval {
  start: number;
  end: number;
  current: number;
  step: number;
}

// RuntimePredictionData: the gaps between the stamps the history was given.
export interface PredictionRuntime {
  pushes: number;
  lastMoveTime: number;
  lastMotionTime: number;
  // the last gap between two items, between two moves, between two motions (ms)
  pairGap: number;
  moveGap: number;
  motionGap: number;
  // the same three, lerped
  intervals: [LerpedInterval, LerpedInterval, LerpedInterval];
  ringSize: number;
  // how often each MovePredictionType came out (0..3 the four lerps, 5 not enough history, 6 no prediction)
  counters: number[];
}

// MovementInterpolatorComponent: the target the entity is stepped towards and the steps left.
export interface Interpolator {
  pos: Vec3Like;
  rot: Rot2;
  headYaw: number;
  positionSteps: number;
  rotationSteps: number;
  headYawSteps: number;
}

// What a tick of the prediction decided (the counter it bumped).
export type PredictionOutcome = 'not-enough-history' | 'no-prediction' | 'interpolated' | 'undecided' | 'disabled';

// The counter the history items take their sequence ids from (a process-global counter in the client).
export interface SequenceCounter {
  next: number;
}
const GLOBAL_SEQUENCE: SequenceCounter = { next: 0 };

export interface PredictedMovementOptions {
  // the entity type's PredictedMovementValues: the window in ticks (2 for boats, minecarts and mobs) and whether it
  // predicts (projectiles) rather than interpolates
  windowTicks?: number;
  predicts?: boolean;
  sequence?: SequenceCounter;
  // when the component was made (the spawn's packet): RuntimePredictionData::reset stamps it as the last move and motion
  time?: number;
  // the entity has a MovementInterpolatorComponent (default): without one Actor::lerpTo sets its position and rotation
  // where each lerp heads at once
  interpolates?: boolean;
  // the fast-math builds before 1.26.20: the window's gap over 50 ms is taken as the gap times 0.02
  fastMath?: boolean;
  // before 1.21.0 the entity stays where it is when there is nothing new to go to: while the edge is held at the item
  // that the last lerp started from, and when it is past the last one; and a lerp from far before its start is done with
  // that start
  waits?: boolean | undefined;
  // the client keeps the history (default): without it (from 1.26.60) each move only sets where the interpolator heads
  history?: boolean;
}

// The entity a tick of the prediction reads and moves: its position, rotation and head yaw, and whether it has the
// on-ground flag (what a resumed history's first item asks: to be reached in full).
export interface FollowedEntity {
  pos: Vec3Like;
  rot: Rot2;
  headYaw?: number;
  onGround?: boolean;
}

function newRuntime(): PredictionRuntime {
  const interval = (): LerpedInterval => ({ start: 0, end: 0, current: 0, step: 0 });
  return { pushes: 0, lastMoveTime: 0, lastMotionTime: 0, pairGap: 0, moveGap: 0, motionGap: 0, intervals: [interval(), interval(), interval()], ringSize: 0, counters: [0, 0, 0, 0, 0, 0, 0] };
}

function newInterpolator(): Interpolator {
  return { pos: { x: 0, y: 0, z: 0 }, rot: { x: 0, y: 0 }, headYaw: 0, positionSteps: 0, rotationSteps: 0, headYawSteps: 0 };
}

// Signed division to whole milliseconds, toward zero.
const toMs = (ns: number): number => Math.trunc(ns / NS_PER_MS);

// An angle as a MoveActorAbsoluteData keeps it: a signed byte of 360/256 degrees, toward zero, read back.
export function quantiseAngle(degrees: number): number {
  let wrapped = f(degrees % 360);
  if (wrapped >= 180) wrapped = f(wrapped - 360);
  if (wrapped < -180) wrapped = f(wrapped + 360);
  return f(Math.trunc(f(wrapped * f(256 / 360))) * f(360 / 256));
}

// The shortest signed turn from `from` to `to`, degrees (sub_1410CFA20).
export function angleDelta(to: number, from: number): number {
  let v = f(f(f(to - from) + 180) % 360);
  if (v < 0) v = f(v + 360);
  v = f(v - 180);
  return v < 180 ? v : f(v - 360);
}

// A rotation lerped the short way round (mce::Math::lerpRotate).
export function lerpRotation(a: number, b: number, t: number): number {
  let wrapped = f(f(f(b - a) + 180) % 360);
  if (wrapped < 0) wrapped = f(wrapped + 360);
  return f(f(f(wrapped + -180) * t) + a);
}

// An angle wrapped into [-180, 180).
export function wrapDegrees(value: number): number {
  let wrapped = f(f(value + 180) % 360);
  if (wrapped < 0) wrapped = f(wrapped + 360);
  return f(wrapped + -180);
}

const isAfter = (item: HistoryItem, than: HistoryItem): boolean => item.time > than.time || (item.time === than.time && item.seq > than.seq);
const isBefore = (item: HistoryItem, than: HistoryItem): boolean => item.time < than.time || (item.time === than.time && item.seq < than.seq);

export class PredictedMovement {
  windowTicks: number;
  predicts: boolean;
  interpolates: boolean;
  fastMath: boolean;
  waits: boolean;
  history: boolean;
  sequence: SequenceCounter;
  // mDisableConditions: bit 0 while the client simulates the entity itself (a boat its rider steers), bit 1 while the
  // service is off
  disabled = 0;
  items: HistoryItem[] = [];
  // the sequence ids of the spawn's items, until a lerp starts from them
  pending: number[] = [];
  lastStart: HistoryItem | null = null;
  lastEnd: HistoryItem | null = null;
  lastMove: HistoryItem | null = null;
  lastMotion: HistoryItem | null = null;
  // mLastCompletedInterpolationSequenceID: the items before it are dropped
  completedSeq = 0;
  runtime: PredictionRuntime = newRuntime();
  interpolator: Interpolator = newInterpolator();
  // the interpolator follows a vehicle its rider controls (mPlayerControlServerVehicle): a dismount leaves from its target
  playerControl = false;
  // a boat before 1.21.0 that has a rider goes to its last item before it stays there
  finishes = false;
  // the head yaw the last lerp reached (a mob's interpolator takes it; this follower keeps it only for the caller)
  lerpedHeadYaw = 0;

  constructor(options: PredictedMovementOptions = {}) {
    this.windowTicks = options.windowTicks ?? 2;
    this.predicts = !!options.predicts;
    this.interpolates = options.interpolates ?? true;
    this.fastMath = !!options.fastMath;
    this.waits = !!options.waits;
    this.history = options.history ?? true;
    this.sequence = options.sequence ?? GLOBAL_SEQUENCE;
    this.runtime.lastMoveTime = this.runtime.lastMotionTime = options.time ?? 0;
  }

  // A copy that shares nothing with this one but the sequence counter.
  clone(): PredictedMovement {
    const copy = new PredictedMovement({ windowTicks: this.windowTicks, predicts: this.predicts, interpolates: this.interpolates, fastMath: this.fastMath, waits: this.waits, history: this.history, sequence: this.sequence });
    const items = new Map<HistoryItem, HistoryItem>();
    const item = (it: HistoryItem | null): HistoryItem | null => {
      if (!it) return null;
      let c = items.get(it);
      if (!c) items.set(it, (c = structuredClone(it)));
      return c;
    };
    copy.disabled = this.disabled;
    copy.finishes = this.finishes;
    copy.items = this.items.map((it) => item(it)!);
    copy.pending = [...this.pending];
    copy.lastStart = item(this.lastStart);
    copy.lastEnd = item(this.lastEnd);
    copy.lastMove = item(this.lastMove);
    copy.lastMotion = item(this.lastMotion);
    copy.completedSeq = this.completedSeq;
    copy.runtime = structuredClone(this.runtime);
    copy.interpolator = structuredClone(this.interpolator);
    copy.playerControl = this.playerControl;
    copy.lerpedHeadYaw = this.lerpedHeadYaw;
    return copy;
  }

  // Whether a packet's move or motion goes into the history (the service is on and nothing disables it).
  get accepting(): boolean {
    return this.history && this.disabled === 0;
  }

  // The stamp an item gets against the newest one: never earlier, with the gap (ms) and whether it went back.
  private stampAgainstBack(time: number): { time: number; gap: number; wentBackwards: boolean } {
    const back = this.items[this.items.length - 1];
    if (!back) return { time, gap: 0, wentBackwards: false };
    return { time: time <= back.time ? back.time : time, gap: toMs(time - back.time), wentBackwards: time < back.time };
  }

  private head(time: number): { time: number; seq: number; wentBackwards: boolean } {
    const stamp = this.stampAgainstBack(time);
    return { time: stamp.time, seq: ++this.sequence.next, wentBackwards: stamp.wentBackwards };
  }

  private moveItem(pos: Vec3Like, rot: Rot2, headYaw: number, full: boolean, addedActor: boolean, time: number): HistoryItem {
    return { ...this.head(time), motion: false, pos: { x: f(pos.x), y: f(pos.y), z: f(pos.z) }, rot: { x: rot.x, y: rot.y }, headYaw, full, addedActor, validStart: true };
  }

  private motionItem(motion: Vec3Like, onGround: boolean, time: number): HistoryItem {
    const head = this.head(time);
    const prevMove = this.lastMove;
    const prevMotion = this.lastMotion;
    let total = { x: f(motion.x), y: f(motion.y), z: f(motion.z) };
    if (prevMove && prevMotion && isAfter(prevMotion, prevMove) && prevMotion.totalMotion) {
      total = { x: f(total.x + prevMotion.totalMotion.x), y: f(total.y + prevMotion.totalMotion.y), z: f(total.z + prevMotion.totalMotion.z) };
    }
    return {
      ...head,
      motion: true,
      pos: prevMove ? { ...prevMove.pos } : { x: 0, y: 0, z: 0 },
      rot: prevMove ? { ...prevMove.rot } : { x: 0, y: 0 },
      headYaw: prevMove ? prevMove.headYaw : 0,
      full: onGround,
      addedActor: prevMove ? prevMove.addedActor : false,
      validStart: !!prevMove,
      totalMotion: total,
    };
  }

  // HistoryCache::_addHistoryItem: appended; a spawn's item queues its sequence id; the newest move or motion noted.
  private push(item: HistoryItem): void {
    this.items.push(item);
    if (item.addedActor) this.pending.push(item.seq);
    if (item.motion) this.lastMotion = item;
    else this.lastMove = item;
  }

  // The listener after each addHistory: with two items or more, the gaps between the newest and the one before (and
  // since the last move, or motion) go into the lerped intervals.
  private updateRuntime(): void {
    const size = this.items.length;
    if (size < 2) return;
    const last = this.items[size - 1]!;
    const prev = this.items[size - 2]!;
    const rt = this.runtime;
    if (!last.wentBackwards && !prev.wentBackwards) {
      if (last.motion) {
        rt.motionGap = toMs(last.time - rt.lastMotionTime);
        lerpInterval(rt.intervals[2], rt.motionGap);
        rt.lastMotionTime = last.time;
      } else {
        rt.moveGap = toMs(last.time - rt.lastMoveTime);
        lerpInterval(rt.intervals[1], rt.moveGap);
        rt.lastMoveTime = last.time;
      }
      rt.pairGap = toMs(last.time - prev.time);
      lerpInterval(rt.intervals[0], rt.pairGap);
    }
    rt.ringSize = size;
    rt.pushes++;
  }

  // A move of the entity (MoveActorDelta merged with the last absolute data, or MoveActorAbsolute), stamped with the
  // packet's receive time. `rot` and `headYaw` are what the packet's bytes unpack to.
  addMove(pos: Vec3Like, rot: Rot2, headYaw: number, full: boolean, time: number): void {
    this.push(this.moveItem(pos, rot, headYaw, full, false, time));
    this.updateRuntime();
  }

  // The entity's spawn (AddActor): its position as a spawn's move, then its velocity as a motion.
  addActor(pos: Vec3Like, rot: Rot2, headYaw: number, velocity: Vec3Like, time: number): void {
    if (!this.history) return;
    this.push(this.moveItem(pos, rot, headYaw, false, true, time));
    this.push(this.motionItem(velocity, false, time));
    this.updateRuntime();
  }

  // A motion of the entity (SetActorMotion: not on the ground; MotionPredictionHints: the packet's on-ground).
  addMotion(motion: Vec3Like, onGround: boolean, time: number): void {
    this.push(this.motionItem(motion, onGround, time));
    this.updateRuntime();
  }

  // PredictedMovementComponent::reset, which the system runs every tick the client simulates the entity itself: the
  // history cleared, the gaps measured from `time` (the tick's clock, both reads), the interpolator stopped.
  reset(time: number): void {
    this.disabled |= 1;
    const rt = newRuntime();
    rt.lastMoveTime = time;
    rt.lastMotionTime = time;
    this.runtime = rt;
    this.interpolator = newInterpolator();
    this.playerControl = false;
    this.items = [];
    this.pending = [];
    this.lastMove = null;
    this.lastMotion = null;
    this.lastStart = null;
    this.lastEnd = null;
  }

  // What a boat that the client had of its own before 1.20.60 does when its rider leaves it: the moves are forgotten, but
  // not when the last one came.
  forget(): void {
    this.items = [];
    this.pending = [];
    this.lastStart = null;
    this.lastEnd = null;
  }

  // One tick of PredictedMovementSystem for the entity at `now` (the tick's clock read). `clientPredicted`: its rider
  // simulates it (the history is reset); `playerControl`: its rider controls it though the server moves it. The tick
  // after the client stopped simulating it, its own position goes into the history first. Returns what the lerp
  // decided, and the position a spawn's first lerp puts the entity on (or, without an interpolator, the position and
  // rotation the lerp put it on).
  tick(now: number, entity: FollowedEntity, clientPredicted = false, playerControl = false): { outcome: PredictionOutcome; setPos?: Vec3Like; setRot?: Rot2 } {
    if (clientPredicted) {
      this.reset(now);
      return { outcome: 'disabled' };
    }
    this.playerControl = playerControl;
    if (!this.history) return { outcome: 'disabled' };
    if (this.disabled & 1) {
      this.disabled &= ~1;
      const rot = { x: quantiseAngle(entity.rot.x), y: quantiseAngle(entity.rot.y) };
      this.addMove(entity.pos, rot, entity.headYaw === undefined ? 0 : quantiseAngle(entity.headYaw), !!entity.onGround, now);
    }
    const wasClear = (this.disabled & 0xfd) === 0;
    this.disabled &= ~2;
    if (!wasClear) return { outcome: 'disabled' };
    return this.tickNextPosition(now);
  }

  // PredictedMovementComponent::tickNextPosition: the intervals step, the lerp is decided, and the history before the
  // last completed item is dropped.
  tickNextPosition(now: number): { outcome: PredictionOutcome; setPos?: Vec3Like; setRot?: Rot2 } {
    for (const interval of this.runtime.intervals) {
      const step = ++interval.step;
      if (step < 3) interval.current = interval.start + Math.trunc(f(f(interval.end - interval.start) * f(step / 3)));
      else {
        interval.step = 3;
        interval.current = interval.end;
      }
    }
    const decided = this.tryInterpolate(now);
    if (decided.outcome === 'undecided') return decided;
    if (decided.outcome === 'not-enough-history') this.count(5);
    else if (decided.outcome === 'no-prediction') this.count(6);
    if (this.lastStart) this.pruneHistory(this.completedSeq);
    return decided;
  }

  private count(type: number): void {
    this.runtime.counters[type] = (this.runtime.counters[type] ?? 0) + 1;
  }

  // The window (ms) the lerp plays the history behind the clock: the type's ticks, stretched by the lerped gap between
  // moves (or the last gap between items, for a type that predicts) over 50 ms, 1 to 8 times.
  windowMs(): number {
    const base = Math.trunc(f(f(Math.trunc(this.windowTicks)) * 50));
    const gap = this.predicts ? this.runtime.pairGap : this.runtime.intervals[1].current;
    let scale = 0;
    if (gap !== 0) {
      const scaled = this.fastMath ? f(f(gap | 0) * f(0.02)) : f(f(gap | 0) / 50);
      scale = scaled > 8 ? 8 : Math.max(scaled, 1);
    }
    return Math.max(base, Math.trunc(f(f(base) * scale)));
  }

  // _tryInterpolate: the newest item at or before the window's edge starts the lerp and the first one after it at or
  // past the edge ends it; the factor is how far the edge is between them, in whole milliseconds.
  private tryInterpolate(now: number): { outcome: PredictionOutcome; setPos?: Vec3Like; setRot?: Rot2 } {
    const items = this.items;
    const at = (i: number): HistoryItem => items[i]!;
    const floor = this.lastStart ? this.lastStart.time : -Infinity;
    const edge = Math.max(floor, now - this.windowMs() * NS_PER_MS);
    let found: HistoryItem | null = null;
    for (const item of items) {
      if (!item.validStart) continue;
      if (!(item.time <= edge)) break;
      found = item;
    }
    if (!found) {
      if (this.lastStart && !(this.lastStart.time >= edge)) found = this.lastStart;
      if (!found && items.length === 2 && at(0).validStart) found = at(0);
      if (!found) return { outcome: 'not-enough-history' };
    }
    let start: HistoryItem = found;
    let end: HistoryItem | null = null;
    for (const item of items) {
      if (!isAfter(item, start)) continue;
      end = item;
      if (item.time >= edge) break;
    }
    if (this.waits && (end ? start === this.lastStart && edge === start.time : this.lastEnd && !(this.finishes && this.completedSeq < this.lastEnd.seq))) {
      if (!end) this.pruneHistory(start.seq);
      return { outcome: 'undecided' };
    }
    if (!end && this.lastEnd && items.length > 0) {
      let i = 0;
      while (i < items.length && isBefore(at(i), this.lastEnd) && !at(i).validStart) i++;
      if (i < items.length) {
        start = at(i);
        if (i + 1 < items.length) end = at(i + 1);
      }
    }
    if (!end && items.length > 0) {
      let i = 0;
      let left = items.length;
      while (left !== 0 && isBefore(at(i), start)) {
        i++;
        left--;
      }
      // (the client reads one past the history here)
      if (left === 0) return { outcome: 'undecided' };
      if (i + 1 < items.length) end = at(i + 1);
    }
    if (!end && !this.lastStart && !this.lastEnd && items.length >= 2 && at(0).validStart) {
      start = at(0);
      end = at(1);
    }
    if (!end) return { outcome: 'no-prediction' };

    const t0 = start.time;
    const t1 = end.time;
    let factor = 1;
    if (!end.full) {
      const span = toMs(t1 - t0);
      const lo = toMs(edge - t0);
      let ratio = 1;
      if (lo <= span) ratio = f(f(lo) / f(span));
      // (two items less than a millisecond apart are not lerped across)
      factor = t1 - t0 + 999_999 >= 1_999_999 || t1 - t0 + 999_999 < 0 ? ratio : 1;
    }
    let dx = f(end.pos.x - start.pos.x);
    let dy = f(end.pos.y - start.pos.y);
    let dz = f(end.pos.z - start.pos.z);
    let dPitch = angleDelta(end.rot.x, start.rot.x);
    let dYaw = angleDelta(end.rot.y, start.rot.y);
    let dHead = angleDelta(end.headYaw, start.headYaw);
    if (!end.full) {
      dx = f(dx * factor);
      dy = f(dy * factor);
      dz = f(dz * factor);
      dPitch = f(dPitch * factor);
      dYaw = f(dYaw * factor);
      dHead = f(dHead * factor);
    }
    let setPos: Vec3Like | undefined;
    if (start.addedActor && this.pending.length && this.pending[0] === start.seq) {
      this.pending.shift();
      if (end.addedActor && this.pending.length && this.pending[0] === end.seq) this.pending.shift();
      setPos = { ...start.pos };
    }
    // Actor::lerpTo: three steps to the lerped point (the head yaw only for a mob, which this does not follow); without
    // an interpolator, the point itself (Actor::setPos, then setRot)
    const it = this.interpolator;
    it.pos = { x: f(start.pos.x + dx), y: f(start.pos.y + dy), z: f(start.pos.z + dz) };
    it.rot = { x: f(start.rot.x + dPitch), y: f(start.rot.y + dYaw) };
    it.headYaw = 0;
    it.headYawSteps = 0;
    it.positionSteps = this.interpolates ? 3 : 0;
    it.rotationSteps = this.interpolates ? 3 : 0;
    this.lerpedHeadYaw = f(start.headYaw + dHead);
    this.count((start.motion ? 2 : 0) + (end.motion ? 1 : 0));
    this.completedSeq = start.seq + (f((this.waits ? Math.abs(factor) : factor) + f(1.1920929e-7)) < 1 ? 0 : 1);
    this.lastStart = start;
    this.lastEnd = end;
    if (!this.interpolates) return { outcome: 'interpolated', setPos: { ...it.pos }, setRot: { x: wrapDegrees(it.rot.x), y: wrapDegrees(it.rot.y) } };
    return setPos ? { outcome: 'interpolated', setPos } : { outcome: 'interpolated' };
  }

  // HistoryCache::pruneHistory: the items, and the queued spawn ids, before `seq` are dropped.
  pruneHistory(seq: number): void {
    while (this.items.length && this.items[0]!.seq < seq) this.items.shift();
    while (this.pending.length && this.pending[0]! < seq) this.pending.shift();
  }

  // MovementInterpolatorSystem::tickClient: the entity stepped towards the target (the last step lands on it), z then
  // x then y; the rotation likewise. Returns the new position and rotation, and the rotation before it: Actor::setRot
  // moves that by what the wrap takes from the new one, its rounding too.
  step(pos: Vec3Like, rot: Rot2): { pos: Vec3Like; rot: Rot2; rotPrev: Rot2 } {
    const it = this.interpolator;
    let next = { x: pos.x, y: pos.y, z: pos.z };
    const steps = it.positionSteps;
    if (steps > 0) {
      if (steps === 1) next = { ...it.pos };
      else {
        const t = f(1 / steps);
        next.z = f(f(f(it.pos.z - pos.z) * t) + pos.z);
        next.x = f(f(f(it.pos.x - pos.x) * t) + pos.x);
        next.y = f(f(f(it.pos.y - pos.y) * t) + pos.y);
      }
      it.positionSteps = steps - 1;
    }
    let nextRot = { x: rot.x, y: rot.y };
    let rotPrev = { x: rot.x, y: rot.y };
    const rotSteps = it.rotationSteps;
    if (rotSteps > 0) {
      const t = f(1 / rotSteps);
      const target = rotSteps === 1 ? it.rot : { x: lerpRotation(rot.x, it.rot.x, t), y: lerpRotation(rot.y, it.rot.y, t) };
      // (Actor::setRot keeps the rotation wrapped)
      nextRot = { x: wrapDegrees(target.x), y: wrapDegrees(target.y) };
      rotPrev = { x: wrapDegrees(f(f(nextRot.x - target.x) + rot.x)), y: wrapDegrees(f(f(nextRot.y - target.y) + rot.y)) };
      it.rotationSteps = rotSteps - 1;
    }
    return { pos: next, rot: nextRot, rotPrev };
  }
}

// A lerped interval takes a new value: from its old end, over three ticks; the same value leaves it as it is.
function lerpInterval(interval: LerpedInterval, value: number): void {
  if (interval.end === value) return;
  interval.start = interval.end;
  interval.end = value;
  interval.step = 0;
}
