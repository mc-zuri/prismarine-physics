// A local player's session: its ticks, the history they leave, and the server's movement packets applied on the
// tick they take effect. The same session serves a live client and a recording's replay.
//
//   const session = new BedrockSession({ physics, world })
//   session.handlePacket(name, params)   // a packet as bedrock-protocol decodes it; takes effect next tick
//   session.tick(state, frame)           // one tick: the packets due, then the simulation
//
// `state` is the player (a PlayerState or the same shape) and `frame` the tick's inputs: { t, control, yaw?, pitch?,
// bedrockYaw?, bedrockPitch?, riptideLaunch?, spinHits?, fireworkUsed?, usingItem?, itemUseStarted?, bigWaveRolls? }. The session keeps each tick's frame and the state after it, so a correction stamped for
// an earlier tick is installed there and the ticks since are simulated again with their inputs.
//
// The actions (teleport, correct, movementAttribute, actorFlags) are callable directly, for a caller that decides
// itself which tick a packet takes effect on.
import { f } from '../math/float.ts'
import { GLIDE_BOOST_RATE } from '../movement/movement-effects.ts'
import type { Control, Player, World } from '../types.ts'
import { ACTOR_FLAG_NAMES, MoveMode, setInterpolationTarget, type ActorFlags, type MoveCorrection, type Teleport } from './corrections.ts'
import { sanitizeHistorySize } from './history.ts'
import { BedrockRewind, cloneState, type Frame } from './rewind.ts'

// a roll over every big-wave probability
const CALM_ROLL = 0.99999994

// A teleport at least this far starts the history over; a nearer one is filed on it.
const FAR_TELEPORT = 16
// A correction that agrees with the history within this squared distance (position and velocity) changes nothing.
const DIVERGENCE = f(0.0000099999997)
// How far a vehicle's turn may differ from the frame's, in degrees.
const TURNED = 0.01

// What the session needs of the physics object.
export interface SessionPhysics {
  eyeHeight: number
  movementSpeedAttribute: string
  simulatePlayer (state: Player, world: World): unknown
  handleTeleport (state: Player, teleport: Teleport): void
  applyCorrection (state: Player, correction: MoveCorrection): void
  applyMotion (state: Player, motion: { x: number, y: number, z: number }): void
  olderFlags?: 'lower' | 'without climbing' | undefined
  setMovementAttribute (state: Player, attribute: { base: number, current?: number, sprintStartedSince?: boolean, inferBase?: boolean }): void
  setActorFlags (state: Player, flags: ActorFlags): void
}

// One tick's inputs: the tick number, the control state, the rotation, and a riptide launch and the mobs the spin hit.
export interface TickFrame extends Frame {
  control?: Control | undefined
  yaw?: number | undefined
  pitch?: number | undefined
  bedrockYaw?: number | undefined
  bedrockPitch?: number | undefined
  riptideLaunch?: number | undefined
  spinHits?: number | undefined
  fireworkUsed?: boolean | undefined
  usingItem?: boolean | undefined
  itemUseStarted?: boolean | undefined
  // the big-wave rolls the client drew on the tick, in order (a recording's), for a tick simulated again too
  bigWaveRolls?: number[] | undefined
}

// A movement correction with the tick it is stamped for.
export interface StampedCorrection extends MoveCorrection { tick: number, dx: number, dy: number, dz: number, yaw?: number | undefined }
// A movement attribute with its tick: the value without the sprint boost, and the current one.
export interface StampedAttribute { tick: number, walk: number, current: number, inferBase?: boolean }
// Restated actor flags with their tick.
export type StampedFlags = ActorFlags & { tick: number }
// The effect levels the engine reads, by the effect's id on the wire.
export const EFFECT_FIELDS: Readonly<Record<number, 'speed' | 'slowness' | 'jumpBoost' | 'blindness' | 'levitation' | 'slowFalling' | 'weaving'>> = {
  1: 'speed', 2: 'slowness', 8: 'jumpBoost', 15: 'blindness', 24: 'levitation', 27: 'slowFalling', 33: 'weaving'
}
// A mob effect's level (0: removed) on the player field it sets, with the tick it is stamped for (0: not stamped) and
// its ticks (none, or a negative count: it lasts until removed).
export interface StampedEffect { tick: number, field: EffectField, level: number, duration?: number | undefined }
// A level field a mob effect sets.
export type EffectField = typeof EFFECT_FIELDS[number]

