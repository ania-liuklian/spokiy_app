import { parsePrediction, type Prediction } from "./predictions.ts";
import { parseSteps } from "./steps.ts";

// Minimal Web Bluetooth types used here; the DOM library does not include them.
export interface BluetoothCharacteristic extends EventTarget {
  value?: DataView;
  properties?: { read: boolean };
  readValue?(): Promise<DataView>;
  startNotifications(): Promise<BluetoothCharacteristic>;
  stopNotifications(): Promise<BluetoothCharacteristic>;
}
export interface BluetoothService {
  getCharacteristic(uuid: string): Promise<BluetoothCharacteristic>;
}
export interface BluetoothDevice extends EventTarget {
  id: string;
  name?: string;
  gatt?: { connected: boolean; connect(): Promise<unknown>; disconnect(): void; getPrimaryService(uuid: string): Promise<BluetoothService> };
}
export interface Bluetooth {
  requestDevice(options: {
    acceptAllDevices: true;
    optionalServices: string[];
  }): Promise<BluetoothDevice>;
}

export async function pairDevice(
  bluetooth: Bluetooth | undefined,
  service?: string,
): Promise<BluetoothDevice> {
  if (!bluetooth)
    throw new Error(
      "Bluetooth is unavailable. Open this app in Chrome or Edge on localhost or HTTPS.",
    );
  // Keep requestDevice before any await: the browser requires a user gesture.
  const device = await bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: service ? [service] : [],
  });
  if (!device.gatt)
    throw new Error("This device does not offer a Bluetooth Low Energy GATT connection.");
  try {
    await device.gatt.connect();
    if (!device.gatt.connected)
      throw new Error("The Bluetooth device disconnected. Please try again.");
    return device;
  } catch (error) {
    device.gatt.disconnect();
    throw error;
  }
}

// The firmware sends each prediction as a CRLF-terminated line, split across
// notifications of at most 18 bytes, so payloads are accumulated until a "\n"
// arrives before parsing. See firmware/BLE_SETUP.md.

// Windows answers a GATT operation issued too soon after the connection with
// "Connection already in progress" / "Operation already in progress". It is a
// race, not a refusal: the WinRT session is still settling while Chrome already
// hands the request over. Retrying a few times removes the failure.
const TRANSIENT = /already in progress|gatt operation in progress|device is busy/i;

const describe = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

async function retrying<T>(run: () => Promise<T>, attempts = 4, stepMs = 350): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await run();
    } catch (error) {
      last = error;
      if (!TRANSIENT.test(describe(error))) throw error;
      await new Promise((done) => setTimeout(done, stepMs * (i + 1)));
    }
  }
  throw last;
}

export async function subscribePredictions(
  device: BluetoothDevice,
  serviceUuid: string,
  characteristicUuid: string,
  onPrediction: (prediction: Prediction) => void,
  onSteps?: (total: number) => void,
): Promise<() => void> {
  if (!serviceUuid || !characteristicUuid)
    throw new Error("Set both VITE_BLE_SERVICE_UUID and VITE_BLE_CHARACTERISTIC_UUID to receive predictions.");
  if (!device.gatt?.connected) throw new Error("Bluetooth device is not connected.");
  const service = await device.gatt.getPrimaryService(serviceUuid);
  const characteristic = await service.getCharacteristic(characteristicUuid);
  // Secured firmware makes the characteristic readable, but only over an encrypted
  // link, so reading it first makes the system pair. Older firmware is open and
  // has nothing to read. Do this before adding the listener: a read fires it too.
  //
  // A failed read is not fatal on its own: on Windows the operating system does
  // the pairing and Chrome may refuse the read while still delivering
  // notifications. The error is kept and reported only if subscribing fails too.
  let readError = "";
  if (characteristic.properties?.read && characteristic.readValue) {
    const read = characteristic.readValue.bind(characteristic);
    try {
      await retrying(read);
    } catch (cause) {
      readError = describe(cause);
    }
  }
  const decoder = new TextDecoder();
  let pending = "";
  const listener = () => {
    if (!characteristic.value) return;
    pending += decoder.decode(characteristic.value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() || "";
    if (pending.length > 512) pending = "";
    for (const line of lines) {
      const prediction = parsePrediction(line);
      if (prediction) onPrediction(prediction);
      const steps = parseSteps(line);
      if (steps !== null) onSteps?.(steps);
    }
  };
  characteristic.addEventListener("characteristicvaluechanged", listener);
  try {
    await retrying(() => characteristic.startNotifications());
  } catch (error) {
    characteristic.removeEventListener("characteristicvaluechanged", listener);
    const both = [readError, describe(error)].filter(Boolean).join(" / ");
    // The board serves this data only over an encrypted link. "Not paired" means
    // a missing system bond, which the user has to create in system settings.
    throw new Error(
      /not paired|not authorized|insufficient (authentication|encryption)|security/i.test(both)
        ? "Could not open a secure connection. Accept the pairing request and connect again. If none appears, remove “Spokiy” from the system Bluetooth settings, pair it there, and retry. "
          + `(${both})`
        : `Could not subscribe to the board (${both}).`,
    );
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    characteristic.removeEventListener("characteristicvaluechanged", listener);
    void characteristic.stopNotifications().catch(() => {});
  };
}
