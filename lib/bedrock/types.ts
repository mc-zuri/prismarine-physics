// The shapes the engine works on. A player is mineflayer's PlayerState (or anything shaped like it): feet position,
// velocity, the ground and collision flags, the control state, and `bedrock`, the per-player state the engine keeps
// between ticks.
import type { Vec3 } from 'vec3'
import type { Box, BoxLike } from './math/box.ts'
import type { Trig } from './math/crt.ts'
import type { Vec3Like } from './math/rotation.ts'
import type { Vehicle } from './tick/vehicle.ts'

export type { Vec3Like }

// A horizontal vector (x = left, z = forward for a move).
export interface XZ { x: number, z: number }

// A collision box relative to its cell: min x, y, z, then max x, y, z.
export type Shape = readonly [number, number, number, number, number, number]

// A block as prismarine-block gives it. `shapes` are the collision boxes relative to the cell, `boundingBox` is
// 'block' or 'empty'.
export interface Block {
  name: string
  type?: number | undefined
  boundingBox?: string | undefined
  shapes?: Shape[] | undefined
  // the liquid in the cell's second layer (a waterlogged block's water), where the world carries it
  liquid?: Block | null | undefined
  getProperties?: () => Record<string, unknown>
  _properties?: Record<string, unknown> | undefined
}

// The blocks the engine reads: the block at an integer cell, or null / undefined for air.
export interface World {
  getBlock (pos: Vec3): Block | null | undefined
  // the collision boxes of the solid entities (boats) near a box, which the player collides with like blocks
  solidEntityBoxes? (query: BoxLike): BoxLike[]
  // whether a dolphin is in a box (Dolphin's Grace)
  dolphinsNear? (query: BoxLike): boolean
  // the progress (0 to 1) of the piston block actor at a cell, where the world knows one
  pistonProgress? (x: number, y: number, z: number): number | undefined
}

// The raw key bits beyond mineflayer's booleans, and the six jump / sneak edge bits (derived from the key levels when
// not given).
export interface RawKeys {
  up?: boolean
  down?: boolean
  left?: boolean
  right?: boolean
  jumpDown?: boolean
  sneakDown?: boolean
  sprintDown?: boolean
  ascend?: boolean
  descend?: boolean
  changeHeight?: boolean
  wantUpSlow?: boolean
  wantDownSlow?: boolean
  ascendBlock?: boolean
  descendBlock?: boolean
  sneakToggleDown?: boolean
  // the persistent sneak a gamepad or touch control scheme holds (the input's persist_sneak)
  persistSneak?: boolean
  upLeft?: boolean
  upRight?: boolean
  downLeft?: boolean
  downRight?: boolean
  jumpPressed?: boolean
  jumpReleased?: boolean
  jumpCurrent?: boolean
  sneakPressed?: boolean
  sneakReleased?: boolean
  sneakCurrent?: boolean
}

// The control state: mineflayer's key booleans, plus the optional raw bits, an analog stick (x = left, z = forward)
// and an already cooked move vector that bypasses the input cook.
export interface Control {
  forward?: boolean | undefined
  back?: boolean | undefined
  left?: boolean | undefined
  right?: boolean | undefined
  jump?: boolean | undefined
  sneak?: boolean | undefined
  sprint?: boolean | undefined
  // a screen has the keys
  screen?: boolean | undefined
  raw?: RawKeys | undefined
  analogMoveVector?: Partial<XZ> | undefined
  moveVector?: Partial<XZ> | undefined
}

// Every raw key bit of one tick, levels and edges.
export type Keys = Required<RawKeys>

// The input of one tick after cooking: the keys, the move vector (x = left, z = forward, sneak-scaled), the raw
// direction before the sneak scale, the stick, and the flags derived from the keys.
export interface CookedInput {
  keys: Keys
  move: XZ
  rawMove: XZ
  analog: XZ
  direction: XZ
  sprinting: boolean
  sneaking: boolean
  jumping: boolean
  wantUp: boolean
  wantDown: boolean
}

