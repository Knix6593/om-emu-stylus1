# Testing firmware on the boot lab: debugger, crash dumps, mods

For the bodies that boot from reset (`emu/bin/boot.mjs`): the Stylus 1 (`--model E111`) and the E-PM2 (`--model E101`). Code: `emu/src/boot/debug.mjs`, `mods.mjs`, `space.mjs`; `emu/host/bootdump.mjs`, `bootrepl.mjs`, `bootcompare.mjs`; `emu/bin/mkmod.mjs`. Tests: `emu/test/test_bootdebug.mjs`.

The commands below leave out `--model E111 --bin FILE`. Disassembly needs `$OM_OBJDUMP`, and `mkmod.mjs` needs `$OM_AS` and `$OM_LD`: binutils configured with `--target=mn10300-elf`.

## Debugger

    node emu/bin/boot.mjs debug w:1500          # boot, wait 1.5 s of camera time, then take commands
    node emu/bin/boot.mjs debug < script.txt    # the same commands from a file

`help` lists the commands. The main ones: `b ADDR [cpu1] [if d0==0x27] [skip 3]`, `watch ADDR:4 w`, `c`, `s`, `n`, `f`, `r`, `bt`, `x`, `u`, `tasks`, `call FN d0=1`, `force FN VALUE`. Any play step works too (`key:MENU`, `shot:NAME`).

`--symbols FILE` gives addresses names: IDA's .map, `ADDRESS NAME` lines, or JSON. Without it, functions are named as IDA names them (`sub_7E12FC3F`).

What to know:

- **Call stacks are worked out, not read.** The CPU has no frame pointer. A line without a remark is confirmed by the call instruction; `(likely)` is a call through a register; `(guess)` is unconfirmed.
- **Stepping moves CPU 0.** CPU 1 stops at breakpoints and watchpoints only. CPU 0 may be a few thousand instructions past the moment CPU 1 stopped.
- **`call` borrows the interrupted task.** A function that waits for something may not come back. It is given up after 1 s of camera time.
- **Stand-ins still apply.** Where the emulator answers for hardware (S-*), the firmware's own function does not run.

## Crash dumps

`report`, `update`, `play`, `crawl` and `debug` stop at a crash and write a folder, `OUTDIR/crash` or `emu/out/crash`. The exit status is 4 (`debug` goes on taking commands).

| Crash | What it is |
|---|---|
| `fault` | CPU 0 ran into something impossible: an unknown instruction, an address nothing answers, a misaligned access |
| `cpu1` | the same on CPU 1 |
| `trap` | the firmware printed its own fatal message, `[SYS WANA]` |
| `hang` | CPU 0 was never idle for `--hang MS` of camera time (off by default: some long work is real) |

| File | What it holds |
|---|---|
| `crash.txt` | start here: the reason, the code, the call stack, registers, tasks, error log, console |
| `trace.txt` | the last 4000 instructions of both CPUs (`--trace-tail N`) |
| `memory.elf` | all memory in use, at its real addresses; opens in IDA, Ghidra, GDB and objdump |
| `screen.png` | the camera's screen |
| `crash.json` | the same facts for scripts, with every task |

The trace comes from running the same command again with recording on; the emulator is deterministic, so it crashes at the same instruction. A crash while typing in `debug` has no trace: use `trace N` before it. A hang has none either. `dump:NAME` as a step writes a dump at any moment.

A dump holds the firmware and whatever card data was in memory. Do not put one in a public repository.

## Replacing features

A mod is a patch spec in [EPM2Mod](https://github.com/cfu288/EPM2Mod)'s format, so its E-PM2 specs work unchanged on `--model E101`:

    node emu/bin/boot.mjs play out w:500 shot:a --patch one.json --patch two.json

Specs go on in order. One whose old bytes are not there is refused. The patched flash goes through the camera's own loader, so code put where nothing is loaded does nothing, as on the camera.

To write one:

1. **Try the idea** without assembling: `force FN VALUE` in the debugger, or `--js FILE`, a module `export default (lab, dbg) => {}` that hooks functions.
2. **Find room** for new code: `boot.mjs space`. Prefer the `ff` places. The list is evidence, not proof (`src/boot/space.mjs`).
3. **Assemble it**: `node emu/bin/mkmod.mjs mod.s --out mod.json --bin FILE`. For example:

       #@ name put16-replaced
       #@ at 0x7E1ACDD1 size 5
           jmp   my_put16
       #@ at 0x7E10D2E0 size 48
       my_put16:
           mov   d0,d1
           lsr   8,d1
           movbu d1,(a0)
           movbu d0,(1,a0)
           retf  [],0

   A replacement has to end as the original does, with the same `ret` or `retf` and the same register list and size: the caller's `call` instruction has already saved those registers.
4. **Compare with stock**: `boot.mjs compare OUT --patch mod.json STEP... shot:NAME`. It runs both, and reports different screens, errors and crashes. Exit status 0 is the same, 1 different.

What this does not show: no live view, capture, autofocus or image processing runs in the boot lab, and stand-ins answer for much of the hardware. A mod that passes here is ready for a careful test on a camera, not proven on one.
