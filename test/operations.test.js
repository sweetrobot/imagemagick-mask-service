import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPadToAspect } from '../src/operations.js';
import { validatePipeline } from '../src/schema.js';

const images = new Map([['t1', '/tmp/t1.tiff']]);
// FLS catalog studio border (owner ruling 2026-10-20, pinned on the String Sunlounger studio photo):
// 80 px per side on a 1320x1760 canvas on the constraining axis = 160/1760 of the canvas height in total.
const CATALOG_PAD_PCT = (2 * 80) / 1760;

const pad = (step) => buildPadToAspect({ op: 'padToAspect', src: 't1', aspect: '3:4', bg: 'white', out: 't2', ...step }, images, {});
const option = (args, name) => args[args.indexOf(`option:${name}`) + 1];

test('padToAspect defaults to the height basis: one fx canvas height, width derived from it', () => {
  const { args } = pad({ padPct: CATALOG_PAD_PCT });
  assert.equal(option(args, 'targetH'), `%[fx:round(max(trimH/${1 - CATALOG_PAD_PCT},trimW/${0.75 - CATALOG_PAD_PCT}))]`);
  assert.equal(option(args, 'targetW'), '%[fx:round(targetH*0.75)]');
  assert.ok(!args.includes('option:padW'), 'height basis must not scale by the constraining side');
  assert.equal(args[args.indexOf('-extent') + 1], '%[targetW]x%[targetH]');
});

test('padToAspect rejects an unknown padBasis and a height-basis padPct that leaves no room for the subject', () => {
  assert.throws(() => pad({ padPct: 0.09, padBasis: 'width' }), /Invalid padBasis/);
  assert.throws(() => pad({ padPct: 0.8, padBasis: 'height' }), /padPct < aspect ratio/);
});

test('legacy side basis pads the trimmed subject so it fills (1 - padPct) of the constraining side', () => {
  const { args } = pad({ padPct: 0.091, padBasis: 'side' });
  // 1 / (1 - 0.091) = 1.1001...: the canvas must be LARGER than the subject, never smaller.
  assert.match(option(args, 'padW'), /^%\[fx:trimW\*1\.10/);
  assert.match(option(args, 'padH'), /^%\[fx:trimH\*1\.10/);
  assert.ok(!option(args, 'padW').includes('/'), 'padW must multiply, dividing by padFactor crops the subject');
  assert.equal(args[args.indexOf('-extent') + 1], '%[targetW]x%[targetH]');
});

test('legacy side basis with padPct 0 keeps the subject size (factor 1)', () => {
  assert.equal(option(pad({ padPct: 0, padBasis: 'side' }).args, 'padW'), '%[fx:trimW*1]');
});

test('padToAspect rejects a padPct outside [0, 1)', () => {
  assert.throws(() => pad({ padPct: 1.2 }), /Invalid padPct/);
});

test('pipeline validation rejects an unknown padBasis and accepts both known ones', () => {
  const pipeline = (padBasis) => ({
    inputs: { original: 'url' },
    steps: [{ op: 'padToAspect', src: 'original', aspect: '3:4', padPct: CATALOG_PAD_PCT, padBasis, bg: 'white', out: 'p' }]
  });
  assert.equal(validatePipeline(pipeline('height')).valid, true);
  assert.equal(validatePipeline(pipeline('side')).valid, true);
  assert.match(validatePipeline(pipeline('widht')).errors.join(' '), /invalid padBasis "widht"/);
});

// ---- Real pixels: run the built args through ImageMagick on synthetic trimmed cutouts. ----

const hasMagick = (() => {
  try { execFileSync('magick', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

/** Pad a solid grey trimW x trimH "cutout" and measure the white border on each side. */
function padAndMeasure(trimW, trimH, step) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'padToAspect-'));
  try {
    const src = path.join(dir, 'cutout.png');
    const out = path.join(dir, 'padded.png');
    execFileSync('magick', ['-size', `${trimW}x${trimH}`, 'xc:#808080', src]);
    const { args } = buildPadToAspect(
      { op: 'padToAspect', src: 't1', aspect: '3:4', bg: 'white', out: 't2', ...step },
      new Map([['t1', src]]),
      {}
    );
    execFileSync('magick', [src, ...args, out]);
    const [W, H, bbox] = execFileSync('magick', [out, '-format', '%w %h %@', 'info:']).toString().trim().split(' ');
    const [, cw, ch, x, y] = bbox.match(/^(\d+)x(\d+)\+(\d+)\+(\d+)$/).map(Number);
    assert.deepEqual([cw, ch], [trimW, trimH], 'the subject must be padded, never cropped or resampled');
    return { W: Number(W), H: Number(H), left: x, right: Number(W) - x - cw, top: y, bottom: Number(H) - y - ch };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const skip = hasMagick ? false : 'ImageMagick (magick) is not installed';

test('catalog border on a TALL cutout: 80 px top and bottom of a 1320x1760 canvas, leftover centred left/right', { skip }, () => {
  const m = padAndMeasure(700, 1600, { padPct: CATALOG_PAD_PCT, padBasis: 'height' });
  assert.deepEqual(m, { W: 1320, H: 1760, left: 310, right: 310, top: 80, bottom: 80 });
});

test('catalog border on a WIDE cutout: 80 px left and right of a 1320x1760 canvas, leftover centred top/bottom', { skip }, () => {
  const m = padAndMeasure(1160, 600, { padPct: CATALOG_PAD_PCT, padBasis: 'height' });
  assert.deepEqual(m, { W: 1320, H: 1760, left: 80, right: 80, top: 580, bottom: 580 });
});

test('the default basis is the catalog rule, and it scales with native resolution (border = H/22 per side)', { skip }, () => {
  const m = padAndMeasure(2700, 1300, { padPct: CATALOG_PAD_PCT });
  assert.ok(Math.abs(m.W / m.H - 0.75) < 0.001, `canvas ${m.W}x${m.H} must stay 3:4`);
  for (const side of [m.left, m.right]) assert.ok(Math.abs(side - m.H / 22) <= 1, `border ${side} px vs ${m.H / 22} px`);
  assert.ok(m.top > m.left && Math.abs(m.top - m.bottom) <= 1, 'the other axis is centred');
});

test('legacy side basis is still reachable explicitly: a wide cutout gets 4.55% of the WIDTH (the old, too-tight border)', { skip }, () => {
  const m = padAndMeasure(1160, 600, { padPct: 0.091, padBasis: 'side' });
  assert.ok(Math.abs(m.left / m.W - 0.0455) < 0.001, `left ${m.left} px of ${m.W}`);
  assert.ok(m.left / m.H < 0.04, 'side basis is tighter than the catalog border on a wide subject');
});