// What a player climbs.
export type ClimbableKind = 'ladder' | 'vine' | 'scaffolding' | 'powder_snow'

// The blocks that slow a move while the player is inside them (cobweb is `web`).
export type SlowdownBlock = 'powder_snow' | 'web' | 'sweet_berry_bush'

// The engine's own per-player state, kept on `entity.bedrock` between ticks.
export interface BedrockState {
  // the client's gameplay input mode, and whether a change of it cleared the logical sneak key a sneak key held since
  // still holds (see readInput)
  inputMode?: string | undefined
  sneakCleared?: boolean | undefined
  // the float32 collision box; the position is derived from it
  aabb?: Box | undefined
  // the feet height the tick's input reports, where it is not the position's (a step before 1.20.70)
  reportedY?: number | undefined
  // before 1.17.0: how far below the position the reported height still is, sliding up after a step
  stepSlide?: number | undefined
  // before 1.17.0: an auto jump taken by a sliding step, the player off the ground after the tick's move
  slideJump?: boolean | undefined
  // from 1.21.0: the auto jump the last move asked for, the next tick's jump
  autoJumpNext?: boolean | undefined
  // from 1.21.0: auto jumping in water or lava this tick (a held jump), and the ticks it holds on for once started
  autoJumpingInWater?: boolean | undefined
  autoJumpInWaterHold?: number | undefined
  // the sprint the client's own decision left last tick
  decidedSprinting?: boolean | undefined
  // the box's height, and the position it was last built or moved to (a position that differs means something
  // else moved the player and the box is rebuilt)
  height?: number | undefined
  anchor?: Vec3 | undefined
  // the pose's box height, once a pose was taken or the server sent one
  poseHeight?: number | undefined

  keys?: Keys | undefined
  input?: CookedInput | undefined
  // the start / stop events this tick raised (the input packet's action flags)
  actions?: Set<string> | undefined

  // the player's pose and movement flags
  sprinting?: boolean | undefined
  sneaking?: boolean | undefined
  swimming?: boolean | undefined
  // whether the last tick was spent in a vehicle, and where the rider was at its start
  riding?: boolean | undefined
  seatedAt?: Vec3Like | undefined
  // where the last tick left the box of a boat's rider
  boxedAt?: Vec3Like | undefined
  crawling?: boolean | undefined
  gliding?: boolean | undefined
  // the glide flag as the engine last wrote it to entity.elytraFlying, to notice a caller's change
  glideMirror?: boolean | undefined
  // whether the movement attribute carries the sprint boost
  sprintBoost?: boolean | undefined

  // sprint trigger: started from the sprint key (not a double tap), and the double-tap window
  sprintingOnInput?: boolean | undefined
  sprintTriggerTime?: number | undefined
  // fly trigger: the double-tap window and the key that opened it
  jumpTriggerTime?: number | undefined
  flyTriggerSource?: number | undefined
  // ticks spent gliding
  fallFlyTicks?: number | undefined

  // the previous tick's input, as the triggers read it
  wasJumping?: boolean | undefined
  // the same a tick earlier, for a ride that goes by the last tick's input
  wasJumpingBefore?: boolean | undefined
  // the rotation of the last tick, in degrees: a horse goes by it where the vehicles have their tick first
  look?: { yaw: number, pitch: number } | undefined
  wasChangeHeight?: boolean | undefined
  wasSneaking?: boolean | undefined
  wasRunning?: boolean | undefined
  // the jumping flag of the previous tick, and whether jump was held
  jumpingFlag?: boolean | undefined
  jumpHeld?: boolean | undefined
  // a ridden horse's jump charge: the ticks it has been held (negative: counting back up after one was let go) and the
  // charge (vehicle/horse.ts)
  jumpRidingTicks?: number | undefined
  jumpRidingScale?: number | undefined

