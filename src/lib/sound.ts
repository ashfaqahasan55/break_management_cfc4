"use client";

import type { ScanOutcome } from "./types";

let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx) sharedCtx = new AudioCtx();
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function playTone(
  ctx: AudioContext,
  frequency: number,
  startOffsetSec: number,
  durationSec: number,
  type: OscillatorType = "sine",
  gainPeak = 0.14
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, ctx.currentTime + startOffsetSec);

  gain.gain.setValueAtTime(0.0001, ctx.currentTime + startOffsetSec);
  gain.gain.exponentialRampToValueAtTime(gainPeak, ctx.currentTime + startOffsetSec + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startOffsetSec + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(ctx.currentTime + startOffsetSec);
  osc.stop(ctx.currentTime + startOffsetSec + durationSec + 0.02);
}

/**
 * Plays distinct Web Audio feedback for barcode scanner events:
 * - success: bright ascending two-note chime
 * - duplicate: medium double-beep
 * - unknown / invalid: low descending buzz
 */
export function playScanTone(outcome: ScanOutcome, enabled = true): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  if (outcome === "success") {
    playTone(ctx, 784, 0, 0.09, "sine", 0.14);
    playTone(ctx, 1046.5, 0.09, 0.12, "sine", 0.14);
  } else if (outcome === "duplicate") {
    playTone(ctx, 440, 0, 0.1, "triangle", 0.16);
    playTone(ctx, 440, 0.14, 0.1, "triangle", 0.16);
  } else {
    playTone(ctx, 260, 0, 0.14, "sawtooth", 0.1);
    playTone(ctx, 196, 0.15, 0.2, "sawtooth", 0.1);
  }
}
