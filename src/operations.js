/**
 * ImageMagick operation builders
 * Each function returns an array of magick CLI arguments (no shell)
 */

import { evaluateExpression, compileToFx } from './expressions.js';

/**
 * Build args for maskAlpha operation
 * Composites alpha channel onto image
 */
export function buildMaskAlpha(step, images, vars) {
  const original = images.get(step.src);
  const alpha = images.get(step.mask);
  
  if (!original || !alpha) {
    throw new Error(`maskAlpha: missing src "${step.src}" or mask "${step.mask}"`);
  }

  const compress = step.compress || 'lzw';
  
  return {
    inputs: [original, alpha],
    args: [
      '-compose', 'CopyOpacity',
      '-composite',
      '-alpha', 'set',
      '-compress', compress
    ]
  };
}

/**
 * Build args for measure operation
 * Runs identify to get dimensions, then optionally trim dimensions
 */
export function buildMeasure(step, images, vars) {
  const src = images.get(step.src);
  if (!src) throw new Error(`measure: missing src "${step.src}"`);

  // Measure happens at execution time via identify
  return {
    inputs: [src],
    measure: true,
    args: [] // Special case: measure via identify, not magick convert
  };
}

/**
 * Build args for trimRepage
 */
export function buildTrimRepage(step, images, vars) {
  const src = images.get(step.src);
  if (!src) throw new Error(`trimRepage: missing src "${step.src}"`);

  return {
    inputs: [src],
    args: ['-trim', '+repage']
  };
}

/**
 * Build args for padToAspect
 * Pads the (trimmed) subject onto a `bg` canvas of the target aspect ratio.
 *
 * padPct is the TOTAL whitespace on the constraining axis (both sides together, subject
 * centred). padBasis says what padPct is a fraction OF:
 *
 *   "height" (default since 2026-10-20): a fraction of the canvas HEIGHT, so the border is
 *     the same absolute width whichever axis constrains. A tall subject gets padPct/2 * H
 *     top and bottom, a wide subject the same padPct/2 * H left and right; the other axis
 *     gets the leftover, centred:
 *       H = max(trimH / (1 - padPct), trimW / (aspect - padPct)),  W = H * aspect
 *     FLS catalog studio rule: padPct = 160/1760, i.e. 80 px per side on a 1320x1760 canvas
 *     (reference: the String Sunlounger studio photo; source of truth for the rule is the
 *     FLS image-pipeline doc, ~/~AI/tools/docs/fls-image-pipeline.md).
 *
 *   "side" (legacy, explicit opt-in only): a fraction of the constraining side's OWN length
 *     (the subject fills 1 - padPct of it). On a 3:4 canvas this gives a wide subject a
 *     border only 0.75x as wide as a tall one (60 px instead of 80 px at 1320x1760), which
 *     is the bug the owner ruled out on 2026-10-20.
 */
export const PAD_BASES = ['height', 'side'];

export function buildPadToAspect(step, images, vars) {
  const src = images.get(step.src);
  if (!src) throw new Error(`padToAspect: missing src "${step.src}"`);

  const [w, h] = step.aspect.split(':').map(Number);
  if (!w || !h) throw new Error(`Invalid aspect ratio: ${step.aspect}`);

  const aspectRatio = w / h;
  const padPct = step.padPct || 0;
  if (!(padPct >= 0 && padPct < 1)) throw new Error(`Invalid padPct: ${padPct} (expected 0 <= padPct < 1)`);
  const padBasis = step.padBasis ?? 'height';
  if (!PAD_BASES.includes(padBasis)) {
    throw new Error(`Invalid padBasis: ${padBasis} (expected one of: ${PAD_BASES.join(', ')})`);
  }
  const bg = step.bg || 'white';
  const gravity = step.gravity || 'center';
  const extent = ['-background', bg, '-gravity', gravity, '-extent', '%[targetW]x%[targetH]'];

  if (padBasis === 'height') {
    if (!(padPct < aspectRatio)) {
      throw new Error(`Invalid padPct: ${padPct} (padBasis "height" needs padPct < aspect ratio ${aspectRatio})`);
    }
    // Tall subject: trimH = H * (1 - padPct)        -> H = trimH / (1 - padPct)
    // Wide subject: trimW = W - padPct * H = H * (aspect - padPct) -> H = trimW / (aspect - padPct)
    // The larger H wins; rounding keeps the canvas on whole pixels as close to the aspect as possible.
    return {
      inputs: [src],
      args: [
        '-set', 'option:trimW', '%[w]',
        '-set', 'option:trimH', '%[h]',
        '-set', 'option:targetH', `%[fx:round(max(trimH/${1 - padPct},trimW/${aspectRatio - padPct}))]`,
        '-set', 'option:targetW', `%[fx:round(targetH*${aspectRatio})]`,
        ...extent
      ]
    };
  }

  // Legacy "side" basis: the subject fills (1 - padPct) of the constraining side, so the canvas
  // is the trimmed subject DIVIDED by (1 - padPct):
  // padW = trimW * padFactor, padH = trimH * padFactor
  // targetW = max(padW, padH * aspectRatio), targetH = targetW / aspectRatio
  //
  // REGRESSION NOTE: this used to compute trimW / padFactor, i.e. trimW * (1 - padPct),
  // which made the canvas SMALLER than the subject so `-extent` CROPPED 9.1% off every
  // render instead of padding it (found 2026-09-14 on the FLS product pipeline).
  const padFactor = 1 / (1 - padPct);
  return {
    inputs: [src],
    args: [
      '-set', 'option:trimW', '%[w]',
      '-set', 'option:trimH', '%[h]',
      '-set', 'option:padW', `%[fx:trimW*${padFactor}]`,
      '-set', 'option:padH', `%[fx:trimH*${padFactor}]`,
      '-set', 'option:targetW', `%[fx:max(padW,padH*${aspectRatio})]`,
      '-set', 'option:targetH', `%[fx:targetW/${aspectRatio}]`,
      ...extent
    ]
  };
}