  // the swim pose amount (0..1), the eye under water, the look direction of the tick
  poseAmount?: number | undefined
  // a server move of the player being interpolated (tick/begin.ts stepInterpolation): the eye position it moves to, the
  // ticks left, whether it must complete before another replaces it, and the one queued behind it
  interpolation?: { x: number, y: number, z: number, steps: number, mustBeCompleted: boolean, queued?: { x: number, y: number, z: number, steps: number } | undefined } | undefined
  // the cells whose farmland or mud was replaced since the last tick (tick/begin.ts liftOutOfReplacedBlocks)
  replacedBlocks?: Vec3Like[] | undefined
  // the sneak factor the next tick's input scales by (Swift Sneak's once the player sneaks or crawls)
  sneakingFactor?: number | undefined
  headInWater?: boolean | undefined
  // the camera's eye offset below the standing eye, and its value a tick before (the head is read from that one)
  eyeOffset?: number | undefined
  eyeOffsetPrev?: number | undefined
  // how far the player has fallen since it last stood, swam, climbed or flew
  fallDistance?: number | undefined
  // what the player moved in the tick that enters water, with the push of the flow (flowOnEntry): the splash is as
  // loud as that
  entrySpeed?: Vec3Like | undefined
  // the ticks until the next look for dolphins, and the boost one gave (ticks left; -1 without end)
  dolphinScanTimer?: number | undefined
  dolphinBoost?: number | undefined
  // the riptide spin, and the ticks it has run
  spinning?: boolean | undefined
  spinTicks?: number | undefined
  // the box height last said before a spin, or by the server since: a spin does not write its own
  saidHeight?: number | undefined
  view?: Vec3Like | undefined

  climbable?: ClimbableKind | null | undefined
  scaffoldDescend?: boolean | undefined
  // the scaffolding and powder snow flags the client senses after each move (and the server restates): scaffolding in
  // the feet's layer and the layer below, a block it can climb by jumping in the same two layers; and its descent
  // through the block below on the sneak key
  inScaffolding?: boolean | undefined
  overScaffolding?: boolean | undefined
  inAscendableBlock?: boolean | undefined
  overDescendableBlock?: boolean | undefined
  descendThroughBlock?: boolean | undefined
  wasInWater?: boolean | undefined
  wasInLava?: boolean | undefined
  // a teleport was handled since the last tick
  teleported?: boolean | undefined
  // the walking speed is without the effects until the server sends it again
  effectsForgotten?: boolean | undefined
  // a swim the player asked the server for in the last tick
  swimAsked?: boolean | undefined
  // the player flew when the tick started
  flewBefore?: boolean | undefined
  // that teleport, once a correction has gone back over its tick: only reported
  teleportCorrected?: boolean | undefined
  // the flying ability as the client holds it (its own toggle), and the server's flag it last saw
  flying?: boolean | undefined
  serverFlying?: boolean | undefined
  // the hover's friction override while flying
  flightFrictionOverride?: number | undefined
  // the landing tick's bounce: the fall speed before the collision and what the sweep moved
  bounce?: { pre: number, post: number } | null | undefined
  // the slowdown blocks the box overlapped at the end of the previous tick
  pendingSlowdowns?: Set<SlowdownBlock> | undefined
  // before 1.19.10: the slowdown of standing on slime or honey the next tick starts with
  pendingStandOn?: number | undefined
  // the tick is simulated again after a correction
  again?: boolean | undefined
  // 1.20.10 to 1.20.30 (before 1.20.40): a pose change's rebuild of x and z around the position, on the next tick
  recentrePending?: boolean | undefined
  // the depenetration state (movement/depenetration.ts), and the server's request to push toward free space
  depenetrationBits?: number | undefined
  pushTowardsClosestSpace?: boolean | undefined
  // the move asked of the collision sweep, and the position before it (the sprint's wall test)
  lastRequested?: Vec3Like | undefined
  lastPos?: Vec3Like | undefined
}

