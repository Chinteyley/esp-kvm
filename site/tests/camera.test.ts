import { expect, test } from "bun:test";
import config from "../assets/set.json";
import { cameraAt, framingFor, NEAR, projectQuad, REFERENCE, SHOTS, viewFor, type Cameras, type Quad } from "../src/camera";
import { add, basis, scale } from "../src/math";

const cameras = config.cameras as unknown as Cameras;

test("the dolly rests exactly on each shot and never jumps between them", () => {
  for (const framing of ["wide", "tall"] as const) {
    SHOTS.forEach((shot, i) => {
      cameraAt(cameras, framing, i).position.forEach((v, a) => expect(v).toBeCloseTo(cameras[shot][framing].position[a]!, 6));
    });
    let last = cameraAt(cameras, framing, 0).position;
    for (let p = 0.005; p <= 4; p += 0.005) {
      const next = cameraAt(cameras, framing, p).position;
      expect(Math.hypot(...next.map((v, a) => v - last[a]!))).toBeLessThan(0.06);
      last = next;
    }
  }
});

test("a quad that fills the view projects to the canvas corners, clockwise from top left", () => {
  const aspect = REFERENCE.wide;
  const camera = cameras.boot.wide;
  const view = viewFor(camera, "wide", aspect);
  const { right, up } = basis(view.eye, camera.target);
  const at = (x: number, y: number) =>
    add(add(view.eye, scale(view.forward, 2)), add(scale(right, x * view.half[0] * 2), scale(up, y * view.half[1] * 2)));
  const quad: Quad = [at(-1, 1), at(1, 1), at(1, -1), at(-1, -1)];
  const corners = projectQuad(quad, view.viewProjection, 1600, 1000);
  [[0, 0], [1600, 0], [1600, 1000], [0, 1000]].forEach((c, i) => c.forEach((v, a) => expect(corners[i]![a]!).toBeCloseTo(v, 1)));
});

test("a quad that reaches behind the camera has no corners", () => {
  const camera = cameras.boot.wide;
  const view = viewFor(camera, "wide", REFERENCE.wide);
  const behind = add(view.eye, scale(view.forward, -NEAR));
  const ahead = add(view.eye, view.forward);
  expect(projectQuad([ahead, ahead, behind, ahead], view.viewProjection, 100, 100)).toEqual([]);
});

test("wider canvases crop the wide still, taller ones the tall still, like object-fit: cover", () => {
  const { fovY } = cameras.type.wide;
  const reference = viewFor(cameras.type.wide, "wide", REFERENCE.wide).half;
  expect(reference[1]).toBeCloseTo(Math.tan((fovY * Math.PI) / 360), 6);
  expect(viewFor(cameras.type.wide, "wide", 3).half[0]).toBeCloseTo(reference[0], 6);
  expect(viewFor(cameras.type.wide, "wide", 1.2).half[1]).toBeCloseTo(reference[1], 6);
  expect(framingFor(390 / 844)).toBe("tall");
  expect(framingFor(1440 / 900)).toBe("wide");
});
