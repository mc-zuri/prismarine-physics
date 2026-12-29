// Bedrock Edition player physics. Separate from the Java engine because the Bedrock player differs structurally:
// single-precision floats throughout, the position derived from the collision box, a fixed Y -> X -> Z collision
// sweep, friction applied after the move with a 2^-23 flush, the ground friction read at floor(minY - 0.1), and
// gravity added at the end of the tick.
//
// The player is mineflayer's PlayerState shape (feet position, radian yaw/pitch, the control booleans as key levels).
// Optional extensions: `bedrockYaw` / `bedrockPitch` (degrees) override the radian angles; `control.raw` carries the
// other raw key bits and `control.analogMoveVector` a stick; `control.moveVector` an already cooked move.
import { Box } from './math/box.ts'
import { paired, scalar, type SinCos } from './math/crt.ts'
import { f, VELOCITY_EPSILON } from './math/float.ts'
import { collide } from './movement/collision.ts'
import { boxIsCurrent } from './movement/player-box.ts'
import { poseHeightOf } from './movement/pose.ts'
import { setMovementAttribute } from './movement/travel.ts'
import { applyCorrection, applyMotion, handleTeleport, setActorFlags, type ActorFlags, type MoveCorrection, type Teleport } from './network/corrections.ts'
import { buildPlayerAuthInput } from './network/input-packet.ts'
import { blockReplaced } from './tick/begin.ts'
import { simulatePlayer } from './tick/index.ts'
import { dismount } from './tick/vehicle.ts'
import type { Ctx, Player, Settings, Vec3Like, World } from './types.ts'
import { standingOnCell } from './world/blocks.ts'
import { senseLiquids, type LiquidSense } from './world/liquids.ts'

export { BedrockSession } from './network/session.ts'
export { BedrockRewind } from './network/rewind.ts'
export { PredictedMovement } from './network/predicted-movement.ts'

interface Registry { version?: { minecraftVersion?: string, majorVersion?: string } }

// The registry's version as [major, minor, patch].
export function versionOf (registry: Registry): number[] {
  const raw = (registry.version && (registry.version.minecraftVersion || registry.version.majorVersion)) || '0'
  return String(raw).split('.').map(n => parseInt(n, 10) || 0)
}

// Whether the registry is at least the given version.
export function versionAtLeast (registry: Registry, major: number, minor: number, patch: number): boolean {
  const [a = 0, b = 0, c = 0] = versionOf(registry)
  return a !== major ? a > major : (b !== minor ? b > minor : c >= patch)
}

// The default tunables of a Bedrock player.
export function defaultSettings (): Settings {
  return {
    gravity: 0.08,
    slowFallingGravity: 0.01,
    airdrag: f(0.98),
    playerSpeed: 0.1,
    // the Java engine's sprint modifier form, kept for API compatibility (the Bedrock sprint is x1.3)
    sprintSpeed: 0.3,
    sneakSpeed: 0.3,
    // the highest a move steps up (the Java engine's is 0.6)
    stepHeight: 0.5625,
    playerHalfWidth: 0.3,
    playerHeight: 1.8,
    eyeHeight: 1.6200100183486938,
    jumpVelocity: f(0.42),
    sprintJumpBoost: 0.2,
    defaultSlipperiness: 0.6,
    airborneInertia: 0.91,
    airborneAcceleration: 0.02,
    airborneSprintAcceleration: f(0.026),
    waterInertia: 0.8,
    waterSprintInertia: 0.9,
    lavaInertia: 0.5,
    liquidAcceleration: 0.02,
    waterGravity: 0.005,
    lavaGravity: 0.02,
    outOfLiquidImpulse: 0.3,
    ladderMaxSpeed: 0.2,
    ladderClimbSpeed: 0.2,
    scaffoldingClimbSpeed: 0.15,
    autojumpCooldown: 10,
    flySpeed: 0.05,
    verticalFlySpeed: 1.0,
    bubbleColumnSurfaceDrag: { down: 0.03, maxDown: -0.9, up: 0.1, maxUp: 1.8 },
    bubbleColumnDrag: { down: 0.03, maxDown: -0.3, up: 0.06, maxUp: 0.7 },
    velocityEpsilon: VELOCITY_EPSILON,
    movementSpeedAttribute: 'minecraft:movement'
  }
}