// An attribute as the player carries it: the value without the sprint boost (`base`) and with it (`current`); `default`
// / `value` are read when those are missing.
export interface AttributeValue {
  base?: number | undefined
  default?: number | undefined
  current?: number | undefined
  value?: number | undefined
}

// The player as the engine simulates it: mineflayer's PlayerState shape. Everything but the position and the
// velocity is optional and defaults to a survival player on foot.
export interface Player {
  pos: Vec3
  vel: Vec3
  onGround?: boolean | undefined
  isInWater?: boolean | undefined
  isInLava?: boolean | undefined
  isInWeb?: boolean | undefined
  isCollidedHorizontally?: boolean | undefined
  isCollidedVertically?: boolean | undefined
  isSwimming?: boolean | undefined
  elytraFlying?: boolean | undefined
  elytraEquipped?: boolean | undefined
  jumpTicks?: number | undefined
  jumpQueued?: boolean | undefined
  fireworkRocketDuration?: number | undefined
  yaw?: number | undefined
  pitch?: number | undefined
  bedrockYaw?: number | undefined
  bedrockPitch?: number | undefined
  control?: Control | undefined
  attributes?: Record<string, AttributeValue> | undefined
  // the flying ability, the fly intent (the double-tap toggle; defaults to the ability) and the fly speeds
  flying?: boolean | undefined
  flyIntent?: boolean | undefined
  flySpeed?: number | undefined
  verticalFlySpeed?: number | undefined
  mayFly?: boolean | undefined
  // the no-clip ability: the move passes through everything
  noClip?: boolean | undefined
  instabuild?: boolean | undefined
  gameMode?: string | undefined
  // the client's auto jump option
  autoJump?: boolean | undefined
  immobile?: boolean | undefined
  food?: number | undefined
  usingItem?: boolean | undefined
  // effect levels (0 = none) and enchantment levels
  speed?: number | undefined
  slowness?: number | undefined
  jumpBoost?: number | undefined
  levitation?: number | undefined
  slowFalling?: number | undefined
  blindness?: number | undefined
  depthStrider?: number | undefined
  swiftSneak?: number | undefined
  // Soul Speed on the boots (soul sand does not slow the player), and the Weaving effect (cobweb slows it less)
  soulSpeed?: number | undefined
  weaving?: number | undefined
  // leather boots on (powder snow holds the player up and can be climbed)
  leatherBoots?: boolean | undefined
  // the vehicle the player rides (tick/vehicle.ts), and the draw a predicted boat's big wave takes (uniform in [0, 1))
  vehicle?: Vehicle | undefined
  bigWaveRoll?: () => number
  // the client's core random state (math/mt19937.ts), where the caller has it: a boat's big-wave roll is drawn from it
  randomState?: Uint8Array | undefined
  // a riptide launch this tick (the trident's Riptide level; consumed by the tick), and the mobs the spin hit this tick
  riptideLaunch?: number | undefined
  spinHits?: number | undefined
  // a firework rocket used this tick (consumed by the tick)
  fireworkUsed?: boolean | undefined
  // an item use started this tick (consumed by the tick; `usingItem` holds while it lasts)
  itemUseStarted?: boolean | undefined
  lastOnGround?: boolean | undefined
  bedrock?: BedrockState | undefined
}

// A player whose engine state exists (every tick creates it first).
export type Simulated = Player & { bedrock: BedrockState }