// A mob effect as the client runs it: from the frame it takes effect on, its level (0: removed) and its last tick
// (none: until the next change).
export interface EffectEvent { frame: number, level: number, end?: number | undefined }

// The level an effect's events give tick `t`: the latest event taking effect by then, 0 once its duration ran out;
// undefined before the first.
export function effectLevel (events: readonly EffectEvent[], t: number): number | undefined {
  let level: number | undefined
  for (const event of events) {
    if (event.frame > t) break
    level = event.end !== undefined && t > event.end ? 0 : event.level
  }
  return level
}

// A glide boost the server grants (a firework used while gliding): its ticks (-1 without end) and the tick it is
// stamped for.
export interface StampedGlideBoost { tick: number, duration: number }

// What is left of a movement effect `ticks` after its stamp (-1 lasts), counting down `rate` a tick.
export function agedDuration (duration: number, ticks: number, rate = 1): number {
  if (duration === -1 || ticks <= 0) return duration
  return Math.max(duration - ticks * rate, 0)
}
// A motion with the tick it is stamped for (0: not stamped).
export interface StampedMotion { tick: number, x: number, y: number, z: number }

type Id = bigint | number | string | null | undefined

function distanceSquared (a: { x: number, y: number, z: number }, b: { x: number, y: number, z: number }): number {
  const dx = f(a.x - b.x)
  const dy = f(a.y - b.y)
  const dz = f(a.z - b.z)
  return f(f(f(dz * dz) + f(f(dy * dy) + f(dx * dx))))
}

function sameId (a: Id, b: Id): boolean {
  return a !== undefined && a !== null && b !== undefined && b !== null && BigInt(a) === BigInt(b)
}

// A local player's session: its ticks, their history, and the server's movement packets applied on the tick they take
// effect.
export class BedrockSession {
  physics: SessionPhysics
  world: World
  eyeHeight: number
  step: (state: Player, frame: TickFrame) => void
  rewind: BedrockRewind<Player>
  // the oldest tick of the client's own history: only a far teleport clears it
  ringOldest = -Infinity
  // the tick the server had for the last near teleport, while the replay history starts over at it
  teleportTick: number | undefined
  // the player as that teleport left it
  teleportedTo: Player | undefined
  // a correction or a motion was filed since the last tick: what is corrected after it is filed without a comparison
  pending = false
  // the packets not yet applied, by the tick they apply on
  scheduled: Array<{ at: number, run: (state: Player) => void }> = []
  localRuntimeId: Id = null
  // the mob effects the server sent, by the level field they set
  effects = new Map<EffectField, EffectEvent[]>()
  pendingAttribute: { attribute: StampedAttribute } | null = null
  // the last position the server moved the local player to (MoveActorDelta's axes it left out)
  lastServerMove: { x?: number | undefined, y?: number | undefined, z?: number | undefined } | undefined

  constructor ({ physics, world, history = 16, step }: { physics: SessionPhysics, world: World, history?: number, step?: (state: Player, frame: TickFrame) => void }) {
    this.physics = physics
    this.world = world
    this.eyeHeight = physics.eyeHeight
    this.step = step || ((state, frame) => this.simulate(state, frame))
    this.rewind = new BedrockRewind<Player>({ step: (state, frame) => this.simulateAgain(state, frame as unknown as TickFrame), history })
  }

