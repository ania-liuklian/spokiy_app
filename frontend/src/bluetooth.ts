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
  if (characteristic.properties?.read) {
    try {
      await characteristic.readValue?.();
    } catch {
      throw new Error(
        "Could not open a secure connection. Accept the pairing request and connect again. If none appears, remove “Spokiy” from the system Bluetooth settings, pair it there, and retry.",
      );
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
    await characteristic.startNotifications();
  } catch (error) {
    characteristic.removeEventListener("characteristicvaluechanged", listener);
    throw error;
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    characteristic.removeEventListener("characteristicvaluechanged", listener);
    void characteristic.stopNotifications().catch(() => {});
  };
}