// The tunables: public on the physics object, read by the tick.
export interface Settings {
  gravity: number
  slowFallingGravity: number
  airdrag: number
  playerSpeed: number
  sprintSpeed: number
  sneakSpeed: number
  stepHeight: number
  playerHalfWidth: number
  playerHeight: number
  eyeHeight: number
  jumpVelocity: number
  sprintJumpBoost: number
  defaultSlipperiness: number
  airborneInertia: number
  airborneAcceleration: number
  airborneSprintAcceleration: number
  waterInertia: number
  waterSprintInertia: number
  lavaInertia: number
  liquidAcceleration: number
  waterGravity: number
  lavaGravity: number
  outOfLiquidImpulse: number
  ladderMaxSpeed: number
  ladderClimbSpeed: number
  scaffoldingClimbSpeed: number
  autojumpCooldown: number
  flySpeed: number
  verticalFlySpeed: number
  bubbleColumnSurfaceDrag: BubbleDrag
  bubbleColumnDrag: BubbleDrag
  velocityEpsilon: number
  movementSpeedAttribute: string
  // from 1.26.60: the boost a server movement attribute carries takes only on a player still sprinting
  clientSprintBoost?: boolean
  // (before 1.19.20) a sprint's start or stop drops the effects from the walking speed until the server sends it
  sprintForgetsEffects?: boolean
}

// How a bubble column moves the vertical velocity: down by `down` to at least `maxDown`, or up by `up` to at most
// `maxUp`.
export interface BubbleDrag { down: number, maxDown: number, up: number, maxUp: number }