  // One tick with the frame's inputs.
  simulate (state: Player, frame: TickFrame): void {
    if (typeof frame.bedrockYaw === 'number') state.bedrockYaw = frame.bedrockYaw
    if (typeof frame.bedrockPitch === 'number') state.bedrockPitch = frame.bedrockPitch
    if (typeof frame.yaw === 'number') state.yaw = frame.yaw
    if (typeof frame.pitch === 'number') state.pitch = frame.pitch
    if (frame.control) state.control = frame.control
    if (typeof frame.riptideLaunch === 'number') state.riptideLaunch = frame.riptideLaunch
    if (typeof frame.spinHits === 'number') state.spinHits = frame.spinHits
    if (typeof frame.fireworkUsed === 'boolean') state.fireworkUsed = frame.fireworkUsed
    if (typeof frame.usingItem === 'boolean') state.usingItem = frame.usingItem
    if (typeof frame.itemUseStarted === 'boolean') state.itemUseStarted = frame.itemUseStarted
    state.lastOnGround = state.onGround
    for (const [field, events] of this.effects) {
      const level = effectLevel(events, frame.t)
      if (level !== undefined) state[field] = level
    }
    const roll = state.bigWaveRoll
    if (frame.bigWaveRolls) {
      const rolls = frame.bigWaveRolls
      let next = 0
      state.bigWaveRoll = () => rolls[next++] ?? CALM_ROLL
    }
    this.physics.simulatePlayer(state, this.world)
    if (roll) state.bigWaveRoll = roll
    else delete state.bigWaveRoll
  }

  // A tick of the history once more, after a correction.
  simulateAgain (state: Player, frame: TickFrame): void {
    const st = state.bedrock || (state.bedrock = {})
    st.again = true
    this.step(state, frame)
    delete st.again
  }

  // Files the tick's frame, runs `before(state)`, then the packets due on this tick, then the simulation, and keeps
  // the state after it.
  tick (state: Player, frame: TickFrame, before?: (state: Player) => void): Player {
    this.rewind.push(frame)
    if (before) before(state)
    this.pending = false
    this.runDue(state, frame.t)
    this.simulate(state, frame)
    this.rewind.snapshot(frame.t, state)
    return state
  }

  // Runs `run(state)` at the start of tick `at` (by default the next tick simulated).
  schedule (run: (state: Player) => void, at = -Infinity): void {
    this.scheduled.push({ at, run })
    this.scheduled.sort((x, y) => x.at - y.at)
  }

  runDue (state: Player, t: number): void {
    for (let next = this.scheduled[0]; next && next.at <= t; next = this.scheduled[0]) {
      this.scheduled.shift()
      next.run(state)
    }
  }

  // ---- the actions -----------------------------------------------------------------------------------------------

  // A teleport of the local player on tick `t`. A far one clears the client's history; the replay history starts over
  // either way, since a re-simulation cannot re-apply a teleport.
  teleport (state: Player, t: number, teleport: Teleport): void {
    const far = Math.hypot(teleport.x - state.pos.x, teleport.y - this.eyeHeight - state.pos.y, teleport.z - state.pos.z) >= FAR_TELEPORT
    if (far) this.ringOldest = t
    this.teleportTick = far || !teleport.tick ? undefined : teleport.tick
    this.physics.handleTeleport(state, teleport)
    this.teleportedTo = this.teleportTick === undefined ? undefined : cloneState(state)
    this.rewind.reset(t)
  }

  // Restores the state after `tick`, runs `install` on it and simulates the ticks since again, in the vehicle the player
  // rides now: getting on or off is not simulated again, so a state kept before the mount (or in another vehicle) is
  // taken with the vehicle the player is in, and one kept in a vehicle it steers with its simulated state.
  rewindTo (tick: number, state: Player, install: (state: Player) => void): void {
    const riding = state.vehicle
    this.rewind.rewindTo(tick, state, s => {
      if (!riding) delete s.vehicle
      // a vehicle the server moves is not simulated again: the rider sits on it where it is now
      else if (!s.vehicle || s.vehicle.id !== riding.id || !riding.predicted) s.vehicle = riding
      install(s)
    })
  }