/**
 * Build args for flatten
 */
export function buildFlatten(step, images, vars) {
  const src = images.get(step.src);
  if (!src) throw new Error(`flatten: missing src "${step.src}"`);

  const bg = step.bg || 'white';
  
  return {
    inputs: [src],
    args: ['-background', bg, '-flatten']
  };
}

/**
 * Build args for resize
 */
export function buildResize(step, images, vars) {
  const src = images.get(step.src);
  if (!src) throw new Error(`resize: missing src "${step.src}"`);

  const { mode, value, filter } = step;
  let geometry;

  switch (mode) {
    case 'width':
      geometry = `${value}x`;
      break;
    case 'height':
      geometry = `x${value}`;
      break;
    case 'percent':
      geometry = `${value}%`;
      break;
    case 'fit':
      geometry = `${value}`;
      break;
    default:
      throw new Error(`Unknown resize mode: ${mode}`);
  }

  const args = ['-resize', geometry];
  if (filter) args.push('-filter', filter);

  return { inputs: [src], args };
}

/**
 * Build args for colorspace
 */
export function buildColorspace(step, images, vars) {
  const src = images.get(step.src);
  if (!src) throw new Error(`colorspace: missing src "${step.src}"`);

  return {
    inputs: [src],
    args: ['-colorspace', step.space]
  };
}

/**
 * Build args for format conversion
 */
export function buildFormat(step, images, vars) {
  const src = images.get(step.src);
  if (!src) throw new Error(`format: missing src "${step.src}"`);

  const args = [];
  
  if (step.quality) args.push('-quality', String(step.quality));
  if (step.compress) args.push('-compress', step.compress);
  if (step.density) args.push('-density', String(step.density));
  
  return { inputs: [src], args, outputFormat: step.format };
}

/**
 * Build args for composite
 */
export function buildComposite(step, images, vars) {
  const base = images.get(step.base);
  const overlay = images.get(step.overlay);
  
  if (!base || !overlay) {
    throw new Error(`composite: missing base "${step.base}" or overlay "${step.overlay}"`);
  }

  const args = ['-compose', step.mode];
  if (step.gravity) args.push('-gravity', step.gravity);
  if (step.geometry) args.push('-geometry', step.geometry);
  args.push('-composite');

  return { inputs: [base, overlay], args };
}

/**
 * Operation dispatcher
 */
export function buildOperation(step, images, vars) {
  switch (step.op) {
    case 'maskAlpha':
      return buildMaskAlpha(step, images, vars);
    case 'measure':
      return buildMeasure(step, images, vars);
    case 'trimRepage':
      return buildTrimRepage(step, images, vars);
    case 'padToAspect':
      return buildPadToAspect(step, images, vars);
    case 'flatten':
      return buildFlatten(step, images, vars);
    case 'resize':
      return buildResize(step, images, vars);
    case 'colorspace':
      return buildColorspace(step, images, vars);
    case 'format':
      return buildFormat(step, images, vars);
    case 'composite':
      return buildComposite(step, images, vars);
    default:
      throw new Error(`Unknown operation: ${step.op}`);
  }
}

