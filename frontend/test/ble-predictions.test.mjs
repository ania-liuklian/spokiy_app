import test from "node:test";
import assert from "node:assert/strict";
import { subscribePredictions } from "../src/bluetooth.ts";

test("subscribes to the configured characteristic and decodes notification bytes", async () => {
  const characteristic = new EventTarget();
  let starts = 0, stops = 0;
  characteristic.startNotifications = async () => { starts++; return characteristic; };
  characteristic.stopNotifications = async () => { stops++; return characteristic; };
  const service = { async getCharacteristic(uuid) { assert.equal(uuid, "char-id"); return characteristic; } };
  const device = { gatt: { connected: true, async getPrimaryService(uuid) { assert.equal(uuid, "service-id"); return service; } } };
  const values = [];
  const unsubscribe = await subscribePredictions(device, "service-id", "char-id", value => values.push(value));
  const encode = text => new TextEncoder().encode(text);
  const bytes = encode("# pred t=25670 class");
  const padded = new Uint8Array(bytes.length + 4); padded.set(bytes, 2);
  characteristic.value = new DataView(padded.buffer, 2, bytes.length);
  characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
  assert.equal(values.length, 0);
  characteristic.value = new DataView(encode("=Lying p=0.969\r\n").buffer);
  characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
  assert.equal(values.length, 1);
  assert.equal(values[0].activity, "Lying");
  assert.equal(values[0].confidence, 0.969);
  characteristic.value = new DataView(new TextEncoder().encode("# rate=27 Hz\n").buffer);
  characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
  assert.equal(values.length, 1);
  unsubscribe(); unsubscribe();
  characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
  assert.equal(values.length, 1);
  assert.equal(starts, 1); assert.equal(stops, 1);
});

function fakeDevice(properties, calls, readValue = async () => {}, notify = async () => {}) {
  const characteristic = new EventTarget();
  characteristic.properties = properties;
  characteristic.readValue = async () => { calls.push("read"); return readValue(); };
  characteristic.startNotifications = async () => { calls.push("notify"); return notify(); };
  return { gatt: { connected: true, getPrimaryService: async () => ({ getCharacteristic: async () => characteristic }) } };
}

test("pairs with secured firmware before subscribing", async () => {
  const calls = [];
  await subscribePredictions(fakeDevice({ read: true }, calls), "svc", "char", () => {});
  assert.deepEqual(calls, ["read", "notify"]);
});

test("a failed read alone does not abort a working subscription", async () => {
  const calls = [];
  const device = fakeDevice({ read: true }, calls, async () => { throw new Error("not authorized"); });
  await subscribePredictions(device, "svc", "char", () => {});
  assert.deepEqual(calls, ["read", "notify"]);
});

test("reports a pairing problem when both read and subscribe fail", async () => {
  const calls = [];
  const device = fakeDevice(
    { read: true }, calls,
    async () => { throw new Error("not authorized"); },
    async () => { throw new Error("GATT Error: Not paired."); },
  );
  await assert.rejects(subscribePredictions(device, "svc", "char", () => {}), /secure connection.*not authorized.*Not paired/);
  assert.deepEqual(calls, ["read", "notify"]);
});

test("retries the Windows 'already in progress' race", async () => {
  const calls = [];
  let reads = 0, notifies = 0;
  const device = fakeDevice(
    { read: true }, calls,
    async () => { if (++reads < 2) throw new Error("Connection already in progress"); },
    async () => { if (++notifies < 3) throw new Error("GATT operation already in progress."); },
  );
  await subscribePredictions(device, "svc", "char", () => {});
  assert.deepEqual(calls, ["read", "read", "notify", "notify", "notify"]);
});

test("still works with firmware that has no security", async () => {
  const calls = [];
  await subscribePredictions(fakeDevice({ read: false }, calls), "svc", "char", () => {});
  assert.deepEqual(calls, ["notify"]);
});

test("reports missing configuration and notification failures", async () => {
  await assert.rejects(subscribePredictions({}, "", "", () => {}), /VITE_BLE_SERVICE_UUID/);
  const characteristic = new EventTarget();
  characteristic.startNotifications = async () => { throw new Error("notifications unavailable"); };
  const device = { gatt: { connected: true, async getPrimaryService() { return { async getCharacteristic() { return characteristic; } }; } } };
  await assert.rejects(subscribePredictions(device, "svc", "char", () => {}), /notifications unavailable/);
});