  // A movement correction: installed on the frame after its tick, and every tick since simulated again.
  correct (state: Player, correction: StampedCorrection): void {
    // one with the server's word of after a near teleport: from there the ticks can be simulated again
    if (correction.tick < this.rewind.oldest) this.rewind.oldest = correction.tick
    this.pending = true
    const st = state.bedrock
    const teleported = !!st && !!(st.teleported || st.teleportCorrected)
    this.rewindTo(correction.tick, state, () => this.physics.applyCorrection(state, correction))
    // the teleport is still reported, but the tick is no longer cut short by it
    if (teleported) Object.assign(state.bedrock!, { teleported: false, teleportCorrected: true })
  }

  // A mob effect on the player (its level; 0 when removed). It takes effect on the frame after its stamp (unstamped,
  // on the tick it lands on): a frame already simulated is simulated again with it, and every tick since, when it
  // changes the effect the player has now; a frame to come picks it up when it is simulated. The client counts its
  // duration down itself: it lasts through the tick before that frame plus its duration, an unstamped one a tick less (1.19.80.2 pf_effects).
  effect (state: Player, effect: StampedEffect): void {
    const frame = effect.tick > 0 ? effect.tick + 1 : this.rewind.current
    const timed = effect.level > 0 && typeof effect.duration === 'number' && effect.duration >= 0
    const events = this.effects.get(effect.field) || []
    const before = [...events]
    const at = events.findIndex(event => event.frame > frame)
    events.splice(at < 0 ? events.length : at, 0, { frame, level: effect.level, end: timed ? frame - (effect.tick > 0 ? 1 : 2) + effect.duration! : undefined })
    // what came before the history can no longer be simulated again: only the last such event still counts
    while (events.length > 1 && events[1]!.frame <= this.rewind.current - this.rewind.history) events.shift()
    this.effects.set(effect.field, events)
    // an attribute that lands with it is read with the effect it has
    const level = effectLevel(events, this.rewind.current)
    if (level !== undefined) state[effect.field] = level
    // it asks for the ticks since its frame to be simulated again only when it changes the effect as it stands now (an
    // effect it adds is absent or at another level, one it removes is still there); a refresh, or the removal of one
    // that ran out, just joins the history, for a later rewind to pick up
    if (effectLevel(before, this.rewind.current) === effect.level) return
    // then the ticks since its frame are simulated again only where it changes the level they had
    for (let t = frame; t < this.rewind.current; t++) {
      if (effectLevel(events, t) === effectLevel(before, t)) continue
      this.rewindTo(frame - 1, state, () => {})
      return
    }
  }

  // A correction of the vehicle the player steers: its position, velocity and ground flag, installed on the frame after
  // its tick, and every tick since simulated again.
  correctVehicle (state: Player, correction: StampedCorrection): void {
    this.rewindTo(correction.tick, state, () => {
      const vehicle = state.vehicle
      if (!vehicle) return
      vehicle.pos.set(f(correction.x), f(correction.y), f(correction.z))
      vehicle.box = undefined
      vehicle.vel.set(f(correction.dx), f(correction.dy), f(correction.dz))
      vehicle.onGround = correction.onGround
      if (correction.yaw !== undefined) vehicle.yaw = f(correction.yaw)
    })
  }

  // Whether a vehicle correction is filed: as a player's, against the vehicle of the frame of its tick, its turn too;
  // not one of a tick before the player rode (1.26.51.1 protocol.horse_jump).
  vehicleCorrectionFiles (state: Player, correction: StampedCorrection): boolean {
    if (!state.vehicle || !state.vehicle.predicted) return false
    const oldest = Math.max(this.rewind.oldest, this.rewind.current - this.rewind.history + 1)
    if (correction.tick < oldest) return false
    const vehicle = this.rewind.snapshots.get(correction.tick)?.vehicle
    if (!vehicle) return false
    const position = { x: f(correction.x), y: f(correction.y), z: f(correction.z) }
    const velocity = { x: f(correction.dx), y: f(correction.dy), z: f(correction.dz) }
    return !!vehicle.onGround !== !!correction.onGround ||
      distanceSquared(position, vehicle.pos) > DIVERGENCE ||
      distanceSquared(velocity, vehicle.vel) > DIVERGENCE ||
      (correction.yaw !== undefined && Math.abs(((correction.yaw - vehicle.yaw) % 360 + 540) % 360 - 180) > TURNED)
  }