// The physics object: the tunables, and the methods that simulate a tick and apply the server's packets.
export interface BedrockPhysics extends Settings {
  simulatePlayer (entity: Player, world: World): Player
  playerAuthInput (entity: Player): Record<string, unknown>
  olderFlags?: 'lower' | 'without climbing' | undefined
  setMovementAttribute (entity: Player, attribute: { base: number, current?: number, sprintStartedSince?: boolean, inferBase?: boolean }): void
  handleTeleport (entity: Player, teleport: Teleport): void
  applyCorrection (entity: Player, correction: MoveCorrection): void
  applyMotion (entity: Player, motion: Vec3Like): void
  // a block of the world replaced (its previous block's name): farmland or mud lifts a player standing in what took its
  // place at the start of the next tick
  blockReplaced (entity: Player, pos: Vec3Like, previousName: string): void
  // the cell of the block the player stands on, which its landing sound names; the one of its eyes when nothing that
  // collides is 0.2 under its feet, as on a boat
  standingOn (entity: Player): Vec3Like
  setActorFlags (entity: Player, flags: ActorFlags): void
  senseLiquids (entity: Player, world: World): LiquidSense
  adjustPositionHeight (pos: Vec3Like): void
  // the rider leaves its vehicle (the dismount button, or the server taking it off: `byRider` false): placed at the
  // dismount spot
  dismount (entity: Player, world?: World, byRider?: boolean): void
  // whether the client simulates a tamed, saddled horse its player steers (from 1.26.10; before, the server moves it):
  // the caller's vehicle is then `predicted`
  predictsHorses: boolean
  // whether the client simulates a boat its player steers (from 1.26.10; before, the server moves it, and the input
  // reports the rider): the caller's vehicle is then `predicted`
  predictsBoats: boolean
  // whether the build is compiled with fast math (before 1.26.20): what follows the entities the server moves takes it
  // (PredictedMovementOptions.fastMath)
  fastMath: boolean
  // the sine and cosine of an angle in degrees as the build computes them, for a caller that places a rider itself
  sinCosDeg: (deg: number) => SinCos
  // whether the client follows the entities the server moves through the predicted-movement history (before 1.26.60);
  // from 1.26.60 each move only sets where the entity's interpolator heads, three steps to it, from the next tick
  // (PredictedMovementOptions.history)
  followsHistory: boolean
}

// The box the coming tick senses liquids with: the kept box when current (resized to the pose height), else one built
// around the position.
function sensingBox (entity: Player, settings: Settings): Box {
  const st = entity.bedrock
  const horizontal = !!(st && (st.swimming || st.spinning)) || (!!entity.elytraFlying && !!entity.elytraEquipped)
  const height = st && typeof st.poseHeight === 'number' ? st.poseHeight : poseHeightOf(!!(entity.control && entity.control.sneak), horizontal, settings.playerHeight)
  const kept = st && st.aabb && boxIsCurrent(st, entity.pos) ? st.aabb : null
  if (kept) return kept.maxY - kept.minY !== height ? new Box(kept.minX, kept.minY, kept.minZ, kept.maxX, f(kept.minY + f(height)), kept.maxZ) : kept
  const w = f(settings.playerHalfWidth)
  const p = entity.pos
  return new Box(f(p.x - w), f(p.y), f(p.z - w), f(p.x + w), f(f(p.y) + f(height)), f(p.z + w))
}

