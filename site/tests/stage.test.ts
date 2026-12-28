import { expect, test } from "bun:test";
import type { Pose } from "../src/math";
import { Stage } from "../src/stage";

const pose: Pose = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
const poses = { plugged: pose, out: pose, macro: pose, adapter: pose, center: [0, 0, 0] as [number, number, number] };

test("starts at the page's position and glides only after the first frame", () => {
  const stage = new Stage(poses, "night", false);
  stage.setProgress(1);
  stage.setProgress(4);
  expect(stage.step(1 / 60)).toBe(false);
  expect(stage.state).toMatchObject({ progress: 4, led: 1 });
  stage.setProgress(3);
  stage.step(1 / 60);
  expect(stage.state.progress).toBeGreaterThan(3.9);
});