  // A glide boost: when it turns the boost on or off, installed on the frame after its tick and every tick since
  // simulated again; otherwise what is left, aged from its tick, on the history frames since and on the player about
  // to simulate the current tick.
  glideBoost (state: Player, boost: StampedGlideBoost): void {
    const active = boost.duration === -1 || boost.duration > 0
    const held = (state.fireworkRocketDuration || 0) !== 0
    if (boost.tick > 0 && active !== held) {
      this.rewindTo(boost.tick, state, s => { s.fireworkRocketDuration = boost.duration })
      return
    }
    if (boost.tick <= 0) {
      state.fireworkRocketDuration = boost.duration
      return
    }
    for (const [tick, frame] of this.rewind.snapshots) {
      if (tick >= boost.tick) frame.fireworkRocketDuration = agedDuration(boost.duration, tick - boost.tick, GLIDE_BOOST_RATE)
    }
    state.fireworkRocketDuration = agedDuration(boost.duration, this.rewind.current - 1 - boost.tick, GLIDE_BOOST_RATE)
  }

  // A motion the server sets (a knockback): the velocity, installed live; a stamped one is also installed on the frame
  // after its tick (no earlier than the history) and every tick since simulated again.
  motion (state: Player, motion: StampedMotion): void {
    if (motion.tick > 0) {
      this.rewindTo(motion.tick, state, () => this.physics.applyMotion(state, motion))
      this.pending = true
    } else this.physics.applyMotion(state, motion)
  }

  // A movement attribute: installed on the player and on the history frames from its tick, so a later correction
  // re-simulates with it. It does not re-simulate itself: the client's update replaces the attribute's modifiers with
  // the packet's, so a sprint the player started after its tick loses the boost the packet does not carry (Soul Speed
  // leaving under a sprint: the physics_features recordings of 1.21.132 and 1.26.51). Not when the player started and
  // stopped a sprint on that very tick: the next start keeps its boost (c_move_release_forward_keep_sprint of 1.26.60).
  movementAttribute (state: Player, attribute: StampedAttribute): void {
    const actions = this.rewind.snapshots.get(attribute.tick)?.bedrock?.actions
    const sprintStartedSince = !!actions && actions.has('startSprinting') && actions.has('stopSprinting')
    this.physics.setMovementAttribute(state, { base: attribute.walk, current: attribute.current, sprintStartedSince, inferBase: !!attribute.inferBase })
    const key = this.physics.movementSpeedAttribute
    const walk = state.attributes![key]
    for (const [tick, frame] of this.rewind.snapshots) {
      if (tick >= attribute.tick) frame.attributes = { ...(frame.attributes || {}), [key]: { ...walk } }
    }
  }

  // Restated actor flags: compared with the history frame of their tick (no earlier than the client's history) and
  // written to the player only where they differ, so the player's own later changes stand. What is written also goes
  // into the frame of the tick before the current one: that frame stands for the start of the current tick, after the
  // packets that landed between the ticks, which is what a later restatement is compared with.
  actorFlags (state: Player, flags: StampedFlags): void {
    const frame = this.rewind.snapshots.get(Math.max(flags.tick, this.ringOldest))
    const changed: ActorFlags = {}
    for (const name of [...ACTOR_FLAG_NAMES, 'height'] as const) {
      const value = flags[name]
      if (value === undefined) continue
      const known = frame && frame.bedrock ? frame.bedrock[name === 'height' ? 'poseHeight' : name] : undefined
      if (frame && known === value) continue
      ;(changed as Record<string, unknown>)[name] = value
    }
    // (a width sizes the box again whether or not it is the one the player has)
    if (flags.width !== undefined) changed.width = flags.width
    if (!Object.keys(changed).length) return
    if (flags.whole) changed.whole = true
    this.physics.setActorFlags(state, changed)
    // the tick's frame is taken after the packets that land between ticks: a later restatement compares with this
    const view = this.rewind.snapshots.get(this.rewind.current - 1)
    if (view) this.physics.setActorFlags(view, changed)
  }