// The physics of a Bedrock registry (prismarine-registry / minecraft-data) and world. The tunables are the object's
// own fields; the methods simulate a tick and apply the server's movement packets.
export function Physics (registry: Registry, world: World): BedrockPhysics {
  const settings = defaultSettings()
  // from 1.26.20: the scalar sine / cosine routines, and the slow-landing rule of the slime bounce with its gravity
  // correction
  const modernRules = versionAtLeast(registry, 1, 26, 20)
  const trig = modernRules ? scalar : paired
  // `settings` is the physics object itself, so a caller's change to a tunable reaches the tick
  const physics = settings as BedrockPhysics
  const stepReportLags = !versionAtLeast(registry, 1, 20, 70)
  const autoJumpInLiquid = !versionAtLeast(registry, 1, 19, 80)
  const noStandOnSlowdown = !versionAtLeast(registry, 1, 17, 30) || (versionAtLeast(registry, 1, 18, 10) && !versionAtLeast(registry, 1, 19, 0))
  const standOnLags = !versionAtLeast(registry, 1, 19, 10)
  const groundSpeedCubedInDouble = versionAtLeast(registry, 1, 17, 30) && !versionAtLeast(registry, 1, 20, 0)
  const airSprintAcceleration = versionAtLeast(registry, 1, 20, 60) ? undefined : f(0.026)
  const airSprintLags = !versionAtLeast(registry, 1, 20, 60)
  const youngBushesIdle = !versionAtLeast(registry, 1, 20, 70)
  const autoJumpAnyStep = !versionAtLeast(registry, 1, 21, 0)
  const sprintLags = versionAtLeast(registry, 1, 20, 60) && !versionAtLeast(registry, 1, 21, 0)
  const old = !versionAtLeast(registry, 1, 21, 0)
  // (seen up to 1.20.80, not on 1.21.132; those of before 1.20.60 up to 1.19.80: the physics_features recordings)
  const oldRules = { freesByInverse: old, boatsLift: old ? (versionAtLeast(registry, 1, 19, 60) ? 'never' as const : 'twice' as const) : undefined, riptidePitchByDegrees: !versionAtLeast(registry, 1, 18, 0), riptideScalesOnce: old, flowOnEntry: old, rocketBeforeGlide: old, rocketAfterMove: versionAtLeast(registry, 1, 19, 0) && !versionAtLeast(registry, 1, 20, 0), sneakFactorFresh: old, levitationLerps: airSprintLags, waterDragBeforeMove: airSprintLags, fliesAtOnce: airSprintLags, sneaksFlying: !versionAtLeast(registry, 1, 19, 30), noCrawl: !versionAtLeast(registry, 1, 20, 10), boatTurnsEven: !versionAtLeast(registry, 1, 21, 130), rideLagsInput: !versionAtLeast(registry, 1, 19, 10), seatRears: !versionAtLeast(registry, 1, 20, 60), vehiclesFirst: !versionAtLeast(registry, 1, 17, 30) || (versionAtLeast(registry, 1, 18, 10) && !versionAtLeast(registry, 1, 19, 10)), dolphinScanLags: old, dolphinScanRestarts: versionAtLeast(registry, 1, 26, 70) }
  const stepSlides = !versionAtLeast(registry, 1, 17, 0)
  const jumpCosineByDegrees = !versionAtLeast(registry, 1, 16, 220)
  const swimSprintStopsOnMove = versionAtLeast(registry, 1, 21, 80) && !versionAtLeast(registry, 1, 21, 90)
  const wallKeepsSprint = versionAtLeast(registry, 1, 21, 60) && !versionAtLeast(registry, 1, 21, 70)
  const swimAwaitsServer = !versionAtLeast(registry, 1, 20, 30)
  const poseResizesHeight = !versionAtLeast(registry, 1, 20, 40)
  const poseRecentresLate = versionAtLeast(registry, 1, 20, 10) && poseResizesHeight
  const sneakProbeUnshrunk = !versionAtLeast(registry, 1, 17, 30)
  const bubblesBeforeMove = !versionAtLeast(registry, 1, 19, 10)
  const clientStep = versionAtLeast(registry, 1, 21, 130)
  // (seen on 1.21.132, not on 1.26.20; 1.26.0 and 1.26.10 unrecorded)
  const riptideYawByDegrees = !modernRules
  // (seen on 1.21.132's elytra glides, exact against the division and unfolded pull of 1.26.20 and 1.26.51; the other
  // fast-math builds, the paired-sine ones, unrecorded)
  const glideFastMath = !modernRules
  // (1.26.10.4's boat control; 1.26.13.1's is the same code)
  const boatFastMath = !modernRules
  // (1.26.60.5's b_land_sneak_water)
  const waterKeepsSneak = versionAtLeast(registry, 1, 26, 60)
  // (1.19.10 to 1.19.30: an upward column pushes 0.3 a cell inside it to at most 0.4, and 0.03 at its surface)
  if (versionAtLeast(registry, 1, 19, 10) && !versionAtLeast(registry, 1, 19, 40)) {
    settings.bubbleColumnDrag = { ...settings.bubbleColumnDrag, up: f(0.30000001), maxUp: f(0.40000001) }
    settings.bubbleColumnSurfaceDrag = { ...settings.bubbleColumnSurfaceDrag, up: f(0.029999999) }
  }
  const flowFastMath = !modernRules
  const ctxFor = (w: World): Ctx => ({ settings: physics, flowFastMath, trig, bounceCorrection: modernRules, stepReportLags, autoJumpInLiquid, noStandOnSlowdown, standOnLags, groundSpeedCubedInDouble, airSprintAcceleration, airSprintLags, youngBushesIdle, autoJumpAnyStep, sprintLags, stepSlides, jumpCosineByDegrees, swimSprintStopsOnMove, wallKeepsSprint, swimAwaitsServer, poseResizesHeight, poseRecentresLate, sneakProbeUnshrunk, bubblesBeforeMove, clientStep, riptideYawByDegrees, glideFastMath, boatFastMath, waterKeepsSneak, ...oldRules, world: w })

  physics.simulatePlayer = (entity, w) => simulatePlayer(ctxFor(w), entity)
  physics.dismount = (entity, w = world, byRider = true) => dismount(ctxFor(w), entity, byRider)
  physics.predictsHorses = versionAtLeast(registry, 1, 26, 10)
  physics.predictsBoats = versionAtLeast(registry, 1, 26, 10)
  physics.fastMath = !modernRules
  physics.sinCosDeg = trig.sinCosDeg
  // (1.26.60.5's recordings: a horse the server turned on the tick the player got on it starts the ride a third of the
  // way there, protocol.horse_jump)
  physics.followsHistory = !versionAtLeast(registry, 1, 26, 60)
  physics.clientSprintBoost = versionAtLeast(registry, 1, 26, 60)
  if (!versionAtLeast(registry, 1, 19, 50)) physics.olderFlags = versionAtLeast(registry, 1, 17, 10) ? 'lower' : 'without climbing'
  physics.sprintForgetsEffects = !versionAtLeast(registry, 1, 19, 20)
  // the input flags only older clients set
  const inputRules = { northJump: !versionAtLeast(registry, 1, 21, 0), table: trig.table }
  physics.playerAuthInput = (entity) => buildPlayerAuthInput(entity, physics.eyeHeight, inputRules)
  physics.setMovementAttribute = (entity, attribute) => setMovementAttribute(entity, physics, attribute)
  physics.handleTeleport = (entity, teleport) => handleTeleport(entity, teleport, physics.eyeHeight)
  physics.applyCorrection = (entity, correction) => applyCorrection(entity, correction, physics.eyeHeight)
  // (a box height the server restates rebuilds the box around the position, from 1.20.10 only a height it has not)
  const sameHeightLeavesBox = versionAtLeast(registry, 1, 20, 10)
  physics.setActorFlags = (entity, flags) => setActorFlags(entity, flags, physics.playerHalfWidth, sameHeightLeavesBox)
  physics.applyMotion = (entity, motion) => applyMotion(entity, motion)
  physics.blockReplaced = (entity, pos, previousName) => blockReplaced(entity, pos, previousName)
  physics.standingOn = (entity) => {
    const { x, y, z } = entity.pos
    return standingOnCell(world, { x, y: y + physics.eyeHeight, z }, sensingBox(entity, physics))
  }
  // the liquid state of the coming tick, for a caller deciding its inputs on it
  physics.senseLiquids = (entity, w) => senseLiquids(w, sensingBox(entity, physics))
  // drops the position onto the ground below it (up to one block)
  physics.adjustPositionHeight = (pos) => {
    const w = physics.playerHalfWidth
    const box = new Box(pos.x - w, pos.y, pos.z - w, pos.x + w, pos.y + physics.playerHeight, pos.z + w)
    pos.y += collide(world, box, 0, -1, 0).y
  }
  return physics
}
