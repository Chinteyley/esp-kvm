import { expect, test } from "bun:test";
import { Pacer } from "../src/quality";

/** Runs frames whose length depends on the tier. Returns every tier the pacer went through. */
function run(pacer: Pacer, frames: number, ms: (tier: number) => number) {
  const tiers = [pacer.tier];
  for (let i = 0; i < frames; i++) if (pacer.frame(ms(pacer.tier))) tiers.push(pacer.tier);
  return tiers;
}
/** What a 60 Hz display makes of the time the GPU needs. */
const shown = (gpu: number) => Math.ceil(gpu / 16.7) * 16.7;

test("a capped frame rate gives the sharp picture back and is left alone", () => {
  const pacer = new Pacer(0, 4);
  expect(run(pacer, 60, () => 33.3)).toEqual([0, 1, 4, 0]);
  expect(run(pacer, 2000, () => 33.3)).toEqual([0]);
});

test("a slow GPU ends on the best tier that holds the rate", () => {
  const cost = [45, 30, 22, 13, 8];
  const pacer = new Pacer(0, 4);
  run(pacer, 3000, (tier) => shown(cost[tier]!));
  expect(pacer.tier).toBe(3);
  expect(run(pacer, 3000, (tier) => shown(cost[tier]!))).toEqual([3]);
});

test("climbs back when a short slow spell is over", () => {
  const pacer = new Pacer(0, 4);
  run(pacer, 24, () => 40);
  expect(pacer.tier).toBe(1);
  run(pacer, 400, () => 16.7);
  expect(pacer.tier).toBe(0);
});