  // Whether a correction is filed: one stamped before the history is refused, one that agrees with the frame of its
  // tick (the ground flag, and the position and velocity within 1e-5 squared) is dropped, and one with no frame is
  // filed. One for the tick just simulated, whose next frame the client has not taken yet, is compared with the `live`
  // player instead: what the packets since that tick changed counts (a dimension change's move).
  // One of after a near teleport is filed while the frames of its tick are of before it. So is one after another
  // correction or motion that has landed since the last tick.
  correctionFiles (correction: StampedCorrection, live?: Player): boolean {
    if (correction.tick < this.rewind.current - this.rewind.history + 1) return false
    const early = correction.tick < this.rewind.oldest
    if (early && (this.teleportTick === undefined || correction.tick <= this.teleportTick)) return false
    // the frame of the teleport is of after it
    if (this.pending || (early && correction.tick < this.rewind.oldest - 1)) return true
    const frame = early ? this.teleportedTo : live && correction.tick >= this.rewind.current - 1 ? live : this.rewind.snapshots.get(correction.tick)
    if (!frame) return true
    const eye = f(this.eyeHeight)
    const position = { x: f(correction.x), y: f(f(correction.y) - eye), z: f(correction.z) }
    const velocity = { x: f(correction.dx), y: f(correction.dy), z: f(correction.dz) }
    return !!frame.onGround !== !!correction.onGround ||
      distanceSquared(position, frame.pos) > DIVERGENCE ||
      distanceSquared(velocity, frame.vel) > DIVERGENCE
  }

  // ---- packets -----------------------------------------------------------------------------------------------------

