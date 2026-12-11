import test from "node:test";
import assert from "node:assert/strict";
import { subscribePredictions } from "../src/bluetooth.ts";
import { createStepUploader, parseSteps } from "../src/steps.ts";

function setup(upload = async () => {}) {
  const batches = [], saved = [], errors = [];
  const receive = createStepUploader({
    upload: async (batch) => { batches.push(batch); await upload(batches.length); },
    canRetry: (cause) => cause.message !== "rejected",
    onSaved: (steps) => saved.push(steps),
    onError: (cause) => errors.push(cause.message),
  });
  return { receive, batches, saved, errors };
}

test("parses step lines only", () => {
  assert.equal(parseSteps("S 1234\r"), 1234);
  for (const line of ["S", "S -1", "S 1.5", "S 12 3", "2 0.9 123", "# steps=ok"]) assert.equal(parseSteps(line), null);
});

test("uploads only new steps and survives a board restart", async () => {
  const { receive, saved, batches } = setup();
  for (const total of [500, 500, 512, 540, 3, 10]) await receive(total);
  assert.deepEqual(saved, [12, 28, 7]);
  assert.equal(new Set(batches.flat().map((item) => item.sampleId)).size, 3);
});

test("retries failed uploads with the same sample", async () => {
  const { receive, saved, batches, errors } = setup(async (attempt) => { if (attempt === 1) throw new Error("offline"); });
  for (const total of [0, 10, 25]) await receive(total);
  assert.deepEqual(errors, ["offline"]);
  assert.deepEqual(saved, [25]);
  assert.equal(batches[1][0].sampleId, batches[0][0].sampleId);
});

test("drops samples the server rejects", async () => {
  const { receive, saved } = setup(async (attempt) => { if (attempt === 1) throw new Error("rejected"); });
  for (const total of [0, 10, 25]) await receive(total);
  assert.deepEqual(saved, [15]);
});

test("steps arriving during an upload are not lost", async () => {
  let release;
  const { receive, saved } = setup((attempt) => attempt === 1 ? new Promise((resolve) => { release = resolve; }) : undefined);
  await receive(0);
  const first = receive(10);
  await receive(20);
  release();
  await first;
  await receive(25);
  assert.deepEqual(saved, [10, 15]);
});

test("step lines over Bluetooth do not count as predictions", async () => {
  const characteristic = new EventTarget();
  characteristic.startNotifications = characteristic.stopNotifications = async () => characteristic;
  const device = { gatt: { connected: true, getPrimaryService: async () => ({ getCharacteristic: async () => characteristic }) } };
  const predictions = [], steps = [];
  await subscribePredictions(device, "svc", "char", (value) => predictions.push(value.activity), (total) => steps.push(total));
  characteristic.value = new DataView(new TextEncoder().encode("2 0.900 100\nS 42\n").buffer);
  characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
  assert.deepEqual(predictions, ["Walking"]);
  assert.deepEqual(steps, [42]);
});
