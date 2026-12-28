# Bedrock physics: overview

The Bedrock engine simulates the local player of a Bedrock Edition client one tick (1/20 s) at a time and builds the
`player_auth_input` packet that client would send after it. It reproduces the client bit for bit: the same float32
arithmetic in the same order, the same collision, the same input handling. That is what lets a bot report positions a
server accepts without corrections.

It is a separate engine from the Java one in `index.js`. The two share the public API (`Physics`, `PlayerState`,
`simulatePlayer`) but not the model. The Bedrock player differs in ways a shared engine could not carry:

| | Java engine | Bedrock engine |
|---|---|---|
| Precision | doubles | float32, every intermediate result rounded where the client rounds |
| Source of truth | the position | the collision box; the position is derived from it (feet = box floor, x/z = box centre) |
| Collision | per-axis offsets against block boxes | a Y then X then Z sweep that also pushes out of overlaps up to one block |
| Friction | applied before the move | applied after the move, with components under 2^-23 flushed to zero |
| Input | the controls are the move | the controls are raw keys, cooked into a move vector; sprinting, sneaking, swimming, crawling, gliding and flying are decided from them |
| Server packets | position set directly | a history of past ticks: a correction is installed on the tick it is stamped for and the ticks since are simulated again |

## Where the code lives

All Bedrock code is TypeScript under `lib/bedrock/`, run without a build: `lib/ts-hooks.js` registers a module
hook that strips the types when a `.ts` file is loaded. `index.js` loads the engine through it when
`Physics(registry, world)` is given a Bedrock registry.

```
lib/bedrock/
  index.ts        Physics(): the physics object, its tunables and methods
  types.ts        the shapes the engine works on (Player, BedrockState, World, Ctx, ...)
  tick/           one tick, as a sequence of steps; tick/index.ts fixes their order
  movement/       the movement rules: input, sprint, pose, flight, glide, travel, jump, collision, step-up, ...
  world/          reading the world: blocks and collision boxes, liquids, bubble columns, climbables, slowdown blocks
  math/           float32 helpers, the box, rotations and the sine table, the C-runtime sine/cosine
  network/        the input packet, the server's movement packets, the history of ticks, the session
  data/           the compiled sine/cosine routines and sine table
```

The layers only depend downward: `tick` uses `movement` and `world`, which use `math`; `network` uses all of them.
Every function a step calls is exported from its module and tested on its own (`docs/bedrock/testing.md`).

## One tick

`simulatePlayer(player, world)` runs the steps below, in this order. Each is one exported function; the names are
the ones in `lib/bedrock/tick/`.

```
beginTick        float32 velocity; jump cooldown; the box in the current pose; the ground block and its
                 friction; flying ability and fly intent; in water / in lava; the push of flowing water or lava
readInput        the raw keys cooked into the move vector and the derived flags
decideSprint     start / stop sprinting (+ the x1.3 boost on the movement attribute)
spinAttack       a riptide launch; the spin ends on a hit, a wall, landing or after 19 ticks
decidePose       swim pose amount; start / stop swimming; the fly toggle and the glide start / stop;
                 the sneak / crawl / swim pose from the sneak key and the room above
climbBeforeMove  ladders, vines and scaffolding: clamp the fall, climb on jump, descend on sneak
takePose         the box takes the pose's height; the water state is kept; lava is sensed again;
                 a handled teleport is reported
  - an immobile player stops here, velocity cleared
travel           a glide, or: the fly controls, the jump, and the input pushed along the yaw at the
                 travel type's speed (ground, air, water, lava, flying), swim steering
  - a teleport tick stops here, after the jump
slowDown         cobweb (less with Weaving), powder snow and berry bushes scale the move
requestMove      the move asked of the sweep: flight nudge, the 500 cap, at most 16 long, the sneak edge
sweepMove        the box sweeps through the blocks, pushed out of overlaps within the depenetration
                 limit, stepping up to 0.5625 where that gets further
settleCollisions blocked axes stop; landing and its bounce (slime, bed); the ground flag
climbOnPush      pushing into a ladder or vine climbs
velocityAfterMove  gravity, drag and friction for the travel type (land, water, lava, flying, gliding)
climbOutOfLiquid pushing into a ledge from a liquid boosts up
bubbleColumns    bubble columns push up or drag down
                 the slowdown blocks for the next tick; the input the next tick compares with
standOnSticky    standing on slime or honey slows the horizontal velocity
```

## The state

The engine works on mineflayer's `PlayerState` shape (feet `pos`, `vel`, the ground and collision flags, `control`,
the effect levels) and keeps its own per-player state on `player.bedrock` between ticks: the float32 box, the pose
and movement flags, the double-tap timers, the previous tick's input, the swim pose amount, the slowdown blocks of
the previous tick. `types.ts` documents every field. `PlayerState` copies it to and from `bot.bedrockPhysicsState`, so
it survives between the `PlayerState` objects mineflayer creates each tick.