  // A packet as bedrock-protocol decodes it. The local player's movement packets are scheduled for the next tick and
  // return true; anything else returns false.
  handlePacket (name: string, params: Record<string, any>): boolean {
    switch (name) {
      case 'start_game':
        this.localRuntimeId = params.runtime_entity_id
        if (Number.isSafeInteger(params.rewind_history_size)) this.rewind.history = sanitizeHistorySize(params.rewind_history_size)
        return true
      case 'move_player': {
        if (!sameId(params.runtime_id, this.localRuntimeId)) return false
        const mode = typeof params.mode === 'number' ? params.mode : MoveMode[params.mode as keyof typeof MoveMode]
        const teleport: Teleport = { x: params.position.x, y: params.position.y, z: params.position.z, pitch: params.pitch, yaw: params.yaw, headYaw: params.head_yaw, mode, onGround: !!params.on_ground, tick: Number(params.tick || 0) }
        this.schedule(state => this.teleport(state, this.rewind.current, teleport))
        return true
      }
      case 'move_entity_delta': {
        if (!sameId(params.runtime_entity_id, this.localRuntimeId)) return false
        // (the axes it leaves out are the last ones the server sent; the local player follows it only when it carries a
        // force bit, 7 or 8, and bit 9 marks the move to be completed. A decoder that reads the header's bits as fields
        // (1.26.60's) gives the axes it carries and force_move, force_move_local_entity and force_completion: 1.26.60.5
        // n_piston_push, the piston's push of the player)
        const header = params.flags !== undefined
          ? (typeof params.flags === 'number' ? params.flags : Number(params.flags?._value ?? 0))
          : (typeof params.x === 'number' ? 1 : 0) | (typeof params.y === 'number' ? 2 : 0) | (typeof params.z === 'number' ? 4 : 0) |
            (params.force_move ? 0x80 : 0) | (params.force_move_local_entity ? 0x100 : 0) | (params.force_completion ? 0x200 : 0)
        const axis = (bit: number, value: unknown, last: number | undefined): number | undefined => (header & (1 << bit)) !== 0 && typeof value === 'number' ? value : last
        const last = this.lastServerMove
        const merged = { x: axis(0, params.x, last?.x), y: axis(1, params.y, last?.y), z: axis(2, params.z, last?.z) }
        this.lastServerMove = merged
        if ((header & 0x180) === 0) return true
        const mustBeCompleted = (header & 0x200) !== 0
        this.schedule(state => {
          const eye = f(f(this.eyeHeight) + state.pos.y)
          setInterpolationTarget(state, { x: merged.x ?? state.pos.x, y: merged.y ?? eye, z: merged.z ?? state.pos.z }, mustBeCompleted)
        })
        return true
      }
      case 'correct_player_move_prediction': {
        const vehicle = params.prediction_type === 'vehicle' || params.prediction_type === 1
        if (!vehicle && params.prediction_type !== undefined && params.prediction_type !== 'player' && params.prediction_type !== 0) return false
        const correction: StampedCorrection = { tick: Number(params.tick), x: params.position.x, y: params.position.y, z: params.position.z, dx: params.delta.x, dy: params.delta.y, dz: params.delta.z, onGround: !!params.on_ground, ...(vehicle && params.rotation && { yaw: params.rotation.z }) }
        if (vehicle) this.schedule(state => { if (this.vehicleCorrectionFiles(state, correction)) this.correctVehicle(state, correction) })
        else this.schedule(state => { if (this.correctionFiles(correction, state)) this.correct(state, correction) })
        return true
      }
      case 'set_entity_motion': {
        if (!sameId(params.runtime_entity_id, this.localRuntimeId)) return false
        const motion: StampedMotion = { tick: Number(params.tick || 0), x: params.velocity.x, y: params.velocity.y, z: params.velocity.z }
        this.schedule(state => this.motion(state, motion))
        return true
      }
      case 'update_attributes': {
        if (!sameId(params.runtime_entity_id, this.localRuntimeId)) return false
        const attribute = movementAttribute(params)
        if (!attribute) return false
        // attributes received together are read at once: the last is the one that applies
        const entry = { attribute }
        this.pendingAttribute = entry
        this.schedule(state => {
          if (this.pendingAttribute !== entry) return
          this.pendingAttribute = null
          this.movementAttribute(state, attribute)
        })
        return true
      }
      case 'mob_effect': {
        if (!sameId(params.runtime_entity_id, this.localRuntimeId)) return false
        const field = EFFECT_FIELDS[params.effect_id]
        if (!field) return false
        const effect: StampedEffect = { tick: Number(params.tick || 0), field, level: params.event_id === 'remove' || params.event_id === 3 ? 0 : params.amplifier + 1, duration: params.duration }
        this.schedule(state => this.effect(state, effect))
        return true
      }
      case 'movement_effect': {
        if (!sameId(params.runtime_id, this.localRuntimeId)) return false
        if (params.effect_type !== 'GLIDE_BOOST' && params.effect_type !== 0) return false
        const boost: StampedGlideBoost = { tick: Number(params.tick || 0), duration: params.effect_duration >= -1 ? params.effect_duration : 0 }
        this.schedule(state => this.glideBoost(state, boost))
        return true
      }
      case 'set_entity_data': {
        if (!sameId(params.runtime_entity_id, this.localRuntimeId)) return false
        const flags = restatedFlags(params, this.physics.olderFlags)
        if (!flags) return false
        this.schedule(state => this.actorFlags(state, flags))
        return true
      }
      default:
        return false
    }
  }
}

// The movement attribute of an update_attributes packet: `walk` the value without the sprint boost (the default plus
// the additive modifiers, e.g. the powder snow freeze), `current` the server's value. A protocol without modifiers
// (before 1.19.20) carries the additive part in `current` only (`inferBase`).
export function movementAttribute (params: Record<string, any>): StampedAttribute | null {
  const entry = (params.attributes || []).find((a: { name: string }) => a.name === 'minecraft:movement')
  if (!entry) return null
  let additive = 0
  for (const modifier of entry.modifiers || []) {
    const operation = typeof modifier.operation === 'number' ? modifier.operation : ({ addition: 0 } as Record<string, number>)[modifier.operation]
    // an addition to the value (operand 2; a protocol without operands has only those), not to the bounds
    if (operation === 0 && (modifier.operand === undefined || modifier.operand === 2)) additive = f(additive + f(modifier.amount))
  }
  return { tick: Number(params.tick), walk: f(f(entry.default) + additive), current: f(entry.current), ...(entry.modifiers ? {} : { inferBase: true }) }
}

