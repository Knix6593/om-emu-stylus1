// The STYLUS 1's keys as its body presents them to UI_IN (docs/e111-boot-spec.md). A key is one of
//   {pin: n}         a GIO input pin (S-GIOIN's lab.pins), pressed = level 0;
//   {adc: [ch, v]}   the key ladder's ADC value on input ch, with the key-on line's handler posted;
//   {port: k}        the system controller's port k (src/boot/e101dev.mjs systemController), toggled.
// The ids are the firmware's own (D): the polled pins' ids at 0x7e3c1964 beside their pins at 0x7e3c19c8, the ladder's
// ids at 0x7e3c1a68 with the upper bounds at 0x7e3c1b18, the mode dial's bounds at 0x7e3c1aec, the ports' ids at
// 0x7e3c18e0. A name is X where the screen showed what the key does, I otherwise (most by the E-PM2's same id).
export const KEYS = {
  OK: { pin: 0x27 },            // id 0x04; the quick start's "ErrCaOK" tests this pin (D)
  FN1: { pin: 0x28 },           // id 0x1209 (I)
  FN2: { pin: 0x29 },           // id 0x1223 (I)
  ZOOM_T: { pin: 0x41 },        // id 0x0a, the TG bodies' zoom-up id (I)
  ZOOM_W: { pin: 0x36 },        // id 0x0b, the TG bodies' zoom-down id (I)
  K2402: { pin: 0x2C }, K2302: { pin: 0x31 }, K1215: { pin: 0x32 }, K120A: { pin: 0x33 }, K1208: { pin: 0x34 },   // ?
  K0F: { pin: 0x2B }, K10: { pin: 0x2A },   // ?
  // the key ladder on ADC input 6: the middle of each key's range
  MENU: { adc: [6, 0x39] }, UP: { adc: [6, 0x82] }, DOWN: { adc: [6, 0xA8] }, RIGHT: { adc: [6, 0xD9] }, LEFT: { adc: [6, 0x118] }, INFO: { adc: [6, 0x156] },
  POWER: { port: 0 }, S1: { port: 1 }, PLAY: { port: 4 },   // ids 0x0c, 0x100, 0x87 (I)
  S2: { pin: 0x74 },            // id 0x101 (I)
};
export const ADC_IDLE = 0x3FF;
// The mode dial: ADC input 7, ten positions (X: the mode the shooting screen shows at each; MOVIE by elimination, its
// screen does not come up)
export const DIAL_INPUT = 7;
export const DIAL = { A: 0x40, P: 0x80, IAUTO: 0x9C, ART: 0xBC, SCN: 0xE0, MOVIE: 0x108, C2: 0x132, C1: 0x160, M: 0x190, S: 0x1C0 };
export function setDial(e, name) {
  if (!Object.hasOwn(DIAL, name)) throw new RangeError(`mode dial ${name}: one of ${Object.keys(DIAL).join(', ')}`);
  e.adc[DIAL_INPUT] = DIAL[name];
}
// S-KEYON: the key-on line's handler 0x7e1b1e07(a0 = the ladder's descriptor 0x7e3c1b38) is posted directly, as on the
// E-PM2 (the GIO pin interrupt is not modelled); it then scans the ADC until the value says "no key"
export function press(e, name) {
  const k = KEYS[name];
  if (k.pin !== undefined) e.pins.set(k.pin, 0);
  if (k.adc) { e.adc[k.adc[0]] = k.adc[1]; e.post(0x7E1B1E07, 0x7E3C1B38, 0); }
  if (k.port !== undefined) e.setPorts(e.ports ^ (1 << k.port));
}
export function release(e, name) {
  const k = KEYS[name];
  if (k.pin !== undefined) e.pins.set(k.pin, 1);
  if (k.adc) e.adc[k.adc[0]] = ADC_IDLE;
  if (k.port !== undefined) e.setPorts(e.ports ^ (1 << k.port));
}
