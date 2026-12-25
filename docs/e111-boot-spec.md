> Status (2026-12-25): the STYLUS 1's (E111 v2.004) firmware boots from its reset vector in the boot lab on both cores, to
> the shooting screen in nine of the mode dial's ten positions, its menus, the ART and SCN lists and a mounted card (X).
> Not modelled: live view, the picture, capture, the zoom motor, the touch panel, the eye sensor, Wi-Fi, timing.

# STYLUS 1 (E111): the firmware from its reset vector

Firmware = `OLY_E_111_2004_0000_0000.BIN` (sha256 `48557bf6...ac7bdef`), main block 15,728,576 bytes run at `0x7e0e1020`.
Read [e101-boot-spec.md](e101-boot-spec.md) first: this body is made from the E-PM2's, and only the differences are here.
Tags as in [README.md](README.md): X executed in the boot lab, D read from the firmware, I inference, ? unknown.

## How the addresses were placed

`src/fw/xmap.mjs` buildMap(E101, E111) paired 2,158,792 instructions and placed 82 of the 90 addresses the E-PM2's boot
lab names (X). Of the other eight, two are named in comments only, the I2C receive state is the transmit state + 2, the
IMG wait was found by hand (`0x7e1f4979`), the ladder's descriptor is in the key tables, and the E-PM2's divide by 0 (two
addresses) and its site are replaced by this body's own (DIV0).

## What differs from the E-PM2

| Part | STYLUS 1 | Tag |
|---|---|---|
| Vector pages | CPU 0 `0x7e0f0000`, CPU 1 `0x7e110000` | X |
| Hardware semaphores | four groups, `0x8fe00000` + 0, 2, 4, 6 (two on the E-PM2) | D, X |
| BC request | the command at +12 (+8) | D |
| GIO timer record | the microseconds at +4 (+0) | D |
| Serial and I2C layer | takes a client number 0..11 and looks its channel up (table `0x7e1a0960`) | D, X |
| I2C read | receive length at (40,sp) (36) | D |
| TAKE_FUNC queue | 111 (113); the PLAY queue is taken as 78 (80) and works for the menus' backgrounds | X |
| IMG wait | request in a3, flags at (20,sp) (a2, 12) | D, not reached |
| Extra devices | "Alex", a helper chip on `0x98600000` loaded through `0x9a800000`; the eye sensor (I2C client 7, `0x88`); the built-in lens | D, X |
| Keys | 12 polled pins, a 6-key ladder on ADC 6, a 10-position mode dial on ADC 7, S1 and PLAY on the system controller's ports 1 and 4, active low | D, X |

## Stand-ins of this body (`src/boot/e111.mjs`)

| Label | At | What it does |
|---|---|---|
| S-ALEX, S-ALEXLOAD | `0x7e12ab33`; `0x9a800044` | the helper chip's replies are the ones the firmware expects; its program load is done at once. What the chip does is ? |
| S-LENSMOVE | `0x7e1e145b` | the zoom's movement sequences are answered "done" and nothing moves; the set-up and set-down around them run natively. With `--lens` they run natively and wait for ever at `0x7e1e6650` |
| S-DIV0 | `0x7e232e09`, `0x7e232e58` | two means of zeros (I: adjustment data the update file does not hold) |
| S-NOFAST | pin `0x27` at `0x7e123ae0` | the quick start declined as with OK held ("ErrCaOK") |

## Runs (X, 2026-12-25)

```
node emu/bin/boot.mjs report --model E111 --bin FILE.BIN
node emu/bin/boot.mjs play --model E111 --bin FILE.BIN --dial A --card DIR --rtc 2026-12-25T12:00:00 --boot-ms 2600 OUT shot:a key:MENU w:600 shot:menu
```

`report` ends with STAGE 2: PASS and no refused access. The start takes about 1.1 s of lab time (924 ms of it a
delay in the camera's own power-up script), so give `play` a `--boot-ms` of 2500 or more.

## Open

- `--dial MOVIE` stays blank: the application stops after event 16460 / 16496.
- The lens: a motor model (duty in, encoder pulses and the home sensor out) at the driver `0x7e1e582e`. Its own log
  (mask `0x605806fc`) names each move: `ZMRSTmod`, `ZMRELstp`, `ZMDpre:tgt,cur,dty`.
- The touch panel does not answer ("TP BOOTLOAD ERROR") and the accelerometer reads 0 ("damage info 1301").
- The names of seven keys (`src/boot/e111keys.mjs`, `K...`); the zoom keys are named by the TG bodies' ids only.
- The update path is not run: the stock file (75 MB) is larger than the 64 MiB card the card model builds.
- `src/fw/ports.mjs` FACTS.E111 is a hand entry with what the machine reads; `bin/port.mjs` was not run (it needs E143).