When something other than the engine moves the player (a teleport, a respawn, a plugin), the position no longer
matches the box's anchor, and the next tick rebuilds the box around the new position.

## The server's packets

The server corrects the client with tick-stamped packets that arrive a few ticks late. The session
(`network/session.ts`, `BedrockSession`) keeps the inputs and the resulting state of the last ticks, so:

- a movement correction is installed on the tick it is stamped for, and the ticks since are simulated again with the
  inputs they had;
- a teleport is installed on the next tick, which reports `handled_teleport` and skips its travel;
- a movement attribute (the walking speed, the powder-snow freeze) is installed live and on the stored ticks since its
  stamp;
- restated actor flags (sprinting, sneaking, swimming, gliding, crawling, the box height) are written only where they
  differ from what the player had on that tick, so the player's own later changes stand;
- a knockback (`set_entity_motion`) sets the velocity: live when unstamped, and installed on its tick with the ticks
  since simulated again when stamped.

## Versions

The registry's version selects the rules that changed between the clients from 1.16.201 to 1.26.51, each found in
bedrock-observer recordings of that client (`Physics` sets them on the tick's context):

- the travel's sine and cosine: the builds up to 1.26.10 compute them as a vectorised pair, those from 1.26.20 with
  the C runtime's scalar routines; the two differ by one float32 step on most angles. The 65536-entry sine table (the
  sprint jump's push, the view direction, the glide, the riptide launch) is built with the same routine: the pair's
  sine up to 1.26.10, the scalar sinf from 1.26.20;
- the landing bounce: up to 1.26.10, slime under the centre of the feet bounces any landing; from 1.26.20 the block
  is the one the landing stands on among the move's collision boxes (slime bounces fully, a bed three quarters),
  a landing slower than 0.08 does not bounce, and the landing tick's gravity is corrected for the part of the fall
  spent reaching the block;
- a step's reported height: before 1.17.0 the input reports the step sliding up (the eyes less what is left below,
  the step's height on its tick, then 0.4 of it a tick, without end); from 1.17.0 to 1.20.70 the input of a step's
  tick reports the height the tick started from; from 1.20.70 the height the step reached;
- before 1.17.0 an auto jump at a block a step climbs is taken by the step: the player leaves the ground without
  rising (1.16.201 does not report the jump's start);
- the sprint: before 1.20.60 the air acceleration is 0.026 and follows the sprint the client decided the tick
  before; from 1.20.60 to 1.20.80 a sprint started on the ground speeds the travel from the next tick;
- swimming: before 1.20.30 a start or stop only asks the server, whose restated flag starts or stops it;
- on 1.21.80 a swimmer's sprint also stops when the move no longer holds it, not only out of the water;
- on 1.21.60 running into a wall does not stop the sprint;
- a pose change (sneaking) moves only the top of the box before 1.20.40 (from 1.20.10 x and z are rebuilt around the
  position on the next tick), from 1.20.40 the box is centred again on its tick;
- a box height the server restates (the swim pose) rebuilds the box around the position, the player's half width on
  x and z, before 1.20.40; from 1.20.10 only a new height does (a height the box already has leaves it);
- the sneak's edge probe is the box's own width before 1.17.30, shrunk by 0.025 a side from 1.17.30;
- slime and honey slow a player standing on them from 1.17.30, except from 1.18.10 to 1.18.30; before 1.19.10 the
  slowdown acts at the start of the next tick, after the input reported the velocity;
- the ground speed: from 1.17.30 to 1.19.80 the walking speed times 0.16277136 over the friction cubed, the friction
  the block's slipperiness as written times 0.91 in double, rounded to float32 at the square and the cube; before and
  after, times (0.546 / friction) cubed in float32;
- bubble columns: before 1.19.10 they push before the move, 0.3 a cell inside the column (to at most 0.4 up, -0.3
  down) and 0.03 at its surface; from 1.19.10 after the move, an upward column 0.3 a cell to at most 0.4 and 0.03 at
  its surface up to 1.19.30, 0.06 to at most 0.7 and 0.1 at its surface from 1.19.40;
- a sweet berry bush that has not grown slows from 1.20.70;
- auto jump (the client option, `autoJump` on the player): before 1.19.80 a move in water or lava swims up as a held
  jump (auto_jumping_in_water); before 1.21.0 it climbs any block above the feet within reach that the player is not
  stuck in, from 1.21.0 only one reaching to the top of the feet's cell;
- a player that is stuck in a block: before 1.21.0 the sweep never pushes it out, however little it is inside, and the
  push toward free space is normalised by the inverse of its length;
- north_jump is set with the jump key held out of liquids before 1.21.0;
- the sprint jump's push: its sine's table index comes from the degrees; its cosine's from the radians, from the
  degrees too before 1.16.220;
- update_attributes carries no modifiers before 1.19.20: an unboosted movement value (the powder-snow freeze) sets
  the walking speed itself.

What the engine does not model yet is listed in [Coverage](coverage.md).