const FLAGS_WORD = ['sneaking', 'sprinting', 'gliding', 'swimming', 'spinning'] as const
const EXTENDED_FLAGS_WORD = ['crawling', 'pushTowardsClosestSpace', 'inScaffolding', 'overScaffolding', 'inAscendableBlock', 'overDescendableBlock'] as const
// The flags' names in a decoded flags word.
const WIRE_NAMES: Readonly<Record<string, string>> = {
  pushTowardsClosestSpace: 'push_towards_closest_space',
  spinning: 'spin_attack',
  inScaffolding: 'in_scaffolding',
  overScaffolding: 'over_scaffolding',
  inAscendableBlock: 'in_ascendable_block',
  overDescendableBlock: 'over_descendable_block'
}
// The extended word's bits: where a decoded word carries its raw value, the flags are read from it (a decoder's names
// for this word can be a bit off).
const EXTENDED_BITS: Readonly<Record<string, number>> = { crawling: 50, pushTowardsClosestSpace: 45, inScaffolding: 5, overScaffolding: 6, inAscendableBlock: 35, overDescendableBlock: 36 }

// The raw 64-bit word of a decoded flags word, where it carries one.
function rawWord (value: unknown): bigint | undefined {
  if (typeof value === 'bigint') return BigInt.asUintN(64, value)
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)._value : undefined
  return typeof raw === 'string' || typeof raw === 'bigint' || typeof raw === 'number' ? BigInt.asUintN(64, BigInt(raw)) : undefined
}

// A named flag of a decoded flags word: an object of booleans or a list of set names.
export function flagValue (value: unknown, name: string): boolean | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return name in value ? !!(value as Record<string, unknown>)[name] : false
  if (Array.isArray(value)) return value.includes(name)
  return undefined
}

// The actor flags a set_entity_data packet restates, the box height it sends with a pose, and the box width of a size
// restated without the flags (an actor data dump's width, sent with its flags, sizes nothing: 1.21.132 and 1.26.51
// pf_elytra_glide); null when none.
// `older`: the word of a client before 1.19.50, each flag a bit lower, or of one before 1.17.10, which has no flags of
// the blocks it climbs either.
export function restatedFlags (params: Record<string, any>, older?: 'lower' | 'without climbing'): StampedFlags | null {
  const out: StampedFlags = { tick: Number(params.tick) }
  let found = false
  const sized = !(params.metadata || []).some((item: { key: string }) => item.key === 'flags')
  for (const item of params.metadata || []) {
    if (item.key === 'flags' || item.key === 'flags_extended') {
      const raw = item.key === 'flags_extended' ? rawWord(item.value) : undefined
      for (const name of item.key === 'flags' ? FLAGS_WORD : EXTENDED_FLAGS_WORD) {
        if (older === 'without climbing' && (name === 'inAscendableBlock' || name === 'overDescendableBlock')) continue
        const on = raw !== undefined ? ((raw >> BigInt(EXTENDED_BITS[name]! - (older ? 1 : 0))) & 1n) === 1n : flagValue(item.value, WIRE_NAMES[name] || name)
        if (on !== undefined) {
          out[name] = on
          found = true
        }
      }
    } else if (item.key === 'boundingbox_height' && typeof item.value === 'number') {
      out.height = item.value
      if (!sized && params.metadata.some((other: { key: string }) => other.key === 'boundingbox_width')) out.whole = true
      found = true
    } else if (item.key === 'boundingbox_width' && typeof item.value === 'number' && sized) {
      out.width = item.value
      found = true
    }
  }
  return found ? out : null
}
