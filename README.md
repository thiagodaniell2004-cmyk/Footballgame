# Apex Football

A mobile-first 3D football game: TypeScript + Three.js, built with Vite. Everything in the game is original and procedural: the players, stadium, crowd, kits, badges and audio. Every team, player name and sponsor is fictional.

## Run

```bash
npm install
npm run dev        # http://localhost:5173 (also reachable from a phone on the same network)
npm run build      # typecheck + production build into dist/
npm run preview    # serve the production build
```

The only runtime dependency is `three`.

## Controls

| Action | Keyboard | Touch | Gamepad |
|---|---|---|---|
| Move | WASD / arrows | left joystick (fixed or dynamic) | left stick |
| Pass / tackle (A) | J / Space | PASS / TACKLE | A |
| Shoot / slide (B) | K | SHOOT / SLIDE | B |
| Through ball / skill (C) | L | THROUGH | Y |
| Lob / cross (D) | I | CROSS / LOB | X |
| Skill / curve / call (E) | U | SKILL / CURVE | RB |
| Sprint | Shift | SPRINT | RT |
| Switch player | Q | SWITCH | LB |
| Pause | Esc / P | ❚❚ | Start |

Touch buttons change label with the situation (attack, defence, corner, free kick, penalty taker or keeper). For the touch buttons you can change size, opacity and joystick sensitivity in Settings → Controls, and drag each one to a new position with the layout editor.

Hold a button to set power. For direct free kicks and penalties, the stick moves the aim reticle, B sets power and E changes the curve. A dotted trajectory preview appears on easier difficulties.

## What's in it

- **Match engine** (`src/match`)
  - Ball physics: gravity, drag, Magnus curve, spin, bounce and friction. The ball also hits the posts and deflects off players.
  - Player attributes drive what players do.
  - Six AI difficulty levels change decision quality, not speed.
  - Goalkeepers dive, catch, parry and tip shots behind for corners.
  - Contextual fouls with advantage, yellow and second-yellow/red cards, injuries and offside.
  - Every restart type: kickoff, throw-in, corner, goal kick, direct and indirect free kicks with a wall, and penalties.
  - Substitutions (AI and human), added time, half-time and full-time, match stats, ratings and man of the match.
- **Modes:** exhibition match (including AI vs AI spectating), penalty shoot-out, Free Kick Challenge.
- **Presentation** (`src/render`, `src/ui`, `src/audio`)
  - Skinned procedural humanoids with an animation state machine and LOD.
  - Stadium with an instanced crowd, ad boards, dugouts and a big screen.
  - Five camera modes, plus cinematic shots for the intro, goals, replays, cards, half-time and full-time.
  - HUD with radar, commentary and notifications.
  - Fully synthesized WebAudio crowd and SFX.
- **Career** (`src/career`)
  - Managing a club: 12-team double round-robin league, fixtures and table.
  - Simulating other matches; playing your own match live or simulating it.
  - Squad, formation and XI, transfers with negotiation and contracts, scouting, AI transfer activity.
  - Weekly training and development, ageing and retirements, youth intake.
  - Finances, board objectives and confidence, sacking, multi-season history and trophies.
- **Customization:** player creator with a live 3D preview, and a team editor for names, badge and kits.
- **Settings:** graphics quality Low/Medium/High/Ultra with adaptive resolution, audio, controls, camera, gameplay, difficulty, language (EN/ES/PT/FR), and data export/import/reset.
- **Saves** (`src/save`)
  - Stored in localStorage with checksums.
  - Writes are verified before commit, and the previous good copy is kept as a `.bak` fallback.
  - Three career slots.

## Dev shortcuts

- `/?quick`: jump straight into a match.
  - Add `&skip` to skip the intro and `&ai` for AI vs AI.
  - Pick teams with `&home=t0&away=t5`.
  - Change mode with `&mode=shootout` or `&mode=freeKickChallenge`.
- `window.__apex` exposes `{ app, game, settings }` in the console.

## Known limitations

- Players and the stadium are stylized and low-poly; there are no motion-captured animations.
- Meshy: a rigged player model was generated in the connected Meshy account. The current Meshy plan does not allow downloading models, so no Meshy assets ship with the game. The game uses its own procedural models and does not depend on external assets.
- Commentary is on-screen text only; there is no recorded voice.