// What a tick step reads besides the player: the tunables, the version's rules and the world.
export interface Ctx {
  settings: Settings
  // the travel's sine / cosine routines of the version
  trig: Trig
  // from 1.26.20: a slow landing on slime does not bounce, and the landing tick's gravity is corrected for the bounce
  bounceCorrection: boolean
  // before 1.20.70: the input of a tick that stepped up reports the height before the step (the next one the height
  // after it)
  stepReportLags?: boolean | undefined
  // before 1.19.80: with auto jump on, a move in water or lava swims up as a held jump does (auto_jumping_in_water)
  autoJumpInLiquid?: boolean | undefined
  // before 1.17.30 and from 1.18.10 to 1.18.30: standing on slime or honey does not slow the player
  noStandOnSlowdown?: boolean | undefined
  // before 1.19.10: the slowdown of standing on slime or honey acts at the start of the next tick, after the input
  // reported the velocity
  standOnLags?: boolean | undefined
  // 1.17.30 to 1.19.80: the ground speed's friction is cubed partly in double (SpeedFacts.cubedInDouble)
  groundSpeedCubedInDouble?: boolean | undefined
  // the sprinting air acceleration, where the version's is not 0.025999999 (before 1.20.60: 0.026)
  airSprintAcceleration?: number | undefined
  // before 1.20.60: the air acceleration follows the sprint of the tick before
  airSprintLags?: boolean | undefined
  // before 1.20.70: a sweet berry bush that has not grown does not slow
  youngBushesIdle?: boolean | undefined
  // before 1.21.0: auto jump climbs any block above the feet within reach, not only one reaching to the top of the
  // feet's cell
  autoJumpAnyStep?: boolean | undefined
  // 1.20.60 to 1.20.80: a sprint started on the ground speeds the travel from the next tick
  sprintLags?: boolean | undefined
  // before 1.17.0: the input reports a step sliding up, 0.4 of what is left of it a tick
  stepSlides?: boolean | undefined
  // before 1.16.220: the sprint jump's cosine is indexed by the degrees, as its sine is
  jumpCosineByDegrees?: boolean | undefined
  // before 1.26.20: the riptide launch's yaw sine and cosine are indexed by the degrees (its pitch's by the radians)
  riptideYawByDegrees?: boolean | undefined
  // before 1.18.0: the riptide launch's pitch sine is indexed by the degrees
  riptidePitchByDegrees?: boolean | undefined
  // before 1.21.0: the riptide launch scales the look by its speed over the look's length
  riptideScalesOnce?: boolean | undefined
  // before 1.21.0: entering water, the move ends with the push of its flow
  flowOnEntry?: boolean | undefined
  // the push of flowing water is normalized by its inverse length
  flowFastMath?: boolean | undefined
  // before 1.21.0: a firework rocket pushes the glider before the glide, in 1.19 after the move (seen on 1.19.80)
  rocketBeforeGlide?: boolean | undefined
  rocketAfterMove?: boolean | undefined
  // before 1.21.0: swift sneak counts from the second tick of a sneak
  sneakFactorFresh?: boolean | undefined
  // before 1.20.60: levitation closes a fifth of the way to its speed (0.05 a level)
  levitationLerps?: boolean | undefined
  // before 1.20.60: the water's drag takes the ground from before the move for Depth Strider
  waterDragBeforeMove?: boolean | undefined
  // before 1.20.60: the tick that starts or stops flying already slows by it
  fliesAtOnce?: boolean | undefined
  // before 1.20.10 nobody crawls: who has no room to stand or sneak stands in the blocks
  noCrawl?: boolean | undefined
  // before 1.21.0 (seen on 1.20.80): the countdown to the look for dolphins goes by the swimming flag of the tick's start
  dolphinScanLags?: boolean | undefined
  // from 1.26.70: the countdown starts over when the player does not swim
  dolphinScanRestarts?: boolean | undefined
  // before 1.19.30 (seen up to 1.18.30, not on 1.19.80): the sneak key sneaks while flying too
  sneaksFlying?: boolean | undefined
  // before 1.26.20: the fast-math glide (a division by the horizontal length taken as a product with its reciprocal,
  // the lift's pull folded to lift x (0.75 x gravity) - gravity)
  glideFastMath?: boolean | undefined
  // before 1.26.20: the fast-math boat (the right paddle's turn folded to one product, the heading in radians through
  // the paired routine; the wave timer's twentieth by the double 0.05, the bobbing wave as half the sine plus 0.6)
  boatFastMath?: boolean | undefined
  // before 1.21.0: the push out of a block goes by the inverse of the way's length, and the sweep has no minimum
  // depenetration for a player stuck in one
  freesByInverse?: boolean | undefined
  // before 1.21.0: how often a boat that rises into the player lifts it before the player falls through (until 1.19.50
  // two ticks running, from 1.19.60 never)
  boatsLift?: 'twice' | 'never' | undefined
  // before 1.21.130 (seen from 1.20.60 to 1.21.124, not on 1.26.10): both paddles of a boat turn it alike
  boatTurnsEven?: boolean | undefined
  // before 1.19.10 a boat or a horse goes by the rider's input of the tick before
  rideLagsInput?: boolean | undefined
  // until 1.17.10 and from 1.18.10 to 1.19.0: the vehicle has its tick before the rider's keys are read, so who gets off
  // does so from where the last tick has put it, and a horse turns by the look of the tick before
  vehiclesFirst?: boolean | undefined
  // before 1.20.60 who gets off a rearing horse does so from where that has moved it, and a horse that lands rears until
  // the caller takes its `standing`
  seatRears?: boolean | undefined
  // from 1.26.60: entering water no longer clears the logical sneak key
  waterKeepsSneak?: boolean | undefined
  // 1.21.80: a swimmer's sprint also stops when the move no longer holds it
  swimSprintStopsOnMove?: boolean | undefined
  // 1.21.60: running into a wall does not stop the sprint
  wallKeepsSprint?: boolean | undefined
  // before 1.20.30: a start or stop of swimming only asks the server, which makes it with its restated flag
  swimAwaitsServer?: boolean | undefined
  // before 1.20.40: a pose change moves the box's top only (x and z are not derived again on its tick)
  poseResizesHeight?: boolean | undefined
  // 1.20.10 to 1.20.30 (before 1.20.40): a pose change rebuilds x and z around the position on the next tick
  poseRecentresLate?: boolean | undefined
  // before 1.17.30: the sneak's edge probe is the box's own width
  sneakProbeUnshrunk?: boolean | undefined
  // before 1.19.10: bubble columns push the vertical velocity before the move (applyLegacyBubbleColumns)
  bubblesBeforeMove?: boolean | undefined
  // from 1.21.130: the client's step (movement/auto-step.ts clientStep)
  clientStep?: boolean | undefined
  world: World
}
