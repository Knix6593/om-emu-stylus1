# Film simulations in the Stylus 1's art filters

`make_films.py` writes a mod (an EPM2Mod-form patch spec) that puts film simulations in the 11 art filters of the Stylus 1 (E111, firmware 2.004). `check.py` checks it in the boot lab.

It needs your own copy of the stock .BIN, an [EPM2Mod](https://github.com/cfu288/EPM2Mod) checkout, Python 3 with numpy, Node, and `as` and `ld` from binutils configured with `--target=mn10300-elf` (`$OM_AS`, `$OM_LD`).

    python3 make_films.py --bin FILE.BIN --epm2mod ../EPM2Mod --out films.json
    python3 check.py --bin FILE.BIN --epm2mod ../EPM2Mod films.json
    node ../../emu/bin/boot.mjs play out --model E111 --bin FILE.BIN --dial ART --patch films.json w:900 key:OK w:500 shot:a

`ART3=ektar-100` puts another film in a slot; `ART5=olympus` keeps its stock filter. The film ids are in EPM2Mod's `data/films/film-records.json`.

- **Not for a camera yet.** The boot lab shows that the menus work and that each filter gets its film's tables. It runs no live view, capture or image processing, so the look of the pictures, movies and ART bracketing are untested.
- The films were fitted to the E-PM2's sensor. The tone curves and six-axis values are adjusted to the Stylus 1's base values, its sensor is not.
- The Type I/II/III choice stays in the menu and does nothing for a film.
- Do not put a generated spec in a public repository: it holds some of the firmware's bytes.

The method and the film data are EPM2Mod's (code: MIT, Copyright (c) 2026 Christopher Fu). No film data is here; its sources have their own licenses, listed in EPM2Mod's `NOTICE.md` and `data/films/README.md`.
